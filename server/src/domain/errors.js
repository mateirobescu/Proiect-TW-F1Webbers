/**
 * Stable, machine-readable error codes and their HTTP statuses
 * (architecture.md §5). Clients switch on `code`, never on `message`.
 */
export const ERROR_STATUS = Object.freeze({
  VALIDATION_ERROR: 400,
  UNAUTHENTICATED: 401,
  INVALID_CREDENTIALS: 401,
  FORBIDDEN: 403,
  REGISTRATION_CLOSED: 403,
  NOT_FOUND: 404,
  EMAIL_TAKEN: 409,
  INSUFFICIENT_CAPACITY: 409,
  SEAT_UNAVAILABLE: 409,
  SEAT_IN_USE: 409,
  HOLD_EXPIRED: 409,
  HOLD_LIMIT_REACHED: 409,
  INVALID_TRANSITION: 409,
  CANCELLATION_CLOSED: 409,
  TICKET_UNKNOWN: 404,
  TICKET_USED: 409,
  TICKET_CANCELLED: 409,
  PAYLOAD_TOO_LARGE: 413,
  PAYMENT_FAILED: 422,
  RATE_LIMITED: 429,
  INTERNAL_ERROR: 500,
  SERVICE_UNAVAILABLE: 503,
});

/**
 * An expected, client-facing failure. Anything else that reaches the error
 * handler is treated as a bug and answered with a generic 500.
 */
export class AppError extends Error {
  /**
   * @param {keyof typeof ERROR_STATUS} code Stable error code.
   * @param {string} message Human-readable explanation (safe to show to users).
   * @param {Array<{ field?: string, issue: string }>} [details] Field-level details.
   */
  constructor(code, message, details = []) {
    if (!(code in ERROR_STATUS)) {
      throw new TypeError(`Unknown error code: ${code}`);
    }
    super(message);
    this.name = 'AppError';
    this.code = code;
    this.status = ERROR_STATUS[code];
    this.details = details;
  }
}
