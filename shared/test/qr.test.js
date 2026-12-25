import jsQR from 'jsqr';
import { describe, expect, it } from 'vitest';
import { qrCode } from '../src/index.js';

/** Paints the path, 4 pixels to a unit with a margin, and reads it like a camera would. */
function scan({ size, path }) {
  const [scale, margin] = [4, 4];
  const side = (size + 2 * margin) * scale;
  const pixels = new Uint8ClampedArray(side * side * 4).fill(255);
  for (const [, x, y, width] of path.matchAll(/M(\d+) (\d+)h(\d+)v1h-\3z/g)) {
    for (let row = 0; row < scale; row += 1) {
      const from = ((Number(y) + margin) * scale + row) * side + (Number(x) + margin) * scale;
      for (let i = from; i < from + width * scale; i += 1) pixels.fill(0, i * 4, i * 4 + 3);
    }
  }
  return jsQR(pixels, side, side)?.data;
}

describe('qrCode', () => {
  it.each(['0123456789abcdef0123456789abcdef', 'ffffffffffffffffffffffffffffffff', '31506d0197ec42a0a5a05ed1aa388bf6'])(
    'a scanner reads exactly the ticket code %s',
    (code) => expect(scan(qrCode(code))).toBe(code),
  );
});
