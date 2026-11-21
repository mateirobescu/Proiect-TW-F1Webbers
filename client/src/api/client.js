/** Error thrown for any non-2xx API answer; mirrors the server error envelope. */
export class ApiError extends Error {
  /**
   * @param {number} status HTTP status.
   * @param {{ code?: string, message?: string, details?: Array<object>, requestId?: string }} [error]
   */
  constructor(status, error = {}) {
    super(error.message ?? `Request failed (${status})`);
    this.name = 'ApiError';
    this.status = status;
    this.code = error.code ?? 'UNKNOWN';
    this.details = error.details ?? [];
    this.requestId = error.requestId;
  }
}

/** What to tell the user about a failed `apiFetch`. */
export const messageOf = (error) =>
  error instanceof ApiError ? error.message : 'Cannot reach the server. Please try again.';

/**
 * Downloads a file of the API and saves it under the name the server gives it.
 * Unlike a plain link, this can tell the user when it fails.
 *
 * @param {string} path Path under `/api/v1`.
 * @throws {ApiError}
 */
export async function downloadFile(path) {
  const response = await fetch(`/api/v1${path}`, { credentials: 'same-origin' });
  if (!response.ok) throw new ApiError(response.status, (await response.json().catch(() => null))?.error);
  const url = URL.createObjectURL(await response.blob());
  const link = document.createElement('a');
  link.href = url;
  link.download = /filename="?([^";]+)/.exec(response.headers.get('Content-Disposition'))?.[1] ?? '';
  link.click();
  // Not at once: some browsers read it only after the click.
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

/**
 * Thin fetch wrapper for the JSON API. Sends the session cookie, parses the
 * standard error envelope and throws `ApiError`.
 *
 * @param {string} path Path under `/api/v1`, e.g. `/health`.
 * @param {{ method?: string, body?: unknown, headers?: Record<string, string>, signal?: AbortSignal }} [options]
 * @returns {Promise<any>} Parsed JSON body (or `null` for 204).
 */
export async function apiFetch(path, { method = 'GET', body, headers = {}, signal } = {}) {
  const response = await fetch(`/api/v1${path}`, {
    method,
    credentials: 'same-origin',
    headers: { Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers },
    body: body ? JSON.stringify(body) : undefined,
    signal,
  });

  if (response.status === 204) return null;
  const payload = await response.json().catch(() => null);
  if (!response.ok) throw new ApiError(response.status, payload?.error);
  return payload;
}
