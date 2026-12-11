import mongoose from 'mongoose';
import User from '../models/User.js';
import { assertAllowedQuery, parsePagination, parseSearch, parseSort } from '../utils/publicQuery.js';

const playerVisibility = {
  $or: [
    { 'profile.visibility': { $exists: false } },
    { 'profile.visibility': { $in: ['public', 'published', 'visible'] } },
  ],
};

const publicPlayer = (user) => {
  const profile = user.profile || {};
  return {
    id: String(user._id),
    fullName: user.fullName,
    role: user.role,
    profile: {
      firstName: profile.firstName || user.fullName.split(' ')[0] || '',
      surname: profile.surname || user.fullName.split(' ').slice(1).join(' '),
      sportId: profile.sportId || profile.sportIds?.[0] || profile.sports?.[0] || '',
      sportIds: Array.isArray(profile.sportIds) ? profile.sportIds : [],
      sports: Array.isArray(profile.sports) ? profile.sports : [],
      city: profile.city || '',
      state: profile.state || '',
      position: profile.position || '',
      profileImage: profile.profileImage || '',
    },
  };
};

const publicPlayerFilter = { role: 'player', active: true, emailVerifiedAt: { $ne: null }, ...playerVisibility };

export const getPlayers = async (req, res, next) => {
  try {
    assertAllowedQuery(req.query, ['page', 'limit', 'q', 'sortBy', 'order', 'sport', 'city']);
    const { page, limit, skip } = parsePagination(req.query);
    const search = parseSearch(req.query.q);
    const sort = parseSort(req.query, ['fullName', 'createdAt'], 'fullName');
    const filters = { ...publicPlayerFilter };
    if (req.query.sport !== undefined) {
      if (typeof req.query.sport !== 'string' || req.query.sport.length > 60) {
        return res.status(400).json({ message: 'Sport filter is invalid' });
      }
      const sport = new RegExp(`^${req.query.sport.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i');
      filters.$and = [{ $or: [{ 'profile.sportId': sport }, { 'profile.sportIds': sport }, { 'profile.sports': sport }] }];
    }
    if (req.query.city !== undefined) {
      if (typeof req.query.city !== 'string' || req.query.city.length > 100) {
        return res.status(400).json({ message: 'City filter is invalid' });
      }
      filters['profile.city'] = new RegExp(`^${req.query.city.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i');
    }
    if (search) {
      filters.$and = [...(filters.$and || []), {
        $or: [
          { fullName: search },
          { 'profile.sportId': search },
          { 'profile.sportIds': search },
          { 'profile.sports': search },
          { 'profile.city': search },
          { 'profile.state': search },
          { 'profile.position': search },
        ],
      }];
    }
    const [users, total] = await Promise.all([
      User.find(filters).select('_id fullName role profile').sort(sort).skip(skip).limit(limit),
      User.countDocuments(filters),
    ]);
    return res.json({
      players: users.map(publicPlayer),
      pagination: { page, limit, total, pages: Math.ceil(total / limit) },
    });
  } catch (error) {
    return next(error);
  }
};

export const getPlayer = async (req, res, next) => {
  try {
    if (!mongoose.isValidObjectId(req.params.playerId)) {
      return res.status(404).json({ message: 'Player not found' });
    }
    const user = await User.findOne({ ...publicPlayerFilter, _id: req.params.playerId })
      .select('_id fullName role profile');
    if (!user) return res.status(404).json({ message: 'Player not found' });
    return res.json({ player: publicPlayer(user) });
  } catch (error) {
    return next(error);
  }
};
