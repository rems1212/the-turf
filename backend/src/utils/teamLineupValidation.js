import mongoose from 'mongoose';
import { httpError } from './tournamentValidation.js';

const normalizeGender = (value) => {
  const gender = String(value || '').trim().toLowerCase();
  if (['male', 'man'].includes(gender)) return 'male';
  if (['female', 'woman'].includes(gender)) return 'female';
  if (['other', 'non-binary', 'nonbinary'].includes(gender)) return 'other';
  return '';
};

const hasLineupRules = (format) => Boolean(
  format.startingPlayers
  || format.eventType === 'relay'
  || format.genderEligibility === 'mixed'
  || format.roles?.length
  || format.positions?.length
  || format.specializations?.length
  || format.formations?.length
);

export const validateTeamLineup = ({ team, memberships, format, submitted }) => {
  const roster = [
    ...memberships.map(({ _id, user, playerRole, position, specialization, role }) => ({
      id: String(_id),
      user: user?._id,
      name: user?.fullName || '',
      age: Number(user?.profile?.age) || undefined,
      gender: normalizeGender(user?.profile?.gender),
      role: playerRole || '',
      position: position || '',
      specialization: specialization || '',
      isCaptain: role === 'captain',
    })),
    ...(team.guestMembers || []).map((member) => ({
      id: String(member._id),
      user: null,
      name: member.name,
      age: Number(member.age) || undefined,
      gender: normalizeGender(member.gender),
      role: member.playerRole || '',
      position: member.position || '',
      specialization: member.specialization || '',
      isCaptain: false,
    })),
  ];

  const minimumPlayers = Number(format.minimumPlayers) || 0;
  const maximumPlayers = Number(format.maximumPlayers || format.squadSize) || 0;
  if (minimumPlayers && roster.length < minimumPlayers) {
    throw httpError(400, `This event requires at least ${minimumPlayers} team participants`);
  }
  if (maximumPlayers && roster.length > maximumPlayers) {
    throw httpError(400, `This event allows at most ${maximumPlayers} team participants`);
  }
  if (format.captainRequired && !roster.some(({ isCaptain }) => isCaptain)) {
    throw httpError(400, 'This event requires an assigned team captain');
  }
  if (format.ageCategory) {
    for (const member of roster) {
      if (!Number.isInteger(member.age)
        || (format.ageCategory.minimumAge !== undefined && member.age < format.ageCategory.minimumAge)
        || (format.ageCategory.maximumAge !== undefined && member.age > format.ageCategory.maximumAge)) {
        throw httpError(400, `All team members must meet the ${format.ageCategory.label} age category`);
      }
    }
  }
  if (!hasLineupRules(format)) return null;
  if (!submitted || !Array.isArray(submitted.participants)) {
    throw httpError(400, 'Select the event lineup before registering this team');
  }
  if (Object.keys(submitted).some((key) => !['formation', 'participants'].includes(key))) {
    throw httpError(400, 'Unsupported team lineup field');
  }

  const byId = new Map(roster.map((member) => [member.id, member]));
  const seen = new Set();
  const allowedFields = new Set(['id', 'status', 'role', 'position', 'specialization', 'relayOrder']);
  const participants = submitted.participants.map((selection) => {
    if (!selection || typeof selection !== 'object' || Array.isArray(selection)
      || Object.keys(selection).some((key) => !allowedFields.has(key))
      || typeof selection.id !== 'string'
      || !mongoose.isValidObjectId(selection.id)
      || !['starter', 'reserve'].includes(selection.status)) {
      throw httpError(400, 'Team lineup contains an invalid player selection');
    }
    const id = String(new mongoose.Types.ObjectId(selection.id));
    const member = byId.get(id);
    if (!member || seen.has(id)) throw httpError(400, 'Every lineup player must be a unique member of this team');
    seen.add(id);

    const role = typeof selection.role === 'string' ? selection.role.trim() : member.role;
    const position = typeof selection.position === 'string' ? selection.position.trim() : member.position;
    const specialization = typeof selection.specialization === 'string'
      ? selection.specialization.trim()
      : member.specialization;
    if (selection.status === 'starter' && format.roles?.length && !format.roles.includes(role)) {
      throw httpError(400, `Assign a valid player role from this event: ${format.roles.join(', ')}`);
    }
    if (selection.status === 'starter' && format.positions?.length && !format.positions.includes(position)) {
      throw httpError(400, `Assign a valid player position from this event: ${format.positions.join(', ')}`);
    }
    const compatibleRoles = format.positionRoles?.find((rule) => rule.position === position)?.roles;
    if (selection.status === 'starter' && compatibleRoles?.length && !compatibleRoles.includes(role)) {
      throw httpError(400, `${position} is not compatible with the selected ${role} role`);
    }
    if (selection.status === 'starter' && format.specializations?.length
      && !format.specializations.includes(specialization)) {
      throw httpError(400, `Assign a valid player specialization from this event`);
    }
    const relayOrder = selection.relayOrder === undefined ? undefined : Number(selection.relayOrder);
    if (relayOrder !== undefined && (!Number.isInteger(relayOrder) || relayOrder < 1)) {
      throw httpError(400, 'Relay order must be a positive whole number');
    }
    return {
      ...member,
      role,
      position,
      specialization,
      status: selection.status,
      relayOrder,
    };
  });

  if (participants.length !== roster.length) {
    throw httpError(400, 'Include every team member as a starter or reserve in the event lineup');
  }
  const starters = participants.filter(({ status }) => status === 'starter');
  const reserves = participants.length - starters.length;
  const expectedStarters = Number(
    format.startingPlayers
    || (format.registrationType === 'Team' || format.eventType === 'relay' ? minimumPlayers : 0)
  );
  if (expectedStarters && starters.length !== expectedStarters) {
    throw httpError(400, `Select exactly ${expectedStarters} starting players for this event`);
  }
  const maximumReserves = Number(format.reserves ?? format.substitutes ?? Infinity);
  if (reserves > maximumReserves) {
    throw httpError(400, `This event allows at most ${maximumReserves} reserve or substitute players`);
  }

  let formation = '';
  if (format.formations?.length) {
    formation = typeof submitted.formation === 'string' ? submitted.formation.trim() : '';
    const selectedFormation = format.formations.find(({ name }) => name === formation);
    if (!selectedFormation) throw httpError(400, 'Select a supported formation for this event');
    const actualPositions = new Map();
    for (const { position } of starters) actualPositions.set(position, (actualPositions.get(position) || 0) + 1);
    const expectedPositions = new Map(selectedFormation.positions.map(({ position, count }) => [position, count]));
    if (actualPositions.size !== expectedPositions.size
      || [...expectedPositions].some(([position, count]) => actualPositions.get(position) !== count)) {
      throw httpError(400, `Player positions must match the ${formation} formation`);
    }
  } else if (submitted.formation) {
    throw httpError(400, 'This event does not use a formation');
  }

  if (Number(format.goalkeeperCount) > 0) {
    const goalkeepers = starters.filter(({ position }) => position === 'GK').length;
    if (goalkeepers !== Number(format.goalkeeperCount)) {
      throw httpError(400, `Select exactly ${format.goalkeeperCount} goalkeeper(s) in the starting lineup`);
    }
  }

  if (format.eventType === 'relay') {
    const orders = starters.map(({ relayOrder }) => relayOrder).sort((a, b) => a - b);
    if (orders.length !== expectedStarters
      || orders.some((order, index) => order !== index + 1)) {
      throw httpError(400, `Assign each starter a unique relay order from 1 to ${expectedStarters}`);
    }
    if (format.key === 'medley-relay') {
      const strokeOrder = ['Backstroke', 'Breaststroke', 'Butterfly', 'Freestyle'];
      if (starters.some(({ relayOrder, specialization }) => strokeOrder[relayOrder - 1] !== specialization)) {
        throw httpError(400, 'Medley relay order must be Backstroke, Breaststroke, Butterfly, then Freestyle');
      }
    }
  } else if (starters.some(({ relayOrder }) => relayOrder !== undefined)) {
    throw httpError(400, 'Relay order is only supported for relay events');
  }

  if (['male', 'female'].includes(format.genderEligibility)
    && starters.some(({ gender }) => gender !== format.genderEligibility)) {
    throw httpError(400, `All starters must meet this event's ${format.genderEligibility} eligibility`);
  }
  if (format.genderEligibility === 'mixed') {
    const actual = new Map();
    for (const { gender } of starters) {
      if (!gender) throw httpError(400, 'Set every starter’s gender in their profile or guest roster entry');
      actual.set(gender, (actual.get(gender) || 0) + 1);
    }
    const requiredComposition = format.mixedComposition?.length
      ? new Map(format.mixedComposition.map(({ gender, count }) => [gender, count]))
      : new Map([['male', 1], ['female', 1]]);
    if (actual.size !== requiredComposition.size
      || [...requiredComposition].some(([gender, count]) => actual.get(gender) !== count)) {
      throw httpError(400, 'Starting player genders do not match this event’s required composition');
    }
  }

  return {
    ...(formation ? { formation } : {}),
    participants: participants.map(({ id, user, name, age, gender, role, position, specialization, status, relayOrder }) => ({
      memberId: new mongoose.Types.ObjectId(id),
      ...(user ? { user } : {}),
      name,
      ...(Number.isInteger(age) ? { age } : {}),
      ...(gender ? { gender } : {}),
      ...(role ? { role } : {}),
      ...(position ? { position } : {}),
      ...(specialization ? { specialization } : {}),
      status,
      ...(relayOrder !== undefined ? { relayOrder } : {}),
    })),
  };
};
