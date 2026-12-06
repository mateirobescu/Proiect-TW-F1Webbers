import { AppError } from '../domain/errors.js';
import { seatKey } from '../domain/layout.js';

/** Same condition as the unique index `tickets_one_live_per_seat` (INV-1). */
const IS_FREE = `NOT EXISTS (
  SELECT 1 FROM tickets t WHERE t.seat_id = s.id AND t.status IN ('HELD', 'VALID')
)`;
const COLUMNS = `s.id, s.section_id AS "sectionId", s.row_label AS "rowLabel",
                 s.seat_number AS "seatNumber", s.price_cents AS "priceCents"`;
/** Reading order: A…Z before AA, 9 before 10. */
const READING_ORDER = 'length(s.row_label), s.row_label, s.seat_number';

/** Thrown inside the savepoint of the quick attempt, never seen outside. */
class NotEnoughUnlocked extends Error {}

export const seatsUnavailable = (seats = []) =>
  new AppError(
    'SEAT_UNAVAILABLE',
    'Somebody else was faster. Please pick again.',
    seats.map((seat) => ({ field: 'body.seatIds', issue: `Seat ${seatKey(seat)} is no longer free` })),
  );

/**
 * Finds and locks the seats of a new hold (ADR 0001). The caller must have
 * expired the event's overdue holds in the same transaction.
 *
 * Whether a seat is free is always read *after* its row is locked, in a new
 * statement: under READ COMMITTED that statement sees every earlier winner.
 *
 * @param {{ sequelize: import('sequelize').Sequelize, select: Function }} deps
 */
export function createSeatAllocator({ sequelize, select }) {
  const freeAmong = (ids, transaction) =>
    select(
      `SELECT ${COLUMNS} FROM seats s WHERE s.id = ANY($ids::uuid[]) AND ${IS_FREE} ORDER BY ${READING_ORDER}`,
      { ids },
      transaction,
    );

  /** Locks exactly these seats, waiting for others in id order, so waits never form a circle. */
  async function lockChosen(event, seatIds, transaction) {
    if (seatIds.length === 0) return [];
    const locked = await select(
      `SELECT ${COLUMNS} FROM seats s
        WHERE s.event_id = $eventId AND s.id = ANY($ids::uuid[]) ORDER BY s.id FOR UPDATE`,
      { eventId: event.id, ids: seatIds },
      transaction,
    );
    return checkChosen(locked, await freeAmong(seatIds, transaction), seatIds);
  }

  function checkChosen(locked, free, seatIds) {
    const known = new Map(locked.map((seat) => [seat.id, seat]));
    if (seatIds.some((id) => !known.has(id))) {
      const issue = 'These seats do not belong to this event';
      throw new AppError('VALIDATION_ERROR', issue, [{ field: 'body.seatIds', issue }]);
    }
    const freeIds = new Set(free.map(({ id }) => id));
    const gone = seatIds.filter((id) => !freeIds.has(id)).map((id) => known.get(id));
    if (gone.length > 0) throw seatsUnavailable(gone);
    return seatIds.map((id) => known.get(id));
  }

  /** Takes the first places nobody else is looking at, without waiting for anyone. */
  async function quickly(event, { seatIds, places }, transaction) {
    const seats = await lockChosen(event, seatIds, transaction);
    for (const { sectionId, quantity } of places) {
      const locked = await select(
        `SELECT s.id FROM seats s
          WHERE s.event_id = $eventId AND s.section_id = $sectionId
            AND s.id <> ALL($chosen::uuid[]) AND ${IS_FREE}
          ORDER BY ${READING_ORDER} LIMIT $quantity FOR UPDATE OF s SKIP LOCKED`,
        { eventId: event.id, sectionId, chosen: seatIds, quantity },
        transaction,
      );
      const free = await freeAmong(locked.map(({ id }) => id), transaction);
      if (free.length < quantity) throw new NotEnoughUnlocked();
      seats.push(...free);
    }
    return seats;
  }

  /**
   * Waits for every hold in progress on these sections before it says that they
   * are full. Everything is locked in one pass by id.
   */
  async function patiently(event, { seatIds, places }, transaction) {
    const locked = await select(
      `SELECT ${COLUMNS} FROM seats s
        WHERE s.event_id = $eventId
          AND (s.id = ANY($ids::uuid[]) OR (s.section_id = ANY($sections::text[]) AND ${IS_FREE}))
        ORDER BY s.id FOR UPDATE OF s`,
      { eventId: event.id, ids: seatIds, sections: places.map(({ sectionId }) => sectionId) },
      transaction,
    );
    const free = await freeAmong(locked.map(({ id }) => id), transaction);
    const seats = checkChosen(locked, free, seatIds);
    for (const { sectionId, quantity } of places) {
      const candidates = free.filter((seat) => seat.sectionId === sectionId && !seatIds.includes(seat.id));
      if (candidates.length < quantity) {
        const { name } = event.layout.sections.find(({ id }) => id === sectionId);
        const left = candidates.length === 0 ? 'nothing left' : `only ${candidates.length} left`;
        throw new AppError('INSUFFICIENT_CAPACITY', `${name} has ${left}`, [
          { field: 'body.places', issue: `Section ${sectionId} has ${left}` },
        ]);
      }
      seats.push(...candidates.slice(0, quantity));
    }
    return seats;
  }

  /**
   * @param {{ id: string, layout: object }} event Locked `FOR SHARE` by the caller.
   * @param {{ seatIds: string[], places: Array<{ sectionId: string, quantity: number }> }} request
   * @param {import('sequelize').Transaction} transaction
   * @returns {Promise<Array<{ id: string, sectionId: string, rowLabel: string, seatNumber: number, priceCents: number }>>}
   * @throws {AppError} `SEAT_UNAVAILABLE`, `INSUFFICIENT_CAPACITY`, `VALIDATION_ERROR`
   */
  return async function allocateSeats(event, request, transaction) {
    if (request.places.length === 0) return lockChosen(event, request.seatIds, transaction);

    const sections = new Set(event.layout.sections.map(({ id }) => id));
    if (request.places.some(({ sectionId }) => !sections.has(sectionId))) {
      const issue = 'This event has no such section';
      throw new AppError('VALIDATION_ERROR', issue, [{ field: 'body.places', issue }]);
    }
    try {
      // A savepoint: undoing it also gives back the locks taken inside, so the
      // patient attempt starts with none and can keep to the id order.
      return await sequelize.transaction({ transaction }, (savepoint) => quickly(event, request, savepoint));
    } catch (error) {
      if (!(error instanceof NotEnoughUnlocked)) throw error;
      return patiently(event, request, transaction);
    }
  };
}
