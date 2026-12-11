import Booking from '../models/Booking.js';
import Turf from '../models/Turf.js';
import mongoose from 'mongoose';
import { createBookingReference } from '../utils/bookingReference.js';

const httpError = (status, message) => Object.assign(new Error(message), { status });
const bookingStatuses = ['pending', 'approved', 'rejected', 'cancelled', 'completed'];
const minutes = (time) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3));

const parseBookingDate = (value) => {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const date = new Date(`${value}T00:00:00.000Z`);
  return Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== value ? null : date;
};

const transactionUnavailable = (error) => [20, 251].includes(error.code)
  || /transaction numbers are only allowed|does not support transactions/i.test(error.message || '');

const getScope = async (user, requestedTurf) => {
  if (user.role === 'admin') {
    if (requestedTurf && !mongoose.isValidObjectId(requestedTurf)) throw httpError(400, 'Turf filter is invalid');
    return requestedTurf ? { turf: requestedTurf } : {};
  }
  if (user.role === 'turf-owner') {
    const filter = { owner: user._id };
    if (requestedTurf) {
      if (!mongoose.isValidObjectId(requestedTurf)) throw httpError(400, 'Turf filter is invalid');
      filter._id = requestedTurf;
    }
    const turfs = await Turf.find(filter).select('_id');
    return { turf: { $in: turfs.map(({ _id }) => _id) } };
  }
  return { user: user._id };
};

export const getBookings = async (req, res, next) => {
  try {
    const scope = await getScope(req.user, req.query.turfId);
    const bookings = await Booking.find(scope)
      .populate('turf', 'name city sport owner')
      .sort({ date: -1, fromTime: 1 });
    return res.json({ bookings });
  } catch (error) {
    if (error.status) return res.status(error.status).json({ message: error.message });
    return next(error);
  }
};

export const createBooking = async (req, res, next) => {
  let session;
  try {
    const allowed = new Set([
      'turf', 'date', 'notes', 'sport', 'fromTime', 'toTime',
      'customerName', 'phone', 'email', 'paymentMethod',
    ]);
    if (!req.body || Object.keys(req.body).some((key) => !allowed.has(key))) {
      throw httpError(400, 'Unsupported booking field');
    }
    const {
      turf: turfId, date: dateValue, notes, sport, fromTime, toTime,
      customerName, phone, email, paymentMethod,
    } = req.body;
    if (!mongoose.isValidObjectId(turfId)) throw httpError(400, 'A valid turf is required');
    const date = parseBookingDate(dateValue);
    const today = new Date();
    today.setUTCHours(0, 0, 0, 0);
    if (!date || date < today) throw httpError(400, 'A booking date from today onward is required');
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(fromTime || '')
      || !/^([01]\d|2[0-3]):[0-5]\d$/.test(toTime || '') || toTime <= fromTime) {
      throw httpError(400, 'A valid start and end time are required');
    }
    const durationMinutes = minutes(toTime) - minutes(fromTime);
    if (durationMinutes < 30 || durationMinutes > 12 * 60) {
      throw httpError(400, 'Booking duration must be between 30 minutes and 12 hours');
    }
    if (!['cash', 'online'].includes(paymentMethod)) throw httpError(400, 'Select a valid payment method');
    if (typeof customerName !== 'string' || !customerName.trim() || customerName.trim().length > 120
      || typeof phone !== 'string' || !/^\+?[0-9\s-]{10,15}$/.test(phone.trim())
      || typeof email !== 'string' || !/^\S+@\S+\.\S+$/.test(email.trim())
      || (notes !== undefined && (typeof notes !== 'string' || notes.length > 500))) {
      throw httpError(400, 'Enter valid customer contact details');
    }

    const startOfDay = date;
    const endOfDay = new Date(startOfDay);
    endOfDay.setUTCDate(endOfDay.getUTCDate() + 1);
    const endMinute = minutes(toTime);
    session = await mongoose.startSession();
    let booking;
    await session.withTransaction(async () => {
      const turf = await Turf.findOne({ _id: turfId, status: 'active' }).session(session);
      if (!turf) throw httpError(404, 'This turf is not available for booking');
      const supportedSports = turf.sports?.length ? turf.sports : [turf.sport];
      const normalizedSport = String(sport || '').trim();
      if (!supportedSports.some((item) => String(item).toLowerCase() === normalizedSport.toLowerCase())) {
        throw httpError(400, 'This sport is not available at the selected turf');
      }

      if (turf.availability?.length) {
        const schedule = turf.availability.find((item) => item.dayOfWeek === date.getUTCDay());
        if (!schedule?.active || minutes(fromTime) < minutes(schedule.openingTime)
          || endMinute > minutes(schedule.closingTime)) {
          throw httpError(409, 'The selected time is outside this turf’s booking hours');
        }
      }
      const day = dateValue;
      const blocked = turf.blockedSlots?.some((slot) => (
        slot.date === day
        && slot.sport.toLowerCase() === normalizedSport.toLowerCase()
        && minutes(slot.fromTime) < endMinute
        && minutes(slot.toTime) > minutes(fromTime)
      ));
      if (blocked) throw httpError(409, 'The selected time is blocked by the turf owner');

      const overlappingBooking = await Booking.findOne({
        turf: turf._id,
        date: { $gte: startOfDay, $lt: endOfDay },
        status: { $in: ['pending', 'approved'] },
        fromTime: { $lt: toTime },
        toTime: { $gt: fromTime },
      }).select('_id').session(session);
      if (overlappingBooking) throw httpError(409, 'That time overlaps an existing booking');

      const fence = await Turf.findOneAndUpdate(
        { _id: turf._id, status: 'active' },
        { $inc: { bookingRevision: 1, bookingSequence: 1 } },
        { new: true, session }
      ).select('+bookingSequence');
      if (!fence) throw httpError(404, 'This turf is not available for booking');

      [booking] = await Booking.create([{
        user: req.user?.role === 'player' ? req.user._id : null,
        turf: turf._id,
        bookingReference: createBookingReference(turf.name, fence.bookingSequence),
        date,
        sport: normalizedSport,
        fromTime,
        toTime,
        customerName: customerName.trim(),
        phone: phone.trim(),
        email: email.trim().toLowerCase(),
        slots: Math.ceil(durationMinutes / 60),
        paymentMethod,
        paymentStatus: 'pending',
        amount: Math.round(Number(turf.pricePerHour || 0) * durationMinutes / 60 * 100) / 100,
        notes: notes?.trim(),
      }], { session });
    });
    await booking.populate('turf', 'name city sport');
    return res.status(201).json({ booking });
  } catch (error) {
    if (error.code === 11000) return res.status(409).json({ message: 'That time slot is no longer available' });
    if (error.status) return res.status(error.status).json({ message: error.message });
    if (transactionUnavailable(error)) {
      return res.status(503).json({
        message: 'Booking reservations require a MongoDB replica set with transaction support.',
      });
    }
    return next(error);
  } finally {
    if (session) await session.endSession();
  }
};

export const updateBookingStatus = async (req, res, next) => {
  try {
    if (!mongoose.isValidObjectId(req.params.bookingId)) {
      return res.status(404).json({ message: 'Booking not found' });
    }
    if (!req.body || Object.keys(req.body).length !== 1
      || !bookingStatuses.includes(req.body.status)) {
      return res.status(400).json({ message: 'Booking status is invalid' });
    }
    const { status } = req.body;
    const booking = await Booking.findById(req.params.bookingId).populate('turf', 'name city sport owner');
    if (!booking) return res.status(404).json({ message: 'Booking not found' });

    if (req.user.role === 'player') {
      const bookingStartsAt = new Date(booking.date);
      bookingStartsAt.setUTCHours(Number(booking.fromTime.slice(0, 2)), Number(booking.fromTime.slice(3)), 0, 0);
      if (String(booking.user) !== String(req.user._id)
        || status !== 'cancelled'
        || !['pending', 'approved'].includes(booking.status)
        || bookingStartsAt <= new Date()) {
        return res.status(404).json({ message: 'Booking not found or cannot be changed' });
      }
    } else if (req.user.role === 'turf-owner') {
      if (String(booking.turf?.owner) !== String(req.user._id)
        || booking.status !== 'pending'
        || !['approved', 'rejected'].includes(status)) {
        return res.status(404).json({ message: 'Booking not found or cannot be changed' });
      }
    } else if (req.user.role !== 'admin') {
      return res.status(403).json({ message: 'Access denied for this role' });
    }

    if (req.user.role === 'admin') {
      const transitions = {
        pending: ['approved', 'rejected', 'cancelled'],
        approved: ['cancelled', 'completed'],
        rejected: [],
        cancelled: [],
        completed: [],
      };
      if (!transitions[booking.status]?.includes(status)) {
        return res.status(409).json({ message: 'Booking status transition is not allowed' });
      }
    }
    booking.status = status;
    await booking.save();
    await booking.populate('turf', 'name city sport');
    return res.json({ booking });
  } catch (error) {
    if (error.name === 'ValidationError') return res.status(400).json({ message: 'Booking status is invalid' });
    return next(error);
  }
};
