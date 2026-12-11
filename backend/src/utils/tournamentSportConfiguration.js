import SportConfiguration from '../models/SportConfiguration.js';
import { httpError } from './tournamentValidation.js';

const isRecord = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const escapeRegExp = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export const resolveTournamentSportConfiguration = async (tournament, { event, session } = {}) => {
  const explicitKeys = [];
  const addExplicitKey = (key, source) => {
    if (key !== undefined && key !== null && key !== '') {
      if (typeof key !== 'string' || !key.trim()) {
        throw httpError(400, `${source} sport configuration reference is invalid. Ask an administrator to correct it.`);
      }
      explicitKeys.push({ key: key.trim().toLowerCase(), source });
    }
  };

  addExplicitKey(tournament.sportConfigKey, 'The tournament');
  for (const tournamentEvent of (Array.isArray(tournament.events) ? tournament.events : [])) {
    if (isRecord(tournamentEvent?.configurationSnapshot)) {
      addExplicitKey(tournamentEvent.configurationSnapshot.sportKey,
        `The tournament event "${tournamentEvent.key || 'unknown'}"`);
    }
  }
  if (isRecord(event?.configurationSnapshot)) {
    addExplicitKey(event.configurationSnapshot.sportKey,
      `The selected event "${event.key || 'unknown'}"`);
  }

  if (explicitKeys.length) {
    const uniqueKeys = [...new Set(explicitKeys.map(({ key }) => key))];
    if (uniqueKeys.length > 1) {
      throw httpError(400, 'The tournament and event sport references conflict. Ask an administrator to correct the tournament or event snapshot.');
    }
    const sportKey = uniqueKeys[0];
    if (!sportKey) {
      throw httpError(400, 'The tournament sport configuration reference is invalid. Ask an administrator to correct it.');
    }
    let query = SportConfiguration.findOne({ key: sportKey.trim().toLowerCase() }).select('_id key name active');
    if (session) query = query.session(session);
    const sport = await query.lean();
    if (!sport) {
      throw httpError(400, 'The tournament sport configuration could not be found. Ask an administrator to correct the tournament reference.');
    }
    return sport;
  }

  if (typeof tournament.sport !== 'string' || !tournament.sport.trim()) {
    throw httpError(400, 'The tournament sport cannot be resolved. Ask an administrator to correct the tournament reference.');
  }
  const exactName = tournament.sport.trim();
  let query = SportConfiguration.find({
    name: new RegExp(`^${escapeRegExp(exactName)}$`, 'i'),
  }).select('_id key name active');
  if (session) query = query.session(session);
  const matches = await query.lean();
  if (!matches.length) {
    throw httpError(400, 'The tournament sport does not match a current sport configuration. Ask an administrator to correct the tournament reference.');
  }
  if (matches.length !== 1) {
    throw httpError(400, 'The tournament sport name matches multiple current sport configurations. Ask an administrator to correct the tournament reference.');
  }
  return matches[0];
};
