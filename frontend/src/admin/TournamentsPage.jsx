import { useEffect, useMemo, useState } from 'react';
import AdminIcon from './AdminIcon';
import AdminDeleteAction from './AdminDeleteAction';
import { route } from '../config/routes';
import { adminApi, tournamentApi } from '../config/api';
import { ConfirmDialog, FilterSelect, Pagination, SearchInput, StatusPill, TableEmpty, Toast } from './AdminUI';
import { getTournamentDisplayStatus, getTournamentTimeline } from '../data/tournamentTimeline';

const PAGE_SIZE = 8;
const SORTS = [
  { value: 'soonest', label: 'Soonest first' },
  { value: 'latest', label: 'Latest first' },
  { value: 'name-asc', label: 'Name (A–Z)' },
  { value: 'name-desc', label: 'Name (Z–A)' },
];
const STATUS_ACTIONS = {
  open: { label: 'Open registration', status: 'open' },
  close: { label: 'Close registration', status: 'closed' },
  draft: { label: 'Return to draft', status: 'draft' },
  cancel: { label: 'Cancel tournament', status: 'cancelled' },
  complete: { label: 'Mark complete', status: 'completed' },
};
const navigate = (href) => { window.location.href = route(href); };
const formatDate = (value) => value
  ? new Date(value).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' })
  : 'Date not set';
const formatFee = (value) => Number(value) > 0 ? `₹${Number(value).toLocaleString('en-IN')}` : 'Free';
const stageFor = (row) => {
  if (row.status === 'cancelled') return 'cancelled';
  if (row.status === 'completed') return 'completed';
  if (row.status === 'live') return 'ongoing';
  if (row.status === 'draft') return 'draft';
  if (!row.startDate) return 'unscheduled';
  const start = row.startDate ? new Date(row.startDate) : null;
  const end = row.endDate ? new Date(row.endDate) : start;
  const now = new Date();
  return start && start > now ? 'upcoming' : end && end >= now ? 'ongoing' : 'completed';
};

export default function TournamentsPage() {
  const [refreshKey, setRefreshKey] = useState(0);
  const [rows, setRows] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [query, setQuery] = useState('');
  const [sport, setSport] = useState('All');
  const [status, setStatus] = useState('All');
  const [venue, setVenue] = useState('All');
  const [sort, setSort] = useState('soonest');
  const [page, setPage] = useState(1);
  const [selected, setSelected] = useState(null);
  const [confirm, setConfirm] = useState(null);
  const [toast, setToast] = useState(null);
  const [currentTime, setCurrentTime] = useState(() => new Date());
  const view = useMemo(() => new URLSearchParams(window.location.search).get('view') || 'all', []);

  useEffect(() => {
    const interval = window.setInterval(() => setCurrentTime(new Date()), 60_000);
    return () => window.clearInterval(interval);
  }, []);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setLoadError('');
    adminApi.listTournaments()
      .then((tournaments) => {
        if (active) setRows(tournaments.map((item) => ({
          ...item,
          id: String(item.id || item._id),
          venue: item.turf?.name || item.city || '',
          registeredCount: Number(item.registrationCount) || 0,
          teamRegistrationCount: Number(item.registrationCounts?.teams) || 0,
          playerRegistrationCount: Number(item.registrationCounts?.players) || 0,
          teamPlayerCount: Number(item.registrationCounts?.teamPlayers) || 0,
          interestSummary: item.interestSummary || { interested: 0, notInterested: 0 },
          startLabel: formatDate(item.startDate),
        })));
      })
      .catch((error) => {
        if (active) {
          setRows([]);
          setLoadError(error.message || 'Unable to load database tournaments.');
        }
      })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [refreshKey]);

  const options = useMemo(() => ({
    sports: ['All', ...new Set(rows.map((row) => row.sport).filter(Boolean))],
    statuses: ['All', ...new Set(rows.map((row) => row.status).filter(Boolean))],
    venues: ['All', ...new Set(rows.map((row) => row.venue).filter(Boolean))],
  }), [rows]);
  const filtered = useMemo(() => {
    const normalized = query.trim().toLowerCase();
    return rows.filter((row) => {
      const searchable = [row.name, row.sport, row.venue, row.organizer?.fullName].filter(Boolean).join(' ').toLowerCase();
      return (!normalized || searchable.includes(normalized))
        && (sport === 'All' || row.sport === sport)
        && (status === 'All' || row.status === status)
        && (venue === 'All' || row.venue === venue)
        && (view === 'all' || view === 'create' || stageFor(row) === view);
    }).sort((a, b) => {
      if (sort === 'soonest') return new Date(a.startDate || 0) - new Date(b.startDate || 0);
      if (sort === 'latest') return new Date(b.startDate || 0) - new Date(a.startDate || 0);
      if (sort === 'name-asc') return a.name.localeCompare(b.name);
      return b.name.localeCompare(a.name);
    });
  }, [rows, query, sport, status, venue, sort, view]);

  useEffect(() => { setPage(1); }, [query, sport, status, venue, sort, view]);
  const pageCount = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const currentPage = Math.min(page, pageCount);
  const paged = filtered.slice((currentPage - 1) * PAGE_SIZE, currentPage * PAGE_SIZE);
  const refresh = () => setRefreshKey((value) => value + 1);
  const applyStatus = async () => {
    if (!confirm) return;
    const action = STATUS_ACTIONS[confirm.action];
    try {
      await tournamentApi.update(confirm.row.id, { status: action.status });
      setToast({ tone: confirm.action === 'cancel' ? 'warn' : 'success', title: action.label, text: `${confirm.row.name} was updated in the database.` });
      setConfirm(null);
      setSelected(null);
      refresh();
    } catch (error) {
      setToast({ tone: 'danger', title: 'Tournament not updated', text: error.message || 'Unable to update this tournament.' });
    }
  };

  return (
    <div className="admin-list-page">
      <div className="admin-dash-head">
        <div><span className="section-kicker">TOURNAMENTS</span><h2>Tournament management</h2><p>Database tournaments and confirmed registration counts. {rows.length} total.</p></div>
        <div className="admin-dash-head-actions"><button type="button" className="btn btn-primary admin-action-btn" onClick={() => navigate('/admin/tournaments/create')}><AdminIcon name="trophy" size={16} /> Create Tournament</button></div>
      </div>
      {view !== 'all' && view !== 'create' && <div className="admin-view-banner"><span>Showing <strong>{view}</strong> tournaments</span><button type="button" className="admin-link-btn" onClick={() => navigate('/admin/tournaments?view=all')}>Show all</button></div>}
      <div className="admin-toolbar">
        <SearchInput value={query} onChange={setQuery} placeholder="Search tournament, sport, venue or organizer…" />
        <div className="admin-toolbar-filters">
          <FilterSelect label="Sport" value={sport} options={options.sports} onChange={setSport} />
          <FilterSelect label="Status" value={status} options={options.statuses} onChange={setStatus} />
          <FilterSelect label="Venue" value={venue} options={options.venues} onChange={setVenue} />
          <label className="admin-filter"><span>Sort</span><select value={sort} onChange={(event) => setSort(event.target.value)}>{SORTS.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}</select></label>
        </div>
        {(query || sport !== 'All' || status !== 'All' || venue !== 'All') && <button type="button" className="admin-link-btn" onClick={() => { setQuery(''); setSport('All'); setStatus('All'); setVenue('All'); }}>Clear filters</button>}
      </div>
      {loadError && <div className="admin-empty" role="alert"><strong>Tournaments unavailable</strong><p>{loadError}</p><button type="button" className="btn btn-secondary" onClick={refresh}>Retry</button></div>}
      {loading ? <p role="status">Loading tournaments…</p> : !loadError && (filtered.length ? (
        <>
          <div className="admin-table-wrap tournaments-table-wrap"><table className="admin-table tournaments-table">
            <colgroup>
              <col className="tournament-col-name" /><col className="tournament-col-sport" />
              <col className="tournament-col-venue" /><col className="tournament-col-date" />
              <col className="tournament-col-registration" /><col className="tournament-col-fee" />
              <col className="tournament-col-count" /><col className="tournament-col-interest" />
              <col className="tournament-col-status" /><col className="tournament-col-actions" />
            </colgroup>
            <thead><tr><th>Tournament</th><th>Sport</th><th>Venue</th><th>Start Date</th><th>Registration</th><th>Entry Fee</th><th>Registrations</th><th>Interest</th><th>Status</th><th className="admin-col-actions">Actions</th></tr></thead>
            <tbody>{paged.map((row) => (
              <tr key={row.id}>
                <td data-label="Tournament"><button type="button" className="admin-cell-person" onClick={() => setSelected(row)}>{row.image ? <img className="admin-avatar-img" src={row.image} alt="" /> : <span className="admin-avatar"><AdminIcon name="trophy" size={16} /></span>}<span className="admin-cell-person-text"><strong>{row.name}</strong><small>{row.format || 'Format not set'}</small></span></button></td>
                <td data-label="Sport">{row.sport || '—'}</td><td data-label="Venue">{row.venue || '—'}</td><td data-label="Start Date">{row.startLabel}</td>
                <td data-label="Registration"><StatusPill status={row.status === 'draft' ? 'Draft' : getTournamentTimeline(row, currentTime).registrationOpen ? 'Open' : 'Closed'} /></td>
                <td data-label="Entry Fee">{formatFee(row.entryFee)}</td><td data-label="Registrations"><span className="admin-tournament-count-value"><span className="admin-count-badge">{row.registeredCount}{row.teamCapacity ? `/${row.teamCapacity}` : ''}</span><small className="admin-tournament-count-detail">{row.teamRegistrationCount} teams · {row.playerRegistrationCount} individual players · {row.teamPlayerCount} team players</small></span></td><td data-label="Interest"><span className="admin-tournament-interest-count">{row.interestSummary.interested} interested · {row.interestSummary.notInterested} not</span></td><td data-label="Status"><StatusPill status={getTournamentDisplayStatus(row, currentTime)} /></td>
                <td data-label="Actions" className="admin-col-actions"><TournamentActions row={row} onView={() => setSelected(row)} onEdit={() => navigate(`/admin/tournaments/create?edit=${row.id}`)} onAction={(action) => setConfirm({ row, action })} onDeleted={() => { setSelected(null); refresh(); setToast({ tone: 'success', title: 'Tournament deleted', text: `${row.name} and its linked records were permanently removed.` }); }} /></td>
              </tr>
            ))}</tbody>
          </table></div>
          <Pagination page={currentPage} pageCount={pageCount} total={filtered.length} pageSize={PAGE_SIZE} onPage={setPage} />
        </>
      ) : <TableEmpty icon={rows.length ? 'search' : 'trophy'} title={rows.length ? 'No matching tournaments' : 'No tournaments yet'} text={rows.length ? 'Adjust the filters to find another database tournament.' : 'Tournaments created on the platform will appear here.'} action={<button type="button" className="btn btn-primary admin-action-btn" onClick={() => navigate('/admin/tournaments/create')}>Create Tournament</button>} />)}
      {selected && <TournamentDetails row={selected} onClose={() => setSelected(null)} onEdit={() => navigate(`/admin/tournaments/create?edit=${selected.id}`)} />}
      {confirm && <ConfirmDialog open title={`${STATUS_ACTIONS[confirm.action].label}?`} tone={confirm.action === 'cancel' ? 'danger' : 'primary'} confirmLabel={STATUS_ACTIONS[confirm.action].label} message={`${confirm.row.name} status will change from ${confirm.row.status} to ${STATUS_ACTIONS[confirm.action].status}. Registered users and the organizer will be notified.`} onCancel={() => setConfirm(null)} onConfirm={applyStatus} />}
      <Toast toast={toast} onDismiss={() => setToast(null)} />
    </div>
  );
}

function TournamentActions({ row, onView, onEdit, onAction, onDeleted }) {
  return (
    <div className="admin-row-actions">
      <button type="button" className="admin-icon-action" title="View" aria-label={`View ${row.name}`} onClick={onView}><AdminIcon name="eye" size={15} /></button>
      <button type="button" className="admin-icon-action" title="Edit" aria-label={`Edit ${row.name}`} onClick={onEdit}><AdminIcon name="edit" size={15} /></button>
      {row.status === 'draft' && <button type="button" className="admin-icon-action ok" title="Publish" aria-label={`Open registration for ${row.name}`} onClick={() => onAction('open')}><AdminIcon name="check" size={15} /></button>}
      {row.status === 'open' && <button type="button" className="admin-icon-action" title="Close registration" aria-label={`Close registration for ${row.name}`} onClick={() => onAction('close')}><AdminIcon name="ban" size={15} /></button>}
      {row.status === 'closed' && <button type="button" className="admin-icon-action ok" title="Reopen registration" aria-label={`Reopen registration for ${row.name}`} onClick={() => onAction('open')}><AdminIcon name="check" size={15} /></button>}
      {!['cancelled', 'completed'].includes(row.status) && <button type="button" className="admin-icon-action danger" title="Cancel" aria-label={`Cancel ${row.name}`} onClick={() => onAction('cancel')}><AdminIcon name="close" size={15} /></button>}
      {row.status === 'live' && <button type="button" className="admin-icon-action ok" title="Complete" aria-label={`Complete ${row.name}`} onClick={() => onAction('complete')}><AdminIcon name="shield" size={15} /></button>}
      <AdminDeleteAction type="tournament" id={row.id} name={row.name} onDeleted={onDeleted} />
    </div>
  );
}

function TournamentDetails({ row, onClose, onEdit }) {
  return (
    <div className="admin-inline-detail">
      <div className="admin-inline-detail-head"><div><span className="section-kicker">TOURNAMENT RECORD</span><h3>{row.name}</h3><p>{[row.sport, row.venue, row.city].filter(Boolean).join(' · ')}</p></div><button type="button" className="admin-icon-action" onClick={onClose} aria-label="Close details"><AdminIcon name="close" size={16} /></button></div>
      <div className="admin-detail-grid"><DetailField label="Status" value={row.status} /><DetailField label="Organizer" value={row.organizer?.fullName} /><DetailField label="Start date" value={formatDate(row.startDate)} /><DetailField label="End date" value={formatDate(row.endDate)} /><DetailField label="Registration closes" value={formatDate(row.registrationDeadline)} /><DetailField label="Registration type" value={row.registrationType} /><DetailField label="Format" value={row.format} /><DetailField label="Capacity" value={row.teamCapacity} /><DetailField label="Active registrations" value={`${row.teamRegistrationCount} teams · ${row.playerRegistrationCount} individual players · ${row.teamPlayerCount} team players`} /><DetailField label="Interested" value={row.interestSummary.interested} /><DetailField label="Not interested" value={row.interestSummary.notInterested} /><DetailField label="Entry fee" value={formatFee(row.entryFee)} /><DetailField label="Prize pool" value={row.prizePool} /><DetailField label="Description" value={row.description} /></div>
      <div className="admin-detail-actions"><button type="button" className="btn btn-secondary admin-action-btn" onClick={onEdit}><AdminIcon name="edit" size={15} /> Edit tournament</button><button type="button" className="btn btn-secondary admin-action-btn" onClick={() => navigate('/admin/registrations')}>View registrations</button><button type="button" className="btn btn-primary admin-action-btn" onClick={() => navigate(`/admin/tournaments/${row.id}`)}>Interest &amp; registration report</button></div>
    </div>
  );
}

function DetailField({ label, value }) {
  return <div className="admin-detail-field"><span>{label}</span><strong>{value || '—'}</strong></div>;
}
