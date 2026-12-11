import { isTournamentRegistrationOpen } from './adminRegistrations.js';

const localDay = (value) => {
  if (!value) return null;
  if (typeof value === 'string') {
    const datePart = value.match(/^(\d{4})-(\d{2})-(\d{2})(?:$|T)/);
    if (datePart) {
      const year = Number(datePart[1]);
      const month = Number(datePart[2]);
      const day = Number(datePart[3]);
      return Date.UTC(year, month - 1, day);
    }
  }
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) return null;
    return Date.UTC(value.getFullYear(), value.getMonth(), value.getDate());
  }
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return Date.UTC(date.getFullYear(), date.getMonth(), date.getDate());
};

const daysBetween = (from, to) => Math.round((to - from) / 86_400_000);

export const getTournamentTimeline = (tournament, now = new Date()) => {
  const today = localDay(now);
  const start = localDay(tournament.startDate || tournament.date);
  const end = localDay(tournament.endDate || tournament.startDate || tournament.date);
  const registrationStart = localDay(tournament.registrationStart);
  const registrationEnd = localDay(tournament.registrationDeadline || tournament.registrationEnd);
  const status = String(tournament.status || '').toLowerCase();
  const daysUntilStart = start === null ? null : daysBetween(today, start);
  const daysUntilEnd = end === null ? null : daysBetween(today, end);
  const daysUntilRegistrationStart = registrationStart === null ? null : daysBetween(today, registrationStart);
  const daysUntilRegistrationEnd = registrationEnd === null ? null : daysBetween(today, registrationEnd);
  const completed = status === 'completed' || (daysUntilEnd !== null && daysUntilEnd < 0);
  const hidden = ['draft', 'unpublished', 'cancelled', 'canceled'].includes(status);
  const inProgress = !completed && !hidden && (status === 'live' || (daysUntilStart !== null && daysUntilStart <= 0));
  const startsToday = !completed && !hidden && daysUntilStart === 0;
  const registrationOpen = isTournamentRegistrationOpen(tournament, now);

  let eventLabel = 'Date to be announced';
  if (completed) eventLabel = 'Tournament completed';
  else if (startsToday) eventLabel = 'Starts today · Live';
  else if (inProgress) {
    eventLabel = daysUntilEnd === 0 ? 'Final day' : daysUntilEnd > 0 ? `In progress · ends in ${daysUntilEnd} ${daysUntilEnd === 1 ? 'day' : 'days'}` : 'Tournament in progress';
  } else if (daysUntilStart !== null) {
    eventLabel = daysUntilStart === 0 ? 'Starts today' : `Starts in ${daysUntilStart} ${daysUntilStart === 1 ? 'day' : 'days'}`;
  }

  let registrationLabel = '';
  if (status === 'closed' || status === 'registration closed') {
    registrationLabel = 'Registration closed';
  } else if (registrationOpen && daysUntilRegistrationEnd !== null) {
    registrationLabel = daysUntilRegistrationEnd === 0
      ? 'Registration closes today'
      : `Registration closes in ${daysUntilRegistrationEnd} ${daysUntilRegistrationEnd === 1 ? 'day' : 'days'}`;
  } else if (!registrationOpen && daysUntilRegistrationStart !== null && daysUntilRegistrationStart > 0
    && (daysUntilRegistrationEnd === null || daysUntilRegistrationEnd >= daysUntilRegistrationStart)) {
    registrationLabel = `Registration opens in ${daysUntilRegistrationStart} ${daysUntilRegistrationStart === 1 ? 'day' : 'days'}`;
  } else if (status === 'open' || status === 'registration open'
    || daysUntilRegistrationEnd !== null && daysUntilRegistrationEnd < 0 || startsToday) {
    registrationLabel = 'Registration closed';
  } else if (registrationOpen) registrationLabel = 'Registration open';

  return {
    completed,
    hidden,
    inProgress,
    startsToday,
    registrationOpen,
    visible: !completed && !hidden,
    daysUntilStart,
    daysUntilEnd,
    eventLabel,
    registrationLabel,
  };
};

export const getTournamentDisplayStatus = (tournament, now = new Date()) => {
  const timeline = getTournamentTimeline(tournament, now);
  const status = String(tournament.status || '').trim().toLowerCase();
  if (timeline.hidden) return status === 'draft' || status === 'unpublished' ? 'Draft' : 'Cancelled';
  if (timeline.completed) return 'Completed';
  if (timeline.startsToday) return 'Starts Today';
  if (timeline.inProgress) return 'Live';
  if (timeline.registrationOpen) return 'Registration Open';
  if (timeline.registrationLabel.startsWith('Registration opens')) return 'Registration Opens Soon';
  if (timeline.registrationLabel === 'Registration closed' || status === 'closed') return 'Registration Closed';
  return status ? status.charAt(0).toUpperCase() + status.slice(1) : 'Date to be announced';
};

export const getTournamentEventStatus = (tournament, now = new Date()) => {
  const timeline = getTournamentTimeline(tournament, now);
  if (timeline.hidden) return String(tournament.status || '').toLowerCase() === 'draft' ? 'Draft' : 'Cancelled';
  if (timeline.completed) return 'Completed';
  if (timeline.startsToday) return 'Starts Today';
  if (timeline.inProgress) return 'Live';
  return 'Upcoming';
};

export const getTournamentRegistrationStatus = (tournament, now = new Date()) => {
  const timeline = getTournamentTimeline(tournament, now);
  if (timeline.registrationOpen) return 'Registration Open';
  if (timeline.registrationLabel.startsWith('Registration opens')) return 'Registration Opens Soon';
  return 'Registration Closed';
};

export const matchesTournamentStatusFilter = (tournament, filter, now = new Date()) => {
  if (!filter || filter === 'All') return true;
  const timeline = getTournamentTimeline(tournament, now);
  if (filter === 'Starting Soon') return timeline.daysUntilStart > 0 && timeline.daysUntilStart <= 7;
  if (filter === 'Upcoming') return getTournamentEventStatus(tournament, now) === 'Upcoming';
  if (filter === 'Live') return getTournamentEventStatus(tournament, now) === 'Live';
  if (filter === 'Starts Today') return timeline.startsToday;
  return getTournamentRegistrationStatus(tournament, now) === filter;
};

export const isTournamentCurrentlyVisible = (tournament, now = new Date()) => (
  getTournamentTimeline(tournament, now).visible
);
