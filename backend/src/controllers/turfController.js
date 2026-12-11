import Turf from '../models/Turf.js';
import User from '../models/User.js';
import mongoose from 'mongoose';
import { assertAllowedQuery, parsePagination, parseSearch, parseSort } from '../utils/publicQuery.js';
import { notifyUser, recordAudit } from '../utils/adminActivity.js';

export const getTurfs = async (req, res, next) => {
  try {
    assertAllowedQuery(req.query, ['page', 'limit', 'q', 'sortBy', 'order', 'city', 'area', 'sport']);
    const { page, limit, skip } = parsePagination(req.query);
    const search = parseSearch(req.query.q);
    const sort = parseSort(req.query, ['name', 'city', 'rating', 'pricePerHour', 'createdAt'], 'name');
    const filters = { status: 'active' };
    if (req.query.city !== undefined) {
      if (typeof req.query.city !== 'string' || req.query.city.length > 100) {
        return res.status(400).json({ message: 'City filter is invalid' });
      }
      filters.city = new RegExp(`^${req.query.city.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i');
    }
    if (req.query.area !== undefined) {
      if (typeof req.query.area !== 'string' || req.query.area.length > 100) {
        return res.status(400).json({ message: 'Area filter is invalid' });
      }
      filters.area = new RegExp(`^${req.query.area.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i');
    }
    if (req.query.sport !== undefined) {
      if (typeof req.query.sport !== 'string' || req.query.sport.length > 60) {
        return res.status(400).json({ message: 'Sport filter is invalid' });
      }
      filters.$or = [
        { sports: new RegExp(`^${req.query.sport.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i') },
        { sport: new RegExp(`^${req.query.sport.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i') },
      ];
    }
    if (search) {
      filters.$and = [{
        $or: [{ name: search }, { city: search }, { area: search }, { sport: search }, { sports: search }],
      }];
    }
    const [turfs, total] = await Promise.all([
      Turf.find(filters).select('-owner -contactNumber -turfEmail -bookingInstructions -rules')
        .sort(sort).skip(skip).limit(limit),
      Turf.countDocuments(filters),
    ]);
    return res.json({ turfs, pagination: { page, limit, total, pages: Math.ceil(total / limit) } });
  } catch (error) {
    return next(error);
  }
};

export const getTurf = async (req, res, next) => {
  try {
    if (!mongoose.isValidObjectId(req.params.turfId)) {
      return res.status(404).json({ message: 'Turf not found' });
    }
    const turf = await Turf.findOne({ _id: req.params.turfId, status: 'active' })
      .select('-owner -contactNumber -turfEmail -bookingInstructions -rules');
    if (!turf) return res.status(404).json({ message: 'Turf not found' });
    return res.json({ turf });
  } catch (error) {
    return next(error);
  }
};

export const getManagedTurf = async (req, res, next) => {
  try {
    if (!mongoose.isValidObjectId(req.params.turfId)) {
      return res.status(404).json({ message: 'Turf not found' });
    }
    const ownership = req.user.role === 'admin' ? {} : { owner: req.user._id };
    const turf = await Turf.findOne({ _id: req.params.turfId, ...ownership }).populate('owner', 'fullName email');
    if (!turf) return res.status(404).json({ message: 'Turf not found' });
    return res.json({ turf });
  } catch (error) {
    return next(error);
  }
};

export const getManagedTurfs = async (req, res, next) => {
  try {
    const ownerFilter = req.user.role === 'admin' ? {} : { owner: req.user._id };
    const turfs = await Turf.find(ownerFilter).populate('owner', 'fullName email').sort({ createdAt: -1 });
    return res.json({ turfs });
  } catch (error) {
    return next(error);
  }
};

export const createTurf = async (req, res) => {
  const allowed = new Set([
    'name', 'city', 'sport', 'sports', 'area', 'address', 'description', 'turfType',
    'dimensions', 'openingHours', 'locationLabel', 'turfAddress', 'contactNumber',
    'turfEmail', 'bookingInstructions', 'rules', 'pricePerHour', 'images', 'features',
    'availability', 'ownerId', 'paymentQrCode', 'whatsappQrCode', 'whatsappNumber',
  ]);
  if (!req.body || Object.keys(req.body).some((key) => !allowed.has(key))) {
    return res.status(400).json({ message: 'Unsupported turf field' });
  }
  const { name, city, sport, sports, area, address, description, pricePerHour, images, features, availability } = req.body;
  if (typeof name !== 'string' || !name.trim()
    || typeof city !== 'string' || !city.trim()
    || typeof sport !== 'string' || !sport.trim()) {
    return res.status(400).json({ message: 'Name, city and sport are required' });
  }
  if (name.length > 120 || city.length > 100 || sport.length > 60
    || (area !== undefined && (typeof area !== 'string' || area.length > 100))
    || (address !== undefined && (typeof address !== 'string' || address.length > 500))
    || (description !== undefined && (typeof description !== 'string' || description.length > 2000))) {
    return res.status(400).json({ message: 'Turf details are invalid' });
  }
  if (pricePerHour !== undefined
    && (typeof pricePerHour !== 'number' || !Number.isFinite(pricePerHour) || pricePerHour < 0 || pricePerHour > 1_000_000)) {
    return res.status(400).json({ message: 'Hourly price is invalid' });
  }
  for (const field of ['paymentQrCode', 'whatsappQrCode']) {
    const value = req.body[field];
    if (value !== undefined && (typeof value !== 'string'
      || (value && (!value.startsWith('data:image/') || value.length > 1_500_000)))) {
      return res.status(400).json({ message: `${field} is invalid or too large` });
    }
  }
  if (req.body.whatsappNumber !== undefined
    && (typeof req.body.whatsappNumber !== 'string'
      || (req.body.whatsappNumber && !/^\+?[0-9\s-]{10,16}$/.test(req.body.whatsappNumber.trim())))) {
    return res.status(400).json({ message: 'WhatsApp number is invalid' });
  }
  if (sports !== undefined && (!Array.isArray(sports) || !sports.length || sports.length > 10
    || sports.some((item) => typeof item !== 'string' || !item.trim() || item.length > 60))) {
    return res.status(400).json({ message: 'Sports are invalid' });
  }
  if (images !== undefined && (!Array.isArray(images) || images.length > 10
    || images.some((item) => typeof item !== 'string' || item.length > 2_000_000))) {
    return res.status(400).json({ message: 'Turf images are invalid' });
  }
  if (features !== undefined && (!Array.isArray(features) || features.length > 30
    || features.some((item) => typeof item !== 'string' || item.length > 100))) {
    return res.status(400).json({ message: 'Turf features are invalid' });
  }
  if (availability !== undefined && !validAvailability(availability)) {
    return res.status(400).json({ message: 'Turf availability is invalid' });
  }

  if (req.body.ownerId !== undefined && (req.user.role !== 'admin' || !mongoose.isValidObjectId(req.body.ownerId))) {
    return res.status(400).json({ message: 'A valid turf owner is required' });
  }
  const owner = req.body.ownerId
    ? await User.findOne({ _id: req.body.ownerId, role: 'turf-owner', active: true }).select('_id')
    : { _id: req.user._id };
  if (!owner) return res.status(400).json({ message: 'Select an active turf-owner account' });
  const turf = await Turf.create({
    ...req.body,
    name: name.trim(),
    city: city.trim(),
    sport: sport.trim(),
    sports: sports?.map((item) => item.trim()) || [sport.trim()],
    owner: owner._id,
    status: 'active',
  });
  if (req.user.role === 'admin') {
    await Promise.all([
      recordAudit({ actor: req.user._id, action: 'turf.created', resourceType: 'Turf', resource: turf._id }),
      notifyUser({
        recipient: owner._id,
        type: 'turf-created-by-admin',
        message: `${turf.name} was added to your turf listings by an administrator.`,
        resourceModel: 'Turf',
        resource: turf._id,
      }),
    ]);
  }
  return res.status(201).json({ turf });
};

export const updateTurf = async (req, res, next) => {
  try {
    if (!mongoose.isValidObjectId(req.params.turfId)) {
      return res.status(404).json({ message: 'Turf not found' });
    }
    const allowedFields = new Set([
      'name', 'city', 'sport', 'area', 'location', 'address', 'description', 'contactNumber',
      'bookingInstructions', 'rules', 'pricePerHour', 'sports', 'features', 'images',
      'paymentQrCode', 'whatsappQrCode', 'whatsappNumber',
    ]);
    if (!req.body || Object.keys(req.body).some((key) => !allowedFields.has(key))) {
      return res.status(400).json({ message: 'Unsupported turf update field' });
    }
    const updates = {};
    const fieldMap = {
      name: 'name',
      area: 'area',
      location: 'area',
      city: 'city',
      sport: 'sport',
      address: 'address',
      description: 'description',
      contactNumber: 'contactNumber',
      bookingInstructions: 'bookingInstructions',
      rules: 'rules',
    };
    const limits = { name: 120, city: 100, sport: 60, area: 100, location: 100, address: 500, description: 2000, contactNumber: 32, bookingInstructions: 2000, rules: 2000 };
    for (const [field, value] of Object.entries(req.body)) {
      if (field === 'pricePerHour') {
        if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 1_000_000) {
          return res.status(400).json({ message: 'Hourly price is invalid' });
        }
        updates.pricePerHour = value;
        continue;
      }
      if (field === 'paymentQrCode' || field === 'whatsappQrCode') {
        if (typeof value !== 'string' || (value && (!value.startsWith('data:image/') || value.length > 1_500_000))) {
          return res.status(400).json({ message: `${field} is invalid or too large` });
        }
        updates[field] = value;
        continue;
      }
      if (field === 'whatsappNumber') {
        if (typeof value !== 'string' || (value && !/^\+?[0-9\s-]{10,16}$/.test(value.trim()))) {
          return res.status(400).json({ message: 'WhatsApp number is invalid' });
        }
        updates.whatsappNumber = value.trim();
        continue;
      }
      if (field === 'sports' || field === 'features' || field === 'images') {
        const maximum = field === 'sports' ? 10 : field === 'features' ? 30 : 10;
        if (!Array.isArray(value) || value.length > maximum
          || value.some((item) => typeof item !== 'string' || !item.trim() || item.length > (field === 'images' ? 2_000_000 : 100))) {
          return res.status(400).json({ message: `${field} are invalid` });
        }
        updates[field] = value.map((item) => item.trim());
        continue;
      }
      if (typeof value !== 'string' || value.length > limits[field]) {
        return res.status(400).json({ message: `${field} is invalid` });
      }
      updates[fieldMap[field]] = value.trim();
    }
    if (updates.name !== undefined && !updates.name) {
      return res.status(400).json({ message: 'Turf name is required' });
    }
    if (updates.sport !== undefined && !updates.sport) {
      return res.status(400).json({ message: 'A turf sport is required' });
    }
    const ownership = req.user.role === 'admin' ? {} : { owner: req.user._id };
    const turf = await Turf.findOneAndUpdate(
      { _id: req.params.turfId, ...ownership },
      { $set: updates },
      { new: true, runValidators: true }
    );
    if (!turf) return res.status(404).json({ message: 'Turf not found' });
    if (req.user.role === 'admin') {
      await Promise.all([
        recordAudit({
          actor: req.user._id,
          action: 'turf.updated',
          resourceType: 'Turf',
          resource: turf._id,
          metadata: { fields: Object.keys(req.body) },
        }),
        notifyUser({
          recipient: turf.owner,
          type: 'turf-updated-by-admin',
          message: `An administrator updated ${turf.name}.`,
          resourceModel: 'Turf',
          resource: turf._id,
        }),
      ]);
    }
    return res.json({ turf });
  } catch (error) {
    return next(error);
  }
};

const validAvailability = (availability) => Array.isArray(availability)
  && availability.length <= 7
  && availability.every((slot, index) => (
    slot && typeof slot === 'object' && !Array.isArray(slot)
    && Number.isInteger(slot.dayOfWeek) && slot.dayOfWeek >= 0 && slot.dayOfWeek <= 6
    && /^([01]\d|2[0-3]):[0-5]\d$/.test(slot.openingTime || '')
    && /^([01]\d|2[0-3]):[0-5]\d$/.test(slot.closingTime || '')
    && slot.closingTime > slot.openingTime
    && typeof (slot.active ?? true) === 'boolean'
    && availability.findIndex((other) => other.dayOfWeek === slot.dayOfWeek) === index
    && Object.keys(slot).every((key) => ['dayOfWeek', 'openingTime', 'closingTime', 'active'].includes(key))
  ));

const findOwnedTurf = (req) => {
  if (!mongoose.isValidObjectId(req.params.turfId)) return null;
  return Turf.findOne({
    _id: req.params.turfId,
    ...(req.user.role === 'admin' ? {} : { owner: req.user._id }),
  });
};

export const updateTurfAvailability = async (req, res, next) => {
  try {
    if (!req.body || Object.keys(req.body).some((key) => key !== 'availability')
      || !validAvailability(req.body.availability)) {
      return res.status(400).json({ message: 'Turf availability is invalid' });
    }
    const turf = await findOwnedTurf(req);
    if (!turf) return res.status(404).json({ message: 'Turf not found' });
    turf.availability = req.body.availability;
    await turf.save();
    return res.json({ turf });
  } catch (error) {
    return next(error);
  }
};

export const addBlockedSlot = async (req, res, next) => {
  try {
    const { date, sport, fromTime, toTime, reason = '' } = req.body || {};
    const parsed = new Date(`${date}T00:00:00.000Z`);
    if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date)
      || Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== date
      || typeof sport !== 'string' || !sport.trim() || sport.length > 60
      || !/^([01]\d|2[0-3]):[0-5]\d$/.test(fromTime || '')
      || !/^([01]\d|2[0-3]):[0-5]\d$/.test(toTime || '') || toTime <= fromTime
      || typeof reason !== 'string' || reason.length > 300
      || Object.keys(req.body).some((key) => !['date', 'sport', 'fromTime', 'toTime', 'reason'].includes(key))) {
      return res.status(400).json({ message: 'Blocked time slot is invalid' });
    }
    const turf = await findOwnedTurf(req);
    if (!turf) return res.status(404).json({ message: 'Turf not found' });
    if (!turf.sports.some((item) => item.toLowerCase() === sport.trim().toLowerCase())
      && turf.sport.toLowerCase() !== sport.trim().toLowerCase()) {
      return res.status(400).json({ message: 'This sport is not available at the selected turf' });
    }
    turf.blockedSlots.push({ date, sport: sport.trim(), fromTime, toTime, reason: reason.trim() });
    await turf.save();
    return res.status(201).json({ slot: turf.blockedSlots[turf.blockedSlots.length - 1] });
  } catch (error) {
    return next(error);
  }
};

export const removeBlockedSlot = async (req, res, next) => {
  try {
    if (!mongoose.isValidObjectId(req.params.slotId)) {
      return res.status(404).json({ message: 'Blocked slot not found' });
    }
    const turf = await findOwnedTurf(req);
    if (!turf) return res.status(404).json({ message: 'Turf not found' });
    const slot = turf.blockedSlots.id(req.params.slotId);
    if (!slot) return res.status(404).json({ message: 'Blocked slot not found' });
    slot.deleteOne();
    await turf.save();
    return res.status(204).end();
  } catch (error) {
    return next(error);
  }
};

export const deactivateTurf = async (req, res, next) => {
  try {
    const allowedStatuses = req.user.role === 'admin' ? ['active', 'inactive', 'maintenance'] : ['inactive'];
    if (!mongoose.isValidObjectId(req.params.turfId) || !allowedStatuses.includes(req.body?.status)
      || Object.keys(req.body || {}).some((key) => key !== 'status')) {
      return res.status(400).json({ message: 'A valid turf status update is required' });
    }
    const turf = await Turf.findOneAndUpdate(
      {
        _id: req.params.turfId,
        ...(req.user.role === 'admin' ? {} : { owner: req.user._id }),
      },
      { $set: { status: req.body.status } },
      { new: true, runValidators: true }
    );
    if (!turf) return res.status(404).json({ message: 'Turf not found' });
    if (req.user.role === 'admin') {
      await Promise.all([
        recordAudit({
          actor: req.user._id,
          action: `turf.status-${turf.status}`,
          resourceType: 'Turf',
          resource: turf._id,
        }),
        notifyUser({
          recipient: turf.owner,
          type: 'turf-status-changed',
          message: `An administrator changed ${turf.name} status to ${turf.status}.`,
          resourceModel: 'Turf',
          resource: turf._id,
        }),
      ]);
    }
    return res.json({ turf });
  } catch (error) {
    return next(error);
  }
};
