/**
 * Controllable clock for tests (docs/testing.md section 2.2).
 * Starts at a fixed instant and only moves when told to.
 */
export class FakeClock {
  /** @param {string | Date} [start] Initial time. */
  constructor(start = '2027-01-15T12:00:00.000Z') {
    this.current = new Date(start);
  }

  /** @returns {Date} A copy of the current fake time. */
  now() {
    return new Date(this.current);
  }

  /** @param {number} seconds Moves time forward. */
  advance(seconds) {
    this.current = new Date(this.current.getTime() + seconds * 1000);
  }

  /** @param {string | Date} time Jumps to an absolute time. */
  set(time) {
    this.current = new Date(time);
  }
}
