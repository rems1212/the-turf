import { useEffect, useMemo, useState } from 'react';
import AdminIcon from './AdminIcon';
import AdminDeleteAction from './AdminDeleteAction';
import { adminApi } from '../config/api';
import { timeAgo } from '../data/dashboardSelectors';
import { PaginationControls } from '../components/Pagination';

const PAGE_SIZE = 10;
const actionLabel = (action = '') => action
  .split(/[._-]/)
  .filter(Boolean)
  .map((part) => part[0].toUpperCase() + part.slice(1))
  .join(' ') || 'Platform update';

const dateLabel = (activity) => activity.createdAt ? new Date(activity.createdAt).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' }) : '—';
const timeLabel = (activity) => activity.createdAt ? new Date(activity.createdAt).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' }) : '—';

export default function ActivityPage() {
  const [logs, setLogs] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [action, setAction] = useState('All');
  const [entity, setEntity] = useState('All');
  const [date, setDate] = useState('');
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const [totalCount, setTotalCount] = useState(0);
  const [filterOptions, setFilterOptions] = useState({ actions: [], entities: [] });

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError('');
    adminApi.auditLogsPage({
      page,
      limit: PAGE_SIZE,
      ...(action !== 'All' ? { action } : {}),
      ...(entity !== 'All' ? { entity } : {}),
      ...(date ? { from: date, to: date } : {}),
    }).then((result) => {
      if (!active) return;
      const auditLogs = result.auditLogs || [];
      const metadata = result.pagination || {};
      const count = Number(metadata.total ?? metadata.totalItems ?? metadata.count ?? auditLogs.length);
      const pages = Number(metadata.totalPages ?? metadata.pages ?? metadata.pageCount ?? Math.ceil(count / PAGE_SIZE));
      setLogs(auditLogs);
      setFilterOptions(result.filterOptions || { actions: [], entities: [] });
      setTotalCount(count);
      setTotalPages(Math.max(1, pages || 1));
      if (page > pages && pages > 0) setPage(pages);
    }).catch((requestError) => {
      if (active) setError(requestError.message || 'Unable to load administrative history.');
    }).finally(() => {
      if (active) setLoading(false);
    });
    return () => { active = false; };
  }, [page, action, entity, date]);

  const actionOptions = useMemo(() => [...new Set([...filterOptions.actions, ...(action !== 'All' ? [action] : [])])].sort(), [filterOptions, action]);
  const entityOptions = useMemo(() => [...new Set([...filterOptions.entities, ...(entity !== 'All' ? [entity] : [])])].sort(), [filterOptions, entity]);
  const activities = useMemo(() => logs.filter((item) =>
    (action === 'All' || item.action === action)
    && (entity === 'All' || item.resourceType === entity)), [logs, action, entity]);
  const updateAction = (value) => { setAction(value); setPage(1); };
  const updateEntity = (value) => { setEntity(value); setPage(1); };
  const updateDate = (value) => { setDate(value); setPage(1); };
  const clearFilters = () => { setAction('All'); setEntity('All'); setDate(''); setPage(1); };
  const removeLog = (id) => {
    const remaining = Math.max(0, totalCount - 1);
    setLogs((items) => items.filter((item) => item.id !== id));
    setTotalCount(remaining);
    if (page > Math.max(1, Math.ceil(remaining / PAGE_SIZE))) setPage((current) => current - 1);
  };

  return <div className="admin-list-page">
    <div className="admin-dash-head"><div><span className="section-kicker">ACTIVITY LOGS</span><h2>Administrative history</h2><p>Persisted actions recorded by the platform.</p></div><span className="admin-cell-muted">{totalCount} events</span></div>
    <div className="admin-toolbar">
      <label className="admin-filter"><span>Action</span><select value={action} onChange={(event) => updateAction(event.target.value)}><option>All</option>{actionOptions.map((item) => <option key={item} value={item}>{actionLabel(item)}</option>)}</select></label>
      <label className="admin-filter"><span>Entity</span><select value={entity} onChange={(event) => updateEntity(event.target.value)}><option>All</option>{entityOptions.map((item) => <option key={item}>{item}</option>)}</select></label>
      <label className="admin-filter"><span>Date</span><input type="date" value={date} onChange={(event) => updateDate(event.target.value)} /></label>
      {(action !== 'All' || entity !== 'All' || date) && <button type="button" className="admin-link-btn" onClick={clearFilters}>Clear filters</button>}
    </div>
    {error && <div className="admin-empty" role="alert"><strong>Activity unavailable</strong><p>{error}</p></div>}
    {loading ? <div className="admin-empty" aria-live="polite">Loading audit history…</div> : !error && (
      activities.length ? (
        <>
          <div className="admin-table-wrap">
            <table className="admin-table activity-table">
              <thead><tr><th>Action</th><th>Entity</th><th>Admin</th><th>Date</th><th>Time</th><th>Details</th><th className="admin-col-actions">Actions</th></tr></thead>
              <tbody>{activities.map((activity) => (
                <tr key={activity.id}>
                  <td data-label="Action"><span className="activity-action"><span className="notification-icon"><AdminIcon name="pulse" size={15} /></span>{actionLabel(activity.action)}</span></td>
                  <td data-label="Entity">{activity.resourceType}</td>
                  <td data-label="Admin">{activity.actor?.fullName || 'System'}</td>
                  <td data-label="Date">{dateLabel(activity)}</td>
                  <td data-label="Time">{timeLabel(activity)}<small className="activity-relative">{timeAgo(activity.createdAt)}</small></td>
                  <td data-label="Details"><span className="admin-cell-muted">{Object.keys(activity.metadata || {}).length ? JSON.stringify(activity.metadata) : `${activity.resourceType} record ${activity.resource}`}</span></td>
                  <td data-label="Actions" className="admin-col-actions"><div className="admin-row-actions"><AdminDeleteAction type="audit-log" id={activity.id} name={`${actionLabel(activity.action)} audit entry`} onDeleted={() => removeLog(activity.id)} /></div></td>
                </tr>
              ))}</tbody>
            </table>
          </div>
          {totalPages > 1 && <PaginationControls page={page} currentPage={page} pageSize={PAGE_SIZE} totalItems={totalCount} totalPages={totalPages} onPageChange={setPage} />}
        </>
      ) : (
        <>
          <div className="admin-empty">
            <span className="admin-empty-icon"><AdminIcon name="pulse" size={20} /></span>
            <strong>{logs.length ? 'No activity matches' : 'No activity yet'}</strong>
            <p>{logs.length ? 'Try clearing one or more filters.' : 'Administrative actions will be recorded here as they happen.'}</p>
          </div>
          {totalPages > 1 && <PaginationControls page={page} currentPage={page} pageSize={PAGE_SIZE} totalItems={totalCount} totalPages={totalPages} onPageChange={setPage} />}
        </>
      )
    )}
  </div>;
}
