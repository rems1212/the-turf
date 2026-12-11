import { httpError } from './tournamentValidation.js';

export const INVALID_EVENT_CONFIGURATION_MESSAGE = 'This tournament event is missing valid configuration. Ask an administrator to correct it using an approved historical source before registering.';

const isRecord = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const isIntegerAtLeast = (value, minimum) => Number.isInteger(value) && value >= minimum;
const isStringList = (value) => Array.isArray(value)
  && value.every((item) => typeof item === 'string' && Boolean(item.trim()));

const invalidConfiguration = () => {
  throw httpError(400, INVALID_EVENT_CONFIGURATION_MESSAGE);
};

export const validateTournamentEventConfiguration = (event) => {
  const snapshot = event?.configurationSnapshot;
  if (!isRecord(snapshot) || Object.keys(snapshot).length === 0) invalidConfiguration();
  if (!isRecord(snapshot.format)) invalidConfiguration();

  if (snapshot.sportKey !== undefined
    && (typeof snapshot.sportKey !== 'string' || !snapshot.sportKey.trim())) {
    invalidConfiguration();
  }

  const format = snapshot.format;
  if (typeof event.key !== 'string' || !event.key.trim()
    || format.key !== event.key
    || !['Team', 'Individual'].includes(event.registrationType)
    || format.registrationType !== event.registrationType
    || !['team', 'individual', 'doubles', 'relay', 'mixed-team'].includes(event.eventType)
    || format.eventType !== event.eventType
    || !isIntegerAtLeast(format.minimumPlayers, 1)) {
    invalidConfiguration();
  }

  const requiredShape = {
    captainRequired: 'boolean',
    genderEligibility: 'string',
    mixedComposition: 'array',
    roles: 'array',
    positions: 'array',
    positionRoles: 'array',
    specializations: 'array',
    weaponCategories: 'array',
    disciplines: 'array',
    formations: 'array',
    partnerConfirmationRequired: 'boolean',
    specializationRequired: 'boolean',
  };
  for (const [field, type] of Object.entries(requiredShape)) {
    if (type === 'array' ? !Array.isArray(format[field]) : typeof format[field] !== type) {
      invalidConfiguration();
    }
  }
  if (!['open', 'male', 'female', 'mixed'].includes(format.genderEligibility)
    || !['roles', 'positions', 'specializations', 'weaponCategories'].every((field) => isStringList(format[field]))) {
    invalidConfiguration();
  }

  if (format.mixedComposition.some((item) => !isRecord(item)
    || !['male', 'female', 'other'].includes(item.gender)
    || !isIntegerAtLeast(item.count, 1))) {
    invalidConfiguration();
  }
  if (format.positionRoles.some((item) => !isRecord(item)
    || typeof item.position !== 'string'
    || !isStringList(item.roles))) {
    invalidConfiguration();
  }
  if (format.disciplines.some((item) => !isRecord(item)
    || typeof item.key !== 'string'
    || !item.key.trim()
    || typeof item.name !== 'string'
    || !item.name.trim()
    || typeof item.weaponCategory !== 'string'
    || !item.weaponCategory.trim())) {
    invalidConfiguration();
  }
  if (format.formations.some((item) => !isRecord(item)
    || typeof item.name !== 'string'
    || !item.name.trim()
    || !Array.isArray(item.positions)
    || item.positions.some((position) => !isRecord(position)
      || typeof position.position !== 'string'
      || !position.position.trim()
      || !isIntegerAtLeast(position.count, 1)))) {
    invalidConfiguration();
  }

  for (const field of ['maximumPlayers', 'squadSize', 'startingPlayers']) {
    if (format[field] !== undefined && !isIntegerAtLeast(format[field], 1)) invalidConfiguration();
  }
  for (const field of ['substitutes', 'reserves', 'goalkeeperCount']) {
    if (format[field] !== undefined && !isIntegerAtLeast(format[field], 0)) invalidConfiguration();
  }
  if ((format.maximumPlayers !== undefined && format.minimumPlayers > format.maximumPlayers)
    || (format.squadSize !== undefined && format.minimumPlayers > format.squadSize)
    || (format.startingPlayers !== undefined
      && (format.startingPlayers < 1
        || format.startingPlayers > (format.maximumPlayers || format.squadSize || Number.MAX_SAFE_INTEGER)))) {
    invalidConfiguration();
  }

  if (format.ageCategory !== undefined
    && (!isRecord(format.ageCategory)
      || typeof format.ageCategory.label !== 'string'
      || !format.ageCategory.label.trim()
      || (format.ageCategory.minimumAge !== undefined && !isIntegerAtLeast(format.ageCategory.minimumAge, 0))
      || (format.ageCategory.maximumAge !== undefined && !isIntegerAtLeast(format.ageCategory.maximumAge, 0))
      || (format.ageCategory.minimumAge !== undefined
        && format.ageCategory.maximumAge !== undefined
        && format.ageCategory.minimumAge > format.ageCategory.maximumAge))) {
    invalidConfiguration();
  }

  return format;
};
