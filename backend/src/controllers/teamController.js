import mongoose from 'mongoose';
import Team from '../models/Team.js';
import TeamMembership from '../models/TeamMembership.js';
import Turf from '../models/Turf.js';
import User from '../models/User.js';
import SportConfiguration from '../models/SportConfiguration.js';
import { notifyUser, recordAudit } from '../utils/adminActivity.js';

const httpError = (status, message) => Object.assign(new Error(message), { status });
const activeStatuses = ['active'];

const teamRoleAllowed = (role) => ['player', 'turf-owner', 'admin'].includes(role);
const sportMemberFields = (member) => ({
  ...(member.playerRole?.trim() ? { playerRole: member.playerRole.trim() } : {}),
  ...(member.position?.trim() ? { position: member.position.trim() } : {}),
  ...(member.specialization?.trim() ? { specialization: member.specialization.trim() } : {}),
  ...(member.lineupStatus ? { lineupStatus: member.lineupStatus } : {}),
});

const validateTeamInput = (body, partial = false) => {
  const allowed = new Set([
    'name', 'sport', 'description', 'logo', 'members', 'turf', 'captainBankDetails',
    'rosterFormatKey', 'teamFormation',
  ]);
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw httpError(400, 'Unsupported team field');
  }
  const unsupportedFields = Object.keys(body).filter((key) => !allowed.has(key));
  if (unsupportedFields.length) {
    throw httpError(400, `Unsupported team field: ${unsupportedFields.join(', ')}`);
  }
  if (!partial || body.name !== undefined) {
    if (typeof body.name !== 'string' || !body.name.trim() || body.name.trim().length > 100) {
      throw httpError(400, 'Team name is required and must be at most 100 characters');
    }
  }
  if (!partial || body.sport !== undefined) {
    if (typeof body.sport !== 'string' || !body.sport.trim() || body.sport.trim().length > 60) {
      throw httpError(400, 'A valid team sport is required');
    }
  }
  if (body.description !== undefined
    && (typeof body.description !== 'string' || body.description.length > 500)) {
    throw httpError(400, 'Team description is invalid');
  }
  if (body.logo !== undefined
    && (typeof body.logo !== 'string' || body.logo.length > 4_000_000)) {
    throw httpError(400, 'Team logo is too large');
  }
  if (body.turf !== undefined && body.turf !== null && !mongoose.isValidObjectId(body.turf)) {
    throw httpError(400, 'A valid turf reference is required');
  }
  if (body.rosterFormatKey !== undefined
    && (typeof body.rosterFormatKey !== 'string' || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(body.rosterFormatKey))) {
    throw httpError(400, 'Select a valid team event format');
  }
  if (body.teamFormation !== undefined
    && (typeof body.teamFormation !== 'string' || body.teamFormation.length > 80)) {
    throw httpError(400, 'Team formation is invalid');
  }
  if (!partial && body.members === undefined) {
    throw httpError(400, 'A team roster with exactly one captain is required');
  }
  if (body.members !== undefined) {
    if (!Array.isArray(body.members)) {
      throw httpError(400, 'Team roster is invalid');
    }
    const emails = new Set();
    const mobiles = new Set();
    const memberIds = new Set();
    let captains = 0;
    for (const member of body.members) {
      if (!member || typeof member !== 'object' || Array.isArray(member)
        || Object.keys(member).some((key) => ![
          'id', 'email', 'role', 'name', 'mobile', 'age', 'gender', 'playerRole', 'position', 'specialization',
          'lineupStatus',
        ].includes(key))
        || (member.id !== undefined && !mongoose.isValidObjectId(member.id))
        || (member.email !== undefined && typeof member.email !== 'string')
        || (member.email && (!/^\S+@\S+\.\S+$/.test(member.email.trim()) || member.email.trim().length > 254))
        || (member.gender !== undefined && !['male', 'female', 'other'].includes(member.gender))
        || ['playerRole', 'position', 'specialization'].some((field) => (
          member[field] !== undefined
          && (typeof member[field] !== 'string' || member[field].trim().length > 80)
        ))
        || (member.lineupStatus !== undefined
          && !['starter', 'substitute', 'reserve'].includes(member.lineupStatus))
        || typeof member.name !== 'string'
        || !member.name.trim()
        || member.name.trim().length > 120
        || typeof member.mobile !== 'string'
        || !/^[6-9]\d{9}$/.test(member.mobile.replace(/\D/g, ''))
        || (member.age !== undefined && (!Number.isInteger(Number(member.age)) || Number(member.age) < 1 || Number(member.age) > 120))
        || !['member', 'captain'].includes(member.role)) {
        throw httpError(400, 'Each team member must include a valid name, mobile number, age and role');
      }
      if (member.email) {
        const normalizedEmail = member.email.trim().toLowerCase();
        if (emails.has(normalizedEmail)) throw httpError(400, 'A player can only appear once on a team');
        emails.add(normalizedEmail);
      }
      const normalizedMobile = member.mobile.replace(/\D/g, '');
      if (mobiles.has(normalizedMobile)) throw httpError(400, 'A player can only appear once on a team');
      mobiles.add(normalizedMobile);
      if (member.id) {
        if (memberIds.has(member.id)) throw httpError(400, 'A player can only appear once on a team');
        memberIds.add(member.id);
      }
      if (member.role === 'captain' && !member.email?.trim()) {
        throw httpError(400, 'The captain must provide an email for an active, verified Player account');
      }
      if (member.role === 'captain') captains += 1;
    }
    if (captains !== 1) {
      throw httpError(400, 'A team roster must have exactly one captain');
    }
  }

  if (body.captainBankDetails !== undefined) {
    const bank = body.captainBankDetails;
    if (!bank || typeof bank !== 'object' || Array.isArray(bank)) {
      throw httpError(400, 'Captain bank details must be an object');
    }
    const hasAnyValue = Object.values(bank).some((value) => value && String(value).trim().length > 0);
    if (hasAnyValue) {
      if (!bank.bankName || !String(bank.bankName).trim()) {
        throw httpError(400, 'Enter the captain’s bank name.');
      }
      if (!/^\d{9,18}$/.test(String(bank.accountNumber || '').trim())) {
        throw httpError(400, 'Enter a valid captain account number (9–18 digits).');
      }
      if (!/^[A-Z]{4}0[A-Z0-9]{6}$/.test(String(bank.ifscCode || '').trim().toUpperCase())) {
        throw httpError(400, 'Enter a valid 11-character captain IFSC code.');
      }
    }
  }
};

const validateRosterConfiguration = async (body, currentTeam = null, session) => {
  const sportName = body.sport ?? currentTeam?.sport;
  if (!sportName) return;
  const escapedName = sportName.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const sport = await SportConfiguration.findOne({ name: new RegExp(`^${escapedName}$`, 'i') })
    .session(session)
    .lean();
  if (!sport) {
    if (body.rosterFormatKey) throw httpError(400, 'The selected team format does not belong to a configured sport');
    return;
  }
  if (!sport.active) throw httpError(400, `${sport.name} is inactive`);
  const formatKey = body.rosterFormatKey || currentTeam?.rosterFormatKey
    || sport.formats.find(({ registrationType }) => registrationType === 'Team')?.key;
  if (!formatKey) {
    if (body.members !== undefined && (!currentTeam || body.sport !== undefined)) {
      throw httpError(400, `${sport.name} has no team event format; use its individual or partner registration flow`);
    }
    return;
  }
  const format = sport.formats.find(({ key }) => key === formatKey);
  if (!format || format.registrationType !== 'Team') {
    throw httpError(400, 'Select a valid team event format for this sport');
  }
  if (body.rosterFormatKey) body.rosterFormatKey = format.key;
  if (body.members === undefined) return;

  const members = body.members;
  const starters = members.filter(({ lineupStatus }) => lineupStatus === 'starter').length;
  const substitutes = members.filter(({ lineupStatus }) => lineupStatus === 'substitute').length;
  const reserves = members.filter(({ lineupStatus }) => lineupStatus === 'reserve').length;
  const maximumSquad = Number(format.maximumPlayers || format.squadSize);
  if (maximumSquad > 0 && members.length > maximumSquad) {
    throw httpError(400, `This ${format.name} roster allows at most ${maximumSquad} players`);
  }
  const startingPlayers = Number(format.startingPlayers || format.minimumPlayers) || 0;
  if (startingPlayers && starters > startingPlayers) {
    throw httpError(400, `This ${format.name} allows at most ${startingPlayers} starting players`);
  }
  if (format.substitutes !== undefined && substitutes > format.substitutes) {
    throw httpError(400, `This ${format.name} allows at most ${format.substitutes} substitutes`);
  }
  if (format.reserves !== undefined && reserves > format.reserves) {
    throw httpError(400, `This ${format.name} allows at most ${format.reserves} reserves`);
  }

  for (const member of members) {
    if (member.playerRole && format.roles?.length && !format.roles.includes(member.playerRole)) {
      throw httpError(400, `Select a valid player role from this event: ${format.roles.join(', ')}`);
    }
    if (member.position && format.positions?.length && !format.positions.includes(member.position)) {
      throw httpError(400, 'Select a valid player position for this event');
    }
    if (member.specialization && format.specializations?.length
      && !format.specializations.includes(member.specialization)) {
      throw httpError(400, 'Select a valid player specialization for this event');
    }
    const compatibleRoles = format.positionRoles?.find(({ position }) => position === member.position)?.roles;
    if (member.playerRole && compatibleRoles?.length && !compatibleRoles.includes(member.playerRole)) {
      throw httpError(400, `${member.position} is not compatible with the selected ${member.playerRole} role`);
    }
  }
  if (body.teamFormation) {
    const formation = format.formations?.find(({ name }) => name === body.teamFormation);
    if (!formation) throw httpError(400, 'Select a supported formation for this event');
    if (startingPlayers && starters === startingPlayers) {
      const actual = new Map();
      for (const member of members.filter(({ lineupStatus }) => lineupStatus === 'starter')) {
        actual.set(member.position, (actual.get(member.position) || 0) + 1);
      }
      const expected = new Map(formation.positions.map(({ position, count }) => [position, count]));
      if (actual.size !== expected.size
        || [...expected].some(([position, count]) => actual.get(position) !== count)) {
        throw httpError(400, `Player positions must match the ${body.teamFormation} formation`);
      }
    }
  }
};

const resolveRoster = async (members, session) => {
  const emails = members.map(({ email }) => email?.trim().toLowerCase()).filter(Boolean);
  const users = await User.find({
    email: { $in: emails },
  }).select('_id email role active emailVerifiedAt fullName phone profile').session(session);
  const byEmail = new Map(users.map((user) => [user.email, user]));
  return members.map((member) => {
    const email = member.email?.trim().toLowerCase() || '';
    const account = email ? byEmail.get(email) : null;
    if (member.role === 'captain') {
      if (!account || account.role !== 'player' || !account.active || !account.emailVerifiedAt) {
        throw httpError(
          400,
          'The captain must have an active Player account with a verified email. Enter the exact account email.'
        );
      }
      return { user: account, role: member.role, ...sportMemberFields(member) };
    }
    if (account) {
      if (account.role !== 'player' || !account.active) {
        throw httpError(400, 'A teammate email must belong to an active Player account, or be omitted for a guest.');
      }
      return { user: account, role: member.role, ...sportMemberFields(member) };
    }
    if (!Number.isInteger(Number(member.age)) || Number(member.age) < 1 || Number(member.age) > 120) {
      throw httpError(400, 'Enter a valid age for every guest teammate.');
    }
    return {
      user: null,
      role: member.role,
      memberId: member.id,
      guest: {
        name: member.name.trim(),
        email,
        mobile: member.mobile.replace(/\D/g, ''),
        age: Number(member.age),
        ...(member.gender ? { gender: member.gender } : {}),
        ...(member.playerRole?.trim() ? { playerRole: member.playerRole.trim() } : {}),
        ...(member.position?.trim() ? { position: member.position.trim() } : {}),
        ...(member.specialization?.trim() ? { specialization: member.specialization.trim() } : {}),
        ...(member.lineupStatus ? { lineupStatus: member.lineupStatus } : {}),
      },
    };
  });
};

export const canManageTeam = async (team, user, session) => {
  if (user.role === 'admin' || String(team.creator) === String(user._id)) return true;
  return Boolean(await TeamMembership.exists({
    team: team._id,
    user: user._id,
    role: 'captain',
    status: 'active',
  }).session(session));
};

const sendTeam = async (team, status = 200, res) => {
  await team.populate([
    { path: 'creator', select: 'fullName role' },
    { path: 'turf', select: 'name city area status' },
  ]);
  const memberships = await TeamMembership.find({ team: team._id, status: 'active' })
    .populate('user', 'fullName email phone profile.firstName profile.surname profile.age profile.gender');
  const members = memberships.filter(({ user }) => user).map(({ _id, user, role, playerRole, position, specialization, lineupStatus }) => ({
    id: String(_id),
    userId: String(user._id),
    isGuest: false,
    name: user.fullName,
    email: user.email,
    mobile: user.phone || '',
    age: user.profile?.age || '',
    gender: user.profile?.gender || '',
    playerRole: playerRole || '',
    position: position || '',
    specialization: specialization || '',
    lineupStatus: lineupStatus || '',
    role: role === 'captain' ? 'Captain' : 'Player',
  }));
  members.push(...(team.guestMembers || []).map((member) => ({
    id: String(member._id),
    userId: null,
    isGuest: true,
    name: member.name,
    email: member.email || '',
    mobile: member.mobile || '',
    age: member.age || '',
    gender: member.gender || '',
    playerRole: member.playerRole || '',
    position: member.position || '',
    specialization: member.specialization || '',
    lineupStatus: member.lineupStatus || '',
    role: 'Player',
  })));
  return res.status(status).json({
    team: {
      id: String(team._id),
      name: team.name,
      sport: team.sport,
      rosterFormatKey: team.rosterFormatKey || '',
      teamFormation: team.teamFormation || '',
      description: team.description || '',
      logo: team.logo || '',
      captainDetails: team.captainDetails || null,
      status: team.status,
      creator: team.creator ? { id: String(team.creator._id), name: team.creator.fullName, role: team.creator.role } : null,
      turf: team.turf ? { id: String(team.turf._id), name: team.turf.name, city: team.turf.city } : null,
      members,
      createdAt: team.createdAt,
      updatedAt: team.updatedAt,
    },
  });
};

export const getTeams = async (req, res, next) => {
  try {
    let query = {};
    if (req.user.role === 'turf-owner') {
      query.creator = req.user._id;
    } else if (req.user.role === 'player') {
      const teamIds = await TeamMembership.find({ user: req.user._id, status: 'active' }).distinct('team');
      query._id = { $in: teamIds };
    } else if (req.user.role !== 'admin') {
      return res.status(403).json({ message: 'Access denied for this role' });
    }
    const statusFilter = req.user.role === 'admin'
      ? { status: { $in: ['active', 'archived'] } }
      : { status: { $in: activeStatuses } };
    const teams = await Team.find({ ...query, ...statusFilter })
      .populate('creator', 'fullName role')
      .populate('turf', 'name city area status')
      .sort({ createdAt: -1 });
    const allMemberships = await TeamMembership.find({
      team: { $in: teams.map(({ _id }) => _id) },
      status: 'active',
    }).populate('user', 'fullName email phone profile.firstName profile.surname profile.age profile.gender');
    const membersByTeam = new Map();
    for (const membership of allMemberships) {
      if (!membership.user) continue;
      const members = membersByTeam.get(String(membership.team)) || [];
      members.push({
        id: String(membership._id),
        userId: String(membership.user._id),
        isGuest: false,
        name: membership.user.fullName,
        email: membership.user.email,
        mobile: membership.user.phone || '',
        age: membership.user.profile?.age || '',
        gender: membership.user.profile?.gender || '',
        playerRole: membership.playerRole || '',
        position: membership.position || '',
        specialization: membership.specialization || '',
        lineupStatus: membership.lineupStatus || '',
        role: membership.role === 'captain' ? 'Captain' : 'Player',
      });
      membersByTeam.set(String(membership.team), members);
    }
    return res.json({
      teams: teams.map((team) => ({
        id: String(team._id),
        name: team.name,
        sport: team.sport,
        rosterFormatKey: team.rosterFormatKey || '',
        teamFormation: team.teamFormation || '',
        description: team.description || '',
        logo: team.logo || '',
        captainDetails: team.captainDetails || null,
        status: team.status,
        creator: team.creator ? { id: String(team.creator._id), name: team.creator.fullName, role: team.creator.role } : null,
        turf: team.turf ? { id: String(team.turf._id), name: team.turf.name, city: team.turf.city } : null,
        members: [
          ...(membersByTeam.get(String(team._id)) || []),
          ...(team.guestMembers || []).map((member) => ({
            id: String(member._id),
            userId: null,
            isGuest: true,
            name: member.name,
            email: member.email || '',
            mobile: member.mobile || '',
            age: member.age || '',
            gender: member.gender || '',
            playerRole: member.playerRole || '',
            position: member.position || '',
            specialization: member.specialization || '',
            lineupStatus: member.lineupStatus || '',
            role: 'Player',
          })),
        ],
        createdAt: team.createdAt,
        updatedAt: team.updatedAt,
      })),
    });
  } catch (error) {
    return next(error);
  }
};

export const createTeam = async (req, res, next) => {
  if (!teamRoleAllowed(req.user.role)) return res.status(403).json({ message: 'Access denied for this role' });
  const session = await mongoose.startSession();
  let team;
  try {
    validateTeamInput(req.body);
    if (req.user.role === 'turf-owner' && !req.body.turf) {
      throw httpError(400, 'Select one of your turfs for this team');
    }
    await session.withTransaction(async () => {
      await validateRosterConfiguration(req.body, null, session);
      let turf;
      if (req.body.turf) {
        turf = await Turf.findOne({
          _id: req.body.turf,
          ...(req.user.role === 'admin' ? {} : { owner: req.user._id }),
        }).session(session);
        if (!turf || turf.status !== 'active') throw httpError(404, 'An active turf you own is required');
      }
      const normalizedName = req.body.name.trim().replace(/\s+/g, ' ').toLowerCase();
      const duplicate = await Team.exists({
        creator: req.user._id,
        turf: turf?._id || { $exists: false },
        normalizedName,
        status: 'active',
      }).session(session);
      if (duplicate) throw httpError(409, 'You already have an active team with this name for this turf');
      const roster = await resolveRoster(req.body.members, session);
      [team] = await Team.create([{
        name: req.body.name.trim(),
        sport: req.body.sport.trim(),
        rosterFormatKey: req.body.rosterFormatKey,
        teamFormation: req.body.teamFormation,
        normalizedName,
        description: req.body.description?.trim() || '',
        logo: req.body.logo?.trim() || '',
        creator: req.user._id,
        turf: turf?._id,
        guestMembers: roster.filter(({ guest }) => guest).map(({ guest }) => guest),
      }], { session });
      const entries = new Map(roster.filter(({ user }) => user).map((entry) => [
        String(entry.user._id),
        {
          user: entry.user._id,
          role: entry.role,
          playerRole: entry.playerRole,
          position: entry.position,
          specialization: entry.specialization,
          lineupStatus: entry.lineupStatus,
        },
      ]));
      if (req.user.role === 'player' && !entries.has(String(req.user._id))) {
        entries.set(String(req.user._id), { user: req.user._id, role: 'member' });
      }
      await TeamMembership.insertMany([...entries.values()].map(({ user, role, playerRole, position, specialization, lineupStatus }) => ({
        team: team._id,
        user,
        role,
        playerRole,
        position,
        specialization,
        lineupStatus,
      })), { session });
      if (req.body.captainBankDetails && Object.values(req.body.captainBankDetails).some((v) => v && String(v).trim().length > 0)) {
        const captainEntry = roster.find(({ role }) => role === 'captain');
        if (captainEntry) {
          team.captainDetails = {
            name: captainEntry.user.fullName,
            bankDetails: {
              bankName: String(req.body.captainBankDetails.bankName || '').trim(),
              accountNumber: String(req.body.captainBankDetails.accountNumber || '').trim(),
              ifscCode: String(req.body.captainBankDetails.ifscCode || '').trim().toUpperCase(),
            },
          };
        }
      }
      await team.save({ session });
    });
    await sendTeam(team, 201, res);
    return;
  } catch (error) {
    if (error.code === 11000) return res.status(409).json({ message: 'Team or membership already exists' });
    if (error.status) return res.status(error.status).json({ message: error.message });
    return next(error);
  } finally {
    await session.endSession();
  }
};

export const updateTeam = async (req, res, next) => {
  if (!mongoose.isValidObjectId(req.params.teamId)) return res.status(404).json({ message: 'Team not found' });
  const session = await mongoose.startSession();
  let team;
  try {
    validateTeamInput(req.body, true);
    await session.withTransaction(async () => {
      team = await Team.findOne({ _id: req.params.teamId, status: 'active' }).session(session);
      if (!team) throw httpError(404, 'Team not found');
      if (!(await canManageTeam(team, req.user, session))) throw httpError(404, 'Team not found');
      await validateRosterConfiguration(req.body, team, session);
      if (req.body.turf !== undefined) {
        if (req.user.role !== 'admin' && req.user.role !== 'turf-owner') {
          throw httpError(403, 'Only the team owner can change its turf');
        }
        const turf = req.body.turf === null ? null : await Turf.findOne({
          _id: req.body.turf,
          ...(req.user.role === 'admin' ? {} : { owner: req.user._id }),
          status: 'active',
        }).session(session);
        if (req.body.turf !== null && !turf) throw httpError(404, 'An active turf you own is required');
        team.turf = turf?._id;
      }
      if (req.body.name !== undefined) team.name = req.body.name.trim();
      if (req.body.sport !== undefined) team.sport = req.body.sport.trim();
      if (req.body.rosterFormatKey !== undefined) team.rosterFormatKey = req.body.rosterFormatKey;
      if (req.body.teamFormation !== undefined) team.teamFormation = req.body.teamFormation;
      if (req.body.description !== undefined) team.description = req.body.description.trim();
      if (req.body.logo !== undefined) team.logo = req.body.logo.trim();
      if (req.body.members !== undefined) {
        const previousCaptain = await TeamMembership.findOne({
          team: team._id,
          status: 'active',
          role: 'captain',
        }).select('user').session(session);
        const roster = await resolveRoster(req.body.members, session);
        const nextCaptain = roster.find(({ role }) => role === 'captain');
        if (team.captainDetails
          && String(previousCaptain?.user || '') !== String(nextCaptain.user._id)) {
          team.captainDetails = null;
        }
        const desired = new Map(roster.filter(({ user }) => user)
          .map((entry) => [String(entry.user._id), {
            user: entry.user,
            role: entry.role,
            playerRole: entry.playerRole,
            position: entry.position,
            specialization: entry.specialization,
            lineupStatus: entry.lineupStatus,
          }]));
        if (req.user.role === 'player' && !desired.has(String(req.user._id))) {
          desired.set(String(req.user._id), { user: req.user._id, role: 'member' });
        }
        const existingGuestIds = new Set((team.guestMembers || []).map(({ _id }) => String(_id)));
        const guestMembers = roster.filter(({ guest }) => guest).map(({ guest, memberId }) => {
          if (memberId && !existingGuestIds.has(memberId)) {
            throw httpError(400, 'A guest teammate could not be found on this team.');
          }
          return { ...(memberId ? { _id: memberId } : {}), ...guest };
        });
        await TeamMembership.updateMany(
          { team: team._id, status: 'active', role: 'captain' },
          { $set: { role: 'member' } },
          { session }
        );
        await TeamMembership.updateMany(
          { team: team._id, status: 'active', user: { $nin: [...desired.values()].map(({ user }) => user._id) } },
          { $set: { status: 'removed' } },
          { session }
        );
        team.guestMembers = guestMembers;
        for (const { user, role, playerRole, position, specialization, lineupStatus } of desired.values()) {
          const membership = await TeamMembership.findOne({ team: team._id, user: user._id }).session(session);
          if (membership) {
            membership.status = 'active';
            membership.role = role;
            membership.playerRole = playerRole;
            membership.position = position;
            membership.specialization = specialization;
            membership.lineupStatus = lineupStatus;
            await membership.save({ session });
          } else {
            await TeamMembership.create([{
              team: team._id,
              user: user._id,
              role,
              playerRole,
              position,
              specialization,
              lineupStatus,
            }], { session });
          }
        }
      }
      if (req.body.captainBankDetails !== undefined) {
        const hasAnyValue = Object.values(req.body.captainBankDetails).some(
          (v) => v && String(v).trim().length > 0
        );
        if (hasAnyValue) {
          let captainUser = null;
          if (req.body.members !== undefined) {
            const roster = await resolveRoster(req.body.members, session);
            const captainEntry = roster.find(({ role }) => role === 'captain');
            if (captainEntry) captainUser = captainEntry.user;
          } else {
            const captainMembership = await TeamMembership.findOne({
              team: team._id, status: 'active', role: 'captain',
            }).populate('user', 'fullName').session(session);
            if (captainMembership) captainUser = captainMembership.user;
          }
          if (captainUser) {
            team.captainDetails = {
              name: captainUser.fullName,
              bankDetails: {
                bankName: String(req.body.captainBankDetails.bankName || '').trim(),
                accountNumber: String(req.body.captainBankDetails.accountNumber || '').trim(),
                ifscCode: String(req.body.captainBankDetails.ifscCode || '').trim().toUpperCase(),
              },
            };
          } else {
            throw httpError(400, 'Assign a captain before adding captain bank details.');
          }
        } else {
          team.captainDetails = null;
        }
      }
      await team.save({ session });
    });
    if (req.user.role === 'admin') {
      const memberIds = await TeamMembership.find({ team: team._id, status: 'active' }).distinct('user');
      const recipients = [...new Set([
        String(team.creator),
        ...memberIds.map(String),
      ].filter(Boolean))];
      await Promise.all([
        recordAudit({
          actor: req.user._id,
          action: 'team.updated',
          resourceType: 'Team',
          resource: team._id,
          metadata: { fields: Object.keys(req.body) },
        }),
        ...recipients.map((recipient) => notifyUser({
          recipient,
          type: 'team-updated-by-admin',
          message: `An administrator updated ${team.name}.`,
          resourceModel: 'Team',
          resource: team._id,
        })),
      ]);
    }
    await sendTeam(team, 200, res);
    return;
  } catch (error) {
    if (error.code === 11000) return res.status(409).json({ message: 'Captain replacement or team membership already exists' });
    if (error.code === 112 || error.codeName === 'WriteConflict'
      || /TransientTransactionError|UnknownTransactionCommitResult/i.test(error.message || '')) {
      return res.status(409).json({ message: 'Captain replacement conflicted with another update. No team membership changes were committed.' });
    }
    if (error.status) return res.status(error.status).json({ message: error.message });
    return next(error);
  } finally {
    await session.endSession();
  }
};

export const archiveTeam = async (req, res, next) => {
  if (!mongoose.isValidObjectId(req.params.teamId)) return res.status(404).json({ message: 'Team not found' });
  const session = await mongoose.startSession();
  try {
    let archived;
    let recipientIds = [];
    let teamName = '';
    await session.withTransaction(async () => {
      const team = await Team.findOne({ _id: req.params.teamId, status: 'active' }).session(session);
      if (!team || !(await canManageTeam(team, req.user, session))) throw httpError(404, 'Team not found');
      teamName = team.name;
      const memberships = await TeamMembership.find({ team: team._id, status: 'active' }).select('user').session(session);
      recipientIds = [...new Set([String(team.creator), ...memberships.map(({ user }) => String(user))])];
      team.status = 'archived';
      await team.save({ session });
      await TeamMembership.updateMany(
        { team: team._id, status: 'active' },
        { $set: { status: 'removed' } },
        { session }
      );
      archived = team._id;
    });
    await Promise.all([
      recordAudit({
        actor: req.user._id,
        action: 'team.archived',
        resourceType: 'Team',
        resource: archived,
      }),
      ...recipientIds.map((recipient) => notifyUser({
        recipient,
        type: 'team-archived',
        message: req.user.role === 'admin'
          ? `${teamName} was archived by an administrator.`
          : `${teamName} was archived by a team manager.`,
        resourceModel: 'Team',
        resource: archived,
      })),
    ]);
    return res.json({ id: String(archived), status: 'archived' });
  } catch (error) {
    if (error.status) return res.status(error.status).json({ message: error.message });
    return next(error);
  } finally {
    await session.endSession();
  }
};
