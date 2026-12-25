import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { qrCode } from '@f1/shared';
import * as fontkit from 'fontkit';
import PDFDocument from 'pdfkit';

const { resolve } = createRequire(import.meta.url);
const font = (path) => readFileSync(resolve(path));
const FONTS = {
  regular: font('@expo-google-fonts/archivo/400Regular/Archivo_400Regular.ttf'),
  bold: font('@expo-google-fonts/archivo/800ExtraBold/Archivo_800ExtraBold.ttf'),
  // For text in scripts that Archivo does not have, such as Greek and Cyrillic.
  regularFallback: font('dejavu-fonts-ttf/ttf/DejaVuSansCondensed.ttf'),
  boldFallback: font('dejavu-fonts-ttf/ttf/DejaVuSansCondensed-Bold.ttf'),
};
const archivo = new Set(fontkit.create(FONTS.regular).characterSet);

// The light theme of client/src/index.css.
const COLOR = { ink: '#141c23', muted: '#525c64', paper: '#fafaf6', edge: '#c3c9ce', green: '#03663b' };

// A4 in points, three tickets on a page.
const PAGE = { width: 595.28, height: 841.89, margin: 40, tickets: 3 };
const TICKET = { width: PAGE.width - 2 * PAGE.margin, height: 240, gap: 20, stub: 150, notch: 9, radius: 10, padding: 24 };

/** The ticket shape of DESIGN.md: two notches where the stub tears off. */
function drawPaper(doc, x, y) {
  const { width, height, radius: r, notch: n } = TICKET;
  const tear = x + width - TICKET.stub;
  const [right, bottom] = [x + width, y + height];
  doc
    .path(
      `M${x + r} ${y} H${tear - n} A${n} ${n} 0 0 0 ${tear + n} ${y} H${right - r} A${r} ${r} 0 0 1 ${right} ${y + r}
       V${bottom - r} A${r} ${r} 0 0 1 ${right - r} ${bottom} H${tear + n} A${n} ${n} 0 0 0 ${tear - n} ${bottom}
       H${x + r} A${r} ${r} 0 0 1 ${x} ${bottom - r} V${y + r} A${r} ${r} 0 0 1 ${x + r} ${y} Z`,
    )
    .lineWidth(0.75)
    .fillAndStroke(COLOR.paper, COLOR.edge);
  doc
    .moveTo(tear, y + n + 5)
    .lineTo(tear, bottom - n - 5)
    .lineWidth(1)
    .dash(4, { space: 4 })
    .stroke(COLOR.edge)
    .undash();
}

function drawLogo(doc, x, y) {
  doc.save().translate(x, y).scale(0.62);
  // Same paths as client/src/components/Logo.jsx.
  doc
    .path(
      'M3 8a2 2 0 0 1 2-2h22a2 2 0 0 1 2 2v4.5a3.5 3.5 0 0 0 0 7V24a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4.5a3.5 3.5 0 0 0 0-7z',
    )
    .fill(COLOR.green);
  doc.path('M20 8v17').lineWidth(2).dash(2.5, { space: 2.5 }).stroke(COLOR.paper);
  doc.restore();
  write(doc, 'F1Webbers Tickets', { x: x + 25, y: y + 3.5, width: 200, height: 14, size: 11, bold: true });
}

/**
 * Writes text into a box: smaller if it does not fit, and cut with "…" if it
 * still does not at `minSize`. Leaves `doc.y` below the text.
 */
function write(doc, text, { x, y, width, height, size, minSize = size, bold = false, color = COLOR.ink }) {
  const known = [...text].every((char) => archivo.has(char.codePointAt(0)));
  doc.font(`${bold ? 'bold' : 'regular'}${known ? '' : 'Fallback'}`).fillColor(color);
  let fitting = size;
  while (fitting > minSize && doc.fontSize(fitting).heightOfString(text, { width }) > height) fitting -= 1;
  doc.fontSize(fitting).text(text, x, y, { width, height, ellipsis: true });
}

/** A small label with its value below. */
function writeField(doc, label, value, { x, y, width, height = 20, size = 13, minSize = 9 }) {
  write(doc, label, { x, y, width, height: 12, size: 9, color: COLOR.muted });
  write(doc, value, { x, y: y + 13, width, height, size, minSize, bold: true });
}

function drawTicket(doc, y, { event, startsAt, holder, seat }) {
  const x = PAGE.margin;
  const left = x + TICKET.padding;
  const width = TICKET.width - TICKET.stub - 2 * TICKET.padding;
  drawPaper(doc, x, y);
  drawLogo(doc, left - 2, y + 18);

  write(doc, event.title, { x: left, y: y + 52, width, height: 56, size: 23, minSize: 11, bold: true });
  write(doc, startsAt, { x: left, y: doc.y + 8, width, height: 14, size: 11, minSize: 9 });
  write(doc, event.venue, { x: left, y: doc.y + 2, width, height: 27, size: 11, minSize: 9, color: COLOR.muted });

  const bottom = y + TICKET.height - TICKET.padding;
  writeField(doc, 'Name', holder, { x: left, y: bottom - 66, width });
  writeField(doc, 'Ticket code', seat.code.match(/.{1,4}/g).join(' '), { x: left, y: bottom - 30, width, size: 11 });

  const stub = { x: x + TICKET.width - TICKET.stub + 20, width: TICKET.stub - 40 };
  writeField(doc, 'Section', seat.sectionName, { ...stub, y: y + 18, height: 30, size: 15, minSize: 7 });
  const parts = seat.rowLabel ? [['Row', seat.rowLabel], ['Seat', `${seat.seatNumber}`]] : [['Place', `${seat.seatNumber}`]];
  parts.forEach(([name, value], index) => {
    const half = { x: stub.x + (index * stub.width) / 2, y: y + 66, width: stub.width / 2 - 4, height: 24 };
    // Long labels start smaller, or they would be broken over two lines.
    writeField(doc, name, value, { ...half, size: Math.min(19, Math.floor(68 / value.length)), minSize: 7 });
  });
  drawQr(doc, seat.code, { x: stub.x, y: y + TICKET.height - 20 - 100, side: 100 });
}

/** Black, although the text is not: scanners like contrast. */
function drawQr(doc, text, { x, y, side }) {
  const { size, path } = qrCode(text);
  doc.save().translate(x, y).scale(side / size).path(path).fill('#000000').restore();
}

/** `Rock night` → `tickets-rock-night.pdf`; ASCII only, so it is safe in a header and on any disk. */
export function ticketsFileName(title) {
  const words = title.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().match(/[a-z0-9]+/g) ?? [];
  return `${['tickets', ...words].join('-').slice(0, 60).replace(/-$/, '')}.pdf`;
}

/**
 * The tickets of a confirmed reservation as a printable A4 document. The same
 * reservation always gives the same file.
 *
 * @param {object} input
 * @param {object} input.reservation As the owner sees it, with ticket codes.
 * @param {string} input.holder Name to print on the tickets.
 * @param {string} input.timeZone IANA name of the time zone to show the start in.
 * @returns {Promise<Buffer>}
 */
export async function ticketsPdf({ reservation: { event, seats, confirmedAt }, holder, timeZone }) {
  const doc = new PDFDocument({
    size: [PAGE.width, PAGE.height],
    margin: 0,
    autoFirstPage: false,
    lang: 'en',
    displayTitle: true,
    info: { Title: `Tickets: ${event.title}`, Author: 'F1Webbers Tickets', CreationDate: new Date(confirmedAt) },
  });
  for (const [name, data] of Object.entries(FONTS)) doc.registerFont(name, data);

  // With the time zone: a printed page cannot follow the reader's device.
  const startsAt = new Intl.DateTimeFormat('en-GB', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    timeZoneName: 'short',
    timeZone,
  }).format(new Date(event.startsAt));

  seats.forEach((seat, index) => {
    const place = index % PAGE.tickets;
    if (place === 0) doc.addPage();
    drawTicket(doc, PAGE.margin + place * (TICKET.height + TICKET.gap), { event, startsAt, holder, seat });
  });
  doc.end();
  return Buffer.concat(await doc.toArray());
}
