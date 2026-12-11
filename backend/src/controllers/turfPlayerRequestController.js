import mongoose from 'mongoose';
import Turf from '../models/Turf.js';
import TurfPlayerRequest from '../models/TurfPlayerRequest.js';

const fail = (status, message) => Object.assign(new Error(message), { status });
const populateRequest = (query) => query
  .populate('turf', 'name area city sports sport')
  .populate('player', 'fullName email phone profile');

const publicRequest = (request) => ({
  id: String(request._id),
  turfId: String(request.turf?._id || request.turf),
  turf: request.turf,
  playerId: String(request.player?._id || request.player),
  player: request.player,
  sportIds: request.sportIds,
  sportId: request.sportIds.join(', '),
  status: request.status,
  createdAt: request.createdAt,
  respondedAt: request.respondedAt,
});

export const createTurfPlayerRequest = async (req, res, next) => {
  try {
    const { turfId, sportIds } = req.body || {};
    if (!mongoose.isValidObjectId(turfId)
      || !Array.isArray(sportIds)
      || !sportIds.length
      || sportIds.length > 20
      || sportIds.some((sport) => typeof sport !== 'string' || !sport.trim() || sport.length > 60)) {
      throw fail(400, 'Turf and sport selections are invalid');
    }

    const turf = await Turf.findOne({ _id: turfId, status: 'active' }).select('sports sport');
    if (!turf) throw fail(404, 'Turf not found');
    const supportedSports = new Set((turf.sports?.length ? turf.sports : [turf.sport])
      .filter(Boolean).map((sport) => sport.toLowerCase()));
    const selectedSports = [...new Set(sportIds.map((sport) => sport.trim()))];
    if (selectedSports.some((sport) => !supportedSports.has(sport.toLowerCase()))) {
      throw fail(400, 'The turf does not support one or more selected sports');
    }

    let request = await TurfPlayerRequest.findOne({ player: req.user._id, turf: turf._id });
    if (request?.status === 'accepted') throw fail(409, 'You are already connected with this turf');
    if (request) {
      request.sportIds = selectedSports;
      request.status = 'pending';
      request.respondedAt = null;
      await request.save();
    } else {
      request = await TurfPlayerRequest.create({
        player: req.user._id,
        turf: turf._id,
        sportIds: selectedSports,
      });
    }
    const populated = await populateRequest(TurfPlayerRequest.findById(request._id));
    return res.status(201).json({ request: publicRequest(populated) });
  } catch (error) {
    if (error?.code === 11000) return next(fail(409, 'A request for this turf already exists'));
    return next(error);
  }
};

export const getMyTurfPlayerRequests = async (req, res, next) => {
  try {
    const requests = await populateRequest(TurfPlayerRequest.find({ player: req.user._id }).sort({ createdAt: -1 }));
    return res.json({ requests: requests.map(publicRequest) });
  } catch (error) {
    return next(error);
  }
};

export const getManagedTurfPlayerRequests = async (req, res, next) => {
  try {
    const filter = { owner: req.user._id };
    if (req.query.turfId !== undefined) {
      if (!mongoose.isValidObjectId(req.query.turfId)) throw fail(400, 'Turf selection is invalid');
      filter._id = req.query.turfId;
    }
    const turfs = await Turf.find(filter).select('_id');
    const turfIds = turfs.map((turf) => turf._id);
    const requestFilter = { turf: { $in: turfIds } };
    if (req.query.status !== undefined) {
      if (!['pending', 'accepted', 'rejected'].includes(req.query.status)) {
        throw fail(400, 'Request status is invalid');
      }
      requestFilter.status = req.query.status;
    }
    const requests = await populateRequest(TurfPlayerRequest.find(requestFilter).sort({ createdAt: -1 }));
    return res.json({ requests: requests.map(publicRequest) });
  } catch (error) {
    return next(error);
  }
};

export const respondToTurfPlayerRequest = async (req, res, next) => {
  try {
    const { status } = req.body || {};
    if (!mongoose.isValidObjectId(req.params.requestId)
      || !['accepted', 'rejected'].includes(status)) {
      throw fail(400, 'Request response is invalid');
    }
    const request = await TurfPlayerRequest.findById(req.params.requestId).populate('turf', 'owner name area city sports sport');
    if (!request || String(request.turf.owner) !== String(req.user._id)) {
      throw fail(404, 'Player request not found');
    }
    if (request.status !== 'pending') throw fail(409, 'This player request has already been answered');
    request.status = status;
    request.respondedAt = new Date();
    await request.save();
    const populated = await populateRequest(TurfPlayerRequest.findById(request._id));
    return res.json({ request: publicRequest(populated) });
  } catch (error) {
    return next(error);
  }
};
