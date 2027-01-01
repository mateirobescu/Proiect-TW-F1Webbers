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
export function messageOf(error) {
  if (error instanceof ApiError) return error.message;
  if (error.name === 'TimeoutError') return 'The server did not answer in time. Please try again.';
  return 'Cannot reach the server. Please try again.';
}

/** Longer than the server itself waits for a payment: three attempts of 5 seconds. */
const ANSWER_WITHIN_MS = 20_000;

/**
 * Sends a request and reads the whole answer, or fails with a `TimeoutError`.
 *
 * @template T
 * @param {string} path Path under `/api/v1`.
 * @param {RequestInit} options
 * @param {(response: Response) => Promise<T>} read
 * @returns {Promise<T>}
 */
async function request(path, { signal, ...options }, read) {
  // Not `AbortSignal.any`: Safari has it only since version 17.4.
  const controller = new AbortController();
  const giveUp = () => controller.abort(signal.reason);
  signal?.addEventListener('abort', giveUp);
  const timer = setTimeout(
    () => controller.abort(new DOMException('No answer in time', 'TimeoutError')),
    ANSWER_WITHIN_MS,
  );
  try {
    return await read(
      await fetch(`/api/v1${path}`, { ...options, credentials: 'same-origin', signal: controller.signal }),
    );
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', giveUp);
  }
}

/** `null` if the body is not JSON. An answer that breaks off is an error. */
const readJson = (response) =>
  response.json().catch((error) => {
    if (error instanceof SyntaxError) return null;
    throw error;
  });

/**
 * Downloads a file of the API and saves it under the name the server gives it.
 * Unlike a plain link, this can tell the user when it fails.
 *
 * @param {string} path Path under `/api/v1`.
 * @throws {ApiError}
 */
export async function downloadFile(path) {
  const { file, name } = await request(path, {}, async (response) => {
    if (!response.ok) throw new ApiError(response.status, (await readJson(response))?.error);
    const [, name = ''] = /filename="?([^";]+)/.exec(response.headers.get('Content-Disposition')) ?? [];
    return { file: await response.blob(), name };
  });
  const url = URL.createObjectURL(file);
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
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
 * @throws {ApiError | DOMException | TypeError} See `messageOf`.
 */
export async function apiFetch(path, { method = 'GET', body, headers = {}, signal } = {}) {
  const options = {
    method,
    headers: { Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers },
    body: body ? JSON.stringify(body) : undefined,
    signal,
  };
  return request(path, options, async (response) => {
    if (response.status === 204) return null;
    const payload = await readJson(response);
    if (!response.ok) throw new ApiError(response.status, payload?.error);
    return payload;
  });
}
