import type { FastifyInstance } from 'fastify';
import Type from 'typebox';
import { AppError } from '../../../common/errors.js';
import { validator } from '../../../common/validation.js';
import type { AuthService } from '../application/auth.service.js';
import type { Authenticate } from './authenticate.js';

const Str = (max: number) => Type.String({ minLength: 1, maxLength: max });

const SignupBody = validator(
  Type.Object(
    { name: Str(100), email: Str(254), company: Str(100), password: Type.String({ maxLength: 128 }), remember: Type.Optional(Type.Boolean()) },
    { additionalProperties: false },
  ),
);
const LoginBody = validator(
  Type.Object(
    { email: Str(254), password: Type.String({ minLength: 1, maxLength: 128 }), remember: Type.Optional(Type.Boolean()) },
    { additionalProperties: false },
  ),
);
const RefreshBody = validator(Type.Object({ refreshToken: Type.String({ minLength: 20, maxLength: 200 }) }, { additionalProperties: false }));
const LogoutBody = validator(Type.Object({ refreshToken: Type.Optional(Type.String({ maxLength: 200 })) }, { additionalProperties: false }));

/** Responses carry tokens, so they must never be cached. */
const NO_STORE = { 'cache-control': 'no-store' };

export function registerAuthRoutes(app: FastifyInstance, auth: AuthService, authenticate: Authenticate): void {
  app.post('/auth/signup', async (req, reply) => {
    const result = await auth.signup(SignupBody.parse(req.body));
    return reply.code(201).headers(NO_STORE).send(result);
  });

  app.post('/auth/login', async (req, reply) => {
    const result = await auth.login(LoginBody.parse(req.body));
    return reply.headers(NO_STORE).send(result);
  });

  app.post('/auth/refresh', async (req, reply) => {
    const { refreshToken } = RefreshBody.parse(req.body);
    return reply.headers(NO_STORE).send(await auth.refresh(refreshToken));
  });

  app.post('/auth/logout', async (req, reply) => {
    const { refreshToken } = LogoutBody.parse(req.body ?? {});
    await auth.logout(refreshToken);
    return reply.code(204).send();
  });

  app.get('/auth/me', async (req, reply) => {
    const { userId } = await authenticate(req);
    const user = await auth.me(userId);
    if (!user) throw AppError.unauthorized();
    return reply.headers(NO_STORE).send({ user });
  });
}
