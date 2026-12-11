import { useEffect, useMemo, useState } from 'react';
import AdminIcon from './AdminIcon';
import AdminDeleteAction from './AdminDeleteAction';
import { route } from '../config/routes';
import { teamApi } from '../config/api';
import {
  ConfirmDialog,
  Drawer,
  FilterSelect,
  Modal,
  Pagination,
  SearchInput,
  StatusPill,
  TableEmpty,
  Toast,
} from './AdminUI';

const PAGE_SIZE = 8;
const navigate = (href) => { window.location.href = route(href); };
const formatDate = (value) => value
  ? new Date(value).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' })
  : '—';

export default function TeamsPage() {
  const [refreshKey, setRefreshKey] = useState(0);
  const [rows, setRows] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [query, setQuery] = useState('');
  const [sport, setSport] = useState('All');
  const [status, setStatus] = useState('All');
  const [page, setPage] = useState(1);
  const [selected, setSelected] = useState(null);
  const [editing, setEditing] = useState(null);
  const [confirm, setConfirm] = useState(null);
  const [toast, setToast] = useState(null);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError('');
    teamApi.list()
      .then((teams) => {
        if (active) setRows(teams.map((team) => ({
          ...team,
          id: String(team._id || team.id),
          captain: team.members?.find((member) => member.role === 'Captain')?.name || '',
          owner: team.creator?.name || '',
          turfName: team.turf?.name || '',
          memberCount: team.members?.length || 0,
        })));
      })
      .catch((loadError) => {
        if (active) {
          setRows([]);
          setError(loadError.message || 'Unable to load database teams.');
        }
      })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [refreshKey]);

  const sports = useMemo(() => ['All', ...new Set(rows.map((row) => row.sport).filter(Boolean))], [rows]);
  const filtered = useMemo(() => {
    const normalized = query.trim().toLowerCase();
    return rows.filter((row) => {
      const haystack = [row.name, row.captain, row.owner, row.sport, row.turfName].join(' ').toLowerCase();
      return (!normalized || haystack.includes(normalized))
        && (sport === 'All' || row.sport === sport)
        && (status === 'All' || row.status === status);
    });
  }, [rows, query, sport, status]);
  useEffect(() => { setPage(1); }, [query, sport, status]);
  const pageCount = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const currentPage = Math.min(page, pageCount);
  const paged = filtered.slice((currentPage - 1) * PAGE_SIZE, currentPage * PAGE_SIZE);
  const refresh = () => setRefreshKey((value) => value + 1);
  const handleEdit = async (patch) => {
    try {
      await teamApi.update(editing.id, patch);
      setEditing(null);
      refresh();
      setToast({ title: 'Team updated', text: 'The database record has been updated.' });
    } catch (saveError) {
      setToast({ tone: 'danger', title: 'Update failed', text: saveError.message || 'Unable to update team.' });
    }
  };
  const archive = async () => {
    if (!confirm) return;
    try {
      await teamApi.archive(confirm.id);
      setConfirm(null);
      setSelected(null);
      refresh();
      setToast({ tone: 'warn', title: 'Team archived', text: `${confirm.name} is no longer active.` });
    } catch (archiveError) {
      setToast({ tone: 'danger', title: 'Archive failed', text: archiveError.message || 'Unable to archive team.' });
    }
  };

  return (
    <div className="admin-list-page">
      <div className="admin-dash-head">
        <div><span className="section-kicker">TEAMS</span><h2>Team management</h2><p>Registered team records and rosters. {rows.length} total.</p></div>
        <div className="admin-dash-head-actions"><button type="button" className="btn btn-secondary admin-action-btn" onClick={() => navigate('/admin/turfs')}><AdminIcon name="turf" size={16} /> Turfs</button></div>
      </div>
      <div className="admin-toolbar">
        <SearchInput value={query} onChange={setQuery} placeholder="Search team, captain, owner or turf…" />
        <div className="admin-toolbar-filters">
          <FilterSelect label="Sport" value={sport} options={sports} onChange={setSport} />
          <FilterSelect label="Status" value={status} options={['All', 'active', 'archived']} onChange={setStatus} />
        </div>
        {(query || sport !== 'All' || status !== 'All') && <button type="button" className="admin-link-btn" onClick={() => { setQuery(''); setSport('All'); setStatus('All'); }}>Clear all</button>}
      </div>
      {error && <div className="admin-empty" role="alert"><strong>Teams unavailable</strong><p>{error}</p><button type="button" className="btn btn-secondary" onClick={refresh}>Retry</button></div>}
      {loading ? <p role="status">Loading teams…</p> : !error && (filtered.length ? (
        <>
          <div className="admin-table-wrap">
            <table className="admin-table">
              <thead><tr><th>Team</th><th>Sport</th><th>Captain</th><th>Created By</th><th>Turf</th><th>Players</th><th>Status</th><th>Created</th><th className="admin-col-actions">Actions</th></tr></thead>
              <tbody>{paged.map((row) => (
                <tr key={row.id}>
                  <td data-label="Team"><button type="button" className="admin-cell-person" onClick={() => setSelected(row)}><span className="admin-avatar"><AdminIcon name="shield" size={16} /></span><span className="admin-cell-person-text"><strong>{row.name}</strong><small>{row.description || 'No description'}</small></span></button></td>
                  <td data-label="Sport">{row.sport}</td><td data-label="Captain">{row.captain || '—'}</td><td data-label="Created By">{row.owner || '—'}</td><td data-label="Turf">{row.turfName || '—'}</td><td data-label="Players"><span className="admin-count-badge">{row.memberCount}</span></td><td data-label="Status"><StatusPill status={row.status} /></td><td data-label="Created">{formatDate(row.createdAt)}</td>
                  <td data-label="Actions" className="admin-col-actions"><div className="admin-row-actions"><button type="button" className="admin-icon-action" title="View" aria-label={`View ${row.name}`} onClick={() => setSelected(row)}><AdminIcon name="eye" size={15} /></button>{row.status === 'active' && <><button type="button" className="admin-icon-action" title="Edit" aria-label={`Edit ${row.name}`} onClick={() => setEditing(row)}><AdminIcon name="edit" size={15} /></button><button type="button" className="admin-icon-action danger" title="Archive" aria-label={`Archive ${row.name}`} onClick={() => setConfirm(row)}><AdminIcon name="archive" size={15} /></button></>}<AdminDeleteAction type="team" id={row.id} name={row.name} onDeleted={() => { setSelected(null); refresh(); setToast({ tone: 'warn', title: 'Team deleted', text: `${row.name} was permanently removed.` }); }} /></div></td>
                </tr>
              ))}</tbody>
            </table>
          </div>
          <Pagination page={currentPage} pageCount={pageCount} total={filtered.length} pageSize={PAGE_SIZE} onPage={setPage} />
        </>
      ) : <TableEmpty icon={query || sport !== 'All' || status !== 'All' ? 'search' : 'shield'} title={rows.length ? 'No matching teams' : 'No teams yet'} text={rows.length ? 'Adjust the filters to view other database teams.' : 'Teams created on the platform will appear here.'} />)}
      {selected && <TeamDetailDrawer team={selected} onClose={() => setSelected(null)} onEdit={() => { setEditing(selected); setSelected(null); }} onArchive={() => { setConfirm(selected); setSelected(null); }} />}
      {editing && <TeamEditModal team={editing} onClose={() => setEditing(null)} onSave={handleEdit} />}
      {confirm && <ConfirmDialog open title="Archive team?" tone="danger" confirmLabel="Archive team" message={`${confirm.name} will be archived. Its historical records remain in the database.`} onCancel={() => setConfirm(null)} onConfirm={archive} />}
      <Toast toast={toast} onDismiss={() => setToast(null)} />
    </div>
  );
}

function TeamDetailDrawer({ team, onClose, onEdit, onArchive }) {
  return (
    <Drawer open title="Team details" onClose={onClose}>
      <div className="admin-detail-head"><span className="admin-detail-avatar placeholder"><AdminIcon name="shield" size={22} /></span><div><h3>{team.name}</h3><p>{[team.sport, team.turfName].filter(Boolean).join(' · ') || 'Team record'}</p><StatusPill status={team.status} /></div></div>
      <div className="admin-detail-actions">{team.status === 'active' && <><button type="button" className="btn btn-secondary admin-action-btn" onClick={onEdit}><AdminIcon name="edit" size={15} /> Edit team</button><button type="button" className="btn admin-btn-danger" onClick={onArchive}><AdminIcon name="archive" size={15} /> Archive</button></>}</div>
      <section className="admin-detail-section"><h4>Overview</h4><div className="admin-detail-grid"><DetailField label="Team" value={team.name} /><DetailField label="Sport" value={team.sport} /><DetailField label="Captain" value={team.captain} /><DetailField label="Created by" value={team.owner} /><DetailField label="Turf" value={team.turfName} /><DetailField label="Created" value={formatDate(team.createdAt)} /><DetailField label="Description" value={team.description} /></div></section>
      <section className="admin-detail-section"><h4>Roster ({team.members?.length || 0})</h4>{team.members?.length ? <ul className="admin-mini-list">{team.members.map((member) => <li key={member.id}><span className="admin-mini-dot" /><span><strong>{member.name}</strong><small>{member.role} · {member.email || 'Email unavailable'}</small></span></li>)}</ul> : <p className="admin-detail-empty">No active members are linked to this team.</p>}</section>
    </Drawer>
  );
}

function TeamEditModal({ team, onClose, onSave }) {
  const [form, setForm] = useState({ name: team.name, sport: team.sport, description: team.description || '' });
  const [saving, setSaving] = useState(false);
  const submit = async () => {
    setSaving(true);
    await onSave(form);
    setSaving(false);
  };
  return (
    <Modal open title={`Edit ${team.name}`} onClose={onClose} footer={<><button type="button" className="btn btn-secondary" onClick={onClose}>Cancel</button><button type="button" className="btn btn-primary" disabled={saving} onClick={submit}>{saving ? 'Saving…' : 'Save changes'}</button></>}>
      <div className="admin-form-grid"><label className="form-field"><span>Team name</span><input maxLength={100} value={form.name} onChange={(event) => setForm((value) => ({ ...value, name: event.target.value }))} /></label><label className="form-field"><span>Sport</span><input maxLength={60} value={form.sport} onChange={(event) => setForm((value) => ({ ...value, sport: event.target.value }))} /></label><label className="form-field admin-field-wide"><span>Description</span><textarea rows={3} maxLength={500} value={form.description} onChange={(event) => setForm((value) => ({ ...value, description: event.target.value }))} /></label></div>
      <p className="admin-detail-empty">Roster membership is controlled by the team and cannot be edited from this admin form.</p>
    </Modal>
  );
}

function DetailField({ label, value }) {
  return <div className="admin-detail-field"><span>{label}</span><strong>{value || '—'}</strong></div>;
}
