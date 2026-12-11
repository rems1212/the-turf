import test from 'node:test';
import assert from 'node:assert/strict';

import {
  API_BASE_URL,
  adminApi,
  apiRequest,
  authApi,
  bookingApi,
  getPlatformEventsUrl,
  getAuthToken,
  matchApi,
  notificationApi,
  paymentApi,
  playerApi,
  publicApi,
  registrationApi,
  setAuthToken,
  staffApi,
  teamApi,
  tournamentApi,
  turfApi,
  turfPlayerRequestApi,
} from '../src/config/api.js';

const createStorage = () => {
  const values = new Map();
  return {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, String(value)),
    removeItem: (key) => values.delete(key),
  };
};

test('API base URL defaults to the local Express service', () => {
  assert.equal(API_BASE_URL, 'http://localhost:5000/api');
});

test('API base URL follows the browser hostname unless a deployment override is configured', async () => {
  const previousWindow = globalThis.window;
  globalThis.window = { location: { protocol: 'http:', hostname: '172.27.128.1' } };
  try {
    const browserApi = await import(`../src/config/api.js?browser-host-${Date.now()}`);
    assert.equal(browserApi.API_BASE_URL, 'http://172.27.128.1:5000/api');
  } finally {
    if (previousWindow === undefined) delete globalThis.window;
    else globalThis.window = previousWindow;
  }
});

test('authentication state stays in memory and clears any legacy bearer token', () => {
  globalThis.localStorage = createStorage();
  localStorage.setItem('cliftAuthToken', 'legacy-token');
  setAuthToken(true);
  assert.equal(getAuthToken(), 'cookie-session');
  assert.equal(localStorage.getItem('cliftAuthToken'), null);
  setAuthToken(null);
  assert.equal(getAuthToken(), null);
});

test('API requests send JSON with cookies and no bearer token', async () => {
  globalThis.localStorage = createStorage();
  setAuthToken(true);
  const originalFetch = globalThis.fetch;
  let request;
  globalThis.fetch = async (url, options) => {
    request = { url, options };
    return { ok: true, json: async () => ({ ok: true }) };
  };

  try {
    const result = await apiRequest('/auth/login', {
      method: 'POST',
      body: { email: 'user@example.com' },
    });
    assert.deepEqual(result, { ok: true });
    assert.equal(request.url, `${API_BASE_URL}/auth/login`);
    assert.equal(request.options.credentials, 'include');
    assert.equal(request.options.headers.Authorization, undefined);
    assert.match(request.options.headers['X-Request-ID'], /^[A-Za-z0-9_-]{16,64}$/);
    assert.match(request.options.headers['X-Client-ID'], /^[A-Za-z0-9_-]{16,64}$/);
    assert.deepEqual(JSON.parse(request.options.body), { email: 'user@example.com' });
  } finally {
    globalThis.fetch = originalFetch;
    setAuthToken(false);
  }
});

test('live updates and payment actions use the configured backend routes', async () => {
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, options = {}) => {
    calls.push({ url, method: options.method || 'GET', body: options.body });
    return {
      ok: true,
      json: async () => url.includes('/payments/admin/all')
        ? { payments: [], pagination: { page: 1, limit: 50, total: 0, pages: 0 } }
        : url.endsWith('/payments/initiate')
          ? { payment: { id: 'payment-1' }, checkout: { paymentSessionId: 'session-1', environment: 'sandbox' } }
          : url.endsWith('/verify')
            ? { verified: true, status: 'paid' }
            : { reconciled: 0, results: [] },
    };
  };
  try {
    assert.match(getPlatformEventsUrl(), /^http:\/\/localhost:5000\/api\/events\?clientId=[A-Za-z0-9_-]+$/);
    await paymentApi.listAdmin({ page: 2, limit: 50, status: 'pending' });
    await paymentApi.reconcilePending();
    await paymentApi.initiate({ registrationId: 'registration-1', returnUrl: 'https://example.test/return' });
    await paymentApi.verify('payment-1');
    assert.deepEqual(calls.map(({ url, method }) => [url.slice(API_BASE_URL.length), method]), [
      ['/payments/admin/all?page=2&limit=50&status=pending', 'GET'],
      ['/payments/reconcile/pending', 'POST'],
      ['/payments/initiate', 'POST'],
      ['/payments/payment-1/verify', 'POST'],
    ]);
    assert.deepEqual(JSON.parse(calls[2].body), {
      registrationId: 'registration-1',
      returnUrl: 'https://example.test/return',
    });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('logged-out session restoration treats 401 as expected and deduplicates concurrent requests', async () => {
  const originalFetch = globalThis.fetch;
  let calls = 0;
  let resolveResponse;
  globalThis.fetch = () => {
    calls += 1;
    return new Promise((resolve) => { resolveResponse = resolve; });
  };

  try {
    setAuthToken(true);
    const firstRequest = authApi.me();
    const duplicateRequest = authApi.me();
    assert.equal(calls, 1);
    resolveResponse({
      ok: false,
      status: 401,
      headers: { get: () => 'server-request-id-1234' },
      json: async () => ({ message: 'Authentication required', requestId: 'server-request-id-1234' }),
    });
    const results = await Promise.allSettled([firstRequest, duplicateRequest]);
    assert.deepEqual(results.map(({ status }) => status), ['rejected', 'rejected']);
    assert.equal(results[0].reason.status, 401);
    assert.equal(results[0].reason.requestId, 'server-request-id-1234');
    assert.equal(getAuthToken(), null);
  } finally {
    globalThis.fetch = originalFetch;
    setAuthToken(false);
  }
});

test('a stale logged-out /me response does not clear a session established by MFA verification', async () => {
  const originalFetch = globalThis.fetch;
  let resolveResponse;
  globalThis.fetch = () => new Promise((resolve) => { resolveResponse = resolve; });

  try {
    setAuthToken(false);
    const pendingMe = authApi.me();
    setAuthToken(true);
    resolveResponse({
      ok: false,
      status: 401,
      headers: { get: () => 'stale-me-request-1234' },
      json: async () => ({ message: 'Authentication required' }),
    });
    await assert.rejects(pendingMe, (error) => error.status === 401);
    assert.equal(getAuthToken(), 'cookie-session');
  } finally {
    globalThis.fetch = originalFetch;
    setAuthToken(false);
  }
});

test('API errors retain structured SMTP codes and request IDs', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => ({
    ok: false,
    status: 503,
    headers: { get: () => 'smtp-request-id-1234' },
    json: async () => ({
      message: 'Could not connect to the email provider.',
      code: 'SMTP_CONNECTION',
      requestId: 'smtp-request-id-1234',
    }),
  });

  try {
    await assert.rejects(
      authApi.register({ email: 'user@example.com' }),
      (error) => error.status === 503
        && error.code === 'SMTP_CONNECTION'
        && error.requestId === 'smtp-request-id-1234'
        && error.message.includes('Reference: smtp-request-id-1234')
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('API timeouts retain the correlatable request ID', async () => {
  const originalFetch = globalThis.fetch;
  let requestId;
  globalThis.fetch = (_url, options) => {
    requestId = options.headers['X-Request-ID'];
    return new Promise((_resolve, reject) => {
      options.signal.addEventListener('abort', () => {
        reject(Object.assign(new Error('Aborted'), { name: 'AbortError' }));
      }, { once: true });
    });
  };

  try {
    await assert.rejects(
      apiRequest('/auth/register', { method: 'POST', body: {}, timeoutMs: 5 }),
      (error) => error.code === 'REQUEST_TIMEOUT'
        && error.requestId === requestId
        && error.message.includes(`Reference: ${requestId}`)
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('authenticated writes attach the CSRF token from the session endpoint', async () => {
  const originalFetch = globalThis.fetch;
  const requests = [];
  globalThis.fetch = async (url, options) => {
    requests.push({ url, options });
    return {
      ok: true,
      json: async () => url.endsWith('/auth/me')
        ? { user: { id: 'user-id' }, csrfToken: 'csrf-secret' }
        : { ok: true },
    };
  };

  try {
    setAuthToken(false);
    await authApi.me();
    await apiRequest('/bookings', { method: 'POST', body: {} });
    assert.equal(requests[1].options.headers['X-CSRF-Token'], 'csrf-secret');
    assert.equal(requests[1].options.headers.Authorization, undefined);
  } finally {
    globalThis.fetch = originalFetch;
    setAuthToken(false);
  }
});

test('email MFA challenge does not establish a session until its code is verified', async () => {
  const originalFetch = globalThis.fetch;
  const requests = [];
  globalThis.fetch = async (url, options) => {
    requests.push({ url, options });
    if (url.endsWith('/auth/login')) {
      return {
        ok: true,
        json: async () => ({
          mfaRequired: true,
          challengeId: 'email-challenge-id',
          email: 'user@example.com',
        }),
      };
    }
    return {
      ok: true,
      json: async () => ({ user: { id: 'user-id' }, csrfToken: 'session-csrf' }),
    };
  };

  try {
    setAuthToken(false);
    await authApi.login({ email: 'user@example.com', password: 'password' });
    assert.equal(getAuthToken(), null);
    await authApi.verifyMfa({ challengeId: 'email-challenge-id', code: '123456' });
    assert.equal(getAuthToken(), 'cookie-session');
    assert.deepEqual(requests.map(({ url }) => url), [
      `${API_BASE_URL}/auth/login`,
      `${API_BASE_URL}/auth/mfa/verify`,
    ]);
    assert.equal(requests[0].options.credentials, 'include');
    assert.equal(requests[1].options.credentials, 'include');
  } finally {
    globalThis.fetch = originalFetch;
    setAuthToken(false);
  }
});

test('auth API exposes the Express verification, registration, and login routes', async () => {
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, options) => {
    calls.push({ url, options });
    return { ok: true, json: async () => ({ message: 'accepted' }) };
  };

  try {
    await authApi.register({ email: 'user@example.com' });
    await authApi.login({ email: 'user@example.com', password: 'secret' });
    await authApi.verifyEmail({ email: 'user@example.com', code: '123456' });
    await authApi.verifyMfa({ challengeId: 'challenge-id', code: '123456' });
    assert.deepEqual(calls.map(({ url }) => url), [
      `${API_BASE_URL}/auth/register`,
      `${API_BASE_URL}/auth/login`,
      `${API_BASE_URL}/auth/verify-email`,
      `${API_BASE_URL}/auth/mfa/verify`,
    ]);
  } finally {
    globalThis.fetch = originalFetch;
    setAuthToken(false);
  }
});

test('resource clients read turf, tournament, booking, and registration API endpoints', async () => {
  globalThis.localStorage = createStorage();
  const originalFetch = globalThis.fetch;
  const paths = [];
  const responses = {
    '/turfs': { turfs: [{ _id: 'turf-id' }] },
    '/tournaments': { tournaments: [{ _id: 'tournament-id' }] },
    '/bookings': { bookings: [{ _id: 'booking-id' }] },
    '/registrations': { registrations: [{ _id: 'registration-id' }] },
    '/public/stats': { stats: { turfs: 4, tournaments: 8 } },
  };
  globalThis.fetch = async (url) => {
    const path = url.slice(API_BASE_URL.length);
    paths.push(path);
    return { ok: true, json: async () => responses[path] };
  };

  try {
    const [turfs, tournaments, bookings, registrations, stats] = await Promise.all([
      turfApi.list(),
      tournamentApi.list(),
      bookingApi.list(),
      registrationApi.list(),
      publicApi.stats(),
    ]);
    assert.deepEqual(paths.sort(), ['/bookings', '/public/stats', '/registrations', '/tournaments', '/turfs']);
    assert.equal(turfs[0]._id, 'turf-id');
    assert.equal(tournaments[0]._id, 'tournament-id');
    assert.equal(bookings[0]._id, 'booking-id');
    assert.equal(registrations[0]._id, 'registration-id');
    assert.deepEqual(stats, { turfs: 4, tournaments: 8 });
  } finally {
    globalThis.fetch = originalFetch;
    setAuthToken(false);
  }
});

test('team and turf availability mutations use the Phase 5 API routes', async () => {
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, options = {}) => {
    calls.push({ path: url.slice(API_BASE_URL.length), method: options.method || 'GET', body: options.body });
    const path = url.slice(API_BASE_URL.length);
    return {
      ok: true,
      status: 200,
      json: async () => path === '/teams'
        ? options.method === 'POST' ? { team: { id: 'team-1' } } : { teams: [{ id: 'team-1' }] }
        : path === '/teams/team-1'
          ? { team: { id: 'team-1' } }
          : path === '/turfs/manage/turf-1/blocked-slots'
            ? { slot: { _id: 'slot-1' } }
            : { turf: { availability: [] } },
    };
  };

  try {
    assert.deepEqual(await teamApi.list(), [{ id: 'team-1' }]);
    assert.deepEqual(await teamApi.create({ name: 'Team', sport: 'Cricket' }), { id: 'team-1' });
    await teamApi.update('team-1', { name: 'Updated Team' });
    await teamApi.archive('team-1');
    await turfApi.updateAvailability('turf-1', []);
    await turfApi.addBlockedSlot('turf-1', {
      date: '2030-01-02', sport: 'Cricket', fromTime: '10:00', toTime: '11:00',
    });
    await turfApi.removeBlockedSlot('turf-1', 'slot-1');
    assert.deepEqual(calls.map(({ path, method }) => [path, method]), [
      ['/teams', 'GET'],
      ['/teams', 'POST'],
      ['/teams/team-1', 'PATCH'],
      ['/teams/team-1', 'DELETE'],
      ['/turfs/manage/turf-1/availability', 'PUT'],
      ['/turfs/manage/turf-1/blocked-slots', 'POST'],
      ['/turfs/manage/turf-1/blocked-slots/slot-1', 'DELETE'],
    ]);
  } finally {
    globalThis.fetch = originalFetch;
    setAuthToken(false);
  }
});

test('match API lists public and player fixtures and persists admin changes', async () => {
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, options = {}) => {
    calls.push({ path: url.slice(API_BASE_URL.length), method: options.method || 'GET' });
    return { ok: true, json: async () => ({ matches: [], match: { id: 'match-1' }, tournaments: [], teams: [] }) };
  };

  try {
    await matchApi.list({ tournamentId: 'tournament-1' });
    await matchApi.listMine();
    await matchApi.adminOptions({ tournamentId: 'tournament-1' });
    await matchApi.create({ tournamentId: 'tournament-1' });
    await matchApi.update('match-1', { status: 'completed' });
    await matchApi.cancel('match-1');
    assert.deepEqual(calls, [
      { path: '/matches?tournamentId=tournament-1', method: 'GET' },
      { path: '/matches/mine', method: 'GET' },
      { path: '/matches/admin-options?tournamentId=tournament-1', method: 'GET' },
      { path: '/matches', method: 'POST' },
      { path: '/matches/match-1', method: 'PATCH' },
      { path: '/matches/match-1', method: 'DELETE' },
    ]);
  } finally {
    globalThis.fetch = originalFetch;
    setAuthToken(false);
  }
});

test('public profile, detail, and update API clients use the matching routes and query parameters', async () => {
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, options = {}) => {
    calls.push({ url, method: options.method || 'GET' });
    const result = url.includes('/players?')
      ? { players: [], pagination: { page: 2, pages: 3, total: 50 } }
      : url.endsWith('/players/player-1')
        ? { player: { id: 'player-1' } }
        : url.endsWith('/turfs/turf-1')
          ? { turf: { _id: 'turf-1' } }
          : url.endsWith('/tournaments/tournament-1')
            ? { tournament: { _id: 'tournament-1' } }
            : url.endsWith('/turfs/turf-1') && options.method === 'PATCH'
              ? { turf: { _id: 'turf-1' } }
              : url.endsWith('/auth/me') && options.method === 'PATCH'
                ? { user: { id: 'user-1' } }
                : { ok: true };
    return { ok: true, json: async () => result };
  };

  try {
    const page = await playerApi.listPage({ q: 'Riya', sport: 'Cricket', page: 2, limit: 24 });
    await playerApi.get('player-1');
    await turfApi.get('turf-1');
    await turfApi.getManaged('turf-1');
    await tournamentApi.get('tournament-1');
    await turfApi.update('turf-1', { name: 'Updated Turf' });
    await authApi.updateProfile({ profile: { firstName: 'Updated' } });
    assert.equal(page.pagination.page, 2);
    assert.ok(calls.some(({ url }) => url === `${API_BASE_URL}/players?q=Riya&sport=Cricket&page=2&limit=24`));
    assert.ok(calls.some(({ url }) => url === `${API_BASE_URL}/turfs/manage/turf-1`));
    assert.ok(calls.some(({ url }) => url === `${API_BASE_URL}/players/player-1`));
    assert.ok(calls.some(({ url }) => url === `${API_BASE_URL}/turfs/turf-1`));
    assert.ok(calls.some(({ url }) => url === `${API_BASE_URL}/tournaments/tournament-1`));
    assert.ok(calls.some(({ url, method }) => url === `${API_BASE_URL}/turfs/turf-1` && method === 'PATCH'));
    assert.ok(calls.some(({ url, method }) => url === `${API_BASE_URL}/auth/me` && method === 'PATCH'));
  } finally {
    globalThis.fetch = originalFetch;
    setAuthToken(false);
  }
});

test('Phase 7 staff, notification, and admin clients target the correct routes and methods', async () => {
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, options = {}) => {
    const path = url.slice(API_BASE_URL.length);
    calls.push({ path, method: options.method || 'GET', body: options.body });
    if (path === '/staff/applications/mine') return { ok: true, json: async () => ({ applications: [{ id: 'app-1' }] }) };
    if (path === '/staff/applications') return { ok: true, json: async () => ({ application: { id: 'app-2' } }) };
    if (path === '/staff/applications/app-1/withdraw') return { ok: true, json: async () => ({ application: { id: 'app-1', status: 'withdrawn' } }) };
    if (path === '/notifications/unread-count') return { ok: true, json: async () => ({ unreadCount: 3 }) };
    if (path.startsWith('/notifications/') && path.endsWith('/read')) return { ok: true, json: async () => ({ read: true }) };
    if (path === '/notifications/read-all') return { ok: true, json: async () => ({ updated: 2 }) };
    if (path === '/admin/stats') return { ok: true, json: async () => ({ stats: { users: { total: 5 } } }) };
    if (path === '/admin/tournaments') return { ok: true, json: async () => ({ tournaments: [{ id: 't1' }] }) };
    if (path === '/admin/sports' && (options.method || 'GET') === 'GET') return { ok: true, json: async () => ({ sports: [{ key: 'football' }] }) };
    if (path === '/admin/sports' && options.method === 'POST') return { ok: true, json: async () => ({ sport: { key: 'indoor-volleyball' } }) };
    if (path === '/admin/sports/indoor-volleyball') return { ok: true, json: async () => ({ sport: { key: 'indoor-volleyball', active: false } }) };
    if (path === '/admin/bank-details') return { ok: true, json: async () => ({ bankDetails: { accountNumber: '123456789012' } }) };
    if (path.startsWith('/admin/users?')) return { ok: true, json: async () => ({ users: [], pagination: { pages: 1 } }) };
    if (path === '/admin/users/user-1/deactivate') return { ok: true, json: async () => ({ user: { id: 'user-1', active: false } }) };
    if (path === '/admin/users/user-1/role') return { ok: true, json: async () => ({ user: { id: 'user-1', role: 'admin' } }) };
    if (path === '/admin/records/tournament/t1') return { ok: true, json: async () => ({ deleted: true }) };
    if (path.startsWith('/admin/staff-applications?')) return { ok: true, json: async () => ({ applications: [] }) };
    if (path === '/admin/staff-applications/app-1/decision') return { ok: true, json: async () => ({ application: { id: 'app-1', status: 'approved' } }) };
    if (path.startsWith('/admin/audit-logs')) return { ok: true, json: async () => ({ auditLogs: [] }) };
    return { ok: true, json: async () => ({}) };
  };

  try {
    assert.deepEqual(await staffApi.listApplications(), [{ id: 'app-1' }]);
    await staffApi.createApplication({ role: 'coach', tournament: 't1' });
    await staffApi.withdrawApplication('app-1');
    await notificationApi.list({ limit: 10, page: 2 });
    assert.equal(await notificationApi.unreadCount(), 3);
    await notificationApi.markRead('n1');
    await notificationApi.markAllRead();
    assert.equal((await adminApi.stats()).users.total, 5);
    assert.deepEqual(await adminApi.listTournaments(), [{ id: 't1' }]);
    assert.deepEqual(await adminApi.listSports(), [{ key: 'football' }]);
    assert.deepEqual(await adminApi.createSport({ key: 'indoor-volleyball' }), { key: 'indoor-volleyball' });
    assert.deepEqual(await adminApi.updateSport('indoor-volleyball', { active: false }), {
      key: 'indoor-volleyball',
      active: false,
    });
    await tournamentApi.respondInterest('t1', 'not_interested');
    await adminApi.getTournamentResponses('t1');
    assert.deepEqual(await adminApi.listAllUsers({ role: 'player' }), []);
    assert.deepEqual(await adminApi.getUserBankDetails({
      role: 'coach',
      email: 'coach@example.test',
    }), { bankDetails: { accountNumber: '123456789012' } });
    await adminApi.deactivateUser('user-1');
    await adminApi.setUserRole('user-1', 'admin');
    assert.deepEqual(await adminApi.permanentlyDelete('tournament', 't1'), { deleted: true });
    await adminApi.decideStaffApplication('app-1', 'approved');
    await adminApi.auditLogs({ limit: 20 });
    await adminApi.auditLogsPage({ page: 2, limit: 10, action: 'create', entity: 'User' });

    const routeChecks = calls.map(({ path, method }) => [path, method]);
    assert.ok(routeChecks.some(([p, m]) => p === '/staff/applications' && m === 'POST'));
    assert.ok(routeChecks.some(([p, m]) => p === '/notifications/n1/read' && m === 'POST'));
    assert.ok(routeChecks.some(([p, m]) => p === '/admin/users/user-1/deactivate' && m === 'POST'));
    assert.ok(routeChecks.some(([p, m]) => p === '/admin/users/user-1/role' && m === 'PATCH'));
    assert.ok(routeChecks.some(([p, m]) => p === '/admin/bank-details' && m === 'POST'));
    assert.ok(routeChecks.some(([p, m]) => p === '/admin/records/tournament/t1' && m === 'DELETE'));
    assert.ok(routeChecks.some(([p, m]) => p === '/admin/tournaments' && m === 'GET'));
    assert.ok(routeChecks.some(([p, m]) => p === '/admin/sports' && m === 'GET'));
    assert.ok(routeChecks.some(([p, m]) => p === '/admin/sports' && m === 'POST'));
    assert.ok(routeChecks.some(([p, m]) => p === '/admin/sports/indoor-volleyball' && m === 'PATCH'));
    assert.ok(routeChecks.some(([p, m]) => p === '/tournaments/t1/interest' && m === 'POST'));
    assert.ok(routeChecks.some(([p, m]) => p === '/admin/tournaments/t1/responses' && m === 'GET'));
    assert.ok(routeChecks.some(([p, m]) => p === '/admin/staff-applications/app-1/decision' && m === 'POST'));
    assert.ok(routeChecks.some(([p]) => p === '/admin/audit-logs?limit=20'));
    assert.ok(routeChecks.some(([p]) => p === '/notifications?limit=10&page=2'));
    assert.ok(routeChecks.some(([p]) => p === '/admin/audit-logs?page=2&limit=10&action=create&entity=User'));

    const decisionCall = calls.find(({ path }) => path === '/admin/staff-applications/app-1/decision');
    assert.deepEqual(JSON.parse(decisionCall.body), { decision: 'approved' });
    const bankDetailsCall = calls.find(({ path }) => path === '/admin/bank-details');
    assert.deepEqual(JSON.parse(bankDetailsCall.body), {
      role: 'coach',
      email: 'coach@example.test',
    });
    const interestCall = calls.find(({ path }) => path === '/tournaments/t1/interest');
    assert.deepEqual(JSON.parse(interestCall.body), { response: 'not_interested' });
  } finally {
    globalThis.fetch = originalFetch;
    setAuthToken(false);
  }
});

test('admin registration client fetches every database page and submits a rejection reason', async () => {
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, options = {}) => {
    const path = url.slice(API_BASE_URL.length);
    calls.push({ path, method: options.method || 'GET', body: options.body });
    if (path === '/registrations/admin/all?page=1&limit=100') {
      return { ok: true, json: async () => ({ registrations: [{ id: 'r1' }], pagination: { pages: 2 } }) };
    }
    if (path === '/registrations/admin/all?page=2&limit=100') {
      return { ok: true, json: async () => ({ registrations: [{ id: 'r2' }], pagination: { pages: 2 } }) };
    }
    if (path === '/registrations/admin/r1/reject') {
      return { ok: true, json: async () => ({ registration: { id: 'r1', status: 'rejected' } }) };
    }
    return { ok: false, status: 404, headers: { get: () => null }, json: async () => ({ message: 'Unexpected route' }) };
  };

  try {
    assert.deepEqual(await registrationApi.listAllAdmin(), [{ id: 'r1' }, { id: 'r2' }]);
    assert.deepEqual(await registrationApi.rejectByAdmin('r1', 'Eligibility issue'), { id: 'r1', status: 'rejected' });
    assert.deepEqual(calls.map(({ path, method }) => [path, method]), [
      ['/registrations/admin/all?page=1&limit=100', 'GET'],
      ['/registrations/admin/all?page=2&limit=100', 'GET'],
      ['/registrations/admin/r1/reject', 'POST'],
    ]);
    assert.deepEqual(JSON.parse(calls[2].body), { reason: 'Eligibility issue' });
  } finally {
    globalThis.fetch = originalFetch;
    setAuthToken(false);
  }
});

test('player and turf-owner join requests use the persisted API routes', async () => {
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, options = {}) => {
    calls.push({ path: url.slice(API_BASE_URL.length), method: options.method || 'GET', body: options.body });
    return { ok: true, json: async () => ({ requests: [], request: { id: 'request-1' } }) };
  };

  try {
    await turfPlayerRequestApi.listMine();
    await turfPlayerRequestApi.listManaged({ turfId: 'turf-1', status: 'pending' });
    await turfPlayerRequestApi.create({ turfId: 'turf-1', sportIds: ['Cricket'] });
    await turfPlayerRequestApi.respond('request-1', 'accepted');
    assert.deepEqual(calls.map(({ path, method }) => [path, method]), [
      ['/turf-player-requests/mine', 'GET'],
      ['/turf-player-requests/managed?turfId=turf-1&status=pending', 'GET'],
      ['/turf-player-requests', 'POST'],
      ['/turf-player-requests/request-1/respond', 'PATCH'],
    ]);
    assert.deepEqual(JSON.parse(calls[2].body), { turfId: 'turf-1', sportIds: ['Cricket'] });
    assert.deepEqual(JSON.parse(calls[3].body), { status: 'accepted' });
  } finally {
    globalThis.fetch = originalFetch;
    setAuthToken(false);
  }
});
