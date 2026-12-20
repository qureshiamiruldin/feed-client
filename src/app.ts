import { randomUUID } from 'node:crypto';
import compress from '@fastify/compress';
import Fastify, { type FastifyInstance } from 'fastify';
import { AppError } from './common/errors.js';
import type { AuthService } from './modules/auth/application/auth.service.js';
import type { TokenService } from './modules/auth/application/token.service.js';
import { registerAuthRoutes } from './modules/auth/http/auth.routes.js';
import { makeAuthenticate } from './modules/auth/http/authenticate.js';
import type { FeedsService } from './modules/feeds/application/feeds.service.js';
import type { RulesService } from './modules/feeds/application/rules.service.js';
import { registerFeedRoutes } from './modules/feeds/http/feeds.routes.js';

export interface AppDeps {
  readonly auth: AuthService;
  readonly tokens: TokenService;
  readonly feeds: FeedsService;
  readonly rules: RulesService;
  readonly readiness?: () => Promise<boolean>;
  readonly logLevel?: string;
}

const REQUEST_ID = /^[A-Za-z0-9._-]{8,128}$/;

export async function buildApp(deps: AppDeps): Promise<FastifyInstance> {
  const app = Fastify({
    logger: {
      level: deps.logLevel ?? 'info',
      // Never log credentials or tokens.
      redact: ['req.headers.authorization', 'req.headers.cookie', 'req.body.password', 'req.body.refreshToken'],
      serializers: {
        // The public feed URL's token is a secret: keep it out of logs.
        req: (req: { method: string; url: string; id: string }) => ({
          id: req.id,
          method: req.method,
          url: req.url.replace(/\/public\/feeds\/[^/?]+/, '/public/feeds/[token]'),
        }),
      },
    },
    bodyLimit: 1024 * 1024,
    // The gateway sets x-request-id; reuse it so logs line up across services.
    genReqId: (req) => {
      const id = req.headers['x-request-id'];
      return typeof id === 'string' && REQUEST_ID.test(id) ? id : randomUUID();
    },
    trustProxy: '127.0.0.1',
  });

  await app.register(compress, { global: true, threshold: 1024 });

  app.addHook('onSend', async (req, reply) => {
    void reply.header('x-request-id', req.id);
  });

  app.setErrorHandler((error, req, reply) => {
    if (error instanceof AppError) {
      return reply.code(error.statusCode).send({
        statusCode: error.statusCode, code: error.code, message: error.message, requestId: req.id,
        ...(error.details ? { details: error.details } : {}),
      });
    }
    const status = (error as { statusCode?: number }).statusCode;
    if (status && status >= 400 && status < 500) {
      // Fastify's own client errors (bad JSON, body too large, wrong content type).
      return reply.code(status).send({ statusCode: status, code: 'BAD_REQUEST', message: 'Invalid request', requestId: req.id });
    }
    req.log.error({ err: error }, 'Unhandled error');
    return reply.code(500).send({ statusCode: 500, code: 'INTERNAL_ERROR', message: 'Something went wrong', requestId: req.id });
  });

  app.setNotFoundHandler((req, reply) =>
    reply.code(404).send({ statusCode: 404, code: 'NOT_FOUND', message: 'Route not found', requestId: req.id }),
  );

  app.get('/health/live', async () => ({ status: 'ok' }));
  app.get('/health/ready', async (_req, reply) => {
    const ok = deps.readiness ? await deps.readiness().catch(() => false) : true;
    return reply.code(ok ? 200 : 503).send({ status: ok ? 'ok' : 'unavailable' });
  });

  const authenticate = makeAuthenticate(deps.tokens);
  registerAuthRoutes(app, deps.auth, authenticate);
  registerFeedRoutes(app, deps.feeds, deps.rules, authenticate);
  return app;
}
