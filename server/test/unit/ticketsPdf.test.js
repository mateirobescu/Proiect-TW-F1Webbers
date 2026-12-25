import * as shared from '@f1/shared';
import { describe, expect, it, vi } from 'vitest';
import { ticketsFileName, ticketsPdf } from '../../src/tickets/pdf.js';
import { pdfPages } from '../helpers/pdf.js';

vi.mock('@f1/shared', async (original) => {
  const module = await original();
  return { ...module, qrCode: vi.fn(module.qrCode) };
});

const seat = (overrides = {}) => ({
  sectionName: 'Stalls',
  rowLabel: 'A',
  seatNumber: 1,
  code: '0123456789abcdef0123456789abcdef',
  ...overrides,
});
const make = ({ seats = [seat()], holder = 'Ana Pop', timeZone = 'Europe/Bucharest', ...event } = {}) =>
  ticketsPdf({
    reservation: {
      event: { title: 'Rock night', venue: 'Sala Palatului', startsAt: '2027-03-01T17:00:00.000Z', ...event },
      seats,
      confirmedAt: '2027-01-15T10:00:00.000Z',
    },
    holder,
    timeZone,
  });

describe('FR-T3: the ticket file', () => {
  it('has everything that is on a ticket, with Romanian letters', async () => {
    const pdf = await make({ title: 'Noaptea țambalului', venue: 'București', holder: 'Ștefan Țuțu' });
    expect(pdf.subarray(0, 5).toString()).toBe('%PDF-');
    expect(pdfPages(pdf)).toEqual([
      [
        'F1Webbers Tickets',
        'Noaptea țambalului',
        'Monday, 1 March 2027 at 19:00 EET',
        'București',
        ...['Name', 'Ștefan Țuțu'],
        ...['Ticket code', '0123 4567 89ab cdef 0123 4567 89ab cdef'],
        ...['Section', 'Stalls', 'Row', 'A', 'Seat', '1'],
      ].join('\n'),
    ]);
  });

  it('puts three tickets on a page and names a standing place "Place"', async () => {
    const seats = Array.from({ length: 20 }, (_, i) => seat({ sectionName: 'Pit', rowLabel: '', seatNumber: i + 1 }));
    const pages = pdfPages(await make({ seats }));
    const places = pages.map((page) => [...page.matchAll(/Place\n(\d+)/g)].map(([, number]) => Number(number)));
    expect(places).toEqual([[1, 2, 3], [4, 5, 6], [7, 8, 9], [10, 11, 12], [13, 14, 15], [16, 17, 18], [19, 20]]);
    expect(pages.join()).not.toMatch(/Row|Seat/);
  });

  it('shows the start in the given time zone', async () => {
    const [page] = pdfPages(await make({ timeZone: 'Asia/Tokyo' }));
    expect(page).toContain('Tuesday, 2 March 2027 at 02:00 GMT+9');
  });

  it('can write other scripts, and shortens what does not fit', async () => {
    const [page] = pdfPages(await make({ title: 'Ночь музыки', venue: 'Hall '.repeat(40).trim() }));
    expect(page).toContain('Ночь музыки');
    expect(page).toContain('…');
    expect(page).toContain('Ticket code\n0123');
  });

  it('draws the code of each ticket as a QR code', async () => {
    const codes = ['a', 'b', 'c', 'd'].map((letter) => letter.repeat(32));
    shared.qrCode.mockClear();
    await make({ seats: codes.map((code) => seat({ code })) });
    // That a scanner can read them is tested in shared/test/qr.test.js.
    expect(shared.qrCode.mock.calls).toEqual(codes.map((code) => [code]));
  });

  it('is the same file every time', async () => {
    expect((await make()).equals(await make())).toBe(true);
  });
});

it.each([
  ['Rock night', 'tickets-rock-night.pdf'],
  ['Noaptea "AC/DC" și ..\\țambal\r\n', 'tickets-noaptea-ac-dc-si-tambal.pdf'],
  ['Ночь', 'tickets.pdf'],
  ['a'.repeat(200), `tickets-${'a'.repeat(52)}.pdf`],
])('names the file of %j %s', (title, name) => expect(ticketsFileName(title)).toBe(name));
