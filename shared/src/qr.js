import { encode } from 'uqr';

/**
 * A QR code as an SVG path, which both the page and the ticket PDF can draw, so
 * they always show the same code. The path covers `size` × `size` units and has
 * no margin: leave 4 units of plain light background around it.
 *
 * @param {string} text
 * @returns {{ size: number, path: string }}
 */
export function qrCode(text) {
  // Level M still reads with 15 % of the code dirty or folded away.
  const { size, data } = encode(text, { ecc: 'M', border: 0 });
  let path = '';
  data.forEach((row, y) => {
    for (let x = 0; x < size; x += 1) {
      if (!row[x]) continue;
      const start = x;
      while (row[x + 1]) x += 1;
      const width = x + 1 - start;
      path += `M${start} ${y}h${width}v1h-${width}z`;
    }
  });
  return { size, path };
}
