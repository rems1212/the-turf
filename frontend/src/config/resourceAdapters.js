import { tournamentImages } from '../data/tournaments.js';
import { sports } from '../data/homeData.js';

const toId = (value) => String(value?._id || value?.id || value || '');
const displayDate = (value) => {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC' }).toUpperCase();
};
const dateInputValue = (value) => {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}-${String(date.getUTCDate()).padStart(2, '0')}`;
};
const formatPrice = (value) => Number(value) > 0
  ? `₹${Number(value).toLocaleString('en-IN')} / hour`
  : 'Contact for pricing';
const formatOpeningHours = (value) => {
  if (typeof value === 'string') return value;
  if (!value || typeof value !== 'object') return '';
  return Object.entries(value)
    .filter(([, hours]) => hours?.open && hours.from && hours.to)
    .map(([day, hours]) => `${day} ${hours.from}–${hours.to}`)
    .join(' · ');
};

export const normalizeTurfArea = (value) => {
  const area = String(value || '').trim().replace(/\s+/g, ' ');
  const compact = area.toLowerCase().replace(/[^a-z0-9]/g, '');
  if (['alkapuri', 'alkpuri'].includes(compact)) return 'Alkapuri';
  return area.toLowerCase().replace(/\b\w/g, (letter) => letter.toUpperCase());
};

const formatTurfAddress = (value, area) => String(value || '')
  .split(',')
  .map((part) => {
    const segment = part.trim();
    if (!segment) return '';
    if (normalizeTurfArea(segment) === area) return area;
    return segment.toLowerCase().replace(/\b\w/g, (letter) => letter.toUpperCase());
  })
  .filter(Boolean)
  .join(', ');

export const adaptTurf = (turf = {}) => {
  const area = normalizeTurfArea(turf.area || turf.turfAddress?.area || turf.locationLabel || '');
  const sportsList = Array.isArray(turf.sports) && turf.sports.length
    ? turf.sports
    : (turf.sport ? [turf.sport] : []);
  const address = turf.address || [area, turf.city || turf.turfAddress?.city].filter(Boolean).join(', ');
  return {
    ...turf,
    id: toId(turf),
    ownerId: toId(turf.owner),
    ownerName: turf.owner?.fullName || '',
    name: turf.name || '',
    area,
    city: turf.city || turf.turfAddress?.city || '',
    address: formatTurfAddress(address, area),
    sports: sportsList,
    facilities: turf.facilities || turf.features || [],
    openingHours: formatOpeningHours(turf.openingHours),
    openingSchedule: turf.openingSchedule || (turf.openingHours && typeof turf.openingHours === 'object' ? turf.openingHours : null),
    price: turf.price || formatPrice(turf.pricePerHour),
    pricePerHour: Number(turf.pricePerHour) || 0,
    image: turf.image || turf.images?.[0] || sports.find((sport) => sport.id === 'cricket')?.image || '',
    status: turf.status || 'active',
    registrationStatus: turf.registrationStatus || turf.status || 'active',
  };
};

export const adaptTournament = (tournament = {}) => {
  const date = dateInputValue(tournament.startDate || tournament.date);
  const sport = tournament.sport || '';
  const statusValue = String(tournament.status || '').toLowerCase();
  const status = statusValue === 'open'
    ? 'Registration Open'
    : statusValue === 'closed'
      ? 'Registration Closed'
      : statusValue.charAt(0).toUpperCase() + statusValue.slice(1);
  const venue = tournament.turf && typeof tournament.turf === 'object' ? tournament.turf : null;
  return {
    ...tournament,
    id: toId(tournament),
    date,
    dateLabel: displayDate(tournament.startDate || tournament.date),
    venueId: toId(venue || tournament.turf),
    venueName: venue?.name || tournament.venueName || 'Venue to be announced',
    area: venue?.turfAddress?.area || venue?.locationLabel || '',
    venue: venue ? adaptTurf(venue) : null,
    status,
    registrationType: tournament.registrationType || 'Team',
    teamCapacity: Number(tournament.teamCapacity) || 0,
    registeredTeams: Number(tournament.registeredTeams) || 0,
    entryFee: tournament.entryFee || 0,
    prizePool: tournament.prizePool || '',
    description: tournament.description || '',
    image: tournament.image || tournamentImages[sport] || tournamentImages.Cricket,
    format: tournament.format || 'Knockout',
    teams: Array.isArray(tournament.teams) ? tournament.teams : [],
  };
};

export const adaptMatch = (match = {}) => {
  const tournament = match.tournament && typeof match.tournament === 'object' ? match.tournament : null;
  const teamA = match.teamA && typeof match.teamA === 'object' ? match.teamA : null;
  const teamB = match.teamB && typeof match.teamB === 'object' ? match.teamB : null;
  const turf = match.turf && typeof match.turf === 'object' ? match.turf : null;
  const scheduledAt = match.scheduledAt ? new Date(match.scheduledAt) : null;
  const validScheduledAt = scheduledAt && !Number.isNaN(scheduledAt.getTime());
  return {
    ...match,
    id: toId(match),
    tournamentId: toId(tournament || match.tournamentId),
    tournamentName: tournament?.name || '',
    sportId: tournament?.sport || '',
    teamAId: toId(teamA || match.teamA),
    teamBId: toId(teamB || match.teamB),
    teams: [teamA?.name || '', teamB?.name || ''],
    turfId: toId(turf || match.turf),
    venue: turf?.name || '',
    date: validScheduledAt
      ? `${scheduledAt.getFullYear()}-${String(scheduledAt.getMonth() + 1).padStart(2, '0')}-${String(scheduledAt.getDate()).padStart(2, '0')}`
      : '',
    time: validScheduledAt
      ? `${String(scheduledAt.getHours()).padStart(2, '0')}:${String(scheduledAt.getMinutes()).padStart(2, '0')}`
      : '',
    phase: match.round || '',
    winnerId: toId(match.winner),
  };
};
