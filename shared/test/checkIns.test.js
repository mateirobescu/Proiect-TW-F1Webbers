import { expect, it } from 'vitest';
import { checkInSchema } from '../src/index.js';

const read = (code) => checkInSchema.safeParse({ code });

it('reads a ticket code the way people type it', () => {
  expect(read(' 3898 C507\n76DE ').data).toEqual({ code: '3898c50776de' });
});

it('takes any text a QR code can hold, but not an empty one', () => {
  expect(read('https://example.com/?q=1').success).toBe(true);
  expect(read('x'.repeat(4296)).success).toBe(true);
  for (const code of ['', ' \n', 'x'.repeat(4297), 5, undefined]) expect(read(code).success).toBe(false);
});
