import { useEffect, useMemo, useState } from 'react';
import AdminIcon from './AdminIcon';
import AdminDeleteAction from './AdminDeleteAction';
import { route } from '../config/routes';
import { ConfirmDialog, FilterSelect, SearchInput, StatusPill, Toast } from './AdminUI';
import { registrationApi } from '../config/api';
import { PaginationControls } from '../components/Pagination';

const PAGE_SIZE = 10;
const formatDate = (value) => value
  ? new Date(value).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' })
  : '—';
const formatFee = (value) => value == null
  ? 'Not recorded'
  : Number(value) > 0 ? `₹${(Number(value) / 100).toLocaleString('en-IN')}` : 'Free';
const navigate = (href) => { window.location.href = route(href); };
const getId = (value) => String(value?._id || value?.id || value || '');

function RegistrationActions({ row, onAction, onDeleted }) {
  return (
    <div className="admin-row-actions">
      <button type="button" className="admin-icon-action" title="View" aria-label={`View ${row.participantName}`} onClick={() => onAction('view')}>
        <AdminIcon name="eye" size={15} />
      </button>
      {['pending', 'pending_payment'].includes(row.status) && !['paid', 'refunded'].includes(row.paymentStatus) && (
        <button type="button" className="admin-icon-action danger" title="Reject" aria-label={`Reject ${row.participantName}`} onClick={() => onAction('reject')}>
          <AdminIcon name="close" size={15} />
        </button>
      )}
      <AdminDeleteAction type="registration" id={row.id} name={`registration for ${row.participantName}`} onDeleted={onDeleted} />
    </div>
  );
}

export default function AdminRegistrationsPage({ tournamentId = null }) {
  const [refreshKey, setRefreshKey] = useState(0);
  const [query, setQuery] = useState('');
  const [tournament, setTournament] = useState('All');
  const [sport, setSport] = useState('All');
  const [status, setStatus] = useState('All');
  const [selected, setSelected] = useState(null);
  const [confirm, setConfirm] = useState(null);
  const [rejectReason, setRejectReason] = useState('');
  const [toast, setToast] = useState(null);
  const [rows, setRows] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [page, setPage] = useState(1);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setLoadError('');
    registrationApi.listAllAdmin()
      .then((registrations) => {
        if (!active) return;
        setRows(registrations.map((registration) => {
          const tournamentRecord = registration.tournament || {};
          const team = registration.team || null;
          const player = registration.player || null;
          const user = registration.user || {};
          return {
            ...registration,
            id: getId(registration),
            tournamentId: getId(tournamentRecord),
            tournamentName: tournamentRecord.name || 'Tournament unavailable',
            tournament: tournamentRecord,
            team,
            player,
            user,
            participantName: team?.name || player?.fullName || registration.teamName || 'Participant unavailable',
            participantType: team ? 'Team' : player ? 'Individual player' : registration.registrationType || 'Participant',
            registeredBy: user.fullName || player?.fullName || 'Account unavailable',
            participantCount: Number.isFinite(Number(registration.participantCount)) ? Number(registration.participantCount) : '—',
            registeredAt: registration.createdAt,
            feeAmountMinor: registration.feeAmountMinor == null ? null : Number(registration.feeAmountMinor),
            paymentStatus: registration.paymentStatus || 'unknown',
            status: registration.status || 'unknown',
          };
        }));
      })
      .catch((error) => {
        if (active) {
          setRows([]);
          setLoadError(error.message || 'Unable to load database registrations.');
        }
      })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [refreshKey]);

  const tournaments = useMemo(() => {
    const unique = new Map();
    rows.forEach((row) => {
      if (row.tournamentId) unique.set(row.tournamentId, row.tournamentName);
    });
    return [...unique].map(([id, name]) => ({ id, name }));
  }, [rows]);
  const tournamentOptions = ['All', ...new Set(tournaments.map(({ name }) => name))];
  const sports = ['All', ...new Set(rows.map((row) => row.tournament?.sport).filter(Boolean))];
  const filtered = useMemo(() => {
    const normalized = query.trim().toLowerCase();
    return rows.filter((row) => {
      const haystack = [row.participantName, row.registeredBy, row.tournamentName, row.user.email, row.player?.email]
        .filter(Boolean).join(' ').toLowerCase();
      return (!normalized || haystack.includes(normalized))
        && (tournament === 'All' || row.tournamentName === tournament)
        && (sport === 'All' || row.tournament?.sport === sport)
        && (status === 'All' || row.status === status)
        && (!tournamentId || row.tournamentId === tournamentId);
    });
  }, [rows, query, tournament, sport, status, tournamentId]);
  const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const pageRows = filtered.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);
  useEffect(() => {
    if (page > totalPages) setPage(totalPages);
  }, [page, totalPages]);
  useEffect(() => {
    setPage(1);
  }, [tournamentId]);
  const pendingCount = rows.filter((row) => ['pending', 'pending_payment'].includes(row.status)).length;
  const updateQuery = (value) => { setQuery(value); setPage(1); };
  const updateTournament = (value) => { setTournament(value); setPage(1); };
  const updateSport = (value) => { setSport(value); setPage(1); };
  const updateStatus = (value) => { setStatus(value); setPage(1); };
  const refresh = () => {
    setRefreshKey((value) => value + 1);
    setSelected(null);
    setConfirm(null);
    setRejectReason('');
  };
  const executeReject = async () => {
    if (!confirm) return;
    try {
      await registrationApi.rejectByAdmin(confirm.row.id, rejectReason.trim());
      setToast({ tone: 'warn', title: 'Registration rejected', text: confirm.row.participantName });
      refresh();
    } catch (error) {
      setToast({ tone: 'danger', title: 'Action failed', text: error.message || 'Unable to reject this registration.' });
    }
  };

  return (
    <div className="admin-list-page">
      <div className="admin-dash-head">
        <div>
          <span className="section-kicker">REGISTRATIONS</span>
          <h2>{tournamentId ? 'Tournament registrations' : 'Registration management'}</h2>
          <p>Database registrations and payment states from player and team activity.</p>
        </div>
        <div className="admin-stat-mini-grid registration-summary">
          <div className="admin-stat-mini"><strong>{filtered.length}</strong><span>Showing</span></div>
          <div className="admin-stat-mini"><strong>{pendingCount}</strong><span>Pending</span></div>
        </div>
      </div>
      <div className="admin-toolbar">
        <SearchInput value={query} onChange={updateQuery} placeholder="Search participant, account or tournament..." />
        {!tournamentId && (
          <FilterSelect
            label="Tournament"
            value={tournament}
            options={tournamentOptions}
            onChange={updateTournament}
          />
        )}
        <FilterSelect label="Sport" value={sport} options={sports} onChange={updateSport} />
        <FilterSelect
          label="Status"
          value={status}
          options={['All', 'pending_payment', 'pending', 'confirmed', 'approved', 'rejected', 'cancelled', 'refunded']}
          onChange={updateStatus}
        />
      </div>
      {loadError && (
        <div className="admin-empty" role="alert">
          <strong>Registrations unavailable</strong>
          <p>{loadError}</p>
          <button type="button" className="btn btn-secondary admin-action-btn" onClick={refresh}>Retry</button>
        </div>
      )}
      {loading ? <p role="status">Loading registrations…</p> : !loadError && (
        <>
          <div className="admin-table-wrap">
            <table className="admin-table registrations-table">
              <thead><tr><th>Tournament</th><th>Participant</th><th>Registered By</th><th>Participants</th><th>Registered On</th><th>Status / Payment</th><th className="admin-col-actions">Actions</th></tr></thead>
              <tbody>
                {pageRows.map((row) => (
                  <tr key={row.id}>
                    <td data-label="Tournament">
                      {row.tournamentId
                        ? <button type="button" className="admin-link-btn" onClick={() => navigate(`/admin/tournaments/${row.tournamentId}`)}>{row.tournamentName}</button>
                        : <strong>{row.tournamentName}</strong>}
                      <small className="admin-cell-muted">{row.tournament?.sport || 'Sport unavailable'}</small>
                    </td>
                    <td data-label="Participant">
                      <button type="button" className="admin-cell-person" onClick={() => setSelected(row)}>
                        <span className="admin-avatar"><AdminIcon name={row.team ? 'shield' : 'users'} size={16} /></span>
                        <span className="admin-cell-person-text"><strong>{row.participantName}</strong><small>{row.participantType} · {formatFee(row.feeAmountMinor)}</small></span>
                      </button>
                    </td>
                    <td data-label="Registered By">{row.registeredBy}</td>
                    <td data-label="Participants"><span className="admin-count-badge">{row.participantCount}</span></td>
                    <td data-label="Registered On"><span className="admin-cell-muted">{formatDate(row.registeredAt)}</span></td>
                    <td data-label="Status / Payment"><StatusPill status={row.status} /><small className="admin-cell-muted">Payment: {row.paymentStatus}</small></td>
                    <td data-label="Actions" className="admin-col-actions">
                      <RegistrationActions
                        row={row}
                        onAction={(action) => action === 'view' ? setSelected(row) : setConfirm({ row })}
                        onDeleted={() => {
                          refresh();
                          setToast({ tone: 'warn', title: 'Registration deleted', text: `${row.participantName}'s registration and linked payment history were removed.` });
                        }}
                      />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {!filtered.length && <div className="admin-empty"><strong>No registrations found</strong><p>{rows.length ? 'Adjust the search or filters to find another registration.' : 'Registrations submitted on the platform will appear here.'}</p></div>}
            {filtered.length > PAGE_SIZE && <PaginationControls page={page} currentPage={page} pageSize={PAGE_SIZE} totalItems={filtered.length} totalPages={totalPages} onPageChange={setPage} />}
          </div>
        </>
      )}
      {selected && <RegistrationDetail row={selected} onClose={() => setSelected(null)} />}
      {confirm && (
        <ConfirmDialog
          open
          title="Reject registration?"
          message={`${confirm.row.participantName} will be marked rejected. Paid registrations cannot be rejected without a verified refund.`}
          tone="danger"
          confirmLabel="Reject registration"
          onCancel={() => setConfirm(null)}
          onConfirm={executeReject}
        >
          <label className="form-field"><span>Reason (optional)</span><textarea rows={3} value={rejectReason} onChange={(event) => setRejectReason(event.target.value)} maxLength={500} /></label>
        </ConfirmDialog>
      )}
      <Toast toast={toast} onDismiss={() => setToast(null)} />
    </div>
  );
}

function RegistrationDetail({ row, onClose }) {
  return (
    <div className="admin-inline-detail">
      <div className="admin-inline-detail-head">
        <div><span className="section-kicker">REGISTRATION DETAIL</span><h3>{row.participantName}</h3><p>{row.tournamentName}</p></div>
        <button type="button" className="admin-icon-action" onClick={onClose} aria-label="Close details"><AdminIcon name="close" size={16} /></button>
      </div>
      <div className="admin-detail-grid">
        <DetailField label="Tournament" value={row.tournamentName} />
        <DetailField label="Sport" value={row.tournament?.sport} />
        <DetailField label="Participant type" value={row.participantType} />
        <DetailField label="Registered by" value={row.registeredBy} />
        <DetailField label="Account email" value={row.user.email || row.player?.email} />
        <DetailField label="Registration date" value={formatDate(row.registeredAt)} />
        <DetailField label="Fee recorded" value={formatFee(row.feeAmountMinor)} />
        <DetailField label="Registration status" value={row.status} />
        <DetailField label="Payment status" value={row.paymentStatus} />
        <DetailField label="Notes" value={row.notes} />
      </div>
      {row.tournamentId && <div className="admin-detail-actions"><button type="button" className="btn btn-secondary admin-action-btn" onClick={() => navigate(`/admin/tournaments/${row.tournamentId}`)}>Open tournament</button></div>}
    </div>
  );
}

function DetailField({ label, value }) {
  return <div className="admin-detail-field"><span>{label}</span><strong>{value || '—'}</strong></div>;
}
