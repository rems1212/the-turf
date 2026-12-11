const defaultApiBaseUrl = typeof window === 'undefined'
  ? 'http://localhost:5000/api'
  : import.meta.env?.DEV
    ? `${window.location.origin}/api`
    : `${window.location.protocol}//${window.location.hostname}:5000/api`;

export const API_BASE_URL = (import.meta.env?.VITE_API_BASE_URL || defaultApiBaseUrl).replace(/\/+$/, '');
export const API_URL = API_BASE_URL;
let hasSession = false;
let csrfToken = null;
let currentUserRequest;
let authStateRevision = 0;

const createRequestId = () => globalThis.crypto?.randomUUID?.()
  || `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;

let clientId;
const getClientId = () => {
  if (clientId) return clientId;
  try {
    clientId = typeof sessionStorage !== 'undefined' ? sessionStorage.getItem('cliftClientId') : null;
  } catch {
    clientId = null;
  }
  if (!clientId) {
    clientId = createRequestId();
    try {
      if (typeof sessionStorage !== 'undefined') sessionStorage.setItem('cliftClientId', clientId);
    } catch {
      // The in-memory ID is sufficient when storage is unavailable.
    }
  }
  return clientId;
};

export const getPlatformEventsUrl = () => (
  `${API_BASE_URL}/events?clientId=${encodeURIComponent(getClientId())}`
);

export const getAuthToken = () => (hasSession ? 'cookie-session' : null);

export const setAuthToken = (authenticated) => {
  authStateRevision += 1;
  hasSession = Boolean(authenticated);
  if (!hasSession) csrfToken = null;
  if (typeof localStorage !== 'undefined') localStorage.removeItem('cliftAuthToken');
};

export async function apiRequest(path, options = {}) {
  const { method = 'GET', body, timeoutMs = 20000 } = options;
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), timeoutMs);
  const requestMethod = method.toUpperCase();
  const requestId = createRequestId();
  const authRevisionAtStart = authStateRevision;

  try {
    const response = await fetch(`${API_BASE_URL}${path}`, {
      method: requestMethod,
      credentials: 'include',
      headers: {
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        ...(!['GET', 'HEAD', 'OPTIONS'].includes(requestMethod)
          && hasSession && csrfToken
          ? { 'X-CSRF-Token': csrfToken }
          : {}),
        'X-Request-ID': requestId,
        'X-Client-ID': getClientId(),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: controller.signal,
    });
    const result = await response.json().catch(() => ({}));

    if (!response.ok) {
      if (response.status === 401 && path !== '/auth/login'
        && (path !== '/auth/me' || authRevisionAtStart === authStateRevision)) {
        setAuthToken(false);
      }
      const responseRequestId = result.requestId || response.headers?.get?.('X-Request-ID') || requestId;
      const message = result.message || `Request failed with status ${response.status}`;
      throw Object.assign(new Error(`${message} (Reference: ${responseRequestId})`), {
        status: response.status,
        code: result.code,
        references: result.references,
        requestId: responseRequestId,
        retryAfterSeconds: result.retryAfterSeconds,
      });
    }

    if (result.csrfToken) csrfToken = result.csrfToken;
    if (path === '/auth/login' && result.mfaRequired) setAuthToken(false);
    if ((path === '/auth/login' || path === '/auth/google/login' || path === '/auth/mfa/verify' || path === '/auth/me')
      && result.user && result.csrfToken) {
      setAuthToken(true);
    }
    if (path === '/auth/logout') setAuthToken(false);
    return result;
  } catch (error) {
    if (error?.name === 'AbortError') {
      throw Object.assign(
        new Error(`The request timed out after ${Math.round(timeoutMs / 1000)} seconds. The server may still be processing it. Reference: ${requestId}`),
        { status: 0, code: 'REQUEST_TIMEOUT', requestId }
      );
    }
    throw error instanceof Error ? error : new Error('Network error while contacting the backend.');
  } finally {
    clearTimeout(timeoutId);
  }
}

export const authApi = {
  login: (credentials) => apiRequest('/auth/login', { method: 'POST', body: credentials }),
  googleProfile: (idToken) => apiRequest('/auth/google/profile', { method: 'POST', body: { idToken } }),
  googleLogin: (idToken, role) => apiRequest('/auth/google/login', { method: 'POST', body: { idToken, role } }),
  register: (profile) => apiRequest('/auth/register', { method: 'POST', body: profile }),
  registerTurfOwner: (profile) => apiRequest('/auth/register/turf-owner', { method: 'POST', body: profile }),
  verifyEmail: (challenge) => apiRequest('/auth/verify-email', { method: 'POST', body: challenge }),
  resendVerification: (email) => apiRequest('/auth/resend-verification', { method: 'POST', body: { email } }),
  verifyMfa: (challenge) => apiRequest('/auth/mfa/verify', { method: 'POST', body: challenge }),
  resendMfa: (challengeId) => apiRequest('/auth/mfa/resend', { method: 'POST', body: { challengeId } }),
  requestPasswordReset: (email) => apiRequest('/auth/password/forgot', { method: 'POST', body: { email } }),
  resetPassword: (challenge) => apiRequest('/auth/password/reset', { method: 'POST', body: challenge }),
  logout: () => apiRequest('/auth/logout', { method: 'POST' }),
  me: () => {
    if (!currentUserRequest) {
      currentUserRequest = apiRequest('/auth/me').finally(() => {
        currentUserRequest = undefined;
      });
    }
    return currentUserRequest;
  },
  privateProfile: () => apiRequest('/auth/me/private-profile'),
  updateProfile: (updates) => apiRequest('/auth/me', { method: 'PATCH', body: updates }),
};

const withQuery = (path, filters = {}) => {
  const query = new URLSearchParams();
  Object.entries(filters).forEach(([key, value]) => {
    if (value !== undefined && value !== null && String(value).trim()) query.set(key, String(value));
  });
  const suffix = query.toString();
  return suffix ? `${path}?${suffix}` : path;
};

export const turfApi = {
  list: async (filters) => (await apiRequest(withQuery('/turfs', filters))).turfs,
  listPage: async (filters) => apiRequest(withQuery('/turfs', filters)),
  listManaged: async () => (await apiRequest('/turfs/manage')).turfs,
  get: async (turfId) => (await apiRequest(`/turfs/${encodeURIComponent(turfId)}`)).turf,
  getManaged: async (turfId) => (await apiRequest(`/turfs/manage/${encodeURIComponent(turfId)}`)).turf,
  create: async (turf) => (await apiRequest('/turfs', { method: 'POST', body: turf })).turf,
  update: async (turfId, updates) => (await apiRequest(`/turfs/${encodeURIComponent(turfId)}`, { method: 'PATCH', body: updates })).turf,
  updateAvailability: (turfId, availability) => apiRequest(`/turfs/manage/${encodeURIComponent(turfId)}/availability`, { method: 'PUT', body: { availability } }),
  addBlockedSlot: async (turfId, slot) => (await apiRequest(`/turfs/manage/${encodeURIComponent(turfId)}/blocked-slots`, { method: 'POST', body: slot })).slot,
  removeBlockedSlot: (turfId, slotId) => apiRequest(`/turfs/manage/${encodeURIComponent(turfId)}/blocked-slots/${encodeURIComponent(slotId)}`, { method: 'DELETE' }),
  deactivate: async (turfId) => (await apiRequest(`/turfs/${encodeURIComponent(turfId)}/status`, { method: 'PATCH', body: { status: 'inactive' } })).turf,
  setStatus: async (turfId, status) => (await apiRequest(`/turfs/${encodeURIComponent(turfId)}/status`, { method: 'PATCH', body: { status } })).turf,
};

export const tournamentApi = {
  list: async (filters) => (await apiRequest(withQuery('/tournaments', filters))).tournaments,
  listPage: async (filters) => apiRequest(withQuery('/tournaments', filters)),
  get: async (tournamentId) => (await apiRequest(`/tournaments/${encodeURIComponent(tournamentId)}`)).tournament,
  create: async (tournament) => (await apiRequest('/tournaments', { method: 'POST', body: tournament })).tournament,
  update: async (tournamentId, updates) => (await apiRequest(`/tournaments/${encodeURIComponent(tournamentId)}`, { method: 'PATCH', body: updates })).tournament,
  listMine: async () => (await apiRequest('/tournaments/mine')).tournaments,
  saveInterest: async (tournamentId) => apiRequest(`/tournaments/${encodeURIComponent(tournamentId)}/interest`, { method: 'POST' }),
  respondInterest: async (tournamentId, response) => apiRequest(`/tournaments/${encodeURIComponent(tournamentId)}/interest`, {
    method: 'POST',
    body: { response },
  }),
  removeInterest: async (tournamentId) => apiRequest(`/tournaments/${encodeURIComponent(tournamentId)}/interest`, { method: 'DELETE' }),
  myInterests: async () => apiRequest('/tournaments/interests/mine'),
};

export const sportApi = {
  list: async () => (await apiRequest('/sports')).sports,
};

export const playerApi = {
  list: async (filters) => (await apiRequest(withQuery('/players', filters))).players,
  listPage: async (filters) => apiRequest(withQuery('/players', filters)),
  get: async (playerId) => (await apiRequest(`/players/${encodeURIComponent(playerId)}`)).player,
};

export const turfPlayerRequestApi = {
  listMine: async () => (await apiRequest('/turf-player-requests/mine')).requests,
  listManaged: async (filters = {}) => (await apiRequest(withQuery('/turf-player-requests/managed', filters))).requests,
  create: async (request) => (await apiRequest('/turf-player-requests', { method: 'POST', body: request })).request,
  respond: async (requestId, status) => (await apiRequest(`/turf-player-requests/${encodeURIComponent(requestId)}/respond`, {
    method: 'PATCH',
    body: { status },
  })).request,
};

export const bookingApi = {
  list: async (filters = {}) => (await apiRequest(withQuery('/bookings', filters))).bookings,
  create: async (booking) => (await apiRequest('/bookings', { method: 'POST', body: booking })).booking,
  updateStatus: async (bookingId, status) => (await apiRequest(`/bookings/${encodeURIComponent(bookingId)}/status`, { method: 'PATCH', body: { status } })).booking,
};

export const paymentApi = {
  initiate: (payment) => apiRequest('/payments/initiate', { method: 'POST', body: payment }),
  verify: (paymentId) => apiRequest(`/payments/${encodeURIComponent(paymentId)}/verify`, { method: 'POST' }),
  listAdmin: async (filters = {}) => apiRequest(withQuery('/payments/admin/all', filters)),
  reconcilePending: async () => apiRequest('/payments/reconcile/pending', { method: 'POST' }),
};

export const teamApi = {
  list: async () => (await apiRequest('/teams')).teams,
  create: async (team) => (await apiRequest('/teams', { method: 'POST', body: team })).team,
  update: async (teamId, updates) => (await apiRequest(`/teams/${encodeURIComponent(teamId)}`, { method: 'PATCH', body: updates })).team,
  archive: (teamId) => apiRequest(`/teams/${encodeURIComponent(teamId)}`, { method: 'DELETE' }),
};

export const matchApi = {
  list: async (filters = {}) => (await apiRequest(withQuery('/matches', filters))).matches,
  listMine: async () => (await apiRequest('/matches/mine')).matches,
  adminOptions: async (filters = {}) => apiRequest(withQuery('/matches/admin-options', filters)),
  create: async (match) => (await apiRequest('/matches', { method: 'POST', body: match })).match,
  update: async (matchId, updates) => (await apiRequest(`/matches/${encodeURIComponent(matchId)}`, { method: 'PATCH', body: updates })).match,
  cancel: async (matchId) => (await apiRequest(`/matches/${encodeURIComponent(matchId)}`, { method: 'DELETE' })).match,
};

export const registrationApi = {
  list: async () => (await apiRequest('/registrations')).registrations,
  listAllAdmin: async () => {
    const firstPage = await apiRequest('/registrations/admin/all?page=1&limit=100');
    const pageCount = firstPage.pagination?.pages || 1;
    if (pageCount <= 1) return firstPage.registrations || [];
    const remainingPages = await Promise.all(Array.from({ length: pageCount - 1 }, (_, index) =>
      apiRequest(`/registrations/admin/all?page=${index + 2}&limit=100`)
    ));
    return [...(firstPage.registrations || []), ...remainingPages.flatMap(({ registrations }) => registrations || [])];
  },
  rejectByAdmin: async (registrationId, reason) => (await apiRequest(`/registrations/admin/${encodeURIComponent(registrationId)}/reject`, {
    method: 'POST',
    body: reason ? { reason } : {},
  })).registration,
  listForTournament: async (tournamentId) => (await apiRequest(`/registrations/tournament/${encodeURIComponent(tournamentId)}`)).registrations,
  availability: async (tournamentId, eventKey) => apiRequest(withQuery(`/registrations/tournament/${encodeURIComponent(tournamentId)}/availability`, { eventKey })),
  create: async (registration) => (await apiRequest('/registrations', { method: 'POST', body: registration })).registration,
  confirm: async (registrationId) => (await apiRequest(`/registrations/${encodeURIComponent(registrationId)}/confirm`, { method: 'POST' })).registration,
  confirmPartner: async (registrationId) => (await apiRequest(`/registrations/${encodeURIComponent(registrationId)}/partner-confirmation`, {
    method: 'POST',
    body: {},
  })).registration,
  respondPartner: async (registrationId, decision) => (await apiRequest(`/registrations/${encodeURIComponent(registrationId)}/partner-confirmation`, {
    method: 'POST',
    body: { decision },
  })).registration,
  cancel: async (registrationId) => (await apiRequest(`/registrations/${encodeURIComponent(registrationId)}/cancel`, { method: 'POST' })).registration,
};

export const staffApi = {
  listApplications: async () => (await apiRequest('/staff/applications/mine')).applications,
  getApplication: async (applicationId) => (await apiRequest(`/staff/applications/${encodeURIComponent(applicationId)}`)).application,
  createApplication: async (application) => (await apiRequest('/staff/applications', { method: 'POST', body: application })).application,
  withdrawApplication: async (applicationId) => (await apiRequest(`/staff/applications/${encodeURIComponent(applicationId)}/withdraw`, { method: 'POST' })).application,
};

export const notificationApi = {
  list: async (filters = {}) => apiRequest(withQuery('/notifications', filters)),
  unreadCount: async () => (await apiRequest('/notifications/unread-count')).unreadCount,
  markRead: async (notificationId) => apiRequest(`/notifications/${encodeURIComponent(notificationId)}/read`, { method: 'POST' }),
  markAllRead: async () => apiRequest('/notifications/read-all', { method: 'POST' }),
};

export const publicApi = {
  stats: async () => (await apiRequest('/public/stats')).stats,
};

export const adminApi = {
  stats: async () => (await apiRequest('/admin/stats')).stats,
  listTournaments: async () => (await apiRequest('/admin/tournaments')).tournaments,
  listSports: async () => (await apiRequest('/admin/sports')).sports,
  createSport: async (sport) => (await apiRequest('/admin/sports', { method: 'POST', body: sport })).sport,
  updateSport: async (sportKey, updates) => (await apiRequest(`/admin/sports/${encodeURIComponent(sportKey)}`, {
    method: 'PATCH',
    body: updates,
  })).sport,
  getTournamentResponses: async (tournamentId) => apiRequest(`/admin/tournaments/${encodeURIComponent(tournamentId)}/responses`),
  listUsers: async (filters) => apiRequest(withQuery('/admin/users', filters)),
  listAllUsers: async (filters = {}) => {
    const firstPage = await apiRequest(withQuery('/admin/users', { ...filters, page: 1, limit: 100 }));
    const pageCount = firstPage.pagination?.pages || 1;
    if (pageCount <= 1) return firstPage.users || [];
    const remainingPages = await Promise.all(Array.from({ length: pageCount - 1 }, (_, index) =>
      apiRequest(withQuery('/admin/users', { ...filters, page: index + 2, limit: 100 }))
    ));
    return [...(firstPage.users || []), ...remainingPages.flatMap(({ users }) => users || [])];
  },
  getUser: async (userId) => (await apiRequest(`/admin/users/${encodeURIComponent(userId)}`)).user,
  getUserBankDetails: async (filters) => apiRequest('/admin/bank-details', { method: 'POST', body: filters }),
  updateUser: async (userId, updates) => (await apiRequest(`/admin/users/${encodeURIComponent(userId)}`, { method: 'PATCH', body: updates })).user,
  deactivateUser: async (userId) => apiRequest(`/admin/users/${encodeURIComponent(userId)}/deactivate`, { method: 'POST' }),
  reactivateUser: async (userId) => (await apiRequest(`/admin/users/${encodeURIComponent(userId)}/reactivate`, { method: 'POST' })).user,
  setUserRole: async (userId, role) => (await apiRequest(`/admin/users/${encodeURIComponent(userId)}/role`, { method: 'PATCH', body: { role } })).user,
  permanentlyDelete: async (type, id) => apiRequest(`/admin/records/${encodeURIComponent(type)}/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  listStaffApplications: async (filters) => (await apiRequest(withQuery('/admin/staff-applications', filters))).applications,
  decideStaffApplication: async (applicationId, decision, reason) => (await apiRequest(`/admin/staff-applications/${encodeURIComponent(applicationId)}/decision`, { method: 'POST', body: { decision, ...(reason ? { reason } : {}) } })).application,
  auditLogs: async (filters) => (await apiRequest(withQuery('/admin/audit-logs', filters))).auditLogs,
  auditLogsPage: async (filters) => apiRequest(withQuery('/admin/audit-logs', filters)),
};
