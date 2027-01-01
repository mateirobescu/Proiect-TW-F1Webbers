import { DataTypes } from 'sequelize';

/**
 * Registers the Sequelize models. The migrations own the schema (constraints,
 * indexes, privileges); models only map rows, so nothing here calls `sync`.
 *
 * Timestamps are set by the services from the injected clock, not by Sequelize.
 *
 * Calling it again for the same connection returns the same models.
 *
 * @param {import('sequelize').Sequelize} sequelize
 */
export function initModels(sequelize) {
  if (sequelize.isDefined('User')) return sequelize.models;

  const options = { underscored: true, timestamps: false };
  const uuidKey = { type: DataTypes.UUID, primaryKey: true, defaultValue: DataTypes.UUIDV4 };

  const User = sequelize.define(
    'User',
    {
      id: uuidKey,
      email: { type: DataTypes.CITEXT, allowNull: false },
      firstName: { type: DataTypes.TEXT, allowNull: false },
      lastName: { type: DataTypes.TEXT, allowNull: false },
      passwordHash: { type: DataTypes.TEXT, allowNull: false },
      role: { type: DataTypes.TEXT, allowNull: false, defaultValue: 'ATTENDEE' },
      isActive: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true },
      createdAt: { type: DataTypes.DATE, allowNull: false },
    },
    { ...options, tableName: 'users' },
  );

  const Session = sequelize.define(
    'Session',
    {
      id: uuidKey,
      userId: { type: DataTypes.UUID, allowNull: false },
      tokenHash: { type: DataTypes.TEXT, allowNull: false },
      createdAt: { type: DataTypes.DATE, allowNull: false },
      expiresAt: { type: DataTypes.DATE, allowNull: false },
      revokedAt: { type: DataTypes.DATE },
    },
    { ...options, tableName: 'sessions' },
  );
  Session.belongsTo(User, { as: 'user', foreignKey: 'userId' });

  const Event = sequelize.define(
    'Event',
    {
      id: uuidKey,
      organizerId: { type: DataTypes.UUID, allowNull: false },
      title: { type: DataTypes.TEXT, allowNull: false },
      description: { type: DataTypes.TEXT, allowNull: false, defaultValue: '' },
      venue: { type: DataTypes.TEXT, allowNull: false },
      startsAt: { type: DataTypes.DATE, allowNull: false },
      status: { type: DataTypes.TEXT, allowNull: false, defaultValue: 'DRAFT' },
      layout: { type: DataTypes.JSONB, allowNull: false },
      layoutVersion: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 1 },
      createdAt: { type: DataTypes.DATE, allowNull: false },
      updatedAt: { type: DataTypes.DATE, allowNull: false },
      publishedAt: { type: DataTypes.DATE },
    },
    { ...options, tableName: 'events' },
  );

  const Seat = sequelize.define(
    'Seat',
    {
      id: uuidKey,
      eventId: { type: DataTypes.UUID, allowNull: false },
      sectionId: { type: DataTypes.TEXT, allowNull: false },
      rowLabel: { type: DataTypes.TEXT, allowNull: false, defaultValue: '' },
      seatNumber: { type: DataTypes.INTEGER, allowNull: false },
      priceCents: { type: DataTypes.INTEGER, allowNull: false },
    },
    { ...options, tableName: 'seats' },
  );

  /** Append-only: the runtime role may only INSERT and SELECT (INV-5). */
  const AuditEntry = sequelize.define(
    'AuditEntry',
    {
      id: { type: DataTypes.BIGINT, primaryKey: true, autoIncrement: true },
      occurredAt: { type: DataTypes.DATE, allowNull: false },
      actorType: { type: DataTypes.TEXT, allowNull: false },
      actorId: { type: DataTypes.UUID },
      action: { type: DataTypes.TEXT, allowNull: false },
      targetType: { type: DataTypes.TEXT, allowNull: false },
      targetId: { type: DataTypes.UUID, allowNull: false },
      eventId: { type: DataTypes.UUID },
      reservationId: { type: DataTypes.UUID },
      outcome: { type: DataTypes.TEXT, allowNull: false },
      reason: { type: DataTypes.TEXT },
      requestId: { type: DataTypes.TEXT },
      details: { type: DataTypes.JSONB, allowNull: false, defaultValue: {} },
    },
    { ...options, tableName: 'audit_log' },
  );

  /** One row, made by its migration. */
  const Setting = sequelize.define(
    'Setting',
    {
      id: { type: DataTypes.UUID, primaryKey: true },
      registrationOpen: { type: DataTypes.BOOLEAN, allowNull: false },
      updatedAt: { type: DataTypes.DATE, allowNull: false },
    },
    { ...options, tableName: 'settings' },
  );

  return { User, Session, Event, Seat, AuditEntry, Setting };
}
