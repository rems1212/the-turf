import { useEffect, useMemo, useState } from 'react';
import AdminIcon from './AdminIcon';
import { adminApi } from '../config/api';

const count = (value) => Number.isFinite(Number(value)) ? Number(value) : '—';
const statusCount = (statuses, status) => statuses ? count(statuses[status]) : '—';
const statusTotal = (statuses, keys) => statuses
  ? count(keys.reduce((total, key) => total + (Number(statuses[key]) || 0), 0))
  : '—';

export default function ReportsPage() {
  const [refreshKey, setRefreshKey] = useState(0);
  const [stats, setStats] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError('');
    adminApi.stats()
      .then((result) => { if (active) setStats(result); })
      .catch((loadError) => {
        if (active) {
          setStats(null);
          setError(loadError.message || 'Unable to load database analytics.');
        }
      })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [refreshKey]);

  const groups = useMemo(() => {
    if (!stats) return [];
    const userStatuses = stats.users?.byRoleStatus || {};
    const makeGroup = (key, label, icon, values) => ({
      key, label, icon, total: count(values.total), items: values.items,
    });
    return [
      makeGroup('players', 'Players', 'users', {
        total: stats.users?.byRole?.player,
        items: [['Active', statusCount(userStatuses.player, 'active')], ['Inactive', statusCount(userStatuses.player, 'inactive')]],
      }),
      makeGroup('owners', 'Turf Owners', 'badge', {
        total: stats.users?.byRole?.['turf-owner'],
        items: [['Active', statusCount(userStatuses['turf-owner'], 'active')], ['Inactive', statusCount(userStatuses['turf-owner'], 'inactive')]],
      }),
      makeGroup('turfs', 'Turfs', 'turf', {
        total: stats.turfs?.total,
        items: [['Active', statusCount(stats.turfs?.byStatus, 'active')], ['Inactive', statusCount(stats.turfs?.byStatus, 'inactive')], ['Pending', statusCount(stats.turfs?.byStatus, 'pending')], ['Maintenance', statusCount(stats.turfs?.byStatus, 'maintenance')]],
      }),
      makeGroup('teams', 'Teams', 'shield', {
        total: stats.teams?.total,
        items: [['Active', statusCount(stats.teams?.byStatus, 'active')], ['Archived', statusCount(stats.teams?.byStatus, 'archived')]],
      }),
      makeGroup('tournaments', 'Tournaments', 'trophy', {
        total: stats.tournaments?.total,
        items: [['Open', statusCount(stats.statuses?.tournaments, 'open')], ['Draft', statusCount(stats.statuses?.tournaments, 'draft')], ['Live', statusCount(stats.statuses?.tournaments, 'live')], ['Completed', statusCount(stats.statuses?.tournaments, 'completed')], ['Cancelled', statusCount(stats.statuses?.tournaments, 'cancelled')]],
      }),
      makeGroup('registrations', 'Registrations', 'clipboard', {
        total: stats.registrations?.total,
        items: [['Pending', statusTotal(stats.statuses?.registrations, ['pending_payment', 'pending'])], ['Confirmed', statusTotal(stats.statuses?.registrations, ['confirmed', 'approved'])], ['Rejected', statusCount(stats.statuses?.registrations, 'rejected')], ['Cancelled', statusCount(stats.statuses?.registrations, 'cancelled')], ['Refunded', statusCount(stats.statuses?.registrations, 'refunded')]],
      }),
      makeGroup('bookings', 'Bookings', 'clipboard', {
        total: stats.bookings?.total,
        items: [['Pending', statusCount(stats.statuses?.bookings, 'pending')], ['Approved', statusCount(stats.statuses?.bookings, 'approved')], ['Completed', statusCount(stats.statuses?.bookings, 'completed')], ['Cancelled', statusCount(stats.statuses?.bookings, 'cancelled')], ['Rejected', statusCount(stats.statuses?.bookings, 'rejected')]],
      }),
    ];
  }, [stats]);
  const maxTotal = Math.max(...groups.map((group) => Number(group.total) || 0), 1);

  return (
    <div className="admin-list-page report-page">
      <div className="admin-dash-head"><div><span className="section-kicker">REPORTS & ANALYTICS</span><h2>Platform performance</h2><p>Operational counts computed from database records.</p></div><button type="button" className="btn btn-secondary admin-action-btn" onClick={() => setRefreshKey((value) => value + 1)}><AdminIcon name="pulse" size={16} /> Refresh data</button></div>
      {error && <div className="admin-empty" role="alert"><strong>Reports unavailable</strong><p>{error}</p><button type="button" className="btn btn-secondary" onClick={() => setRefreshKey((value) => value + 1)}>Retry</button></div>}
      {loading ? <p role="status">Loading reports…</p> : !error && (
        <>
          <div className="report-grid">{groups.map((group) => <ReportGroup key={group.key} group={group} />)}</div>
          <section className="admin-panel report-chart-panel">
            <div className="admin-panel-head"><div><span className="section-kicker">VISUAL SUMMARY</span><h3>Platform mix</h3></div><span className="admin-cell-muted">Relative database totals</span></div>
            <div className="report-bars">{groups.map((group) => <div className="report-bar-row" key={group.key}><span>{group.label}</span><div className="report-bar-track"><span style={{ width: `${Math.min(100, ((Number(group.total) || 0) / maxTotal) * 100)}%` }} /></div><strong>{group.total}</strong></div>)}</div>
          </section>
        </>
      )}
    </div>
  );
}

function ReportGroup({ group }) {
  return (
    <section className="admin-panel report-group">
      <div className="admin-panel-head"><div className="report-group-title"><span className="admin-summary-icon"><AdminIcon name={group.icon} size={17} /></span><div><span className="section-kicker">{group.label.toUpperCase()}</span><h3>{group.label}</h3></div></div><strong>{group.total}</strong></div>
      <div className="report-stat-grid">{group.items.map(([label, value]) => <div className="report-stat" key={label}><strong>{value}</strong><span>{label}</span></div>)}</div>
    </section>
  );
}
