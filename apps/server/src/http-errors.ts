import type { FastifyError, FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z, type ZodType } from 'zod';
import { isPoolExhausted, isTransactionConflict } from './tx-errors.js';

export interface ApiErrorBody {
  error: { code: string; message: string; details?: unknown };
}

/** Error with a stable machine code and a user-facing (Ukrainian) message. */
export class AppError extends Error {
  constructor(
    readonly statusCode: number,
    readonly code: string,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
  }
}

/**
 * An AppError whose code and message are safe to show even with a 5xx status (e.g. 503 "try again
 * later"). Plain 5xx AppErrors are masked as `internal_error`.
 */
export class PublicAppError extends AppError {}

const INTERNAL_MESSAGE = 'Внутрішня помилка сервера';

const MESSAGES: Record<number, { code: string; message: string }> = {
  400: { code: 'bad_request', message: 'Некоректний запит' },
  401: { code: 'unauthorized', message: 'Потрібна авторизація' },
  403: { code: 'forbidden', message: 'Недостатньо прав' },
  404: { code: 'not_found', message: 'Не знайдено' },
  413: { code: 'payload_too_large', message: 'Запит завеликий' },
  415: { code: 'unsupported_media_type', message: 'Непідтримуваний тип даних' },
  429: { code: 'too_many_requests', message: 'Забагато запитів, спробуйте пізніше' },
};

export function errorBody(code: string, message: string, details?: unknown): ApiErrorBody {
  return { error: details === undefined ? { code, message } : { code, message, details } };
}

export function validationError(error: z.ZodError, where: string): AppError {
  const details = error.issues.map((i) => ({
    in: where,
    path: i.path.join('.'),
    message: i.message,
  }));
  return new AppError(400, 'validation_error', 'Некоректні дані запиту', details);
}

/** Validates `data` with a Zod schema; throws a 400 AppError (uniform format) on failure. */
export function parseWith<S extends ZodType>(
  schema: S,
  data: unknown,
  where: 'body' | 'query' | 'params',
): z.output<S> {
  const r = schema.safeParse(data);
  if (!r.success) throw validationError(r.error, where);
  return r.data;
}

/** Typed accessors for use in route handlers: `const body = validate(req).body(schema)`. */
export function validate(req: FastifyRequest) {
  return {
    body: <S extends ZodType>(schema: S) => parseWith(schema, req.body, 'body'),
    query: <S extends ZodType>(schema: S) => parseWith(schema, req.query, 'query'),
    params: <S extends ZodType>(schema: S) => parseWith(schema, req.params, 'params'),
  };
}

export function registerErrorHandling(app: FastifyInstance): void {
  app.setErrorHandler((err: FastifyError | AppError, req: FastifyRequest, reply: FastifyReply) => {
    // Concurrent-write conflicts are the caller's to retry (409), never an internal error; the
    // pg driver adapter reports them as a DriverAdapterError without a statusCode.
    if (!(err instanceof AppError)) {
      if (isPoolExhausted(err)) {
        req.log.error({ err }, 'database overloaded');
        return reply
          .status(503)
          .header('retry-after', '2')
          .send(errorBody('busy', 'Сервер перевантажений, спробуйте за кілька секунд'));
      }
      if (isTransactionConflict(err)) {
        req.log.warn({ code: 'write_conflict', url: req.routeOptions.url }, 'write conflict');
        return reply
          .status(409)
          .send(errorBody('write_conflict', 'Дані змінилися одночасно, повторіть дію'));
      }
    }
    const status = err.statusCode;
    if (status !== undefined && status >= 500 && !(err instanceof PublicAppError)) {
      // Keep the status, but never expose message/details/stack of server-side failures.
      req.log.error({ err }, 'unhandled error');
      return reply.status(status).send(errorBody('internal_error', INTERNAL_MESSAGE));
    }
    if (err instanceof AppError) {
      // Throttling errors carry the wait time in `details.retryAfterSec`; mirror it as a header.
      const wait = (err.details as { retryAfterSec?: unknown } | undefined)?.retryAfterSec;
      if (typeof wait === 'number') reply.header('retry-after', String(wait));
      return reply.status(err.statusCode).send(errorBody(err.code, err.message, err.details));
    }
    if (status !== undefined && status >= 400) {
      // Framework-level client errors (bad JSON, body too large, ...): generic message, no internals.
      const m = MESSAGES[status] ?? MESSAGES[400]!;
      return reply.status(status).send(errorBody(m.code, m.message));
    }
    req.log.error({ err }, 'unhandled error');
    return reply.status(500).send(errorBody('internal_error', INTERNAL_MESSAGE));
  });

  app.setNotFoundHandler((_req, reply) => {
    return reply.status(404).send(errorBody('not_found', MESSAGES[404]!.message));
  });
}
