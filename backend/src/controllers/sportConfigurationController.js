import mongoose from 'mongoose';
import SportConfiguration from '../models/SportConfiguration.js';
import { defaultSportsCatalog } from '../data/sportsCatalog.js';
import { recordAudit } from '../utils/adminActivity.js';

const ensureDefaultSports = async () => {
  try {
    await SportConfiguration.bulkWrite(
      defaultSportsCatalog.map((sport) => ({
        updateOne: {
          filter: { key: sport.key },
          update: { $setOnInsert: sport },
          upsert: true,
        },
      })),
      { ordered: false }
    );
  } catch (error) {
    if (error.code !== 11000) throw error;
  }
};

export const getSports = async (req, res, next) => {
  try {
    await ensureDefaultSports();
    const sports = await SportConfiguration.find({ active: true })
      .select('-updatedBy -__v')
      .sort({ name: 1 })
      .lean();
    return res.json({ sports });
  } catch (error) {
    return next(error);
  }
};

export const getAdminSports = async (req, res, next) => {
  try {
    await ensureDefaultSports();
    const sports = await SportConfiguration.find({})
      .select('-updatedBy -__v')
      .sort({ name: 1 })
      .lean();
    return res.json({ sports });
  } catch (error) {
    return next(error);
  }
};

export const createSportConfiguration = async (req, res, next) => {
  try {
    const payload = req.body;
    const allowedFields = ['key', 'name', 'category', 'sportType', 'description', 'active', 'formats', 'ageCategories', 'officialReferences'];
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
      return res.status(400).json({ message: 'Sport configuration must be an object.' });
    }
    const unsupportedField = Object.keys(payload).find((field) => !allowedFields.includes(field));
    if (unsupportedField) {
      return res.status(400).json({ message: `Unsupported sport configuration field: ${unsupportedField}.` });
    }
    if (typeof payload.key !== 'string' || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(payload.key)) {
      return res.status(400).json({ message: 'Sport code must be a unique URL-safe slug.' });
    }
    if (typeof payload.name !== 'string' || !payload.name.trim() || payload.name.trim().length > 100) {
      return res.status(400).json({ message: 'Sport name is required and must be at most 100 characters.' });
    }
    const sportName = payload.name.trim();
    if (await SportConfiguration.exists({
      $or: [{ key: payload.key }, { name: sportName }],
    })) {
      return res.status(409).json({ message: 'A sport with this code or name already exists.' });
    }
    if (!['team', 'individual', 'mixed'].includes(payload.category)) {
      return res.status(400).json({ message: 'Sport category is invalid.' });
    }
    if (!Array.isArray(payload.formats) || !payload.formats.length || payload.formats.length > 50) {
      return res.status(400).json({ message: 'Add between one and fifty supported event formats.' });
    }
    if ((payload.sportType !== undefined && (typeof payload.sportType !== 'string' || payload.sportType.length > 80))
      || (payload.description !== undefined && (typeof payload.description !== 'string' || payload.description.length > 500))
      || (payload.active !== undefined && typeof payload.active !== 'boolean')
      || (payload.ageCategories !== undefined && !Array.isArray(payload.ageCategories))
      || (payload.officialReferences !== undefined && !Array.isArray(payload.officialReferences))) {
      return res.status(400).json({ message: 'Sport configuration details are invalid.' });
    }

    const sport = await SportConfiguration.create({
      key: payload.key,
      name: sportName,
      category: payload.category,
      sportType: typeof payload.sportType === 'string' ? payload.sportType.trim() : '',
      description: typeof payload.description === 'string' ? payload.description.trim() : '',
      active: payload.active !== false,
      formats: payload.formats,
      ageCategories: payload.ageCategories || [],
      officialReferences: payload.officialReferences || [],
      updatedBy: req.user._id,
    });
    await recordAudit({
      actor: req.user._id,
      action: 'sport-configuration.created',
      resourceType: 'SportConfiguration',
      resource: sport._id,
      metadata: { sportKey: sport.key, configVersion: sport.configVersion },
    });
    const response = sport.toObject();
    delete response.updatedBy;
    delete response.__v;
    return res.status(201).json({ sport: response });
  } catch (error) {
    if (error instanceof mongoose.Error.ValidationError) {
      return res.status(400).json({ message: Object.values(error.errors)[0]?.message || 'Invalid sport configuration.' });
    }
    if (error.code === 11000) {
      return res.status(409).json({ message: 'A sport with this code or name already exists.' });
    }
    return next(error);
  }
};

export const updateSportConfiguration = async (req, res, next) => {
  try {
    const { sportKey } = req.params;
    if (typeof sportKey !== 'string' || sportKey.length > 80) {
      return res.status(400).json({ message: 'Sport key is invalid.' });
    }

    const allowedFields = ['name', 'category', 'sportType', 'description', 'active', 'formats', 'ageCategories', 'officialReferences'];
    const payload = req.body;
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
      return res.status(400).json({ message: 'Sport configuration must be an object.' });
    }
    const unknownField = Object.keys(payload).find((field) => !allowedFields.includes(field));
    if (unknownField) {
      return res.status(400).json({ message: `Unsupported sport configuration field: ${unknownField}.` });
    }
    if (!Object.keys(payload).length) {
      return res.status(400).json({ message: 'At least one configuration field is required.' });
    }

    const session = await mongoose.startSession();
    let sport;
    try {
      await session.withTransaction(async () => {
        sport = await SportConfiguration.findOne({ key: sportKey.toLowerCase() }).session(session);
        if (!sport) return;
        for (const [field, value] of Object.entries(payload)) sport.set(field, value);
        sport.configVersion += 1;
        sport.updatedBy = req.user._id;
        await sport.save({ session });
      });
    } finally {
      await session.endSession();
    }
    if (!sport) return res.status(404).json({ message: 'Sport configuration not found.' });

    await recordAudit({
      actor: req.user._id,
      action: 'sport-configuration.updated',
      resourceType: 'SportConfiguration',
      resource: sport._id,
      metadata: { sportKey: sport.key, configVersion: sport.configVersion },
    });

    const response = sport.toObject();
    delete response.updatedBy;
    delete response.__v;
    return res.json({ sport: response });
  } catch (error) {
    if (error instanceof mongoose.Error.ValidationError) {
      return res.status(400).json({ message: Object.values(error.errors)[0]?.message || 'Invalid sport configuration.' });
    }
    if (error.code === 11000) {
      return res.status(409).json({ message: 'A sport with this name already exists.' });
    }
    return next(error);
  }
};
