import { describe, expect, it, vi } from 'vitest';
import { sameOrigin } from '../../src/http/middleware/sameOrigin.js';

/** @returns {string} `'ok'` or the error code the request was refused with. */
function check(method, headers) {
  const next = vi.fn();
  sameOrigin({ method, headers: { host: 'tickets.test', ...headers } }, {}, next);
  expect(next).toHaveBeenCalledOnce();
  return next.mock.calls[0][0]?.code ?? 'ok';
}

describe('CSRF guard', () => {
  it.each([
    ['same origin', 'POST', { origin: 'https://tickets.test' }, 'ok'],
    ['no Origin header (not a browser)', 'POST', {}, 'ok'],
    ['reads from anywhere', 'GET', { origin: 'https://evil.test' }, 'ok'],
    ['another site', 'POST', { origin: 'https://evil.test' }, 'FORBIDDEN'],
    ['another port', 'PATCH', { origin: 'https://tickets.test:8443' }, 'FORBIDDEN'],
    ['a look-alike host', 'DELETE', { origin: 'https://tickets.test.evil.test' }, 'FORBIDDEN'],
    ['an opaque origin', 'POST', { origin: 'null' }, 'FORBIDDEN'],
  ])('%s: %s', (_name, method, headers, expected) => {
    expect(check(method, headers)).toBe(expected);
  });
});
