import type { FastifyInstance } from 'fastify';
import Type from 'typebox';
import { AppError } from '../../../common/errors.js';
import { validator } from '../../../common/validation.js';
import type { Authenticate } from '../../auth/http/authenticate.js';
import { CHANNELS, type FeedsService } from '../application/feeds.service.js';

const Id = Type.String({ minLength: 1, maxLength: 200 });
const FeedParams = validator(Type.Object({ feedId: Id }));
const WorkspaceParams = validator(Type.Object({ workspaceId: Id }));
const ProductParams = validator(Type.Object({ feedId: Id, productId: Id }));
const RunParams = validator(Type.Object({ runId: Id }));

const NameBody = validator(Type.Object({ name: Type.String({ minLength: 1, maxLength: 100, pattern: '\\S' }) }, { additionalProperties: false }));
const FeedBody = validator(
  Type.Object(
    {
      name: Type.String({ minLength: 1, maxLength: 100, pattern: '\\S' }),
      channel: Type.Union(CHANNELS.map((c) => Type.Literal(c))),
      country: Type.String({ pattern: '^[A-Za-z]{2}$' }),
    },
    { additionalProperties: false },
  ),
);
const UploadQuery = validator(Type.Object({ filename: Type.Optional(Type.String({ maxLength: 200 })) }));

const UPLOAD_LIMIT = 10 * 1024 * 1024; // same as the gateway's maximum BODY_LIMIT_BYTES

export function registerFeedRoutes(app: FastifyInstance, feeds: FeedsService, authenticate: Authenticate): void {
  // CSV / TSV uploads arrive as raw bytes.
  app.addContentTypeParser(['text/csv', 'text/tab-separated-values', 'application/octet-stream'], { parseAs: 'buffer', bodyLimit: UPLOAD_LIMIT }, (_req, body, done) => done(null, body));

  // ---- workspaces ----
  app.get('/workspaces', async (req) => feeds.listWorkspaces((await authenticate(req)).userId));
  app.post('/workspaces', async (req, reply) => {
    const { userId } = await authenticate(req);
    return reply.code(201).send(await feeds.createWorkspace(userId, NameBody.parse(req.body).name));
  });
  app.get('/workspaces/:workspaceId/feeds', async (req) => {
    const { userId } = await authenticate(req, 'feeds:read');
    return feeds.listFeeds(WorkspaceParams.parse(req.params).workspaceId, userId);
  });
  app.post('/workspaces/:workspaceId/feeds', async (req, reply) => {
    const { userId } = await authenticate(req, 'feeds:read');
    return reply.code(201).send(await feeds.createFeed(WorkspaceParams.parse(req.params).workspaceId, userId, FeedBody.parse(req.body)));
  });

  // ---- feed, source, runs ----
  app.get('/feeds/:feedId', async (req) => {
    const { userId } = await authenticate(req, 'feeds:read');
    return feeds.getFeed(FeedParams.parse(req.params).feedId, userId);
  });
  app.put('/feeds/:feedId/source', { bodyLimit: UPLOAD_LIMIT }, async (req, reply) => {
    const { userId } = await authenticate(req, 'feeds:read');
    if (!Buffer.isBuffer(req.body)) throw new AppError(415, 'UNSUPPORTED_MEDIA_TYPE', 'Send the file as text/csv.');
    const { filename } = UploadQuery.parse(req.query ?? {});
    return reply.code(201).send(await feeds.importCsv(FeedParams.parse(req.params).feedId, userId, req.body, filename ?? null));
  });
  app.get('/feeds/:feedId/runs', async (req) => {
    const { userId } = await authenticate(req, 'feeds:read');
    return feeds.listRuns(FeedParams.parse(req.params).feedId, userId);
  });
  app.post('/feeds/:feedId/runs', async (req, reply) => {
    const { userId } = await authenticate(req, 'feeds:read');
    return reply.code(202).send(await feeds.startRun(FeedParams.parse(req.params).feedId, userId));
  });
  app.get('/runs/:runId', async (req) => {
    const { userId } = await authenticate(req, 'feeds:read');
    return feeds.getRun(RunParams.parse(req.params).runId, userId);
  });

  // ---- results ----
  app.get('/feeds/:feedId/audit', async (req) => {
    const { userId } = await authenticate(req, 'feeds:read');
    return feeds.getAudit(FeedParams.parse(req.params).feedId, userId);
  });
  app.get('/feeds/:feedId/products', async (req) => {
    const { userId } = await authenticate(req, 'feeds:read');
    return feeds.getProducts(FeedParams.parse(req.params).feedId, userId);
  });
  app.get('/feeds/:feedId/products/:productId', async (req) => {
    const { userId } = await authenticate(req, 'feeds:read');
    const { feedId, productId } = ProductParams.parse(req.params);
    return feeds.getProduct(feedId, productId, userId);
  });
}
