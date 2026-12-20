/** Same error body as the API gateway: { statusCode, code, message, requestId, details? }. */
export interface ErrorDetail {
  readonly path: string;
  readonly message: string;
}

export class AppError extends Error {
  constructor(
    readonly statusCode: number,
    readonly code: string,
    message: string,
    readonly details?: readonly ErrorDetail[],
  ) {
    super(message);
    this.name = 'AppError';
  }

  static badRequest(message: string, details?: readonly ErrorDetail[]) {
    return new AppError(400, 'BAD_REQUEST', message, details);
  }
  static unauthorized(message = 'Authentication required') {
    return new AppError(401, 'UNAUTHORIZED', message);
  }
  static notFound(what = 'Resource') {
    return new AppError(404, 'NOT_FOUND', `${what} not found`);
  }
  static conflict(message: string) {
    return new AppError(409, 'CONFLICT', message);
  }
  static unprocessable(message: string, details?: readonly ErrorDetail[]) {
    return new AppError(422, 'UNPROCESSABLE_ENTITY', message, details);
  }
  static tooManyRequests(message: string) {
    return new AppError(429, 'TOO_MANY_REQUESTS', message);
  }
}
