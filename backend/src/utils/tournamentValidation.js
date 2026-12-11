import mongoose from 'mongoose';

export const httpError = (status, message) => Object.assign(new Error(message), { status });

export const TOURNAMENT_STATUSES = ['draft', 'open', 'closed', 'live', 'completed', 'cancelled'];
export const REGISTRATION_TYPES = ['Team', 'Individual'];

const MAX_TEXT = 160;
const MAX_DESCRIPTION = 2000;
const MAX_IMAGE = 4_000_000; // matches the compressed-image budget used client-side

const isPlainObject = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

const parseText = (value, { field, required = false, max = MAX_TEXT, allowEmpty = true }) => {
  if (value === undefined || value === null) {
    if (required) throw httpError(400, `${field} is required`);
    return undefined;
  }
  if (typeof value !== 'string') throw httpError(400, `${field} must be text`);
  const trimmed = value.trim();
  if (required && !trimmed) throw httpError(400, `${field} is required`);
  if (!trimmed && !allowEmpty) throw httpError(400, `${field} cannot be blank`);
  if (trimmed.length > max) throw httpError(400, `${field} is too long`);
  return trimmed;
};

// Parse a date from either an ISO date string (YYYY-MM-DD) or a full ISO datetime.
// Returns a Date or `undefined` when the field is absent.
export const parseOptionalDate = (value, field) => {
  if (value === undefined || value === null || value === '') return undefined;
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) throw httpError(400, `${field} must be a valid date`);
    return value;
  }
  if (typeof value !== 'string' || value.length > 40) {
    throw httpError(400, `${field} must be a valid date`);
  }
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) throw httpError(400, `${field} must be a valid date`);
  return parsed;
};

const parseNonNegativeInteger = (value, field, { min = 0, required = false } = {}) => {
  if (value === undefined || value === null || value === '') {
    if (required) throw httpError(400, `${field} is required`);
    return undefined;
  }
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < min) {
    throw httpError(400, `${field} must be a whole number of at least ${min}`);
  }
  return parsed;
};

const parseFee = (value, field) => {
  if (value === undefined || value === null || value === '') return undefined;
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < 0) {
    throw httpError(400, `${field} cannot be negative`);
  }
  // Store currency to two decimal places, in the same unit the public UI displays.
  return Math.round(parsed * 100) / 100;
};

// ---------------------------------------------------------------------------
// Sub-resource validators
// ---------------------------------------------------------------------------

const validateTeam = (team, { required }) => {
  if (team === undefined || team === null || team === '') {
    if (required) throw httpError(400, 'A valid turf is required for this tournament');
    return undefined;
  }
  if (typeof team !== 'string' || !mongoose.isValidObjectId(team)) {
    throw httpError(400, 'A valid turf is required for this tournament');
  }
  return team;
};

const EVENT_OVERRIDE_NUMBER_FIELDS = new Map([
  ['capacity', 0],
  ['teamSize', 1],
  ['minimumPlayers', 1],
  ['maximumPlayers', 1],
  ['startingPlayers', 1],
  ['squadSize', 1],
  ['substitutes', 0],
  ['reserves', 0],
  ['goalkeeperCount', 0],
]);
const EVENT_OVERRIDE_FIELDS = new Set([
  ...EVENT_OVERRIDE_NUMBER_FIELDS.keys(),
  'entryFee', 'captainRequired', 'genderEligibility', 'mixedComposition',
  'roles', 'positions', 'specializations', 'formations', 'partnerConfirmationRequired',
  'positionRoles', 'specializationRequired',
  'weaponCategories', 'disciplines',
  'ageCategoryKey',
]);

const parseStringList = (value, field) => {
  if (!Array.isArray(value) || value.length > 100
    || value.some((item) => typeof item !== 'string' || !item.trim() || item.trim().length > 80)) {
    throw httpError(400, `${field} must be a list of non-empty text values`);
  }
  return value.map((item) => item.trim());
};

const parseEventOverrides = (value) => {
  if (!isPlainObject(value) || Object.keys(value).length > 50) {
    throw httpError(400, 'Event overrides must be an object with at most 50 events');
  }
  const parsed = {};
  for (const [key, settings] of Object.entries(value)) {
    if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(key) || !isPlainObject(settings)) {
      throw httpError(400, 'Event override keys and values are invalid');
    }
    const unsupported = Object.keys(settings).find((field) => !EVENT_OVERRIDE_FIELDS.has(field));
    if (unsupported) throw httpError(400, `Unsupported event override field: ${unsupported}`);
    const output = {};
    for (const [field, minimum] of EVENT_OVERRIDE_NUMBER_FIELDS) {
      if (settings[field] === undefined) continue;
      const parsedNumber = parseNonNegativeInteger(settings[field], field, { min: minimum });
      output[field] = parsedNumber;
    }
    if (settings.entryFee !== undefined) output.entryFee = parseFee(settings.entryFee, 'Event entry fee');
    if (settings.ageCategoryKey !== undefined) {
      output.ageCategoryKey = parseText(settings.ageCategoryKey, { field: 'Age category key', max: 80 }) || '';
    }
    for (const field of ['captainRequired', 'partnerConfirmationRequired', 'specializationRequired']) {
      if (settings[field] !== undefined) {
        if (typeof settings[field] !== 'boolean') throw httpError(400, `${field} must be a boolean`);
        output[field] = settings[field];
      }
    }
    if (settings.genderEligibility !== undefined) {
      if (!['open', 'male', 'female', 'mixed'].includes(settings.genderEligibility)) {
        throw httpError(400, 'Event gender eligibility is invalid');
      }
      output.genderEligibility = settings.genderEligibility;
    }
    for (const field of ['roles', 'positions', 'specializations', 'weaponCategories']) {
      if (settings[field] !== undefined) output[field] = parseStringList(settings[field], field);
    }
    if (settings.disciplines !== undefined) {
      if (!Array.isArray(settings.disciplines) || settings.disciplines.length > 100
        || settings.disciplines.some((item) => !isPlainObject(item)
          || typeof item.key !== 'string'
          || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(item.key)
          || typeof item.name !== 'string'
          || !item.name.trim()
          || typeof item.weaponCategory !== 'string'
          || !item.weaponCategory.trim())) {
        throw httpError(400, 'Shooting disciplines are invalid');
      }
      const categories = new Set(settings.weaponCategories || []);
      output.disciplines = settings.disciplines.map(({ key, name, weaponCategory }) => {
        const category = weaponCategory.trim();
        if (categories.size && !categories.has(category)) {
          throw httpError(400, `${category} is not included in this event’s weapon categories`);
        }
        return { key: key.trim(), name: name.trim(), weaponCategory: category };
      });
    }
    if (settings.positionRoles !== undefined) {
      if (!Array.isArray(settings.positionRoles) || settings.positionRoles.length > 100
        || settings.positionRoles.some((item) => !isPlainObject(item)
          || typeof item.position !== 'string'
          || !item.position.trim()
          || !Array.isArray(item.roles)
          || item.roles.length > 20
          || item.roles.some((role) => typeof role !== 'string' || !role.trim() || role.trim().length > 80))) {
        throw httpError(400, 'Position role compatibility rules are invalid');
      }
      output.positionRoles = settings.positionRoles.map(({ position, roles }) => ({
        position: position.trim(),
        roles: [...new Set(roles.map((role) => role.trim()))],
      }));
    }
    if (settings.mixedComposition !== undefined) {
      if (!Array.isArray(settings.mixedComposition) || settings.mixedComposition.length > 10
        || settings.mixedComposition.some((item) => !isPlainObject(item)
          || !['male', 'female', 'other'].includes(item.gender)
          || !Number.isInteger(item.count)
          || item.count < 1)) {
        throw httpError(400, 'Mixed-event composition is invalid');
      }
      output.mixedComposition = settings.mixedComposition.map(({ gender, count }) => ({ gender, count }));
    }
    if (settings.formations !== undefined) {
      if (!Array.isArray(settings.formations) || settings.formations.length > 50) {
        throw httpError(400, 'Formations must be a list of at most 50 items');
      }
      output.formations = settings.formations.map((formation) => {
        if (!isPlainObject(formation) || typeof formation.name !== 'string'
          || !formation.name.trim() || !Array.isArray(formation.positions)
          || formation.positions.length > 30) {
          throw httpError(400, 'Formation details are invalid');
        }
        return {
          name: formation.name.trim().slice(0, 80),
          positions: formation.positions.map((position) => {
            if (!isPlainObject(position) || typeof position.position !== 'string'
              || !position.position.trim() || !Number.isInteger(position.count) || position.count < 1) {
              throw httpError(400, 'Formation positions are invalid');
            }
            return { position: position.position.trim().slice(0, 80), count: position.count };
          }),
        };
      });
    }
    if (output.minimumPlayers && output.maximumPlayers && output.minimumPlayers > output.maximumPlayers) {
      throw httpError(400, `Event ${key} minimum players cannot exceed maximum players`);
    }
    parsed[key] = output;
  }
  return parsed;
};

// ---------------------------------------------------------------------------
// Tournament payload validator
// ---------------------------------------------------------------------------
// `partial` = true for PATCH-style updates where absent fields keep their value.
// Only the explicit allow-list of fields is accepted; anything else is rejected
// so client-submitted surprises (status, fee overrides, organizer ids) never
// reach the database.
export const validateTournamentPayload = (body, { partial = false } = {}) => {
  if (!isPlainObject(body)) throw httpError(400, 'Tournament payload must be an object');
  const allowed = new Set([
    'name', 'sport', 'sportConfigKey', 'selectedEventKeys', 'eventOverrides',
    'city', 'format', 'registrationType', 'teamCapacity', 'teamSize',
    'entryFee', 'prizePool', 'description', 'image', 'status', 'registrationStart',
    'registrationDeadline', 'startDate', 'endDate', 'turf',
    // Accepted-and-ignored aliases used by the admin form so the existing UI keeps
    // working without duplicating a second source of truth.
    'venueId', 'maxTeams',
  ]);
  for (const key of Object.keys(body)) {
    if (!allowed.has(key)) throw httpError(400, `Unsupported tournament field: ${key}`);
  }

  const output = {};
  if (!partial || body.name !== undefined) output.name = parseText(body.name, { field: 'Name', required: true });
  if (!partial || body.sport !== undefined) output.sport = parseText(body.sport, { field: 'Sport', required: true });
  if (body.sportConfigKey !== undefined) {
    const key = parseText(body.sportConfigKey, { field: 'Sport configuration key', max: 80, allowEmpty: false });
    if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/i.test(key)) throw httpError(400, 'Sport configuration key is invalid');
    output.sportConfigKey = key.toLowerCase();
  }
  if (body.selectedEventKeys !== undefined) {
    if (!Array.isArray(body.selectedEventKeys) || body.selectedEventKeys.length < 1 || body.selectedEventKeys.length > 50
      || body.selectedEventKeys.some((key) => typeof key !== 'string' || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/i.test(key))) {
      throw httpError(400, 'Select at least one valid tournament event');
    }
    if (new Set(body.selectedEventKeys.map((key) => key.toLowerCase())).size !== body.selectedEventKeys.length) {
      throw httpError(400, 'Tournament events cannot be duplicated');
    }
    output.selectedEventKeys = body.selectedEventKeys.map((key) => key.toLowerCase());
  }
  if (body.eventOverrides !== undefined) output.eventOverrides = parseEventOverrides(body.eventOverrides);
  if ((output.sportConfigKey || body.sportConfigKey) && body.selectedEventKeys === undefined
    && !partial) {
    throw httpError(400, 'At least one tournament event is required for a configured sport');
  }
  if (!partial || body.city !== undefined) output.city = parseText(body.city, { field: 'City', required: true });
  if (body.format !== undefined) output.format = parseText(body.format, { field: 'Format' }) || 'Knockout';
  if (body.prizePool !== undefined) output.prizePool = parseText(body.prizePool, { field: 'Prize pool' }) || '';
  if (body.description !== undefined) output.description = parseText(body.description, { field: 'Description', max: MAX_DESCRIPTION }) || '';
  if (body.image !== undefined) {
    output.image = parseText(body.image, { field: 'Image', max: MAX_IMAGE }) || '';
  }
  if (!partial || body.registrationType !== undefined) {
    const registrationType = body.registrationType ?? 'Team';
    if (!REGISTRATION_TYPES.includes(registrationType)) {
      throw httpError(400, 'Registration type must be Team or Individual');
    }
    output.registrationType = registrationType;
  }

  const capacity = parseNonNegativeInteger(body.teamCapacity ?? body.maxTeams, 'Tournament capacity', { min: 0 });
  if (capacity !== undefined) output.teamCapacity = capacity;
  const teamSize = parseNonNegativeInteger(body.teamSize, 'Team size', { min: 1 });
  if (teamSize !== undefined) output.teamSize = teamSize;
  const fee = parseFee(body.entryFee, 'Registration fee');
  if (fee !== undefined) output.entryFee = fee;

  if (body.status !== undefined) {
    if (!TOURNAMENT_STATUSES.includes(body.status)) {
      throw httpError(400, 'Tournament status is invalid');
    }
    output.status = body.status;
  }

  const registrationStart = parseOptionalDate(body.registrationStart, 'Registration start');
  if (registrationStart !== undefined) output.registrationStart = registrationStart;
  const registrationDeadline = parseOptionalDate(body.registrationDeadline, 'Registration deadline');
  if (registrationDeadline !== undefined) output.registrationDeadline = registrationDeadline;
  const startDate = parseOptionalDate(body.startDate, 'Tournament start date');
  if (startDate !== undefined) output.startDate = startDate;
  const endDate = parseOptionalDate(body.endDate, 'Tournament end date');
  if (endDate !== undefined) output.endDate = endDate;
  const turf = validateTeam(body.turf ?? body.venueId, { required: !partial });
  if (turf !== undefined) output.turf = turf;

  // Cross-field ordering checks. When a field is partial the caller merges with
  // the existing record first; we re-check on the merged document.
  const effectiveStart = output.startDate;
  const effectiveEnd = output.endDate;
  if (effectiveStart && effectiveEnd && effectiveEnd < effectiveStart) {
    throw httpError(400, 'Tournament end date must be on or after the start date');
  }
  const effectiveRegStart = output.registrationStart;
  const effectiveDeadline = output.registrationDeadline;
  if (effectiveRegStart && effectiveDeadline && effectiveDeadline < effectiveRegStart) {
    throw httpError(400, 'Registration deadline must be on or after the registration start');
  }
  const registrationCloses = effectiveDeadline || effectiveRegStart;
  if (registrationCloses && effectiveStart && effectiveStart <= registrationCloses) {
    throw httpError(400, 'Registration must close before the tournament starts');
  }

  if (!partial) {
    if (!output.startDate) throw httpError(400, 'Tournament start date is required');
    output.teamCapacity = output.teamCapacity ?? 0;
    output.teamSize = output.teamSize ?? 1;
    output.entryFee = output.entryFee ?? 0;
    output.status = output.status ?? 'draft';
  }

  // A team tournament must carry a configured, non-zero fee before it is published.
  if (!output.sportConfigKey && output.registrationType === 'Team'
    && ['open', 'closed', 'live'].includes(output.status ?? '')
    && (output.entryFee ?? 0) <= 0) {
    throw httpError(400, 'A registration fee greater than 0 is required for team tournaments');
  }

  return output;
};

// Re-validate ordering after merging a partial update onto an existing document.
export const assertTournamentOrdering = (tournament) => {
  const { registrationStart, registrationDeadline, startDate, endDate } = tournament;
  if (startDate && endDate && endDate < startDate) {
    throw httpError(400, 'Tournament end date must be on or after the start date');
  }
  if (registrationStart && registrationDeadline && registrationDeadline < registrationStart) {
    throw httpError(400, 'Registration deadline must be on or after the registration start');
  }
  const registrationCloses = registrationDeadline || registrationStart;
  if (registrationCloses && startDate && startDate <= registrationCloses) {
    throw httpError(400, 'Registration must close before the tournament starts');
  }
};
