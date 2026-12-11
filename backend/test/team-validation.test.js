import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import test from 'node:test';
import { createTeam, canManageTeam } from '../src/controllers/teamController.js';
import SportConfiguration from '../src/models/SportConfiguration.js';
import TeamMembership from '../src/models/TeamMembership.js';

const response = () => ({
  statusCode: 200,
  body: undefined,
  status(code) {
    this.statusCode = code;
    return this;
  },
  json(body) {
    this.body = body;
    return this;
  },
});

const runCreateTeam = async (body) => {
  const originalStartSession = mongoose.startSession;
  const originalFindOne = SportConfiguration.findOne;
  const transactionReached = new Error('Transaction reached');
  mongoose.startSession = async () => ({
    withTransaction: async () => { throw transactionReached; },
    endSession: async () => {},
  });
  SportConfiguration.findOne = () => ({ lean: async () => null });

  const res = response();
  let nextError;
  try {
    await createTeam({
      user: { _id: new mongoose.Types.ObjectId(), role: 'player' },
      body,
    }, res, (error) => { nextError = error; });
  } finally {
    mongoose.startSession = originalStartSession;
    SportConfiguration.findOne = originalFindOne;
  }
  return { res, nextError, transactionReached };
};

test('team creation accepts the player form fields, including captain bank details', async () => {
  const result = await runCreateTeam({
    name: 'Weekend Team',
    sport: 'Cricket',
    description: '',
    logo: '',
    members: [{
      name: 'Team Captain',
      mobile: '9876543210',
      age: 24,
      email: 'captain@example.test',
      role: 'captain',
    }],
    captainBankDetails: {
      bankName: 'Example Bank',
      accountNumber: '123456789',
      ifscCode: 'ABCD0123456',
    },
  });

  assert.equal(result.res.statusCode, 200);
  assert.equal(result.nextError, result.transactionReached);
});

test('team creation accepts non-captain guest roster entries without email', async () => {
  const result = await runCreateTeam({
    name: 'Weekend Team',
    sport: 'Cricket',
    members: [
      { name: 'Verified Captain', mobile: '9876543210', age: 24, email: 'captain@example.test', role: 'captain' },
      { name: 'Guest Teammate', mobile: '9876543211', age: 22, email: '', role: 'member' },
    ],
  });

  assert.equal(result.res.statusCode, 200);
  assert.equal(result.nextError, result.transactionReached);
});

test('team creation identifies unsupported request fields', async () => {
  const result = await runCreateTeam({
    name: 'Weekend Team',
    sport: 'Cricket',
    unexpectedField: true,
  });

  assert.equal(result.res.statusCode, 400);
  assert.equal(result.res.body.message, 'Unsupported team field: unexpectedField');
  assert.equal(result.nextError, undefined);
});

test('team management access preserves creator and active-captain rules', async () => {
  const originalExists = TeamMembership.exists;
  const creatorId = new mongoose.Types.ObjectId();
  const memberId = new mongoose.Types.ObjectId();
  const team = { _id: new mongoose.Types.ObjectId(), creator: creatorId };
  const session = { session: async () => null };

  try {
    TeamMembership.exists = ({ user }) => ({
      session: async () => String(user) === String(memberId) ? { _id: new mongoose.Types.ObjectId() } : null,
    });
    assert.equal(await canManageTeam(team, { _id: creatorId, role: 'player' }, session), true);
    assert.equal(await canManageTeam(team, { _id: memberId, role: 'player' }, session), true);
    assert.equal(await canManageTeam(team, { _id: new mongoose.Types.ObjectId(), role: 'player' }, session), false);
    assert.equal(await canManageTeam(team, { _id: new mongoose.Types.ObjectId(), role: 'admin' }, session), true);
  } finally {
    TeamMembership.exists = originalExists;
  }
});
