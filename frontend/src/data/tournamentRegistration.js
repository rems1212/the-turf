const ACTIVE_REGISTRATION_STATUSES = new Set([
  'pending_payment',
  'pending',
  'confirmed',
  'approved',
]);

const recordId = (value) => String(value?._id || value?.id || value || '');

const isActiveRegistrationForEvent = (registration, tournamentId, eventKey) => (
  recordId(registration.tournament) === recordId(tournamentId)
  && (registration.eventKey || 'default') === (eventKey || 'default')
  && ACTIVE_REGISTRATION_STATUSES.has(registration.status)
);

export const findActiveIndividualRegistration = (registrations, tournamentId, eventKey) => (
  registrations.find((registration) => (
    isActiveRegistrationForEvent(registration, tournamentId, eventKey)
    && registration.registrationType === 'Individual'
  )) || null
);

export const findActiveTeamRegistration = (registrations, tournamentId, eventKey, teamId) => (
  registrations.find((registration) => (
    isActiveRegistrationForEvent(registration, tournamentId, eventKey)
    && registration.registrationType === 'Team'
    && recordId(registration.team) === recordId(teamId)
  )) || null
);
