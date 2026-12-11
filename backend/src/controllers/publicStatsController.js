import User from '../models/User.js';
import Turf from '../models/Turf.js';
import Tournament from '../models/Tournament.js';
import Team from '../models/Team.js';
import Registration from '../models/Registration.js';

export const getPublicStats = async (_req, res, next) => {
  try {
    const [
      turfs,
      tournaments,
      players,
      teams,
      coaches,
      scorers,
      individualRegistrations,
      teamRegistrations,
    ] = await Promise.all([
      Turf.countDocuments({}),
      Tournament.countDocuments({}),
      User.countDocuments({ role: 'player' }),
      Team.countDocuments({}),
      User.countDocuments({ role: 'coach' }),
      User.countDocuments({ role: 'scorer' }),
      Registration.countDocuments({ registrationType: 'Individual' }),
      Registration.countDocuments({ registrationType: 'Team' }),
    ]);

    return res.json({
      stats: {
        scope: 'all_time',
        turfs,
        tournaments,
        players,
        teams,
        coaches,
        scorers,
        individualRegistrations,
        teamRegistrations,
      },
    });
  } catch (error) {
    return next(error);
  }
};
