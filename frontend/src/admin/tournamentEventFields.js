export const EVENT_NUMBER_FIELDS = new Set([
  'capacity', 'entryFee', 'minimumPlayers', 'maximumPlayers', 'startingPlayers',
  'squadSize', 'substitutes', 'reserves', 'goalkeeperCount',
]);

export const EVENT_JSON_FIELDS = new Set([
  'mixedComposition', 'formations', 'positionRoles', 'roles', 'positions', 'specializations',
  'weaponCategories', 'disciplines',
]);

const NUMBER_FIELD_DEFINITIONS = [
  { key: 'capacity', label: 'Event capacity', hint: 'Blank uses the tournament capacity.' },
  { key: 'entryFee', label: 'Event entry fee (₹)', hint: 'Blank uses the tournament entry fee.' },
  { key: 'minimumPlayers', label: 'Minimum participants' },
  { key: 'maximumPlayers', label: 'Maximum participants' },
  { key: 'startingPlayers', label: 'Starting players' },
  { key: 'squadSize', label: 'Maximum squad size' },
  { key: 'substitutes', label: 'Substitutes' },
  { key: 'reserves', label: 'Reserves' },
  { key: 'goalkeeperCount', label: 'Required goalkeepers' },
];

const JSON_FIELD_DEFINITIONS = [
  { key: 'roles', label: 'Player roles override' },
  { key: 'positions', label: 'Player positions override' },
  { key: 'specializations', label: 'Specializations override' },
  { key: 'mixedComposition', label: 'Mixed-team composition override' },
  { key: 'formations', label: 'Formations override' },
  { key: 'positionRoles', label: 'Position-to-role mapping override' },
  { key: 'weaponCategories', label: 'Weapon categories override' },
  { key: 'disciplines', label: 'Shooting disciplines override' },
];

const BOOLEAN_FIELD_DEFINITIONS = [
  { key: 'captainRequired', label: 'Require a captain' },
  { key: 'partnerConfirmationRequired', label: 'Require partner confirmation' },
  { key: 'specializationRequired', label: 'Require a specialization' },
];

const hasOwn = (record, key) => Object.prototype.hasOwnProperty.call(record || {}, key);
const hasConfiguredValue = (record, key) => hasOwn(record, key) && record[key] !== undefined && record[key] !== null;
const hasConfiguredList = (record, key) => (
  Array.isArray(record?.[key]) ? record[key].length > 0 : hasConfiguredValue(record, key)
);

export function getTournamentEventFields(event, override = {}) {
  const hasSquadRules = ['startingPlayers', 'squadSize', 'substitutes', 'reserves']
    .some((key) => hasConfiguredValue(event, key) || hasOwn(override, key));

  return {
    numberFields: NUMBER_FIELD_DEFINITIONS.filter(({ key }) => {
      if (key === 'capacity' || key === 'entryFee') return true;
      if (key === 'maximumPlayers' || key === 'squadSize') {
        return hasConfiguredValue(event, key) || hasOwn(override, key) || hasSquadRules;
      }
      return hasConfiguredValue(event, key) || hasOwn(override, key);
    }),
    showGenderEligibility: hasConfiguredValue(event, 'genderEligibility') || hasOwn(override, 'genderEligibility'),
    jsonFields: JSON_FIELD_DEFINITIONS.filter(({ key }) => (
      hasConfiguredList(event, key)
      || hasOwn(override, key)
      || (key === 'mixedComposition' && event?.genderEligibility === 'mixed')
    )),
    booleanFields: BOOLEAN_FIELD_DEFINITIONS.filter(({ key }) => (
      typeof event?.[key] === 'boolean' || typeof override?.[key] === 'boolean'
    )),
  };
}
