import Registration from '../models/Registration.js';
import SportConfiguration from '../models/SportConfiguration.js';
import Tournament from '../models/Tournament.js';
import { defaultSportsCatalog } from '../data/sportsCatalog.js';

const normalize = (value) => typeof value === 'string' ? value.trim().toLowerCase() : '';

const isEmpty = (value) => value === undefined || value === null
  || (typeof value === 'string' && !value.trim());

const isLegacyKeyAbsent = (value) => value === undefined || value === null;

const classifyTournamentSportKey = (value) => {
  if (isLegacyKeyAbsent(value)) return { kind: 'missing' };
  if (typeof value !== 'string') return { kind: 'malformed', value };
  if (!value.trim()) return { kind: 'malformed', value };
  return { kind: 'explicit', value: normalize(value) };
};

const legacySpecializationMappings = [
  { legacyValue: '10m Air Rifle', weaponCategory: 'Rifle', disciplineKey: '10m-air-rifle' },
  { legacyValue: '50m Rifle 3 Positions', weaponCategory: 'Rifle', disciplineKey: '50m-rifle-3-positions' },
  { legacyValue: '10m Air Pistol', weaponCategory: 'Pistol', disciplineKey: '10m-air-pistol' },
  { legacyValue: '25m Pistol', weaponCategory: 'Pistol', disciplineKey: '25m-pistol' },
  { legacyValue: '25m Rapid Fire Pistol', weaponCategory: 'Pistol', disciplineKey: '25m-rapid-fire-pistol' },
];

const addReviewItem = (review, reviewKeys, item) => {
  const key = JSON.stringify(item);
  if (!reviewKeys.has(key)) {
    reviewKeys.add(key);
    review.push(item);
  }
};

const formatReview = (configuration, format, specialization, reason) => ({
  collection: 'sportconfigurations',
  documentId: String(configuration._id),
  formatKey: format?.key || '',
  specialization,
  reason,
});

const buildLegacyMap = (sport) => {
  const disciplinesByKey = new Map(sport.formats.flatMap(({ disciplines = [] }) => disciplines)
    .map((discipline) => [discipline.key, discipline]));
  const byValue = new Map();
  for (const mapping of legacySpecializationMappings) {
    const discipline = disciplinesByKey.get(mapping.disciplineKey);
    if (!discipline
      || discipline.name !== mapping.legacyValue
      || discipline.weaponCategory !== mapping.weaponCategory) {
      throw new Error(`Legacy shooting mapping no longer matches catalog discipline "${mapping.disciplineKey}".`);
    }
    const value = normalize(mapping.legacyValue);
    if (byValue.has(value)) throw new Error(`Duplicate legacy shooting mapping for "${mapping.legacyValue}".`);
    byValue.set(value, {
      ...mapping,
      disciplineName: discipline.name,
    });
  }
  return byValue;
};

const reviewUnmapped = (review, reviewKeys, {
  collection,
  documentId,
  tournamentId,
  formatKey,
  specialization,
  categories,
}) => {
  const normalized = normalize(specialization);
  const ambiguous = categories.some((category) => normalize(category) === normalized);
  addReviewItem(review, reviewKeys, {
    collection,
    documentId: String(documentId),
    ...(tournamentId ? { tournamentId: String(tournamentId) } : {}),
    ...(formatKey ? { formatKey } : {}),
    specialization,
    reason: ambiguous
      ? 'Weapon category alone does not identify a unique discipline.'
      : 'No exact canonical discipline match; preserved for manual review.',
  });
};

const mergeFormatConfiguration = ({
  configuration,
  format,
  defaults,
  legacyMap,
  categories,
  review,
  reviewKeys,
  configSpecializationsMapped,
}) => {
  const mappedValues = new Set();
  const mappedDisciplines = [];
  let conflictFound = false;
  const specializations = format.specializations === undefined ? [] : format.specializations;

  if (Array.isArray(specializations)) {
    for (const specialization of specializations) {
      if (typeof specialization !== 'string' || !specialization.trim()) {
        addReviewItem(review, reviewKeys, formatReview(
          configuration,
          format,
          specialization,
          'Malformed legacy specialization; preserved for manual review.'
        ));
        continue;
      }
      const mapping = legacyMap.get(normalize(specialization));
      if (!mapping) {
        reviewUnmapped(review, reviewKeys, {
          collection: 'sportconfigurations',
          documentId: configuration._id,
          formatKey: format.key,
          specialization,
          categories,
        });
        continue;
      }
      if (!mappedValues.has(normalize(specialization))) {
        mappedValues.add(normalize(specialization));
        mappedDisciplines.push(mapping);
      }
    }
  } else if (format.specializations !== undefined) {
    addReviewItem(review, reviewKeys, formatReview(
      configuration,
      format,
      format.specializations,
      'Legacy specializations field is not an array; preserved for manual review.'
    ));
  }

  const set = {};
  const mergeList = (field, baseValues, keyField) => {
    const current = format[field];
    const invalidEntry = Array.isArray(current) && current.some((value) => (
      keyField
        ? !value || typeof value !== 'object' || typeof value.key !== 'string'
          || typeof value.name !== 'string' || typeof value.weaponCategory !== 'string'
        : typeof value !== 'string'
    ));
    if ((current !== undefined && !Array.isArray(current)) || invalidEntry) {
      addReviewItem(review, reviewKeys, formatReview(
        configuration,
        format,
        current,
        `${field} field is malformed; preserved without modification.`
      ));
      return;
    }
    const values = current === undefined ? [] : [...current];
    const knownKeys = new Set(values.map((value) => keyField ? value?.[keyField] : value));
    const append = (value) => {
      const key = keyField ? value?.[keyField] : value;
      if (!knownKeys.has(key)) {
        values.push(value);
        knownKeys.add(key);
      }
    };

    for (const value of baseValues || []) append(value);
    if (keyField) {
      for (const mapping of mappedDisciplines) {
        const existing = values.find(({ key }) => key === mapping.disciplineKey);
        if (existing) {
          if (existing.weaponCategory !== mapping.weaponCategory) {
            conflictFound = true;
            addReviewItem(review, reviewKeys, formatReview(
              configuration,
              format,
              mapping.legacyValue,
              `Existing discipline ${mapping.disciplineKey} has a conflicting weapon category; preserved.`
            ));
          }
          if (normalize(existing.name) !== normalize(mapping.disciplineName)) {
            conflictFound = true;
            addReviewItem(review, reviewKeys, formatReview(
              configuration,
              format,
              mapping.legacyValue,
              `Existing discipline ${mapping.disciplineKey} has a conflicting name "${existing.name}"; canonical name "${mapping.disciplineName}" was not applied.`
            ));
          }
          continue;
        }
        append({
          key: mapping.disciplineKey,
          name: mapping.disciplineName,
          weaponCategory: mapping.weaponCategory,
        });
      }
    } else {
      for (const mapping of mappedDisciplines) append(mapping.weaponCategory);
    }

    if (current === undefined || JSON.stringify(current) !== JSON.stringify(values)) {
      set[`formats.${format.index}.${field}`] = values;
    }
  };

  mergeList('weaponCategories', defaults.weaponCategories, null);
  mergeList('disciplines', defaults.disciplines, 'key');
  const finalCategories = set[`formats.${format.index}.weaponCategories`] || format.weaponCategories;
  const finalDisciplines = set[`formats.${format.index}.disciplines`] || format.disciplines;
  if (Array.isArray(finalCategories) && Array.isArray(finalDisciplines)) {
    for (const mapping of mappedDisciplines) {
      if (finalCategories.includes(mapping.weaponCategory)
        && finalDisciplines.some(({ key, weaponCategory }) => (
          key === mapping.disciplineKey && weaponCategory === mapping.weaponCategory
        ))) {
        configSpecializationsMapped.add(`${format.index}:${normalize(mapping.legacyValue)}`);
      }
    }
  }

  if (conflictFound) return {};
  return set;
};

const registrationMissingField = (field) => ({
  $or: [
    { [field]: { $exists: false } },
    { [field]: null },
    { [field]: '' },
  ],
});

export const migrateShootingConfigurations = async ({ dryRun = false } = {}) => {
  const defaultSport = defaultSportsCatalog.find(({ key }) => key === 'rifle-pistol-shooting');
  if (!defaultSport) throw new Error('Default shooting configuration is unavailable.');

  const legacyMap = buildLegacyMap(defaultSport);
  const categoryValues = defaultSport.formats.flatMap(({ weaponCategories = [] }) => weaponCategories);
  const defaultsByFormat = new Map(defaultSport.formats.map((format) => [format.key, format]));
  const configurations = await SportConfiguration.collection.find({ key: defaultSport.key }).toArray();
  const review = [];
  const reviewKeys = new Set();
  const configSpecializationsMapped = new Set();
  let modified = 0;
  let wouldChangeConfigurations = 0;
  let alreadyCorrectConfigurations = 0;

  for (const configuration of configurations) {
    if (typeof configuration.name !== 'string'
      || normalize(configuration.name) !== normalize(defaultSport.name)) {
      addReviewItem(review, reviewKeys, {
        collection: 'sportconfigurations',
        documentId: String(configuration._id),
        reason: 'Canonical shooting sport key conflicts with the stored sport name; configuration was preserved for manual review.',
      });
      continue;
    }
    if (!Array.isArray(configuration.formats)) {
      addReviewItem(review, reviewKeys, {
        collection: 'sportconfigurations',
        documentId: String(configuration._id),
        specialization: configuration.formats,
        reason: 'Formats field is malformed; configuration was not modified.',
      });
      continue;
    }

    const set = {};
    for (let index = 0; index < configuration.formats.length; index += 1) {
      const format = configuration.formats[index];
      if (!format || typeof format !== 'object' || Array.isArray(format)) {
        addReviewItem(review, reviewKeys, {
          collection: 'sportconfigurations',
          documentId: String(configuration._id),
          formatKey: '',
          specialization: format,
          reason: 'Malformed event format; preserved without modification.',
        });
        continue;
      }
      if (typeof format.key !== 'string' || !format.key.trim()) {
        addReviewItem(review, reviewKeys, formatReview(
          configuration,
          format,
          format.key,
          'Event format key is malformed; preserved without modification.'
        ));
        continue;
      }
      const defaults = defaultsByFormat.get(format.key);
      if (!defaults) {
        addReviewItem(review, reviewKeys, formatReview(
          configuration,
          format,
          format.specializations,
          'Unsupported shooting format key; preserved for manual review.'
        ));
        continue;
      }
      Object.assign(set, mergeFormatConfiguration({
        configuration,
        format: { ...format, index },
        defaults,
        legacyMap,
        categories: categoryValues,
        review,
        reviewKeys,
        configSpecializationsMapped,
      }));
    }

    if (Object.keys(set).length) {
      wouldChangeConfigurations += 1;
      if (dryRun) continue;
      const versionFilter = Object.prototype.hasOwnProperty.call(configuration, 'configVersion')
        ? { configVersion: configuration.configVersion }
        : { configVersion: { $exists: false } };
      const result = await SportConfiguration.collection.updateOne(
        { _id: configuration._id, ...versionFilter },
        { $set: set, $inc: { configVersion: 1 } },
      );
      if (result.matchedCount !== 1) {
        addReviewItem(review, reviewKeys, {
          collection: 'sportconfigurations',
          documentId: String(configuration._id),
          reason: 'Configuration changed during migration; skipped to avoid overwriting concurrent edits.',
        });
      } else {
        modified += 1;
      }
    } else {
      alreadyCorrectConfigurations += 1;
    }
  }

  const tournaments = await Tournament.collection.find({}).toArray();
  const eligibleTournaments = [];
  const legacyNameConfigurations = await SportConfiguration.collection.find({
    name: defaultSport.name,
  }).toArray();
  const legacyNameMatches = legacyNameConfigurations.filter((configuration) => (
    typeof configuration.name === 'string'
    && normalize(configuration.name) === normalize(defaultSport.name)
  ));
  const uniqueLegacyNameConfiguration = legacyNameMatches.length === 1
    && typeof legacyNameMatches[0].key === 'string'
    && normalize(legacyNameMatches[0].key) === normalize(defaultSport.key)
    && normalize(legacyNameMatches[0].name) === normalize(defaultSport.name)
      ? legacyNameMatches[0]
      : null;
  for (const tournament of tournaments) {
    const keyClassification = classifyTournamentSportKey(tournament.sportConfigKey);
    const normalizedSportName = normalize(tournament.sport);
    const normalizedShootingName = normalize(defaultSport.name);

    if (keyClassification.kind === 'malformed') {
      addReviewItem(review, reviewKeys, {
        collection: 'tournaments',
        documentId: String(tournament._id),
        sportConfigKey: tournament.sportConfigKey,
        sportName: tournament.sport,
        reason: 'Malformed sportConfigKey; blank, whitespace-only, or non-string values are rejected and preserved for manual review.',
      });
      continue;
    }
    if (keyClassification.kind === 'explicit') {
      const normalizedKey = keyClassification.value;
      if (normalizedKey !== normalize(defaultSport.key)) {
        if (normalizedSportName === normalizedShootingName) {
          addReviewItem(review, reviewKeys, {
            collection: 'tournaments',
            documentId: String(tournament._id),
            sportConfigKey: tournament.sportConfigKey,
            sportName: tournament.sport,
            reason: 'Explicit non-shooting sport key conflicts with the shooting tournament sport name; tournament and registrations preserved for manual review.',
          });
        } else {
          addReviewItem(review, reviewKeys, {
            collection: 'tournaments',
            documentId: String(tournament._id),
            sportConfigKey: tournament.sportConfigKey,
            sportName: tournament.sport,
            reason: 'Invalid non-shooting sport key; tournament and registrations preserved for manual review.',
          });
        }
        continue;
      }
      if (normalizedSportName && normalizedSportName !== normalizedShootingName) {
        addReviewItem(review, reviewKeys, {
          collection: 'tournaments',
          documentId: String(tournament._id),
          sportConfigKey: tournament.sportConfigKey,
          sportName: tournament.sport,
          reason: 'Explicit shooting sport key conflicts with the tournament sport name; tournament and registrations preserved for manual review.',
        });
        continue;
      }
    } else if (normalizedSportName !== normalizedShootingName) {
      continue;
    } else {
      if (legacyNameMatches.length === 0) {
        addReviewItem(review, reviewKeys, {
          collection: 'tournaments',
          documentId: String(tournament._id),
          sportConfigKey: tournament.sportConfigKey,
          sportName: tournament.sport,
          reason: 'Legacy-name fallback found zero canonical shooting sport configurations; tournament and registrations preserved for manual review.',
        });
        continue;
      }
      if (legacyNameMatches.length > 1) {
        addReviewItem(review, reviewKeys, {
          collection: 'tournaments',
          documentId: String(tournament._id),
          sportConfigKey: tournament.sportConfigKey,
          sportName: tournament.sport,
          reason: 'Legacy-name fallback is ambiguous because multiple sport configurations have the canonical shooting name; tournament and registrations preserved for manual review.',
        });
        continue;
      }
      if (!uniqueLegacyNameConfiguration) {
        addReviewItem(review, reviewKeys, {
          collection: 'tournaments',
          documentId: String(tournament._id),
          sportConfigKey: tournament.sportConfigKey,
          sportName: tournament.sport,
          reason: 'Legacy-name fallback did not resolve to exactly one valid canonical shooting configuration; tournament and registrations preserved for manual review.',
        });
        continue;
      }
    }
    eligibleTournaments.push(tournament);
  }
  const tournamentIds = eligibleTournaments.map(({ _id }) => _id);
  const registrations = tournamentIds.length
    ? await Registration.collection.find({ tournament: { $in: tournamentIds }, specialization: { $exists: true } }).toArray()
    : [];
  let registrationsModified = 0;
  let registrationsWouldChange = 0;
  let registrationsAlreadyCorrect = 0;
  let staleRegistrations = 0;

  for (const registration of registrations) {
    const specialization = registration.specialization;
    if (typeof specialization !== 'string') {
      addReviewItem(review, reviewKeys, {
        collection: 'registrations',
        documentId: String(registration._id),
        tournamentId: String(registration.tournament),
        specialization,
        reason: 'Malformed legacy specialization; preserved for manual review.',
      });
      continue;
    }
    if (!specialization.trim()) continue;

    const mapping = legacyMap.get(normalize(specialization));
    if (!mapping) {
      reviewUnmapped(review, reviewKeys, {
        collection: 'registrations',
        documentId: registration._id,
        tournamentId: registration.tournament,
        specialization,
        categories: categoryValues,
      });
      continue;
    }

    const categoryMatches = isEmpty(registration.weaponCategory)
      || (typeof registration.weaponCategory === 'string'
        && normalize(registration.weaponCategory) === normalize(mapping.weaponCategory));
    const disciplineMatches = isEmpty(registration.disciplineKey)
      || (typeof registration.disciplineKey === 'string'
        && normalize(registration.disciplineKey) === normalize(mapping.disciplineKey));
    if (!categoryMatches || !disciplineMatches) {
      addReviewItem(review, reviewKeys, {
        collection: 'registrations',
        documentId: String(registration._id),
        tournamentId: String(registration.tournament),
        specialization,
        reason: 'Existing weapon category or discipline conflicts with the exact legacy mapping; preserved.',
      });
      continue;
    }

    const set = {};
    const missingConditions = [];
    if (isEmpty(registration.weaponCategory)) {
      set.weaponCategory = mapping.weaponCategory;
      missingConditions.push(registrationMissingField('weaponCategory'));
    }
    if (isEmpty(registration.disciplineKey)) {
      set.disciplineKey = mapping.disciplineKey;
      missingConditions.push(registrationMissingField('disciplineKey'));
    }
    if (!Object.keys(set).length) {
      registrationsAlreadyCorrect += 1;
      continue;
    }
    registrationsWouldChange += 1;
    if (dryRun) continue;

    const result = await Registration.collection.updateOne({
      _id: registration._id,
      tournament: registration.tournament,
      specialization,
      $and: missingConditions,
    }, { $set: set });
    if (result.modifiedCount === 1) {
      registrationsModified += 1;
    } else {
      staleRegistrations += 1;
      addReviewItem(review, reviewKeys, {
        collection: 'registrations',
        documentId: String(registration._id),
        tournamentId: String(registration.tournament),
        specialization,
        reason: 'Registration changed during migration; skipped to avoid overwriting concurrent edits.',
      });
    }
  }

  return {
    dryRun,
    totalInspected: configurations.length + tournaments.length + registrations.length,
    eligibleRecords: eligibleTournaments.length + configSpecializationsMapped.size,
    matched: configurations.length,
    modified,
    wouldChangeConfigurations,
    alreadyCorrectConfigurations,
    wouldChangeRegistrations: registrationsWouldChange,
    alreadyCorrectRegistrations: registrationsAlreadyCorrect,
    staleRecords: staleRegistrations,
    registrationsMatched: registrations.length,
    registrationsModified,
    mappedConfigurationSpecializations: configSpecializationsMapped.size,
    review,
  };
};
