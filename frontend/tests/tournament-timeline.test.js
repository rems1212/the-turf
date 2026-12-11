import test from 'node:test';
import assert from 'node:assert/strict';
import {
  getTournamentDisplayStatus,
  getTournamentEventStatus,
  getTournamentRegistrationStatus,
  getTournamentTimeline,
  isTournamentCurrentlyVisible,
  matchesTournamentStatusFilter,
} from '../src/data/tournamentTimeline.js';

const now = new Date(2026, 9, 24, 12);

test('tournament timeline updates start, event, and registration countdowns', () => {
  const upcoming = getTournamentTimeline({
    status: 'open',
    startDate: '2026-10-30',
    endDate: '2026-11-01',
    registrationStart: '2026-10-25',
    registrationDeadline: '2026-10-30',
  }, now);

  assert.equal(upcoming.eventLabel, 'Starts in 6 days');
  assert.equal(upcoming.registrationLabel, 'Registration opens in 1 day');

  const started = getTournamentTimeline({
    status: 'open',
    startDate: '2026-10-23',
    endDate: '2026-10-26',
    registrationDeadline: '2026-10-22',
  }, now);
  assert.equal(started.eventLabel, 'In progress · ends in 2 days');
  assert.equal(started.registrationLabel, 'Registration closed');

  const timestampDate = getTournamentTimeline({
    status: 'open',
    startDate: '2026-10-25T00:00:00.000Z',
  }, now);
  assert.equal(timestampDate.eventLabel, 'Starts in 1 day');
});

test('registration status closes everywhere after its deadline and event start is highlighted', () => {
  const today = new Date('2026-10-31T12:00:00.000Z');
  const expiredRegistration = {
    id: 'expired-registration',
    status: 'open',
    registrationDeadline: '2026-10-30T00:00:00.000Z',
    startDate: '2026-11-02T00:00:00.000Z',
  };
  assert.equal(getTournamentDisplayStatus(expiredRegistration, today), 'Registration Closed');
  assert.equal(getTournamentEventStatus(expiredRegistration, today), 'Upcoming');
  assert.equal(getTournamentRegistrationStatus(expiredRegistration, today), 'Registration Closed');
  assert.equal(getTournamentTimeline(expiredRegistration, today).registrationLabel, 'Registration closed');
  assert.equal(matchesTournamentStatusFilter(expiredRegistration, 'Upcoming', today), true);
  assert.equal(matchesTournamentStatusFilter(expiredRegistration, 'Registration Closed', today), true);
  assert.equal(matchesTournamentStatusFilter(expiredRegistration, 'Registration Open', today), false);

  const startsToday = {
    id: 'starts-today',
    status: 'open',
    registrationDeadline: '2026-10-30T00:00:00.000Z',
    startDate: '2026-10-31T00:00:00.000Z',
    endDate: '2026-11-02T00:00:00.000Z',
  };
  const timeline = getTournamentTimeline(startsToday, today);
  assert.equal(getTournamentDisplayStatus(startsToday, today), 'Starts Today');
  assert.equal(getTournamentEventStatus(startsToday, today), 'Starts Today');
  assert.equal(getTournamentRegistrationStatus(startsToday, today), 'Registration Closed');
  assert.equal(timeline.startsToday, true);
  assert.equal(timeline.registrationOpen, false);
  assert.equal(timeline.eventLabel, 'Starts today · Live');
  assert.equal(timeline.registrationLabel, 'Registration closed');
});

test('status filter handles upcoming, starting soon, event day, live and closed registrations', () => {
  const tournament = {
    id: 'status-filter',
    status: 'open',
    startDate: '2026-10-30',
    endDate: '2026-11-01',
    registrationDeadline: '2026-10-23',
  };
  assert.equal(matchesTournamentStatusFilter(tournament, 'Starting Soon', now), true);
  assert.equal(matchesTournamentStatusFilter(tournament, 'Registration Closed', now), true);
  assert.equal(matchesTournamentStatusFilter(tournament, 'Registration Open', now), false);
  assert.equal(matchesTournamentStatusFilter(tournament, 'Upcoming', now), true);
  assert.equal(matchesTournamentStatusFilter({
    ...tournament,
    startDate: '2026-10-24',
    endDate: '2026-10-26',
  }, 'Starts Today', now), true);
});

test('upcoming event and its not-yet-open registration have distinct labels', () => {
  const tournament = {
    id: 'registration-opens-later',
    status: 'open',
    registrationStart: '2026-10-25',
    registrationDeadline: '2026-10-30',
    startDate: '2026-11-02',
  };
  assert.equal(getTournamentEventStatus(tournament, now), 'Upcoming');
  assert.equal(getTournamentRegistrationStatus(tournament, now), 'Registration Opens Soon');
  assert.equal(matchesTournamentStatusFilter(tournament, 'Registration Opens Soon', now), true);
});

test('finished tournaments disappear after their end date while completed records remain hidden', () => {
  assert.equal(isTournamentCurrentlyVisible({
    status: 'open',
    startDate: '2026-10-20',
    endDate: '2026-10-23',
  }, now), false);
  assert.equal(isTournamentCurrentlyVisible({
    status: 'open',
    startDate: '2026-10-24',
    endDate: '2026-10-25',
  }, now), true);
  assert.equal(isTournamentCurrentlyVisible({
    status: 'completed',
    startDate: '2026-10-30',
    endDate: '2026-11-01',
  }, now), false);
});
