import { useEffect, useState } from 'react';
import { matchApi } from '../config/api';
import { adaptMatch } from '../config/resourceAdapters';
import AdminIcon from './AdminIcon';
import AdminDeleteAction from './AdminDeleteAction';
import { ConfirmDialog, Modal, StatusPill, Toast } from './AdminUI';
import { PaginationControls } from '../components/Pagination';

const emptyForm = { tournamentId: '', round: 'League', teamA: '', teamB: '', date: '', time: '' };
const emptyResult = { scoreA: '', scoreB: '', winner: '' };
const matchRounds = ['League', 'Quarter Final', 'Semi Final', 'Final'];
const PAGE_SIZE = 10;

const toDateTimeFields = (value) => {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return { date: '', time: '' };
  return {
    date: `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`,
    time: `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`,
  };
};

export default function MatchesPage({ tournamentId = null }) {
  const [matches, setMatches] = useState([]);
  const [tournaments, setTournaments] = useState([]);
  const [teams, setTeams] = useState([]);
  const [form, setForm] = useState({ ...emptyForm, tournamentId: tournamentId || '' });
  const [isCreating, setIsCreating] = useState(false);
  const [editing, setEditing] = useState(null);
  const [resultMatch, setResultMatch] = useState(null);
  const [result, setResult] = useState(emptyResult);
  const [confirm, setConfirm] = useState(null);
  const [toast, setToast] = useState(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [retry, setRetry] = useState(0);
  const [page, setPage] = useState(1);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError('');
    Promise.all([
      matchApi.list(tournamentId ? { tournamentId } : {}),
      matchApi.adminOptions({ tournamentId: form.tournamentId || tournamentId || '' }),
    ]).then(([matchItems, options]) => {
      if (!active) return;
      setMatches(matchItems.map(adaptMatch));
      setTournaments(options.tournaments.map((tournament) => ({
        ...tournament,
        id: String(tournament._id || tournament.id),
      })));
      setTeams((options.teams || []).map((team) => ({
        ...team,
        id: String(team._id || team.id),
      })));
    }).catch((loadError) => {
      if (active) setError(loadError.message || 'Unable to load database matches.');
    }).finally(() => {
      if (active) setLoading(false);
    });
    return () => { active = false; };
  }, [form.tournamentId, retry, tournamentId]);

  useEffect(() => {
    setPage(1);
  }, [tournamentId]);

  const change = (field, value) => setForm((current) => ({ ...current, [field]: value }));
  const reload = () => setRetry((value) => value + 1);
  const reset = () => {
    setEditing(null);
    setIsCreating(false);
    setForm({ ...emptyForm, tournamentId: tournamentId || '' });
  };
  const openEdit = (match) => {
    setEditing(match);
    setForm({
      tournamentId: match.tournamentId,
      round: match.round,
      teamA: match.teamAId,
      teamB: match.teamBId,
      ...toDateTimeFields(match.scheduledAt),
    });
    setIsCreating(false);
  };
  const submit = async (event) => {
    event.preventDefault();
    setSaving(true);
    try {
      const payload = {
        tournamentId: form.tournamentId,
        round: form.round,
        teamA: form.teamA,
        teamB: form.teamB,
        scheduledAt: new Date(`${form.date}T${form.time}`).toISOString(),
      };
      if (editing) await matchApi.update(editing.id, payload);
      else await matchApi.create(payload);
      reset();
      reload();
      setToast({ title: editing ? 'Match updated' : 'Match scheduled', text: 'The database fixture is available across the platform.' });
    } catch (saveError) {
      setToast({ tone: 'danger', title: 'Match not saved', text: saveError.message || 'Unable to save this match.' });
    } finally {
      setSaving(false);
    }
  };
  const submitResult = async (event) => {
    event.preventDefault();
    setSaving(true);
    try {
      await matchApi.update(resultMatch.id, {
        status: 'completed',
        scoreA: Number(result.scoreA),
        scoreB: Number(result.scoreB),
        winner: result.winner,
      });
      setResultMatch(null);
      reload();
      setToast({ title: 'Result saved', text: 'The result is now stored in the database.' });
    } catch (saveError) {
      setToast({ tone: 'danger', title: 'Result not saved', text: saveError.message || 'Unable to save this result.' });
    } finally {
      setSaving(false);
    }
  };
  const startLiveMatch = async (match) => {
    try {
      await matchApi.update(match.id, { status: 'live' });
      reload();
      setToast({ title: 'Match is live', text: 'The live fixture is now visible on player dashboards.' });
    } catch (liveError) {
      setToast({ tone: 'danger', title: 'Match not started', text: liveError.message || 'Unable to start this match.' });
    }
  };
  const confirmCancel = async () => {
    if (!confirm) return;
    try {
      await matchApi.cancel(confirm.id);
      setConfirm(null);
      reload();
      setToast({ tone: 'warn', title: 'Match cancelled' });
    } catch (cancelError) {
      setToast({ tone: 'danger', title: 'Match not cancelled', text: cancelError.message || 'Unable to cancel this match.' });
    }
  };
  const selectedTournament = tournaments.find((item) => item.id === form.tournamentId);
  const totalPages = Math.max(1, Math.ceil(matches.length / PAGE_SIZE));
  const pageMatches = matches.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);
  useEffect(() => {
    if (page > totalPages) setPage(totalPages);
  }, [page, totalPages]);

  return <div className="admin-list-page">
    <div className="admin-dash-head">
      <div><span className="section-kicker">MATCHES & RESULTS</span><h2>{tournamentId ? `${selectedTournament?.name || 'Tournament'} fixtures` : 'Match management'}</h2><p>Schedule and publish fixtures using registered database teams.</p></div>
      <button type="button" className="btn btn-primary admin-action-btn" onClick={() => { reset(); setForm((current) => ({ ...current, tournamentId: tournamentId || '' })); setIsCreating(true); }}><AdminIcon name="plus" size={16} /> Create Match</button>
    </div>
    {error && <p className="form-alert" role="alert">{error} <button type="button" className="text-button" onClick={reload}>Retry</button></p>}
    <div className="admin-toolbar"><span className="admin-cell-muted">{matches.length} database fixtures</span></div>
    {loading ? <p role="status">Loading matches…</p> : matches.length ? <><div className="admin-table-wrap"><table className="admin-table"><thead><tr><th>Round</th><th>Team A</th><th>Team B</th><th>Date</th><th>Time</th><th>Venue</th><th>Status</th><th>Actions</th></tr></thead><tbody>{pageMatches.map((match) => <tr key={match.id}><td data-label="Round">{match.round}</td><td data-label="Team A"><strong>{match.teams[0] || 'TBD'}</strong></td><td data-label="Team B"><strong>{match.teams[1] || 'TBD'}</strong></td><td data-label="Date">{match.date || '—'}</td><td data-label="Time">{match.time || '—'}</td><td data-label="Venue">{match.venue || '—'}</td><td data-label="Status"><StatusPill status={match.status} /></td><td data-label="Actions" className="admin-row-actions"><button type="button" className="admin-link-btn" onClick={() => openEdit(match)}>Edit / Reschedule</button>{match.status !== 'cancelled' && match.status !== 'completed' && <>{match.status === 'upcoming' && <button type="button" className="admin-link-btn" onClick={() => startLiveMatch(match)}>Start Live</button>}<button type="button" className="admin-link-btn danger" onClick={() => setConfirm(match)}>Cancel</button><button type="button" className="admin-link-btn" onClick={() => { setResultMatch(match); setResult({ scoreA: match.scoreA ?? '', scoreB: match.scoreB ?? '', winner: '' }); }}>Enter Result</button></>}<AdminDeleteAction type="match" id={match.id} name={`${match.teams[0] || 'Team A'} vs ${match.teams[1] || 'Team B'} match`} onDeleted={() => { reload(); setToast({ tone: 'warn', title: 'Match deleted', text: 'The match and linked records were permanently removed.' }); }} /></td></tr>)}</tbody></table></div>{matches.length > PAGE_SIZE && <PaginationControls page={page} currentPage={page} pageSize={PAGE_SIZE} totalItems={matches.length} totalPages={totalPages} onPageChange={setPage} />}</> : <div className="admin-empty"><strong>No matches scheduled</strong><p>Only teams with confirmed registrations in the selected tournament can be scheduled.</p><button type="button" className="btn btn-primary" onClick={() => setIsCreating(true)}>Create Match</button></div>}
    <Modal open={Boolean(isCreating || editing)} title={editing ? 'Edit match' : 'Create match'} onClose={reset} size="lg" footer={<><button type="button" className="btn btn-secondary" onClick={reset}>Close</button><button type="submit" form="match-form" className="btn btn-primary" disabled={saving}>{saving ? 'Saving…' : 'Save match'}</button></>}>
      <form id="match-form" className="admin-form-grid" onSubmit={submit}>
        <label className="form-field"><span>Tournament</span><select value={form.tournamentId} onChange={(event) => setForm({ ...emptyForm, tournamentId: event.target.value })} required><option value="">Select tournament</option>{tournaments.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
        <label className="form-field"><span>Round</span><select value={form.round} onChange={(event) => change('round', event.target.value)}>{matchRounds.map((round) => <option key={round}>{round}</option>)}</select></label>
        <label className="form-field"><span>Team A</span><select value={form.teamA} onChange={(event) => change('teamA', event.target.value)} required><option value="">Select registered team</option>{teams.map((team) => <option key={team.id} value={team.id}>{team.name}</option>)}</select></label>
        <label className="form-field"><span>Team B</span><select value={form.teamB} onChange={(event) => change('teamB', event.target.value)} required><option value="">Select registered team</option>{teams.map((team) => <option key={team.id} value={team.id}>{team.name}</option>)}</select></label>
        <label className="form-field"><span>Date</span><input type="date" value={form.date} onChange={(event) => change('date', event.target.value)} required /></label>
        <label className="form-field"><span>Time</span><input type="time" value={form.time} onChange={(event) => change('time', event.target.value)} required /></label>
      </form>
      {form.tournamentId && teams.length < 2 && <p className="form-section-note">At least two active teams must have confirmed registrations before a fixture can be created.</p>}
    </Modal>
    <Modal open={Boolean(resultMatch)} title={`Enter result: ${resultMatch?.teams[0]} vs ${resultMatch?.teams[1]}`} onClose={() => setResultMatch(null)} footer={<><button type="button" className="btn btn-secondary" onClick={() => setResultMatch(null)}>Close</button><button type="submit" form="result-form" className="btn btn-primary" disabled={saving}>{saving ? 'Saving…' : 'Save result'}</button></>}>
      <form id="result-form" className="admin-form-grid" onSubmit={submitResult}>
        <label className="form-field"><span>{resultMatch?.teams[0]} score</span><input type="number" min="0" value={result.scoreA} onChange={(event) => setResult({ ...result, scoreA: event.target.value })} required /></label>
        <label className="form-field"><span>{resultMatch?.teams[1]} score</span><input type="number" min="0" value={result.scoreB} onChange={(event) => setResult({ ...result, scoreB: event.target.value })} required /></label>
        <label className="form-field"><span>Winner</span><select value={result.winner} onChange={(event) => setResult({ ...result, winner: event.target.value })} required><option value="">Select winner</option><option value={resultMatch?.teamAId}>{resultMatch?.teams[0]}</option><option value={resultMatch?.teamBId}>{resultMatch?.teams[1]}</option></select></label>
      </form>
    </Modal>
    <ConfirmDialog open={Boolean(confirm)} title="Cancel match?" message={confirm ? `${confirm.teams[0]} vs ${confirm.teams[1]} will be marked cancelled in the database.` : ''} confirmLabel="Cancel match" onCancel={() => setConfirm(null)} onConfirm={confirmCancel} />
    <Toast toast={toast} onDismiss={() => setToast(null)} />
  </div>;
}
