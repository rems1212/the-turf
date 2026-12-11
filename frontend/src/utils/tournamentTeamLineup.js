export const INVALID_TEAM_EVENT_CONFIGURATION_MESSAGE = 'This tournament event is missing valid configuration. Ask an administrator to correct it using an approved historical source before registering.';

export const getTournamentEventSnapshotError = (event) => {
  const snapshot = event?.configurationSnapshot;
  if (!snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot)
    || Object.keys(snapshot).length === 0
    || !snapshot.format || typeof snapshot.format !== 'object' || Array.isArray(snapshot.format)) {
    return INVALID_TEAM_EVENT_CONFIGURATION_MESSAGE;
  }
  return null;
};

export const hasTournamentTeamLineupRules = (format) => Boolean(
  format?.startingPlayers
  || format?.eventType === 'relay'
  || format?.genderEligibility === 'mixed'
  || format?.roles?.length
  || format?.positions?.length
  || format?.specializations?.length
  || format?.formations?.length
);

export const getTournamentTeamLineupConfigurationError = (format, eventType) => {
  const isRecord = Boolean(format) && typeof format === 'object' && !Array.isArray(format);
  if (!isRecord
    || typeof format.key !== 'string'
    || !format.key.trim()
    || !['team', 'individual', 'doubles', 'relay', 'mixed-team'].includes(format.eventType)
    || format.registrationType !== 'Team'
    || (eventType && format.eventType !== eventType)
    || !Number.isInteger(format.minimumPlayers)
    || format.minimumPlayers < 1
    || typeof format.captainRequired !== 'boolean'
    || typeof format.genderEligibility !== 'string'
    || !['open', 'male', 'female', 'mixed'].includes(format.genderEligibility)
    || typeof format.partnerConfirmationRequired !== 'boolean'
    || typeof format.specializationRequired !== 'boolean'
    || !['mixedComposition', 'roles', 'positions', 'positionRoles', 'specializations', 'weaponCategories', 'disciplines', 'formations']
      .every((field) => Array.isArray(format[field]))) {
    return INVALID_TEAM_EVENT_CONFIGURATION_MESSAGE;
  }
  if (!['roles', 'positions', 'specializations', 'weaponCategories']
    .every((field) => format[field].every((item) => typeof item === 'string' && item.trim()))
    || format.mixedComposition.some((item) => !item
      || !['male', 'female', 'other'].includes(item.gender)
      || !Number.isInteger(item.count)
      || item.count < 1)
    || format.positionRoles.some((item) => !item
      || typeof item.position !== 'string'
      || !Array.isArray(item.roles)
      || !item.roles.every((role) => typeof role === 'string' && role.trim()))
    || format.formations.some((item) => !item
      || typeof item.name !== 'string'
      || !Array.isArray(item.positions)
      || item.positions.some((position) => !position
        || typeof position.position !== 'string'
        || !Number.isInteger(position.count)
        || position.count < 1))
    || format.disciplines.some((item) => !item
      || typeof item.key !== 'string'
      || typeof item.name !== 'string'
      || typeof item.weaponCategory !== 'string')) {
    return INVALID_TEAM_EVENT_CONFIGURATION_MESSAGE;
  }
  for (const field of ['maximumPlayers', 'squadSize', 'startingPlayers']) {
    if (format[field] !== undefined && (!Number.isInteger(format[field]) || format[field] < 1)) {
      return INVALID_TEAM_EVENT_CONFIGURATION_MESSAGE;
    }
  }
  for (const field of ['substitutes', 'reserves', 'goalkeeperCount']) {
    if (format[field] !== undefined && (!Number.isInteger(format[field]) || format[field] < 0)) {
      return INVALID_TEAM_EVENT_CONFIGURATION_MESSAGE;
    }
    if (format.ageCategory !== undefined
      && (!format.ageCategory
        || typeof format.ageCategory !== 'object'
        || typeof format.ageCategory.label !== 'string'
        || !format.ageCategory.label.trim()
        || (format.ageCategory.minimumAge !== undefined
          && (!Number.isInteger(format.ageCategory.minimumAge) || format.ageCategory.minimumAge < 0))
        || (format.ageCategory.maximumAge !== undefined
          && (!Number.isInteger(format.ageCategory.maximumAge) || format.ageCategory.maximumAge < 0))
        || (format.ageCategory.minimumAge !== undefined
          && format.ageCategory.maximumAge !== undefined
          && format.ageCategory.minimumAge > format.ageCategory.maximumAge))) {
      return INVALID_TEAM_EVENT_CONFIGURATION_MESSAGE;
    }
  }
  if ((format.maximumPlayers !== undefined && format.minimumPlayers > format.maximumPlayers)
    || (format.squadSize !== undefined && format.minimumPlayers > format.squadSize)
    || (format.startingPlayers !== undefined
      && format.startingPlayers > (format.maximumPlayers || format.squadSize || Number.MAX_SAFE_INTEGER))) {
    return INVALID_TEAM_EVENT_CONFIGURATION_MESSAGE;
  }
  return null;
};

export const validateTournamentTeamLineup = ({ team, format, eventType, lineup }) => {
  const configurationError = getTournamentTeamLineupConfigurationError(format, eventType);
  if (configurationError) return configurationError;

  const members = Array.isArray(team?.members)
    ? team.members
    : Array.isArray(team?.memberIds) ? team.memberIds : [];
  const participants = Array.isArray(lineup?.participants) ? lineup.participants : [];
  const minimumPlayers = Number(format.minimumPlayers) || 0;
  const maximumPlayers = Number(format.maximumPlayers || format.squadSize) || 0;
  const normalizeGender = (gender) => {
    const value = String(gender || '').trim().toLowerCase();
    if (['male', 'man'].includes(value)) return 'male';
    if (['female', 'woman'].includes(value)) return 'female';
    if (['other', 'non-binary', 'nonbinary'].includes(value)) return 'other';
    return '';
  };

  if (minimumPlayers && members.length < minimumPlayers) {
    return `This event requires at least ${minimumPlayers} team participants`;
  }
  if (maximumPlayers && members.length > maximumPlayers) {
    return `This event allows at most ${maximumPlayers} team participants`;
  }
  if (format.captainRequired
    && !members.some((member) => member?.isCaptain || String(member?.role || '').toLowerCase() === 'captain')) {
    return 'This event requires an assigned team captain';
  }
  if (format.ageCategory) {
    for (const member of members) {
      const age = Number(member?.age);
      if (!Number.isInteger(age)
        || (format.ageCategory.minimumAge !== undefined && age < format.ageCategory.minimumAge)
        || (format.ageCategory.maximumAge !== undefined && age > format.ageCategory.maximumAge)) {
        return `All team members must meet the ${format.ageCategory.label} age category`;
      }
    }
  }
  if (!hasTournamentTeamLineupRules(format)) return null;
  if (participants.length !== members.length) {
    return 'Include every team member as a starter or reserve in the event lineup';
  }

  const expectedStarters = Number(
    format.startingPlayers
    || (format.registrationType === 'Team' || eventType === 'relay' ? minimumPlayers : 0)
  );
  const starters = participants.filter(({ status }) => status === 'starter').length;
  if (expectedStarters && starters !== expectedStarters) {
    return `Select exactly ${expectedStarters} starting players for this event`;
  }

  const reserves = participants.length - starters;
  const maximumReserves = Number(format.reserves ?? format.substitutes ?? Infinity);
  if (reserves > maximumReserves) {
    return `This event allows at most ${maximumReserves} reserve or substitute players`;
  }

  const byId = new Map(members.map((member) => [String(member?.id), member]));
  const seen = new Set();
  const hasMemberIds = members.every((member) => Boolean(member?.id));
  if (hasMemberIds) {
    for (const participant of participants) {
      const id = String(participant?.id || '');
      if (!id || !byId.has(id) || seen.has(id) || !['starter', 'reserve'].includes(participant.status)) {
        return 'Every lineup player must be a unique member of this team';
      }
      seen.add(id);
    }
    if (seen.size !== members.length) {
      return 'Include every team member as a starter or reserve in the event lineup';
    }
  } else {
    for (const participant of participants) {
      if (!['starter', 'reserve'].includes(participant.status)) {
        return 'Every lineup player must be a unique member of this team';
      }
    }
  }

  const starterParticipants = participants.filter(({ status }) => status === 'starter');
  for (const participant of starterParticipants) {
    if (format.roles?.length && !format.roles.includes(participant.role)) {
      return `Assign a valid player role from this event: ${format.roles.join(', ')}`;
    }
    if (format.positions?.length && !format.positions.includes(participant.position)) {
      return 'Assign a valid player position from this event';
    }
    const compatibleRoles = format.positionRoles?.find(({ position }) => position === participant.position)?.roles;
    if (compatibleRoles?.length && !compatibleRoles.includes(participant.role)) {
      return `${participant.position} is not compatible with the selected ${participant.role} role`;
    }
    if (format.specializations?.length && !format.specializations.includes(participant.specialization)) {
      return 'Assign a valid player specialization from this event';
    }
  }

  if (format.formations?.length) {
    const formation = format.formations.find(({ name }) => name === lineup?.formation);
    if (!formation) return 'Select a supported formation for this event';
    const actualPositions = new Map();
    for (const participant of starterParticipants) {
      actualPositions.set(participant.position, (actualPositions.get(participant.position) || 0) + 1);
    }
    const expectedPositions = new Map(formation.positions.map(({ position, count }) => [position, count]));
    if (actualPositions.size !== expectedPositions.size
      || [...expectedPositions].some(([position, count]) => actualPositions.get(position) !== count)) {
      return `Player positions must match the ${formation.name} formation`;
    }
  } else if (lineup?.formation) {
    return 'This event does not use a formation';
  }

  if (Number(format.goalkeeperCount) > 0) {
    const goalkeepers = starterParticipants.filter(({ position }) => position === 'GK').length;
    if (goalkeepers !== Number(format.goalkeeperCount)) {
      return `Select exactly ${format.goalkeeperCount} goalkeeper(s) in the starting lineup`;
    }
  }

  if (format.eventType === 'relay') {
    const orders = starterParticipants.map(({ relayOrder }) => Number(relayOrder)).sort((a, b) => a - b);
    if (orders.length !== expectedStarters
      || orders.some((order, index) => !Number.isInteger(order) || order !== index + 1)) {
      return `Assign each starter a unique relay order from 1 to ${expectedStarters}`;
    }
  }

  if (['male', 'female'].includes(format.genderEligibility)) {
    for (const participant of starterParticipants) {
      const member = byId.get(String(participant.id));
      if (normalizeGender(participant.gender || member?.gender) !== format.genderEligibility) {
        return `All starters must meet this event's ${format.genderEligibility} eligibility`;
      }
    }
  }
  if (format.genderEligibility === 'mixed') {
    const actual = new Map();
    for (const participant of starterParticipants) {
      const member = byId.get(String(participant.id));
      const gender = normalizeGender(participant.gender || member?.gender);
      if (!gender) return 'Set every starter’s gender in their profile or guest roster entry';
      actual.set(gender, (actual.get(gender) || 0) + 1);
    }
    const requiredComposition = format.mixedComposition?.length
      ? new Map(format.mixedComposition.map(({ gender, count }) => [gender, count]))
      : new Map([['male', 1], ['female', 1]]);
    if (actual.size !== requiredComposition.size
      || [...requiredComposition].some(([gender, count]) => actual.get(gender) !== count)) {
      return 'Starting player genders do not match this event’s required composition';
    }
  }

  return null;
};
