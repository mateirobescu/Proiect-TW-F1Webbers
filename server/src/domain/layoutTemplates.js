/** Centres rows of different lengths on the longest one. */
function centred(rows) {
  const widest = Math.max(...rows.map(([, seats]) => seats));
  return rows.map(([label, seats]) => ({ label, seats, offset: (widest - seats) / 2 }));
}

/**
 * Predefined layouts an organizer can start from (FR-L3). Prices are examples
 * in minor currency units; the organizer changes them.
 */
export const LAYOUT_TEMPLATES = Object.freeze([
  {
    id: 'small-theatre',
    name: 'Small theatre',
    layout: {
      version: 1,
      sections: [
        {
          id: 'A',
          name: 'Stalls',
          type: 'SEATED',
          price: 9000,
          rows: centred([['A', 12], ['B', 14], ['C', 16], ['D', 16], ['E', 18], ['F', 18]]),
        },
        {
          id: 'B',
          name: 'Balcony',
          type: 'SEATED',
          price: 5500,
          rows: centred([['A', 18], ['B', 18], ['C', 20]]),
        },
      ],
    },
  },
  {
    id: 'arena-pit',
    name: 'Arena with standing pit',
    layout: {
      version: 1,
      sections: [
        { id: 'P', name: 'Standing pit', type: 'STANDING', price: 12000, capacity: 200 },
        {
          id: 'L',
          name: 'Lower tier',
          type: 'SEATED',
          price: 15000,
          rows: centred([['A', 24], ['B', 26], ['C', 28], ['D', 28]]),
        },
        {
          id: 'U',
          name: 'Upper tier',
          type: 'SEATED',
          price: 8000,
          rows: centred([['A', 30], ['B', 30], ['C', 32], ['D', 32]]),
        },
      ],
    },
  },
  {
    id: 'lecture-hall',
    name: 'Lecture hall',
    layout: {
      version: 1,
      sections: [
        {
          id: 'A',
          name: 'Main hall',
          type: 'SEATED',
          price: 3000,
          rows: centred(['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H'].map((label) => [label, 14])),
        },
      ],
    },
  },
]);
