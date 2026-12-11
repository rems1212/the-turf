import test from 'node:test';
import assert from 'node:assert/strict';
import { adaptMatch, adaptTournament, adaptTurf } from '../src/config/resourceAdapters.js';

test('adapts Mongo turf documents to the public turf view model', () => {
  const turf = adaptTurf({
    _id: 'turf-1',
    name: 'Central Arena',
    city: 'Vadodara',
    area: 'Alkapuri',
    sport: 'Cricket',
    sports: ['Cricket', 'Football'],
    pricePerHour: 800,
    paymentQrCode: 'data:image/png;base64,cGF5bWVudA==',
    whatsappNumber: '919876543210',
    openingHours: { Monday: { open: true, from: '06:00', to: '22:00' } },
    owner: { _id: 'owner-1', fullName: 'Venue Owner' },
  });

  assert.equal(turf.id, 'turf-1');
  assert.equal(turf.ownerId, 'owner-1');
  assert.equal(turf.area, 'Alkapuri');
  assert.deepEqual(turf.sports, ['Cricket', 'Football']);
  assert.equal(turf.price, '₹800 / hour');
  assert.equal(turf.paymentQrCode, 'data:image/png;base64,cGF5bWVudA==');
  assert.equal(turf.whatsappNumber, '919876543210');
  assert.equal(turf.openingHours, 'Monday 06:00–22:00');
  assert.deepEqual(turf.openingSchedule, { Monday: { open: true, from: '06:00', to: '22:00' } });
});

test('normalizes area spelling and address capitalization for turf discovery', () => {
  const variants = ['Alkapuri', 'alkapuri', 'alkpuri'].map((area) => adaptTurf({
    area,
    city: 'vadodara',
    address: `12, near ring road, ${area}, vadodara, gujarat, 390021`,
  }));

  assert.deepEqual(variants.map((turf) => turf.area), ['Alkapuri', 'Alkapuri', 'Alkapuri']);
  assert.deepEqual(variants.map((turf) => turf.address), [
    '12, Near Ring Road, Alkapuri, Vadodara, Gujarat, 390021',
    '12, Near Ring Road, Alkapuri, Vadodara, Gujarat, 390021',
    '12, Near Ring Road, Alkapuri, Vadodara, Gujarat, 390021',
  ]);
});

test('adapts Mongo tournaments and populated venues to the discovery shape', () => {
  const tournament = adaptTournament({
    _id: 'tournament-1',
    name: 'Premier Cup',
    sport: 'Cricket',
    status: 'open',
    startDate: '2032-04-15T00:00:00.000Z',
    registrationType: 'Team',
    teamCapacity: 12,
    entryFee: 2500,
    turf: { _id: 'turf-1', name: 'Central Arena', city: 'Vadodara', sport: 'Cricket', area: 'Alkapuri' },
  });

  assert.equal(tournament.id, 'tournament-1');
  assert.equal(tournament.status, 'Registration Open');
  assert.equal(tournament.date, '2032-04-15');
  assert.equal(tournament.venueId, 'turf-1');
  assert.equal(tournament.venueName, 'Central Arena');
  assert.equal(tournament.teamCapacity, 12);
});

test('adapts populated Mongo match records for dashboards and brackets', () => {
  const match = adaptMatch({
    _id: 'match-1',
    tournament: { _id: 'tournament-1', name: 'Premier Cup', sport: 'Cricket' },
    teamA: { _id: 'team-a', name: 'North XI' },
    teamB: { _id: 'team-b', name: 'South XI' },
    turf: { _id: 'turf-1', name: 'Central Arena' },
    round: 'Final',
    scheduledAt: '2032-04-15T13:30:00.000Z',
    status: 'completed',
    scoreA: 42,
    scoreB: 39,
    winner: 'team-a',
  });

  assert.equal(match.id, 'match-1');
  assert.equal(match.tournamentId, 'tournament-1');
  assert.equal(match.tournamentName, 'Premier Cup');
  assert.equal(match.sportId, 'Cricket');
  assert.deepEqual(match.teams, ['North XI', 'South XI']);
  assert.equal(match.teamAId, 'team-a');
  assert.equal(match.teamBId, 'team-b');
  assert.equal(match.venue, 'Central Arena');
  assert.equal(match.phase, 'Final');
  assert.equal(match.winnerId, 'team-a');
  assert.equal(match.scoreA, 42);
  assert.equal(match.scoreB, 39);
  assert.ok(match.date);
  assert.match(match.time, /^\d{2}:\d{2}$/);
});
