import { initModels } from '../db/models/index.js';
import { createPaymentProvider, withRetries } from '../payments/index.js';
import { createAuditService } from './audit.js';
import { createAuditTrailService } from './auditTrail.js';
import { createAuthService } from './auth.js';
import { createCheckInService } from './checkIns.js';
import { createEventService } from './events.js';
import { createReservationService } from './reservations.js';
import { createSalesService } from './sales.js';
import { createSettingsService } from './settings.js';
import { createTicketService } from './tickets.js';
import { createUserService } from './users.js';

/**
 * Wires the use cases together. The API and the command-line tools share it.
 *
 * @param {{
 *   sequelize: import('sequelize').Sequelize, clock: { now(): Date }, config: object,
 *   payments?: import('../payments/index.js').PaymentProvider,
 * }} deps `payments` defaults to the configured provider, with a time limit and retries.
 */
export function createServices({ sequelize, clock, config, payments = withRetries(createPaymentProvider(config)) }) {
  const models = initModels(sequelize);
  const audit = createAuditService({ sequelize, models, clock });
  const settings = createSettingsService({ models, audit, clock });
  return {
    auditTrail: createAuditTrailService({ sequelize }),
    auth: createAuthService({ sequelize, models, audit, settings, clock, config }),
    checkIns: createCheckInService({ sequelize, models, audit, clock }),
    events: createEventService({ sequelize, models, audit, clock, config }),
    reservations: createReservationService({ sequelize, models, audit, clock, config, payments }),
    sales: createSalesService({ sequelize, models, clock }),
    settings,
    tickets: createTicketService({ sequelize, clock }),
    users: createUserService({ models, audit, clock }),
  };
}
