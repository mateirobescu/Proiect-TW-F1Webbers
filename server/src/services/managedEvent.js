import { AppError } from '../domain/errors.js';
import { canManageEvent } from '../domain/events.js';

/**
 * An event, if the actor manages it. Other people's drafts do not exist for
 * them; their published events do, but not what happens behind the counter.
 *
 * @param {ReturnType<import('../db/models/index.js').initModels>} models
 * @param {{ id: string, role: string }} actor
 * @param {string} eventId
 * @param {{ refusal: string, transaction?: import('sequelize').Transaction }} options
 * @throws {AppError} `NOT_FOUND`, `FORBIDDEN`
 */
export async function findManagedEvent(models, actor, eventId, { refusal, transaction }) {
  const event = await models.Event.findByPk(eventId, { transaction });
  const allowed = event && canManageEvent(actor, event);
  if (!event || (!allowed && event.status === 'DRAFT')) throw new AppError('NOT_FOUND', 'Event not found');
  if (!allowed) throw new AppError('FORBIDDEN', refusal);
  return event;
}
