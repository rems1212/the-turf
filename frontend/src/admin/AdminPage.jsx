import { useEffect, useState } from 'react';
import AdminLayout from './AdminLayout';
import AdminIcon from './AdminIcon';
import { normalizePath, route } from '../config/routes';
import AdminDashboard from './AdminDashboard';
import PlayersPage from './PlayersPage';
import StaffManagementPage from './StaffManagementPage';
import TurfOwnersPage from './TurfOwnersPage';
import TurfsPage from './TurfsPage';
import TurfsCreatePage from './TurfsCreatePage';
import TeamsPage from './TeamsPage';
import TournamentsPage from './TournamentsPage';
import TournamentFormPage from './TournamentFormPage';
import { splitAdminPath } from './adminNav';
import AdminRegistrationsPage from './AdminRegistrationsPage';
import TournamentDetailPage from './TournamentDetailPage';
import MatchesPage from './MatchesPage';
import ReportsPage from './ReportsPage';
import NotificationsPage from './NotificationsPage';
import ActivityPage from './ActivityPage';
import { notificationApi } from '../config/api';
import SettingsPage from './SettingsPage';
import BookingsPage from './BookingsPage';
import PaymentsPage from './PaymentsPage';
import BankDetailsLookupPage from './BankDetailsLookupPage';
import SportsConfigurationPage from './SportsConfigurationPage';

// AdminPage resolves the current /admin/* URL to a section and renders it inside
// the shared AdminLayout.
//
// Route-specific modules share this protected shell while keeping their data
// loading and actions local to the relevant page.

const sectionMeta = {
  '/admin/dashboard': { kicker: 'OVERVIEW', title: 'PLATFORM DASHBOARD', text: 'Key platform metrics, recent activity and quick actions will appear here.' },
  '/admin/tournaments': { kicker: 'TOURNAMENTS', title: 'TOURNAMENT MANAGEMENT', text: 'Create, schedule and manage tournaments across every stage of their lifecycle.' },
  '/admin/registrations': { kicker: 'REGISTRATIONS', title: 'REGISTRATIONS', text: 'Review player, team and tournament registrations awaiting approval.' },
  '/admin/sports': { kicker: 'SPORTS & RULES', title: 'SPORT CONFIGURATION', text: 'Manage official sport formats, team composition and event registration rules.' },
  '/admin/bookings': { kicker: 'BOOKINGS', title: 'BOOKING MANAGEMENT', text: 'Review turf bookings and manage their database status.' },
  '/admin/payments': { kicker: 'PAYMENTS', title: 'PAYMENT MANAGEMENT', text: 'Review persisted payment records and reconcile pending provider updates.' },
  '/admin/bank-details': { kicker: 'BANK DETAILS', title: 'BANK DETAILS LOOKUP', text: 'View registered payout details for a verified user account.' },
  '/admin/players': { kicker: 'PLAYERS', title: 'PLAYER MANAGEMENT', text: 'Search, verify and manage every registered player on the platform.' },
  '/admin/staff': { kicker: 'COACHES & SCORERS', title: 'STAFF MANAGEMENT', text: 'Review coach and scorer registrations, assignments and player support coverage.' },
  '/admin/teams': { kicker: 'TEAMS', title: 'TEAM MANAGEMENT', text: 'Teams created by turf owners and their squads will be managed here.' },
  '/admin/turf-owners': { kicker: 'TURF OWNERS', title: 'TURF OWNER MANAGEMENT', text: 'Verify turf owners and manage their access to the platform.' },
  '/admin/turfs': { kicker: 'TURFS', title: 'TURF MANAGEMENT', text: 'Approve and manage every registered venue and its listing details.' },
  '/admin/matches': { kicker: 'MATCHES & RESULTS', title: 'MATCHES & RESULTS', text: 'Schedule matches and publish results for every tournament.' },
  '/admin/reports': { kicker: 'REPORTS', title: 'REPORTS & ANALYTICS', text: 'Platform-wide reporting and downloadable summaries will live here.' },
  '/admin/notifications': { kicker: 'NOTIFICATIONS', title: 'NOTIFICATIONS', text: 'Compose and broadcast notifications to players, owners and teams.' },
  '/admin/activity': { kicker: 'ACTIVITY', title: 'ACTIVITY LOGS', text: 'A chronological audit trail of administrative actions.' },
  '/admin/settings': { kicker: 'SETTINGS', title: 'PLATFORM SETTINGS', text: 'Configure platform-wide defaults, sports and operational settings.' },
  '/admin/profile': { kicker: 'ACCOUNT', title: 'ADMIN PROFILE', text: 'Manage your administrator account details and preferences.' },
};

function AdminPage({ admin, logout }) {
  const [notificationCount, setNotificationCount] = useState(0);
  const [notificationError, setNotificationError] = useState('');
  useEffect(() => {
    let active = true;
    notificationApi.unreadCount().then((count) => {
      if (active) setNotificationCount(count);
    }).catch((error) => {
      if (active) setNotificationError(error.message || 'Unable to load notification count.');
    });
    return () => { active = false; };
  }, []);

  const path = normalizePath();
  const clean = splitAdminPath(path);
  // Any deeper path (e.g. /admin/tournaments/123) maps to its parent section.
  const base = clean === '/admin' ? '/admin/dashboard' : clean;
  const tournamentId = clean.startsWith('/admin/tournaments/') ? clean.split('/')[3] : null;
  const meta = sectionMeta[base] || {
    kicker: 'ADMIN',
    title: 'SECTION NOT FOUND',
    text: 'This admin section is not available yet.',
  };

  // Dashboard is fully implemented; other sections remain scaffolded until
  // their own milestone.
  if (base === '/admin/dashboard') {
    return (
      <AdminLayout admin={admin} notificationCount={notificationCount} notificationError={notificationError} onLogout={logout}>
        <AdminDashboard />
      </AdminLayout>
    );
  }

  if (base === '/admin/players') {
    return (
      <AdminLayout admin={admin} notificationCount={notificationCount} notificationError={notificationError} onLogout={logout}>
        <PlayersPage />
      </AdminLayout>
    );
  }

  if (base === '/admin/staff') {
    return (
      <AdminLayout admin={admin} notificationCount={notificationCount} notificationError={notificationError} onLogout={logout}>
        <StaffManagementPage />
      </AdminLayout>
    );
  }

  if (base === '/admin/turf-owners') {
    return (
      <AdminLayout admin={admin} notificationCount={notificationCount} notificationError={notificationError} onLogout={logout}>
        <TurfOwnersPage />
      </AdminLayout>
    );
  }

  if (base === '/admin/turfs/create') {
    return (
      <AdminLayout admin={admin} notificationCount={notificationCount} notificationError={notificationError} onLogout={logout}>
        <TurfsCreatePage />
      </AdminLayout>
    );
  }

  if (base === '/admin/turfs') {
    return (
      <AdminLayout admin={admin} notificationCount={notificationCount} notificationError={notificationError} onLogout={logout}>
        <TurfsPage />
      </AdminLayout>
    );
  }

  if (base === '/admin/teams') {
    return (
      <AdminLayout admin={admin} notificationCount={notificationCount} notificationError={notificationError} onLogout={logout}>
        <TeamsPage />
      </AdminLayout>
    );
  }

  if (base === '/admin/matches') {
    return <AdminLayout admin={admin} notificationCount={notificationCount} notificationError={notificationError} onLogout={logout}><MatchesPage /></AdminLayout>;
  }

  if (base === '/admin/reports') {
    return <AdminLayout admin={admin} notificationCount={notificationCount} notificationError={notificationError} onLogout={logout}><ReportsPage /></AdminLayout>;
  }

  if (base === '/admin/notifications') {
    return <AdminLayout admin={admin} notificationCount={notificationCount} notificationError={notificationError} onLogout={logout}><NotificationsPage /></AdminLayout>;
  }

  if (base === '/admin/activity') {
    return <AdminLayout admin={admin} notificationCount={notificationCount} notificationError={notificationError} onLogout={logout}><ActivityPage /></AdminLayout>;
  }

  if (base === '/admin/settings') {
    return <AdminLayout admin={admin} notificationCount={notificationCount} notificationError={notificationError} onLogout={logout}><SettingsPage admin={admin} logout={logout} /></AdminLayout>;
  }

  if (base === '/admin/profile') {
    return <AdminLayout admin={admin} notificationCount={notificationCount} notificationError={notificationError} onLogout={logout}><SettingsPage admin={admin} logout={logout} /></AdminLayout>;
  }

  if (base === '/admin/tournaments/create') {
    return (
      <AdminLayout admin={admin} notificationCount={notificationCount} notificationError={notificationError} onLogout={logout}>
        <TournamentFormPage />
      </AdminLayout>
    );
  }

  if (base === '/admin/tournaments' && new URLSearchParams(window.location.search).get('view') === 'create') {
    return <AdminLayout admin={admin} notificationCount={notificationCount} notificationError={notificationError} onLogout={logout}><TournamentFormPage /></AdminLayout>;
  }

  if (base === '/admin/tournaments') {
    return (
      <AdminLayout admin={admin} notificationCount={notificationCount} notificationError={notificationError} onLogout={logout}>
        <TournamentsPage />
      </AdminLayout>
    );
  }

  if (clean.startsWith('/admin/tournaments/') && tournamentId) {
    return <AdminLayout admin={admin} notificationCount={notificationCount} notificationError={notificationError} onLogout={logout}><TournamentDetailPage tournamentId={tournamentId} /></AdminLayout>;
  }

  if (base === '/admin/registrations') {
    return <AdminLayout admin={admin} notificationCount={notificationCount} notificationError={notificationError} onLogout={logout}><AdminRegistrationsPage /></AdminLayout>;
  }

  if (base === '/admin/sports') {
    return <AdminLayout admin={admin} notificationCount={notificationCount} notificationError={notificationError} onLogout={logout}><SportsConfigurationPage /></AdminLayout>;
  }

  if (base === '/admin/bookings') {
    return <AdminLayout admin={admin} notificationCount={notificationCount} notificationError={notificationError} onLogout={logout}><BookingsPage /></AdminLayout>;
  }

  if (base === '/admin/payments') {
    return <AdminLayout admin={admin} notificationCount={notificationCount} notificationError={notificationError} onLogout={logout}><PaymentsPage /></AdminLayout>;
  }

  if (base === '/admin/bank-details') {
    return <AdminLayout admin={admin} notificationCount={notificationCount} notificationError={notificationError} onLogout={logout}><BankDetailsLookupPage /></AdminLayout>;
  }

  return (
    <AdminLayout admin={admin} notificationCount={notificationCount} notificationError={notificationError} onLogout={logout}>
      <div className="admin-page">
        <div className="admin-page-hero">
          <div className="admin-page-hero-copy">
            <span className="section-kicker">{meta.kicker}</span>
            <h2>{meta.title}</h2>
            <p>{meta.text}</p>
          </div>
          <div className="admin-page-hero-actions">
            <button type="button" className="btn btn-secondary admin-action-btn" onClick={() => { window.location.href = route('/admin/settings'); }}>
              <AdminIcon name="cog" size={16} /> Settings
            </button>
            <button type="button" className="btn btn-primary admin-action-btn" onClick={() => { window.location.href = route('/admin/tournaments?view=create'); }}>
              <AdminIcon name="trophy" size={16} /> New Tournament
            </button>
          </div>
        </div>

        <section className="admin-placeholder" aria-label="Module placeholder">
          <span className="admin-placeholder-icon"><AdminIcon name="grid" size={22} /></span>
          <h3>Coming in the next milestone</h3>
          <p>
            The admin shell, protected routing and navigation are live. This module is
            scaffolded and will be implemented in a following part.
          </p>
        </section>
      </div>
    </AdminLayout>
  );
}

export default AdminPage;