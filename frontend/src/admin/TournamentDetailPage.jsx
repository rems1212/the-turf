import { useEffect, useState } from 'react';
import AdminIcon from './AdminIcon';
import { route } from '../config/routes';
import AdminRegistrationsPage from './AdminRegistrationsPage';
import { StatusPill } from './AdminUI';
import MatchesPage from './MatchesPage';
import { adminApi, matchApi } from '../config/api';
import { adaptMatch } from '../config/resourceAdapters';
import { PaginationControls } from '../components/Pagination';
import { getTournamentDisplayStatus, getTournamentTimeline } from '../data/tournamentTimeline';

const tabs = ['Overview', 'Registrations', 'Responses', 'Teams', 'Matches', 'Results', 'Bracket', 'Settings'];
const PAGE_SIZE = 10;
const navigate = (href) => { window.location.href = route(href); };
const formatFee = (value) => Number(value) > 0 ? `₹${Number(value).toLocaleString('en-IN')}` : 'Free';

export default function TournamentDetailPage({ tournamentId }) {
  const [tab, setTab] = useState('Overview');
  const [tournament, setTournament] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [currentTime, setCurrentTime] = useState(() => new Date());

  useEffect(() => {
    const interval = window.setInterval(() => setCurrentTime(new Date()), 60_000);
    return () => window.clearInterval(interval);
  }, []);
  useEffect(() => {
    let active = true;
    setLoading(true);
    setError('');
    adminApi.listTournaments()
      .then((tournaments) => {
        if (active) setTournament(tournaments.find((item) => String(item.id || item._id) === String(tournamentId)) || null);
      })
      .catch((loadError) => { if (active) setError(loadError.message || 'Unable to load this tournament.'); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [tournamentId]);

  if (loading) return <p role="status">Loading tournament…</p>;
  if (error) return <div className="admin-empty" role="alert"><strong>Tournament unavailable</strong><p>{error}</p><button type="button" className="btn btn-secondary" onClick={() => window.location.reload()}>Retry</button></div>;
  if (!tournament) return <div className="admin-empty"><strong>Tournament not found</strong><p>This database record may have been removed.</p><button type="button" className="btn btn-secondary" onClick={() => navigate('/admin/tournaments')}>Back to tournaments</button></div>;

  const record = {
    ...tournament,
    id: String(tournament.id || tournament._id),
    venueName: tournament.turf?.name || '',
    area: tournament.turf?.area || '',
    registeredTeams: Number(tournament.registrationCount) || 0,
  };
  return (
    <div className="admin-list-page tournament-management-page">
      <button type="button" className="admin-back-link" onClick={() => navigate('/admin/tournaments')}><AdminIcon name="chevron" size={14} /> All tournaments</button>
      <section className="tournament-admin-banner" style={record.image ? { backgroundImage: `linear-gradient(90deg, rgba(5, 12, 10, 0.96), rgba(5, 12, 10, 0.55)), url('${record.image}')` } : undefined}>
        <div><span className="section-kicker">{record.sport} TOURNAMENT</span><h2>{record.name}</h2><p>{[record.venueName, record.city, record.startDate && new Date(record.startDate).toLocaleDateString('en-IN')].filter(Boolean).join(' · ')}</p></div>
        <StatusPill status={getTournamentDisplayStatus(record, currentTime)} />
      </section>
      <div className="tournament-admin-stats"><Mini label="Sport" value={record.sport} /><Mini label="Venue" value={record.venueName} /><Mini label="Active registrations" value={`${record.registeredTeams} / ${record.teamCapacity || '—'}`} /><Mini label="Teams registered" value={record.registrationCounts?.teams ?? 0} /><Mini label="Individual players" value={record.registrationCounts?.players ?? 0} /><Mini label="Players in teams" value={record.registrationCounts?.teamPlayers ?? 0} /><Mini label="Interested" value={record.interestSummary?.interested ?? 0} /><Mini label="Not interested" value={record.interestSummary?.notInterested ?? 0} /><Mini label="Registration" value={getTournamentTimeline(record, currentTime).registrationOpen ? 'Open' : 'Closed'} /><Mini label="Prize pool" value={record.prizePool} /><Mini label={record.registrationType === 'Individual' ? 'Player fee' : 'Team fee'} value={formatFee(record.entryFee)} /></div>
      <nav className="admin-section-tabs tournament-admin-tabs" aria-label="Tournament sections">{tabs.map((item) => <button type="button" key={item} className={`admin-section-tab ${tab === item ? 'active' : ''}`} onClick={() => setTab(item)}>{item}</button>)}</nav>
      {tab === 'Registrations' ? <AdminRegistrationsPage tournamentId={record.id} /> : tab === 'Responses' ? <TournamentResponses tournamentId={record.id} /> : tab === 'Matches' || tab === 'Results' ? <MatchesPage tournamentId={record.id} /> : tab === 'Bracket' ? <Bracket tournament={record} /> : <Overview tournament={record} tab={tab} />}
    </div>
  );
}

function Mini({ label, value }) {
  return <div><span>{label}</span><strong>{value ?? '—'}</strong></div>;
}

function Overview({ tournament, tab }) {
  if (tab !== 'Overview') return <section className="admin-placeholder"><span className="admin-placeholder-icon"><AdminIcon name={tab === 'Teams' ? 'shield' : 'cog'} size={22} /></span><h3>{tab} workspace</h3><p>This workflow is not available yet.</p></section>;
  return (
    <div className="tournament-overview-grid">
      <section className="admin-detail-section"><h4>Description</h4><p className="admin-detail-text">{tournament.description || 'No description recorded.'}</p><h4>Schedule</h4><p className="admin-detail-text">{[tournament.startDate && `Starts ${new Date(tournament.startDate).toLocaleDateString('en-IN')}`, tournament.endDate && `Ends ${new Date(tournament.endDate).toLocaleDateString('en-IN')}`].filter(Boolean).join(' · ') || 'No schedule recorded.'}</p></section>
      <aside className="tournament-overview-aside"><Info title="Venue" value={[tournament.venueName, tournament.area, tournament.city].filter(Boolean).join(' · ')} /><Info title="Organizer" value={tournament.organizer?.fullName} /><Info title="Registration" value={`${tournament.registrationType || '—'}${tournament.registrationDeadline ? ` · closes ${new Date(tournament.registrationDeadline).toLocaleDateString('en-IN')}` : ''}`} /><Info title="Format" value={tournament.format} /></aside>
    </div>
  );
}

function Info({ title, value }) { return <div className="tournament-info-block"><span>{title}</span><strong>{value || '—'}</strong></div>; }

function TournamentResponses({ tournamentId }) {
  const [report, setReport] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  const [interestPage, setInterestPage] = useState(1);
  const [registrationPage, setRegistrationPage] = useState(1);

  useEffect(() => {
    let active = true;
    setInterestPage(1);
    setRegistrationPage(1);
    setLoading(true);
    setError('');
    adminApi.getTournamentResponses(tournamentId)
      .then((result) => { if (active) setReport(result); })
      .catch((loadError) => { if (active) setError(loadError.message || 'Unable to load tournament responses.'); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [retry, tournamentId]);

  if (loading) return <p role="status">Loading tournament responses…</p>;
  if (error) return <div className="admin-empty" role="alert"><strong>Responses unavailable</strong><p>{error}</p><button type="button" className="btn btn-secondary" onClick={() => setRetry((value) => value + 1)}>Retry</button></div>;

  const interestTotalPages = Math.max(1, Math.ceil(report.interestResponses.length / PAGE_SIZE));
  const registrationTotalPages = Math.max(1, Math.ceil(report.registrationDetails.length / PAGE_SIZE));
  const interestRows = report.interestResponses.slice((interestPage - 1) * PAGE_SIZE, interestPage * PAGE_SIZE);
  const registrationRows = report.registrationDetails.slice((registrationPage - 1) * PAGE_SIZE, registrationPage * PAGE_SIZE);
  const roles = ['player', 'turf-owner', 'coach', 'scorer'];
  return (
    <div className="tournament-response-report">
      <section className="tournament-response-summary">
        <Mini label="Teams registered" value={report.registrations.teams} />
        <Mini label="Players registered" value={report.registrations.players} />
        <Mini label="Players in registered teams" value={report.registrations.teamPlayers} />
        <Mini label="Interested" value={report.interests.interested} />
        <Mini label="Not interested" value={report.interests.notInterested} />
        {roles.map((role) => {
          const counts = report.interests.byRole[role] || { interested: 0, notInterested: 0 };
          return <Mini key={role} label={`${role} responses`} value={`${counts.interested} yes · ${counts.notInterested} no`} />;
        })}
      </section>

      <section className="admin-detail-section">
        <h4>Interest responses</h4>
        {report.interestResponses.length ? (
          <div className="admin-table-wrap">
            <table className="admin-table">
              <thead><tr><th>Name</th><th>Email</th><th>Account type</th><th>Response</th><th>Responded</th></tr></thead>
              <tbody>{interestRows.map((item) => (
                <tr key={item.userId}>
                  <td data-label="Name">{item.fullName}</td>
                  <td data-label="Email">{item.email}</td>
                  <td data-label="Account type">{item.role}</td>
                  <td data-label="Response"><StatusPill status={item.response === 'interested' ? 'Interested' : 'Not interested'} /></td>
                  <td data-label="Responded">{item.respondedAt ? new Date(item.respondedAt).toLocaleString('en-IN') : '—'}</td>
                </tr>
              ))}</tbody>
            </table>
            {report.interestResponses.length > PAGE_SIZE && <PaginationControls page={interestPage} currentPage={interestPage} pageSize={PAGE_SIZE} totalItems={report.interestResponses.length} totalPages={interestTotalPages} onPageChange={setInterestPage} />}
          </div>
        ) : <p>No account has responded to this tournament yet.</p>}
      </section>

      <section className="admin-detail-section">
        <h4>Active registrations</h4>
        {report.registrationDetails.length ? (
          <div className="admin-table-wrap">
            <table className="admin-table">
              <thead><tr><th>Participant</th><th>Type</th><th>Submitted by</th><th>Status</th><th>Players</th><th>Registered</th></tr></thead>
              <tbody>{registrationRows.map((item) => (
                <tr key={item.id}>
                  <td data-label="Participant">{item.participant?.name || item.participant?.fullName || 'Participant unavailable'}</td>
                  <td data-label="Type">{item.registrationType}</td>
                  <td data-label="Submitted by">{item.submittedBy?.fullName || item.submittedBy?.email || '—'}</td>
                  <td data-label="Status"><StatusPill status={item.status} /></td>
                  <td data-label="Players">{item.participantCount}</td>
                  <td data-label="Registered">{item.createdAt ? new Date(item.createdAt).toLocaleDateString('en-IN') : '—'}</td>
                </tr>
              ))}</tbody>
            </table>
            {report.registrationDetails.length > PAGE_SIZE && <PaginationControls page={registrationPage} currentPage={registrationPage} pageSize={PAGE_SIZE} totalItems={report.registrationDetails.length} totalPages={registrationTotalPages} onPageChange={setRegistrationPage} />}
          </div>
        ) : <p>No active registrations have been submitted for this tournament yet.</p>}
      </section>
    </div>
  );
}

function Bracket({ tournament }) {
  const [matches, setMatches] = useState([]);
  const [error, setError] = useState('');
  useEffect(() => {
    let active = true;
    matchApi.list({ tournamentId: tournament.id })
      .then((items) => { if (active) setMatches(items.map(adaptMatch)); })
      .catch((loadError) => { if (active) setError(loadError.message || 'Unable to load tournament fixtures.'); });
    return () => { active = false; };
  }, [tournament.id]);
  const rounds = ['League', 'Quarter Final', 'Semi Final', 'Final'].map((name) => ({
    name,
    games: matches.filter((match) => match.round === name),
  })).filter((round) => round.games.length);
  const final = matches.find((match) => match.round === 'Final' && match.status === 'completed');
  const champion = final ? (final.winnerId === final.teamAId ? final.teams[0] : final.teams[1]) : '';
  return (
    <section className="admin-detail-section">
      <h4>Bracket</h4>
      {error && <p className="form-alert" role="alert">{error}</p>}
      {rounds.length ? <div className="bracket-scroll"><div className="bracket-board">{rounds.map((round) => <div className="bracket-round" key={round.name}><h3>{round.name}</h3>{round.games.map((game, index) => <div className="bracket-game" key={`${round.name}-${index}`}><span>{game.teams[0] || '—'}{game.scoreA !== null && game.scoreA !== undefined ? ` · ${game.scoreA}` : ''}</span><span>{game.teams[1] || '—'}{game.scoreB !== null && game.scoreB !== undefined ? ` · ${game.scoreB}` : ''}</span></div>)}</div>)}{champion && <div className="bracket-round champion-round"><h3>Champion</h3><div className="bracket-game"><span>{champion}</span></div></div>}</div></div> : !error && <p>No fixtures have been scheduled for this tournament.</p>}
    </section>
  );
}
