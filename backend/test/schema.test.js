import assert from 'node:assert/strict';
import test from 'node:test';
import mongoose from 'mongoose';
import User from '../src/models/User.js';
import Turf from '../src/models/Turf.js';
import Tournament from '../src/models/Tournament.js';
import Registration from '../src/models/Registration.js';
import Booking from '../src/models/Booking.js';
import Team from '../src/models/Team.js';
import TeamMembership from '../src/models/TeamMembership.js';
import TournamentInterest from '../src/models/TournamentInterest.js';
import StaffApplication from '../src/models/StaffApplication.js';
import Payment from '../src/models/Payment.js';
import PaymentEvent from '../src/models/PaymentEvent.js';
import Notification from '../src/models/Notification.js';
import AuditLog from '../src/models/AuditLog.js';
import Match from '../src/models/Match.js';

const id = () => new mongoose.Types.ObjectId();

test('account roles and turf owner reference use stable IDs', async () => {
  const user = new User({ fullName: 'Player One', email: 'player@example.test', password: 'hash', role: 'player' });
  await user.validate();
  assert.ok(user._id);
  assert.equal(user.role, 'player');

  const turf = new Turf({ name: 'Central Turf', city: 'Vadodara', sport: 'Football', owner: id() });
  await turf.validate();
  assert.ok(turf.owner instanceof mongoose.Types.ObjectId);
});

test('turf availability rejects invalid day and non-positive opening hours', async () => {
  const turf = new Turf({
    name: 'Central Turf',
    city: 'Vadodara',
    sport: 'Football',
    owner: id(),
    availability: [{ dayOfWeek: 8, openingTime: '18:00', closingTime: '09:00' }],
  });

  test('turfs persist hourly pricing and owner payment/contact QR details', async () => {
    const turf = new Turf({
      name: 'QR Turf',
      city: 'Vadodara',
      sport: 'Cricket',
      owner: id(),
      pricePerHour: 1200,
      paymentQrCode: 'data:image/png;base64,AA==',
      whatsappQrCode: 'data:image/png;base64,AA==',
      whatsappNumber: '9876543210',
    });
    await turf.validate();
    assert.equal(turf.pricePerHour, 1200);
    assert.equal(turf.paymentQrCode.startsWith('data:image/'), true);
    assert.equal(turf.whatsappNumber, '9876543210');
  });

  await assert.rejects(turf.validate(), (error) => (
    Boolean(error.errors['availability.0.dayOfWeek'])
    && Boolean(error.errors['availability.0.closingTime'])
  ));
});

test('tournament requires an organizer and accepts only defined lifecycle states', async () => {
  const tournament = new Tournament({
    name: 'Summer Cup',
    sport: 'Football',
    city: 'Vadodara',
    turf: id(),
    organizer: id(),
    status: 'open',
  });
  await tournament.validate();

  tournament.status = 'unverified-state';
  await assert.rejects(tournament.validate(), (error) => Boolean(error.errors.status));
});

test('registration, booking, application, and payment lifecycle fields reject unknown states', async () => {
  const registration = new Registration({
    user: id(),
    tournament: id(),
    team: id(),
    registrationType: 'Team',
    status: 'awaiting',
  });
  await assert.rejects(registration.validate(), (error) => Boolean(error.errors.status));

  const booking = new Booking({
    user: id(),
    turf: id(),
    date: new Date(),
    sport: 'Football',
    fromTime: '18:00',
    toTime: '19:00',
    customerName: 'Player One',
    phone: '9876543210',
    email: 'player@example.test',
    paymentMethod: 'cash',
    status: 'awaiting',
  });
  await assert.rejects(booking.validate(), (error) => Boolean(error.errors.status));

  const application = new StaffApplication({ applicant: id(), role: 'coach', status: 'awaiting' });
  await assert.rejects(application.validate(), (error) => Boolean(error.errors.status));

  const payment = new Payment({ payer: id(), booking: id(), amountMinor: 1200, status: 'awaiting' });
  await assert.rejects(payment.validate(), (error) => Boolean(error.errors.status));
});

test('registration requires a database team or player reference matching its type', async () => {
  const teamRegistration = new Registration({
    user: id(),
    tournament: id(),
    team: id(),
    registrationType: 'Team',
    slotNumber: 1,
  });
  await teamRegistration.validate();
  assert.ok(teamRegistration.team instanceof mongoose.Types.ObjectId);

  const invalidRegistration = new Registration({
    user: id(),
    tournament: id(),
    teamName: 'Not a relationship',
    teamId: 'display-name-id',
    registrationType: 'Team',
  });
  await assert.rejects(invalidRegistration.validate(), (error) => Boolean(error.errors.team));

  const individual = new Registration({
    user: id(),
    tournament: id(),
    player: id(),
    registrationType: 'Individual',
    slotNumber: 1,
  });
  await individual.validate();

  individual.team = id();
  await assert.rejects(individual.validate(), (error) => Boolean(error.errors.team));
});

test('team membership requires stable user/team references and defined roles', async () => {
  const membership = new TeamMembership({ team: id(), user: id(), role: 'captain' });
  await membership.validate();
  assert.ok(membership.team instanceof mongoose.Types.ObjectId);
  assert.ok(membership.user instanceof mongoose.Types.ObjectId);

  membership.role = 'owner';
  await assert.rejects(membership.validate(), (error) => Boolean(error.errors.role));
});

test('team normalized name is derived from the display name', async () => {
  const team = new Team({
    name: '  Baroda   Strikers ',
    normalizedName: 'attacker-controlled-value',
    sport: 'Cricket',
    creator: id(),
  });
  await team.validate();
  assert.equal(team.normalizedName, 'baroda strikers');
});

test('payment requires one payable target and integer minor-unit amount', async () => {
  const payment = new Payment({ payer: id(), booking: id(), amountMinor: 1200 });
  await payment.validate();

  payment.registration = id();
  await assert.rejects(payment.validate(), (error) => Boolean(error.errors.booking));

  payment.registration = undefined;
  payment.amountMinor = 12.5;
  await assert.rejects(payment.validate(), (error) => Boolean(error.errors.amountMinor));

  payment.amountMinor = 1200;
  payment.providerOrderId = 'order-123';
  await assert.rejects(payment.validate(), (error) => Boolean(error.errors.provider));
});

test('booking enforces valid time intervals', async () => {
  const booking = new Booking({
    user: id(),
    turf: id(),
    date: new Date(),
    sport: 'Football',
    fromTime: '18:00',
    toTime: '17:00',
    customerName: 'Player One',
    phone: '9876543210',
    email: 'player@example.test',
    paymentMethod: 'cash',
  });

  test('guest bookings can be persisted without an account reference', async () => {
    const booking = new Booking({
      turf: id(),
      date: new Date(),
      sport: 'Cricket',
      fromTime: '18:00',
      toTime: '19:00',
      customerName: 'Guest Player',
      phone: '9876543210',
      email: 'guest@example.test',
      paymentMethod: 'online',
      paymentStatus: 'pending',
    });
    await booking.validate();
    assert.equal(booking.user, null);
    assert.equal(booking.paymentStatus, 'pending');
  });

  await assert.rejects(booking.validate(), (error) => Boolean(error.errors.toTime));
});

test('notifications require a matched resource ID and model', async () => {
  const notification = new Notification({ recipient: id(), type: 'booking', message: 'Updated' });
  await notification.validate();

  notification.resource = id();
  await assert.rejects(notification.validate(), (error) => Boolean(error.errors.resource));
});

test('audit entries enforce user/system actor relationship', async () => {
  const entry = new AuditLog({ actor: id(), action: 'turf.updated', resourceType: 'Turf', resource: id() });
  await entry.validate();

  entry.actorType = 'system';
  await assert.rejects(entry.validate(), (error) => Boolean(error.errors.actor));
});

test('matches require different teams and a participating winner', async () => {
  const teamA = id();
  const teamB = id();
  const match = new Match({
    tournament: id(),
    teamA,
    teamB,
    round: 'Final',
    scheduledAt: new Date(),
    winner: teamA,
  });
  await match.validate();

  match.teamB = teamA;
  await assert.rejects(match.validate(), (error) => Boolean(error.errors.teamB));

  match.teamB = teamB;
  match.winner = id();
  await assert.rejects(match.validate(), (error) => Boolean(error.errors.winner));
});

test('captain index declaration matches the production verification definition', () => {
  const captainIndex = TeamMembership.schema.indexes().find(([keys, options]) => (
    JSON.stringify(keys) === JSON.stringify({ team: 1 })
    && options.unique
    && options.partialFilterExpression?.role === 'captain'
    && options.partialFilterExpression?.status === 'active'
  ));
  assert.ok(captainIndex);
  assert.equal(captainIndex[1].name, undefined);
});

test('uniqueness indexes are declared for accounts, memberships, registrations, and payments', () => {
  const hasUniqueIndex = (schema, keys) => schema.indexes().some(([indexKeys, options]) => (
    options.unique && JSON.stringify(indexKeys) === JSON.stringify(keys)
  ));

  assert.ok(hasUniqueIndex(User.schema, { email: 1 }));
  assert.ok(TeamMembership.schema.indexes().some(([, options]) => options.unique && options.partialFilterExpression?.status === 'active'));
  assert.ok(Registration.schema.indexes().some(([, options]) => options.unique && options.partialFilterExpression?.status?.$in?.includes('approved')));
  assert.ok(hasUniqueIndex(PaymentEvent.schema, { provider: 1, providerEventId: 1 }));
  assert.ok(Payment.schema.indexes().some(([, options]) => options.unique && options.partialFilterExpression?.providerOrderId?.$exists === true));
  assert.ok(TournamentInterest.schema.indexes().some(([, options]) => options.unique));
  assert.ok(StaffApplication.schema.indexes().some(([, options]) => options.unique));
  assert.ok(Booking.schema.indexes().some(([keys]) => keys.turf === 1 && keys.date === 1));
});
