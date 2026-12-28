/**
 * A camera sees the same ticket many times a second. This lets a code through
 * once, and again only after it was out of sight for `pause` milliseconds.
 *
 * @param {number} [pause]
 * @returns {(code: string, now: number) => boolean} Whether to check the code now.
 */
export function createNewCodeFilter(pause = 2000) {
  let last;
  let seenAt;
  return (code, now) => {
    const isNew = code !== last || now - seenAt > pause;
    last = code;
    seenAt = now;
    return isNew;
  };
}
