export class BaseError extends Error {
  statusCode: number;
  code: string;
  details?: unknown;

  constructor(
    message: string,
    statusCode = 500,
    code = 'internal_server_error',
    details?: unknown
  ) {
    super(message);
    this.name = this.constructor.name;
    this.statusCode = statusCode;
    this.code = code;
    this.details = details;
    Error.captureStackTrace(this, this.constructor);
  }
}

export class ValidationError extends BaseError {
  constructor(message = 'Validation error', details?: unknown) {
    super(message, 400, 'validation_error', details);
  }
}

export class NotFoundError extends BaseError {
  constructor(message = 'Resource not found') {
    super(message, 404, 'not_found');
  }
}

export class UnauthorizedError extends BaseError {
  constructor(message = 'Unauthorized', details?: unknown) {
    super(message, 401, 'unauthorized', details);
  }
}

export class ForbiddenError extends BaseError {
  constructor(message = 'Forbidden') {
    super(message, 403, 'forbidden');
  }
}

export class ConflictError extends BaseError {
  constructor(message = 'Resource already exists', code = 'conflict') {
    super(message, 409, code);
  }
}

export class RateLimitError extends BaseError {
  constructor(message = 'Rate limit exceeded') {
    // 'too_many_requests' is the code that has always gone over the wire;
    // the class previously disagreed with the handler that emitted it.
    super(message, 429, 'too_many_requests');
  }
}

export class ServiceUnavailableError extends BaseError {
  constructor(message = 'Service temporarily unavailable') {
    super(message, 503, 'service_unavailable');
  }
}

export class DatabaseError extends BaseError {
  originalError?: Error;

  constructor(message = 'Database operation failed', originalError?: Error) {
    super(message, 500, 'database_error');
    this.originalError = originalError; // Store original error for logging
  }
}
