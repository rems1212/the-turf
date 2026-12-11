import assert from 'node:assert/strict';
import { once } from 'node:events';
import mongoose from 'mongoose';
import test from 'node:test';
import { createApp } from '../src/app.js';
import User from '../src/models/User.js';
import Turf from '../src/models/Turf.js';
import Tournament from '../src/models/Tournament.js';
import Team from '../src/models/Team.js';
import Registration from '../src/models/Registration.js';

const withServer = async (callback) => {
  const server = createApp({ connection: { readyState: 1 } }).listen(0);
  await once(server, 'listening');
  try {
    await callback(`http://127.0.0.1:${server.address().port}`);
  } finally {
    await new Promise((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });
  }
};

const query = (records, onSelect = () => {}) => ({
  select(projection) {
    onSelect(projection);
    return this;
  },
  sort() { return this; },
  skip() { return this; },
  limit() { return Promise.resolve(records); },
  populate() { return this; },
});

test('public directories apply bounded filters and do not serialize private account fields', async () => {
  const oldUserFind = User.find;
  const oldUserCount = User.countDocuments;
  const oldTurfFind = Turf.find;
  const oldTurfCount = Turf.countDocuments;
  const oldTournamentFind = Tournament.find;
  const oldTournamentCount = Tournament.countDocuments;
  let playerFilter;
  let turfProjection;
  let tournamentProjection;
  const playerId = new mongoose.Types.ObjectId();

  User.find = (filters) => {
    playerFilter = filters;
    return query([{
      _id: playerId,
      fullName: 'Public Player',
      role: 'player',
      email: 'private@example.test',
      phone: '9999999999',
      profile: {
        firstName: 'Public',
        surname: 'Player',
        sportId: 'Cricket',
        city: 'Vadodara',
        address: 'Private street',
        bankDetails: { accountNumber: 'secret' },
      },
    }]);
  };
  User.countDocuments = async () => 1;
  Turf.find = () => query([{
    _id: new mongoose.Types.ObjectId(),
    name: 'Public Turf',
    status: 'active',
    owner: new mongoose.Types.ObjectId(),
    contactNumber: 'private-phone',
    turfEmail: 'private@example.test',
    bookingInstructions: 'private instructions',
    pricePerHour: 1200,
    paymentQrCode: 'data:image/png;base64,public-payment-qr',
    whatsappQrCode: 'data:image/png;base64,public-whatsapp-qr',
    whatsappNumber: '9876543210',
  }], (projection) => { turfProjection = projection; });
  Turf.countDocuments = async () => 1;
  Tournament.find = () => query([{
    _id: new mongoose.Types.ObjectId(),
    name: 'Public Cup',
    status: 'open',
    organizer: new mongoose.Types.ObjectId(),
    turf: null,
  }], (projection) => { tournamentProjection = projection; });
  Tournament.countDocuments = async () => 1;

  try {
    await withServer(async (baseUrl) => {
      const playersResponse = await fetch(`${baseUrl}/api/players?q=Public&page=1&limit=12`);
      assert.equal(playersResponse.status, 200);
      const playersBody = await playersResponse.json();
      assert.equal(playersBody.players.length, 1);
      assert.deepEqual(playersBody.players[0].profile, {
        firstName: 'Public',
        surname: 'Player',
        sportId: 'Cricket',
        sportIds: [],
        sports: [],
        city: 'Vadodara',
        state: '',
        position: '',
        profileImage: '',
      });

      assert.equal(playersBody.players[0].email, undefined);
      assert.equal(playersBody.players[0].phone, undefined);
      assert.equal(playersBody.players[0].profile.address, undefined);
      assert.equal(playersBody.players[0].profile.bankDetails, undefined);
      assert.equal(playerFilter.role, 'player');
      assert.equal(playerFilter.active, true);
      assert.deepEqual(playerFilter.emailVerifiedAt, { $ne: null });

      const turfsResponse = await fetch(`${baseUrl}/api/turfs`);
      assert.equal(turfsResponse.status, 200);
      const turfsBody = await turfsResponse.json();
      assert.equal(turfsBody.turfs.length, 1);
      assert.equal(turfsBody.turfs[0].pricePerHour, 1200);
      assert.equal(turfsBody.turfs[0].paymentQrCode, 'data:image/png;base64,public-payment-qr');
      assert.equal(turfsBody.turfs[0].whatsappNumber, '9876543210');
      assert.match(turfProjection, /-owner/);
      assert.match(turfProjection, /-contactNumber/);
      assert.match(turfProjection, /-turfEmail/);

      const tournamentsResponse = await fetch(`${baseUrl}/api/tournaments`);
      assert.equal(tournamentsResponse.status, 200);
      assert.equal((await tournamentsResponse.json()).tournaments.length, 1);
      assert.match(tournamentProjection, /-organizer/);

      const invalidPage = await fetch(`${baseUrl}/api/players?limit=101`);
      assert.equal(invalidPage.status, 400);
      const invalidSearch = await fetch(`${baseUrl}/api/turfs?q=${'x'.repeat(101)}`);
      assert.equal(invalidSearch.status, 400);
      const invalidStatus = await fetch(`${baseUrl}/api/tournaments?status=draft`);
      assert.equal(invalidStatus.status, 400);
    });
  } finally {
    User.find = oldUserFind;
    User.countDocuments = oldUserCount;
    Turf.find = oldTurfFind;
    Turf.countDocuments = oldTurfCount;
    Tournament.find = oldTournamentFind;
    Tournament.countDocuments = oldTournamentCount;
  }
});

test('public platform statistics expose aggregate all-time counts without authentication', async () => {
  const originals = {
    userCount: User.countDocuments,
    turfCount: Turf.countDocuments,
    tournamentCount: Tournament.countDocuments,
    teamCount: Team.countDocuments,
    registrationCount: Registration.countDocuments,
  };
  const countBy = (expectedFilter, value) => async (filter = {}) => {
    assert.deepEqual(filter, expectedFilter);
    return value;
  };
  User.countDocuments = async (filter) => {
    const counts = { player: 120, coach: 14, scorer: 9 };
    assert.ok(Object.hasOwn(counts, filter.role));
    return counts[filter.role];
  };
  Turf.countDocuments = countBy({}, 27);
  Tournament.countDocuments = countBy({}, 83);
  Team.countDocuments = countBy({}, 46);
  Registration.countDocuments = async (filter) => {
    assert.ok(['Individual', 'Team'].includes(filter.registrationType));
    return filter.registrationType === 'Individual' ? 51 : 32;
  };

  try {
    await withServer(async (baseUrl) => {
      const response = await fetch(`${baseUrl}/api/public/stats`);
      assert.equal(response.status, 200);
      assert.deepEqual(await response.json(), {
        stats: {
          scope: 'all_time',
          turfs: 27,
          tournaments: 83,
          players: 120,
          teams: 46,
          coaches: 14,
          scorers: 9,
          individualRegistrations: 51,
          teamRegistrations: 32,
        },
      });
    });
  } finally {
    User.countDocuments = originals.userCount;
    Turf.countDocuments = originals.turfCount;
    Tournament.countDocuments = originals.tournamentCount;
    Team.countDocuments = originals.teamCount;
    Registration.countDocuments = originals.registrationCount;
  }
});
