import type { FastifyRequest } from 'fastify';
import { AppError } from '../../../common/errors.js';
import type { AccessClaims, TokenService } from '../application/token.service.js';

const BEARER = /^Bearer ([A-Za-z0-9\-_]+\.[A-Za-z0-9\-_]+\.[A-Za-z0-9\-_]*)$/;

/**
 * Verifies the Bearer token itself instead of trusting the gateway's x-user-id header,
 * so the service stays safe if someone reaches it without going through the gateway.
 */
export function makeAuthenticate(tokens: TokenService) {
  return async (req: FastifyRequest, requiredScope?: string): Promise<AccessClaims> => {
    const match = BEARER.exec((req.headers.authorization ?? '').trim());
    const claims = match ? await tokens.verifyAccessToken(match[1]!) : null;
    if (!claims) throw AppError.unauthorized();
    if (requiredScope && !claims.scopes.has(requiredScope)) {
      throw new AppError(403, 'INSUFFICIENT_SCOPE', 'Insufficient scope');
    }
    return claims;
  };
}
export type Authenticate = ReturnType<typeof makeAuthenticate>;
