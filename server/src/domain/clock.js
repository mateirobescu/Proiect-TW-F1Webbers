/**
 * Time source for every guarded query (architecture.md §3.4).
 * Services receive a clock instead of calling `new Date()` so tests can inject
 * a fake one and never need to sleep.
 */
export class SystemClock {
  /** @returns {Date} The current time. */
  now() {
    return new Date();
  }
}
