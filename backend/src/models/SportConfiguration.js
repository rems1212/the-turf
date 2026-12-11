import mongoose from 'mongoose';

const compositionSchema = new mongoose.Schema({
  gender: { type: String, required: true, trim: true },
  count: { type: Number, required: true, min: 1, validate: Number.isInteger },
}, { _id: false });

const formationSchema = new mongoose.Schema({
  name: { type: String, required: true, trim: true },
  positions: [{
    position: { type: String, required: true, trim: true },
    count: { type: Number, required: true, min: 1, validate: Number.isInteger },
  }],
}, { _id: false });

const positionRoleSchema = new mongoose.Schema({
  position: { type: String, required: true, trim: true },
  roles: { type: [String], default: [] },
}, { _id: false });

const disciplineSchema = new mongoose.Schema({
  key: { type: String, required: true, trim: true, lowercase: true },
  name: { type: String, required: true, trim: true },
  weaponCategory: { type: String, required: true, trim: true },
}, { _id: false });

const formatSchema = new mongoose.Schema({
  key: { type: String, required: true, trim: true, lowercase: true },
  name: { type: String, required: true, trim: true },
  registrationType: { type: String, enum: ['Team', 'Individual'], required: true },
  eventType: { type: String, enum: ['team', 'individual', 'doubles', 'relay', 'mixed-team'], required: true },
  minimumPlayers: { type: Number, min: 1, validate: Number.isInteger },
  maximumPlayers: { type: Number, min: 1, validate: Number.isInteger },
  startingPlayers: { type: Number, min: 1, validate: Number.isInteger },
  squadSize: { type: Number, min: 1, validate: Number.isInteger },
  substitutes: { type: Number, min: 0, validate: Number.isInteger },
  reserves: { type: Number, min: 0, validate: Number.isInteger },
  captainRequired: { type: Boolean, default: false },
  goalkeeperCount: { type: Number, min: 0, validate: Number.isInteger },
  genderEligibility: { type: String, enum: ['open', 'male', 'female', 'mixed'], default: 'open' },
  mixedComposition: { type: [compositionSchema], default: [] },
  roles: { type: [String], default: [] },
  positions: { type: [String], default: [] },
  positionRoles: { type: [positionRoleSchema], default: [] },
  specializations: { type: [String], default: [] },
  weaponCategories: { type: [String], default: [] },
  disciplines: { type: [disciplineSchema], default: [] },
  formations: { type: [formationSchema], default: [] },
  partnerConfirmationRequired: { type: Boolean, default: false },
  specializationRequired: { type: Boolean, default: false },
}, { _id: false });

const referenceSchema = new mongoose.Schema({
  label: { type: String, required: true, trim: true },
  url: { type: String, required: true, trim: true },
}, { _id: false });

const sportConfigurationSchema = new mongoose.Schema({
  key: {
    type: String,
    required: true,
    trim: true,
    lowercase: true,
    unique: true,
    match: [/^[a-z0-9]+(?:-[a-z0-9]+)*$/, 'Sport key must be a URL-safe slug.'],
  },
  name: { type: String, required: true, trim: true, unique: true },
  category: { type: String, enum: ['team', 'individual', 'mixed'], required: true },
  sportType: { type: String, trim: true, maxlength: 80, default: '' },
  description: { type: String, trim: true, maxlength: 500, default: '' },
  active: { type: Boolean, default: true },
  formats: { type: [formatSchema], default: [] },
  ageCategories: [{
    key: { type: String, required: true, trim: true },
    label: { type: String, required: true, trim: true },
    minimumAge: { type: Number, min: 0, validate: Number.isInteger },
    maximumAge: { type: Number, min: 0, validate: Number.isInteger },
  }],
  officialReferences: { type: [referenceSchema], default: [] },
  configVersion: { type: Number, min: 1, default: 1 },
  operationFence: { type: Number, min: 0, default: 0 },
  updatedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
}, { timestamps: true });

sportConfigurationSchema.pre('validate', function validateSportConfiguration(next) {
  const keys = new Set();
  for (const reference of this.officialReferences) {
    if (!/^https:\/\/\S+$/i.test(reference.url)) {
      this.invalidate('officialReferences', 'Official references must use HTTPS URLs.');
    }
  }
  for (const ageCategory of this.ageCategories) {
    if (ageCategory.minimumAge !== undefined && ageCategory.maximumAge !== undefined
      && ageCategory.minimumAge > ageCategory.maximumAge) {
      this.invalidate('ageCategories', `Minimum age cannot exceed maximum age for ${ageCategory.label}.`);
    }
  }
  for (const format of this.formats) {
    if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(format.key)) {
      this.invalidate('formats', `Format key "${format.key}" must be a URL-safe slug.`);
    }
    if (keys.has(format.key)) this.invalidate('formats', `Format key "${format.key}" must be unique within a sport.`);
    keys.add(format.key);
    if (format.minimumPlayers && format.maximumPlayers && format.minimumPlayers > format.maximumPlayers) {
      this.invalidate('formats', `Minimum players cannot exceed maximum players for ${format.name}.`);
    }
    if (format.startingPlayers && format.squadSize && format.startingPlayers > format.squadSize) {
      this.invalidate('formats', `Starting players cannot exceed squad size for ${format.name}.`);
    }
    if (format.genderEligibility === 'mixed' && format.mixedComposition.length
      && format.minimumPlayers
      && format.mixedComposition.reduce((total, item) => total + item.count, 0) !== format.minimumPlayers) {
      this.invalidate('formats', `Mixed composition must equal the minimum participant count for ${format.name}.`);
    }
    const disciplineKeys = new Set();
    for (const discipline of format.disciplines) {
      if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(discipline.key)) {
        this.invalidate('formats', `Discipline key "${discipline.key}" must be a URL-safe slug.`);
      }
      if (disciplineKeys.has(discipline.key)) {
        this.invalidate('formats', `Discipline key "${discipline.key}" must be unique within ${format.name}.`);
      }
      if (!format.weaponCategories.includes(discipline.weaponCategory)) {
        this.invalidate('formats', `${discipline.weaponCategory} is not a supported weapon category for ${format.name}.`);
      }
      disciplineKeys.add(discipline.key);
    }
  }
  next();
});

sportConfigurationSchema.index({ active: 1, name: 1 });

const SportConfiguration = mongoose.model('SportConfiguration', sportConfigurationSchema);

export default SportConfiguration;
