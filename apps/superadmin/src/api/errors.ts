export class ApiError extends Error {
  constructor(
    /** 0 = the request never reached the server. */
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}
