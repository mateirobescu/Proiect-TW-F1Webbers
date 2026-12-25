import { inflateSync } from 'node:zlib';

/**
 * The texts of one of our PDFs, page by page: enough of the format for what
 * PDFKit writes. Glyph ids are translated with the ToUnicode table of each font.
 *
 * @param {Buffer} pdf
 * @returns {string[]} One string per page.
 */
export function pdfPages(pdf) {
  const objects = new Map();
  for (const [, id, body] of pdf.toString('latin1').matchAll(/(\d+) 0 obj\n([\s\S]*?)\nendobj/g)) objects.set(id, body);
  const stream = (id) => {
    const [, data] = /stream\n([\s\S]*)\nendstream/.exec(objects.get(id));
    return inflateSync(Buffer.from(data, 'latin1')).toString('latin1');
  };
  const ref = (body, key) => new RegExp(`/${key} (\\d+) 0 R`).exec(body)?.[1];
  const hexText = (hex) => Buffer.from(hex, 'hex').swap16().toString('utf16le');

  const glyphs = (fontId) => {
    const table = stream(ref(objects.get(fontId), 'ToUnicode'));
    const [, list] = /beginbfrange\s*<0000> <[0-9a-f]+> \[([^\]]*)\]/i.exec(table);
    return [...list.matchAll(/<([0-9a-f ]*)>/gi)].map(([, hex]) => hexText(hex.replaceAll(' ', '')));
  };

  return [...objects.values()]
    .filter((body) => /\/Type \/Page\n/.test(body))
    .map((page) => {
      const fonts = {};
      const resources = objects.get(ref(page, 'Resources'));
      for (const [, name, id] of resources.matchAll(/\/(F\d+) (\d+) 0 R/g)) fonts[name] = glyphs(id);
      let current;
      const lines = [];
      for (const [, name, shown] of stream(ref(page, 'Contents')).matchAll(/\/(F\d+) [\d.]+ Tf|\[(.*?)\] TJ/g)) {
        if (name) current = fonts[name];
        else {
          const hex = [...shown.matchAll(/<([0-9a-f]*)>/gi)].map(([, part]) => part).join('');
          lines.push(hex.match(/.{4}/g).map((id) => current[parseInt(id, 16)]).join(''));
        }
      }
      return lines.map((line) => line.trim()).join('\n');
    });
}
