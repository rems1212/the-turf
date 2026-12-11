import SportConfiguration from '../models/SportConfiguration.js';
import { httpError } from './tournamentValidation.js';

export const reserveActiveSportWrite = async ({ sport, session }) => {
  if (!sport?._id || typeof sport.key !== 'string' || !sport.key.trim()) {
    throw httpError(400, 'The tournament sport configuration reference is invalid.');
  }
  if (!sport.active) {
    throw httpError(400, 'The selected sport is inactive');
  }

  let query = SportConfiguration.updateOne(
    { _id: sport._id, key: sport.key, active: true },
    { $inc: { operationFence: 1 } }
  );
  if (session) query = query.session(session);
  const result = await query;
  if (result.matchedCount !== 1) {
    throw httpError(400, 'The selected sport was deactivated before this operation completed.');
  }
};
