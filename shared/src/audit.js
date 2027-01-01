/** Every action the audit trail knows (requirements.md FR-U1), for filters and tests. */
export const AUDIT_ACTIONS = Object.freeze([
  'USER_REGISTERED',
  'USER_ROLE_CHANGED',
  'USER_DEACTIVATED',
  'USER_REACTIVATED',
  'REGISTRATION_CLOSED',
  'REGISTRATION_OPENED',
  'EVENT_CREATED',
  'EVENT_UPDATED',
  'EVENT_PUBLISHED',
  'EVENT_CANCELLED',
  'EVENT_DELETED',
  'HOLD_CREATED',
  'HOLD_EXPIRED',
  'PAYMENT_REQUESTED',
  'PAYMENT_SUCCEEDED',
  'PAYMENT_FAILED',
  'PAYMENT_REFUNDED',
  'RESERVATION_CONFIRMED',
  'RESERVATION_CANCELLED',
  'TICKET_ISSUED',
  'TICKET_CANCELLED',
  'TICKET_CHECKED_IN',
]);

/** `REJECTED`: a rule refused the attempt. `FAILED`: it was tried and did not work. */
export const AUDIT_OUTCOMES = Object.freeze(['SUCCESS', 'REJECTED', 'FAILED']);
