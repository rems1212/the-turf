import { useEffect, useState } from 'react';
import { createId } from './data/demoStore';
import { createTeamLogoDataUrl } from './data/teamAssets';
import { maskBankAccountNumber } from './data/staffBankDetails';
import { getTournamentRegistrationType } from './data/adminRegistrations';
import { formatTournamentFee, getConfiguredTournamentFeeAmount } from './data/tournamentFees';
import { route } from './config/routes';
import { registrationApi, sportApi, teamApi, tournamentApi } from './config/api';
import { adaptTournament } from './config/resourceAdapters';
import { isTournamentCurrentlyVisible } from './data/tournamentTimeline';
import { Toast } from './admin/AdminUI';
import { PaginatedList } from './components/Pagination';
import TeamRosterRulesPanel, { validateTeamRoster } from './components/TeamRosterRulesPanel';

const emptyBankDetails = () => ({ bankName: '', accountNumber: '', ifscCode: '' });
const emptyTeam = () => ({
  name: '',
  sport: '',
  rosterFormatKey: '',
  teamFormation: '',
  description: '',
  logo: '',
  members: [],
  captainBankDetails: emptyBankDetails(),
});
const formatTournamentDate = (value) => {
  if (!value) return 'Not listed';
  const date = new Date(/^\d{4}-\d{2}-\d{2}$/.test(String(value)) ? `${value}T00:00:00` : value);
  return Number.isNaN(date.getTime())
    ? String(value)
    : new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }).format(date);
};

const isActiveRegistration = (registration) => (
  ['pending_payment', 'pending', 'confirmed', 'approved'].includes(registration.status)
);
const getRegistrationTeamId = (registration) => String(
  registration.team?._id || registration.team?.id || registration.team || registration.teamId || ''
);

function PlayerTeams({ player, refresh }) {
  const [teams, setTeams] = useState([]);
  const [teamsLoading, setTeamsLoading] = useState(true);
  const [teamsError, setTeamsError] = useState('');
  const [teamsRetry, setTeamsRetry] = useState(0);
  const [teamTournaments, setTeamTournaments] = useState([]);
  const [registrations, setRegistrations] = useState([]);
  const [tournamentDataLoading, setTournamentDataLoading] = useState(true);
  const [tournamentDataError, setTournamentDataError] = useState('');
  const [tournamentRetry, setTournamentRetry] = useState(0);
  const [availabilityByTournament, setAvailabilityByTournament] = useState({});
  const [availabilityLoading, setAvailabilityLoading] = useState(false);
  const [availabilityError, setAvailabilityError] = useState('');
  const [saving, setSaving] = useState(false);
  const [sportConfigurations, setSportConfigurations] = useState([]);
  const [sportsError, setSportsError] = useState('');
  const [sportsLoading, setSportsLoading] = useState(true);
  useEffect(() => {
    let active = true;
    sportApi.list().then((items) => {
      if (active) setSportConfigurations(items);
    }).catch((error) => {
      if (active) setSportsError(error.message || 'Unable to load sport configurations.');
    }).finally(() => {
      if (active) setSportsLoading(false);
    });
    return () => { active = false; };
  }, []);
  useEffect(() => {
    let active = true;
    setTeamsLoading(true);
    setTeamsError('');
    teamApi.list().then((items) => {
      if (active) setTeams(items);
    }).catch((error) => {
      if (active) setTeamsError(error.message || 'Unable to load your teams.');
    }).finally(() => {
      if (active) setTeamsLoading(false);
    });
    return () => { active = false; };
  }, [player.id, teamsRetry]);
  useEffect(() => {
    let active = true;
    setTournamentDataLoading(true);
    setTournamentDataError('');
    const loadTournamentPages = async () => {
      const firstPage = await tournamentApi.listPage({ page: 1, limit: 100 });
      const allTournaments = [...(firstPage.tournaments || [])];
      for (let page = 2; page <= (firstPage.pagination?.pages || 1); page += 1) {
        const nextPage = await tournamentApi.listPage({ page, limit: 100 });
        allTournaments.push(...(nextPage.tournaments || []));
      }
      return allTournaments.map(adaptTournament);
    };
    Promise.allSettled([loadTournamentPages(), registrationApi.list()])
      .then(([tournamentResult, registrationResult]) => {
        if (!active) return;
        const errors = [];
        if (tournamentResult.status === 'fulfilled') {
          setTeamTournaments(tournamentResult.value
            .filter((tournament) => {
              return getTournamentRegistrationType(tournament) === 'Team'
                && isTournamentCurrentlyVisible(tournament);
            })
            .sort((first, second) => String(first.date).localeCompare(String(second.date))));
        } else {
          setTeamTournaments([]);
          errors.push(`Tournaments: ${tournamentResult.reason?.message || 'Unable to load tournaments.'}`);
        }
        if (registrationResult.status === 'fulfilled') {
          setRegistrations(registrationResult.value || []);
        } else {
          setRegistrations([]);
          errors.push(`Registrations: ${registrationResult.reason?.message || 'Unable to load registrations.'}`);
        }
        setTournamentDataError(errors.join(' '));
      })
      .finally(() => {
        if (active) setTournamentDataLoading(false);
      });
    return () => { active = false; };
  }, [player.id, tournamentRetry]);

  useEffect(() => {
    let active = true;
    if (!teamTournaments.length) {
      setAvailabilityByTournament({});
      setAvailabilityError('');
      setAvailabilityLoading(false);
      return undefined;
    }
    setAvailabilityLoading(true);
    setAvailabilityError('');
    Promise.allSettled(teamTournaments.map(async (tournament) => [
      tournament.id,
      await registrationApi.availability(tournament.id),
    ])).then((results) => {
      if (!active) return;
      const availability = {};
      const errors = [];
      results.forEach((result, index) => {
        if (result.status === 'fulfilled') {
          availability[result.value[0]] = result.value[1];
        } else {
          errors.push(result.reason?.message || `Unable to load availability for ${teamTournaments[index].name}.`);
        }
      });
      setAvailabilityByTournament(availability);
      setAvailabilityError(errors.join(' '));
    }).finally(() => {
      if (active) setAvailabilityLoading(false);
    });
    return () => { active = false; };
  }, [teamTournaments, tournamentRetry]);
  const [editing, setEditing] = useState(null);
  const [formOpen, setFormOpen] = useState(false);
  const [form, setForm] = useState(emptyTeam);
  const [memberEditor, setMemberEditor] = useState(null);
  const [memberSearch, setMemberSearch] = useState('');
  const [memberForm, setMemberForm] = useState({
    name: '', mobile: '', age: '', email: '', role: 'Player', gender: '',
    playerRole: '', position: '', specialization: '', lineupStatus: 'starter',
  });
  const [formError, setFormError] = useState('');
  const [memberError, setMemberError] = useState('');
  const [toast, setToast] = useState(null);
  const selectedSportConfiguration = sportConfigurations.find(({ name }) => (
    name.trim().toLowerCase() === String(form.sport).trim().toLowerCase()
  ));
  const teamFormats = selectedSportConfiguration?.formats.filter(({ registrationType }) => registrationType === 'Team') || [];
  const selectedTeamFormat = teamFormats.find(({ key }) => key === form.rosterFormatKey) || teamFormats[0] || null;
  const getTeamFormat = (sportName, formatKey) => {
    const configuration = sportConfigurations.find(({ name }) => name.trim().toLowerCase() === String(sportName).trim().toLowerCase());
    return configuration?.formats.find(({ key, registrationType }) => (
      registrationType === 'Team' && (key === formatKey || !formatKey)
    )) || null;
  };
  const [pendingTournamentId, setPendingTournamentId] = useState(() => {
    try {
      return JSON.parse(sessionStorage.getItem('cliftPendingTournamentRegistration') || 'null')?.tournamentId || '';
    } catch {
      return '';
    }
  });
  const pendingRegistration = (() => {
    try {
      return JSON.parse(sessionStorage.getItem('cliftPendingTournamentRegistration') || 'null');
    } catch {
      return null;
    }
  })();
  const pendingTournament = pendingTournamentId
    ? teamTournaments.find((tournament) => String(tournament.id) === String(pendingTournamentId))
    : null;

  const getTeamMembers = (team) => {
    if (Array.isArray(team.members)) return team.members;
    return [];
  };

  const openCreate = () => {
    setEditing(null);
    setForm(emptyTeam());
    setMemberSearch('');
    setFormError('');
    setFormOpen(true);
  };
  const openEdit = (team) => {
    setEditing(team.id);
    setMemberSearch('');
    const teamFormat = getTeamFormat(team.sport, team.rosterFormatKey);
    const startingLimit = Number(teamFormat?.startingPlayers || teamFormat?.minimumPlayers) || 0;
    setForm({
      name: team.name || '',
      sport: team.sport || '',
      rosterFormatKey: team.rosterFormatKey || teamFormat?.key || '',
      teamFormation: team.teamFormation || '',
      description: team.description || '',
      logo: team.logo || '',
      members: getTeamMembers(team).map((member, index) => ({
        ...member,
        lineupStatus: member.lineupStatus || (index < startingLimit
          ? 'starter'
          : teamFormat?.substitutes && index < startingLimit + teamFormat.substitutes
            ? 'substitute'
            : 'reserve'),
      })),
      captainBankDetails: {
        bankName: team.captainDetails?.bankDetails?.bankName || team.captainDetails?.bankName || '',
        accountNumber: team.captainDetails?.bankDetails?.accountNumber || team.captainDetails?.accountNumber || '',
        ifscCode: team.captainDetails?.bankDetails?.ifscCode || team.captainDetails?.ifscCode || '',
      },
    });
    setFormError('');
    setFormOpen(true);
  };
  const save = async () => {
    if (!form.name.trim()) {
      setFormError('Team name is required.');
      return;
    }
    if (!form.sport) {
      setFormError('Select a game or sport.');
      return;
    }
    if (sportsLoading || sportsError) {
      setFormError(sportsLoading ? 'Wait for sport rules to load before saving.' : sportsError);
      return;
    }
    if (selectedSportConfiguration && !selectedTeamFormat) {
      setFormError('This sport uses individual or partner registration and cannot be registered as a team roster.');
      return;
    }
    const rosterError = validateTeamRoster(selectedTeamFormat, form.members, form.teamFormation);
    if (rosterError) {
      setFormError(rosterError);
      return;
    }
    const captainCount = form.members.filter((m) => m.role === 'Captain').length;
    if (captainCount !== 1) {
      setFormError('A team must have exactly one captain.');
      return;
    }
    const hasBankValue = Object.values(form.captainBankDetails).some((v) => v && String(v).trim().length > 0);
    if (hasBankValue && captainCount !== 1) {
      setFormError('Assign a captain before adding captain bank details.');
      return;
    }
    setSaving(true);
    try {
      const payload = {
        name: form.name.trim(),
        sport: form.sport,
        ...(selectedTeamFormat ? { rosterFormatKey: selectedTeamFormat.key } : {}),
        ...(form.teamFormation ? { teamFormation: form.teamFormation } : {}),
        description: form.description,
        logo: form.logo,
        members: form.members.map((member) => ({
          ...(editing && member.isGuest && /^[a-f\d]{24}$/i.test(member.id) ? { id: member.id } : {}),
          name: member.name.trim(),
          mobile: member.mobile.replace(/\D/g, ''),
          age: Number(member.age),
          email: member.email.trim().toLowerCase(),
          role: member.role === 'Captain' ? 'captain' : 'member',
          ...(member.playerRole ? { playerRole: member.playerRole } : {}),
          ...(member.position ? { position: member.position } : {}),
          ...(member.specialization ? { specialization: member.specialization } : {}),
          ...(member.lineupStatus ? { lineupStatus: member.lineupStatus } : {}),
          ...(member.gender ? { gender: member.gender } : {}),
        })),
        captainBankDetails: {
          bankName: String(form.captainBankDetails.bankName || '').trim(),
          accountNumber: String(form.captainBankDetails.accountNumber || '').trim(),
          ifscCode: String(form.captainBankDetails.ifscCode || '').trim(),
        },
      };
      const savedTeam = editing ? await teamApi.update(editing, payload) : await teamApi.create(payload);
      setTeams((current) => editing
        ? current.map((team) => team.id === savedTeam.id ? savedTeam : team)
        : [savedTeam, ...current]);
      setFormOpen(false);
      setEditing(null);
      setToast({ tone: 'success', title: editing ? 'Team updated successfully.' : 'Team created successfully.' });
      refresh();
    } catch (error) {
      setFormError(error.message || 'Unable to save this team.');
      setToast({ tone: 'danger', title: 'Team not saved', text: error.message || 'Unable to save this team.' });
    } finally {
      setSaving(false);
    }
  };
  const removeTeam = async (team) => {
    if (!window.confirm(`Delete ${team.name}? This will not delete any player account.`)) return;
    try {
      await teamApi.archive(team.id);
      setTeams((current) => current.filter((item) => item.id !== team.id));
      setToast({ tone: 'success', title: 'Team deleted.' });
      refresh();
    } catch (error) {
      setToast({ tone: 'danger', title: 'Team not deleted', text: error.message || 'Unable to delete this team.' });
    }
  };
  const openMemberEditor = (member = null) => {
    const starterLimit = Number(selectedTeamFormat?.startingPlayers || selectedTeamFormat?.minimumPlayers) || 0;
    const starters = form.members.filter(({ id, lineupStatus }) => id !== member?.id && lineupStatus === 'starter').length;
    const substitutes = form.members.filter(({ id, lineupStatus }) => id !== member?.id && lineupStatus === 'substitute').length;
    setMemberForm(member
      ? {
        name: member.name || '', mobile: member.mobile || '', age: String(member.age || ''),
        email: member.email || '', role: member.role || 'Player', gender: member.gender || '',
        playerRole: member.playerRole || '', position: member.position || '',
        specialization: member.specialization || '', lineupStatus: member.lineupStatus || 'reserve',
      }
      : {
        name: '', mobile: '', age: '', email: '', role: 'Player', gender: '',
        playerRole: '', position: '', specialization: '',
        lineupStatus: starters < starterLimit ? 'starter'
          : selectedTeamFormat?.substitutes !== undefined && substitutes < selectedTeamFormat.substitutes
            ? 'substitute' : 'reserve',
      });
    setMemberError('');
    setMemberEditor(member?.id || '');
  };
  const saveMember = () => {
    const member = {
      ...memberForm,
      name: memberForm.name.trim(),
      mobile: memberForm.mobile.replace(/\D/g, ''),
      age: Number(memberForm.age),
      email: memberForm.email.trim().toLowerCase(),
    };
    if (!member.name || !/^[6-9]\d{9}$/.test(member.mobile) || !Number.isInteger(member.age) || member.age < 1 || member.age > 120
      || (member.email && !/^\S+@\S+\.\S+$/.test(member.email))
      || (member.role === 'Captain' && !/^\S+@\S+\.\S+$/.test(member.email))
      || (member.gender && !['male', 'female', 'other'].includes(member.gender))) {
      setMemberError(member.role === 'Captain'
        ? 'Enter a valid name, mobile number, age and email for the verified captain account.'
        : 'Enter a valid name, 10-digit mobile number and age. Teammate email is optional.');
      return;
    }
    if (member.role === 'Captain' && form.members.some((item) => item.role === 'Captain' && item.id !== memberEditor)) {
      setMemberError('This team already has a captain. Please update the existing captain first.');
      return;
    }
    if (form.members.some((item) => item.id !== memberEditor && ((member.email && item.email.toLowerCase() === member.email) || item.mobile === member.mobile))) {
      setMemberError('A player with this email or mobile number is already on the team.');
      return;
    }
    if (member.playerRole && selectedTeamFormat?.roles?.length && !selectedTeamFormat.roles.includes(member.playerRole)) {
      setMemberError('Select a role supported by this event.');
      return;
    }
    if (member.position && selectedTeamFormat?.positions?.length && !selectedTeamFormat.positions.includes(member.position)) {
      setMemberError('Select a position supported by this event.');
      return;
    }
    const candidateMembers = memberEditor
      ? form.members.map((item) => item.id === memberEditor ? { ...item, ...member } : item)
      : [...form.members, { ...member, id: createId('team-player') }];
    const rosterError = validateTeamRoster(selectedTeamFormat, candidateMembers, form.teamFormation);
    if (rosterError) {
      setMemberError(rosterError);
      return;
    }
    if (memberEditor) {
      const previousMember = form.members.find((item) => item.id === memberEditor);
      setForm((current) => ({
        ...current,
        members: current.members.map((item) => item.id === memberEditor ? { ...item, ...member } : item),
        captainBankDetails: previousMember?.role === 'Captain' && member.role !== 'Captain'
          ? emptyBankDetails()
          : previousMember?.role !== 'Captain' && member.role === 'Captain'
            ? emptyBankDetails()
            : current.captainBankDetails,
      }));
    } else {
      setForm((current) => ({ ...current, members: candidateMembers }));
    }
    setMemberEditor(null);
  };
  const removeMember = (member) => {
    if (!window.confirm('Are you sure you want to remove this player from the team?')) return;
    setForm((current) => ({
      ...current,
      members: current.members.filter((item) => item.id !== member.id),
      captainBankDetails: member.role === 'Captain' ? emptyBankDetails() : current.captainBankDetails,
    }));
    setToast({ tone: 'success', title: member.role === 'Captain' ? 'Captain removed from team.' : 'Player removed.' });
  };
  const uploadLogo = async (file) => {
    try {
      const logo = await createTeamLogoDataUrl(file);
      setForm((current) => ({ ...current, logo }));
      setFormError('');
    } catch (error) {
      setFormError(error.message);
      setToast({ tone: 'danger', title: 'Logo upload failed', text: error.message });
    }
  };
  const continueTournamentRegistration = () => {
    if (!pendingTournament) return;
    const returnPath = `/tournaments/${pendingTournament.id}?registerTeam=1`;
    try {
      sessionStorage.setItem('cliftPendingTournamentRegistration', JSON.stringify({
        ...pendingRegistration,
        returnPath,
        createdAt: Date.now(),
      }));
    } catch {
      setToast({ tone: 'danger', title: 'Could not resume registration', text: 'Please allow session storage and try again.' });
      return;
    }
    setPendingTournamentId(pendingTournament.id);
    window.location.href = route(returnPath);
  };
  const createTeamForTournament = (tournament) => {
    if (formOpen && editing !== null) {
      setToast({ tone: 'warn', title: 'Finish the current edit first', text: 'Save or cancel the team edit before creating a team for this tournament.' });
      return;
    }
    const availability = availabilityByTournament[tournament.id];
    if (!availability?.registrationOpen || !availability || availability.availableCount === 0) {
      setToast({
        tone: 'warn',
        title: 'Registration unavailable',
        text: !availability
          ? 'Tournament availability could not be verified. Please retry.'
          : !availability.registrationOpen
          ? 'Tournament registration is closed.'
          : 'Tournament registration is full.',
      });
      return;
    }
    const returnPath = `/tournaments/${tournament.id}?registerTeam=1`;
    try {
      sessionStorage.setItem('cliftPendingTournamentRegistration', JSON.stringify({
        tournamentId: tournament.id,
        returnPath,
        createdAt: Date.now(),
      }));
    } catch {
      setToast({ tone: 'danger', title: 'Could not start registration', text: 'Please allow session storage and try again.' });
      return;
    }
    setPendingTournamentId(tournament.id);
    if (formOpen) {
      setForm((current) => ({ ...current, sport: tournament.sport }));
      setFormError('');
    } else {
      openCreate();
      setForm((current) => ({ ...current, sport: tournament.sport }));
    }
  };
  const openTournamentRegistration = (tournament) => {
    const returnPath = `/tournaments/${tournament.id}?registerTeam=1`;
    try {
      sessionStorage.setItem('cliftPendingTournamentRegistration', JSON.stringify({
        tournamentId: tournament.id,
        returnPath,
        createdAt: Date.now(),
      }));
    } catch {
      setToast({ tone: 'danger', title: 'Could not start registration', text: 'Please allow session storage and try again.' });
      return;
    }
    setPendingTournamentId(tournament.id);
    window.location.href = route(returnPath);
  };

  return <section className="dashboard-block player-teams-section" id="player-teams">
    <div className="dashboard-section-header">
      <div className="section-text">
        <span className="section-kicker">YOUR TEAMS</span>
        <h2 className="section-title">MANAGE YOUR TEAM.</h2>
        <p>Create a roster once, then choose it for eligible team tournaments.</p>
      </div>
      <div className="section-actions">
        <button type="button" className="btn btn-primary" onClick={openCreate}>Create Team</button>
      </div>
    </div>
    {teamsError && <p className="form-alert" role="alert">{teamsError} <button type="button" className="text-button" onClick={() => setTeamsRetry((value) => value + 1)}>Retry</button></p>}
    {teamsLoading && <p role="status">Loading teams…</p>}
    {pendingTournament && <div className="player-team-pending-link"><span>Continue registration for <strong>{pendingTournament.name}</strong> after creating a team.</span><button type="button" className="btn btn-secondary" onClick={continueTournamentRegistration}>Continue to Tournament</button></div>}
    {formOpen && <div className="review-modal-backdrop"><article className="review-modal owner-edit-modal owner-team-form player-team-form" role="dialog" aria-modal="true" aria-labelledby="player-team-edit-title">
      <button type="button" className="popup-close-button modal-close" onClick={() => setFormOpen(false)} aria-label="Close" title="Close">×</button>
      <div className="dashboard-section-header">
        <div className="section-text">
          <span className="section-kicker">{editing ? 'UPDATE YOUR TEAM' : 'NEW TEAM'}</span>
          <h3 id="player-team-edit-title" className="section-title">{editing ? 'Edit Team Details' : 'Create Your Team'}</h3>
        </div>
      </div>
      <div className="owner-edit-grid">
        <label className="form-field"><span>Team Name<b>*</b></span><input value={form.name} onChange={(event) => setForm((current) => ({ ...current, name: event.target.value }))} placeholder="Enter team name" /></label>
        <label className="form-field"><span>Game / Sport<b>*</b></span><select value={form.sport} disabled={sportsLoading || Boolean(sportsError)} onChange={(event) => {
          const configuration = sportConfigurations.find(({ name }) => name === event.target.value);
          const firstTeamFormat = configuration?.formats.find(({ registrationType }) => registrationType === 'Team');
          setForm((current) => ({
            ...current,
            sport: event.target.value,
            rosterFormatKey: firstTeamFormat?.key || '',
            teamFormation: '',
            members: current.sport === event.target.value ? current.members : [],
          }));
        }}><option value="">{sportsLoading ? 'Loading sports…' : 'Select Game'}</option>{sportConfigurations.filter(({ active }) => active).map((sport) => <option key={sport.key} value={sport.name}>{sport.name}</option>)}</select></label>
        <label className="form-field"><span>Description</span><input value={form.description} onChange={(event) => setForm((current) => ({ ...current, description: event.target.value }))} placeholder="Add a short description" /></label>
        <div className="form-field"><span>Team Logo</span><div className="owner-team-logo-picker">{form.logo ? <img src={form.logo} alt="Team logo preview" /> : <span className="owner-team-logo-placeholder">TEAM</span>}<label className="btn btn-secondary upload-button">{form.logo ? 'Change Logo' : 'Upload Logo'}<input type="file" accept="image/png,image/jpeg,image/webp,image/gif" onChange={(event) => { const file = event.target.files?.[0]; if (file) uploadLogo(file); event.target.value = ''; }} /></label>{form.logo && <button type="button" className="text-button danger" onClick={() => setForm((current) => ({ ...current, logo: '' }))}>Remove logo</button>}</div></div>
      </div>
      {sportsError && <p className="inline-error" role="alert">{sportsError}</p>}
      {teamFormats.length > 1 && <label className="form-field"><span>Team event format</span><select value={selectedTeamFormat?.key || ''} onChange={(event) => setForm((current) => ({ ...current, rosterFormatKey: event.target.value, teamFormation: '' }))}>{teamFormats.map(({ key, name }) => <option key={key} value={key}>{name}</option>)}</select></label>}
      {selectedSportConfiguration && <TeamRosterRulesPanel
        format={selectedTeamFormat}
        members={form.members}
        formation={form.teamFormation}
        onFormationChange={(teamFormation) => setForm((current) => ({ ...current, teamFormation }))}
      />}
      {formError && <p className="inline-error" role="alert">{formError}</p>}
      <div className="owner-team-members-heading"><div><span className="section-kicker">TEAM ROSTER</span><h3>Team Players</h3><p>The captain must have an active Player account with verified email. Other teammates can be added as guests; their email is optional and does not need verification.</p></div><button type="button" className="btn btn-secondary" onClick={() => openMemberEditor()}>Add Team Player</button></div>
      {form.members.length > 0 && <label className="form-field team-roster-search"><span>Search team players</span><input type="search" value={memberSearch} onChange={(event) => setMemberSearch(event.target.value)} placeholder="Name, email, role or position" /></label>}
      {form.members.length ? <div className="owner-team-member-list">{form.members.filter((member) => `${member.name} ${member.email} ${member.playerRole} ${member.position}`.toLowerCase().includes(memberSearch.trim().toLowerCase())).map((member) => <article className="owner-team-member" key={member.id}><div><strong>{member.name}</strong><span>{member.mobile} · Age {member.age} · {member.email}</span><small>{member.lineupStatus || 'unassigned'}{member.playerRole ? ` · ${member.playerRole}` : ''}{member.position ? ` · ${member.position}` : ''}{member.specialization ? ` · ${member.specialization}` : ''}</small></div><span className={`status-pill ${member.role === 'Captain' ? 'status-approved' : ''}`}>{member.role.toUpperCase()}</span><div className="owner-record-actions"><button type="button" className="btn btn-secondary" onClick={() => openMemberEditor(member)}>Edit</button><button type="button" className="btn btn-secondary" onClick={() => removeMember(member)}>Remove</button></div></article>)}</div> : <div className="dashboard-empty"><strong>No players added yet</strong><span>Use Add Team Player to build your roster.</span></div>}
      <section className="owner-captain-details">
        <div><span className="section-kicker">TEAM LEAD</span><h3>Captain Details</h3></div>
        <div className="owner-captain-fields">
          {(() => {
            const captain = form.members.find((member) => member.role === 'Captain');
            return captain ? <>
              <div className="detail-line"><span>Captain Name</span><strong>{captain.name}</strong></div>
              <div className="detail-line"><span>Captain Age</span><strong>{captain.age}</strong></div>
              <div className="detail-line"><span>Captain Mobile Number</span><strong>{captain.mobile}</strong></div>
              <div className="detail-line"><span>Captain Email ID</span><strong>{captain.email}</strong></div>
            </> : <p className="form-section-note">No captain assigned yet. Add a player and set their role to Captain.</p>;
          })()}
          <label className="form-field"><span>Bank Name</span><input value={form.captainBankDetails.bankName} onChange={(event) => setForm((current) => ({ ...current, captainBankDetails: { ...current.captainBankDetails, bankName: event.target.value } }))} placeholder="Enter bank name" /></label>
          <label className="form-field"><span>Account Number</span><input type="text" inputMode="numeric" maxLength={18} value={form.captainBankDetails.accountNumber} onChange={(event) => setForm((current) => ({ ...current, captainBankDetails: { ...current.captainBankDetails, accountNumber: event.target.value.replace(/\D/g, '').slice(0, 18) } }))} placeholder="Enter account number (9–18 digits)" /></label>
          <label className="form-field"><span>IFSC Code</span><input maxLength={11} value={form.captainBankDetails.ifscCode} onChange={(event) => setForm((current) => ({ ...current, captainBankDetails: { ...current.captainBankDetails, ifscCode: event.target.value.replace(/[^a-z\d]/gi, '').toUpperCase().slice(0, 11) } }))} placeholder="e.g. SBIN0001234" /></label>
        </div>
      </section>
      <button type="button" className="btn btn-primary player-team-submit" onClick={save} disabled={saving}>{saving ? 'Saving…' : editing ? 'Update Team' : 'Submit Team'}</button>
    </article></div>}
    {!teamsLoading && !teamsError && (teams.length ? <PaginatedList items={teams} pageSize={8} label="Your team pages">{(pageTeams) => <div className="player-team-card-grid">{pageTeams.map((team) => {
      const members = getTeamMembers(team);
      const captain = members.find((member) => member.role === 'Captain') || team.captainDetails;
      const hasActiveRegistration = registrations.some((registration) => (
        getRegistrationTeamId(registration) === String(team.id) && isActiveRegistration(registration)
      ));
      const bankDetails = team.captainDetails?.bankDetails || team.captainDetails || {};
      return <article className="player-team-card" key={team.id}>
        <div className="player-team-card-header">{team.logo ? <img src={team.logo} alt={`${team.name} logo`} /> : <span className="owner-team-logo-placeholder">TEAM</span>}<div><span className="sport-chip">{team.sport}</span><h3>{team.name}</h3></div></div>
        <div className="player-team-card-details">
          <div className="player-team-card-facts"><span><small>Captain</small><strong>{captain?.name || 'Not assigned'}</strong></span><span><small>Players</small><strong>{members.length}</strong></span></div>
          {captain && <p className="player-team-captain-bank"><small>Captain bank details</small><span>Bank: {bankDetails.bankName || 'Not provided'} · Account: {bankDetails.accountNumber ? maskBankAccountNumber(bankDetails.accountNumber) : 'Not provided'} · IFSC: {bankDetails.ifscCode || 'Not provided'}</span></p>}
        </div>
        <div className="player-team-card-actions"><button type="button" className="btn btn-secondary" onClick={() => openEdit(team)}>View / Edit</button><button type="button" className="btn btn-secondary" disabled={hasActiveRegistration} onClick={() => removeTeam(team)}>{hasActiveRegistration ? 'Registered team' : 'Delete'}</button></div>
      </article>;
    })}</div>}</PaginatedList> : !formOpen && <div className="dashboard-empty"><strong>No teams yet</strong><span>Create a team here to register for team tournaments.</span></div>)}
    <section className="player-team-tournament-section" id="player-team-tournaments">
      <div><span className="section-kicker">TEAM TOURNAMENTS</span><h3>REGISTER YOUR TEAM.</h3><p>Only your own teams with a matching game can be selected.</p></div>
      {tournamentDataError && <p className="form-alert" role="alert">{tournamentDataError} <button type="button" className="text-button" onClick={() => setTournamentRetry((value) => value + 1)}>Retry</button></p>}
      {availabilityError && <p className="form-alert" role="alert">{availabilityError} <button type="button" className="text-button" onClick={() => setTournamentRetry((value) => value + 1)}>Retry</button></p>}
      {tournamentDataLoading ? <p role="status">Loading team tournaments…</p> : teamTournaments.length ? <PaginatedList items={teamTournaments} pageSize={8} label="Team tournament pages">{(pageTournaments) => <div className="player-team-tournament-grid">{pageTournaments.map((tournament) => {
        const eligibleTeams = teams.filter((team) => String(team.sport || '').toLowerCase() === String(tournament.sport || '').toLowerCase());
        const alreadyRegistered = eligibleTeams.filter((team) => registrations.some((registration) => (
          String(registration.tournament?._id || registration.tournament) === String(tournament.id)
          && getRegistrationTeamId(registration) === String(team.id)
          && isActiveRegistration(registration)
        )));
        const slots = availabilityByTournament[tournament.id];
        const registrationOpen = Boolean(slots?.registrationOpen);
        const hasAvailableSlot = Boolean(slots && slots.availableCount > 0);
        const configuredFee = getConfiguredTournamentFeeAmount(tournament.entryFee);
        const feeConfigured = configuredFee !== null;
        const canRegister = !tournamentDataError && registrationOpen && hasAvailableSlot && feeConfigured
          && eligibleTeams.some((team) => !alreadyRegistered.some((registeredTeam) => registeredTeam.id === team.id));
        const deadline = tournament.registrationDeadline || tournament.registrationStart || tournament.date;
        const eventDate = tournament.dateLabel || tournament.date;
        const allEligibleTeamsRegistered = eligibleTeams.length > 0 && alreadyRegistered.length === eligibleTeams.length;
        return <article className="player-team-tournament-card" key={tournament.id}>
          <div className="player-team-tournament-image">
            <span aria-hidden="true">TOURNAMENT</span>
            {tournament.image && <img src={tournament.image} alt={`${tournament.name} tournament`} loading="lazy" onError={(event) => { event.currentTarget.hidden = true; }} />}
          </div>
          <div className="player-team-tournament-content">
            <span className="sport-chip">{tournament.sport}</span>
            <h4>{tournament.name}</h4>
            <div className="player-team-tournament-details">
              <span><strong>Date</strong>{formatTournamentDate(eventDate)}</span>
              <span><strong>Venue</strong>{tournament.venueName || 'Venue to be announced'}</span>
              <span><strong>Team fee</strong>{feeConfigured ? `${formatTournamentFee(tournament.entryFee)} per team` : 'Not configured'}</span>
              <span><strong>Deadline</strong>{formatTournamentDate(deadline)}</span>
              <span><strong>Available slots</strong>{availabilityLoading && !slots ? 'Loading…' : slots ? slots.availableCount : 'Unavailable'}</span>
            </div>
            {eligibleTeams.length ? <small>{eligibleTeams.length} eligible team(s)</small> : <small>No eligible team found for this game.</small>}
            <div className="player-team-tournament-action">
              {eligibleTeams.length ? (
                <button type="button" className="btn btn-primary" disabled={!canRegister} onClick={() => openTournamentRegistration(tournament)}>
                  {allEligibleTeamsRegistered ? 'Already Registered' : !registrationOpen ? 'Registration Closed' : !feeConfigured ? 'Fee Not Configured' : !hasAvailableSlot ? 'No Slots Available' : 'Register Team'}
                </button>
              ) : (
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={teamsLoading || Boolean(teamsError) || availabilityLoading || !slots || !registrationOpen || !hasAvailableSlot}
                  onClick={() => createTeamForTournament(tournament)}
                >
                  {teamsLoading ? 'Loading Teams' : teamsError ? 'Teams Unavailable' : availabilityLoading && !slots ? 'Checking Availability' : !slots ? 'Availability Unavailable' : !registrationOpen ? 'Registration Closed' : !hasAvailableSlot ? 'No Slots Available' : 'Create Matching Team'}
                </button>
              )}
            </div>
          </div>
        </article>;
      })}</div>}</PaginatedList> : <div className="dashboard-empty"><strong>No upcoming team tournaments</strong><span>Published team tournaments will appear here.</span></div>}
    </section>
    {memberEditor !== null && <div className="review-modal-backdrop"><section className="review-modal owner-team-player-modal" role="dialog" aria-modal="true" aria-labelledby="player-team-member-title"><button type="button" className="popup-close-button modal-close" onClick={() => setMemberEditor(null)} aria-label="Close" title="Close">×</button><span className="section-kicker">TEAM ROSTER</span><h2 id="player-team-member-title">{memberEditor ? 'EDIT TEAM PLAYER' : 'ADD TEAM PLAYER'}</h2><p className="form-section-note">Only the captain needs a verified Player account. Other teammates may be guest entries.</p><div className="owner-team-player-fields">
      <label className="form-field"><span>Player Name</span><input value={memberForm.name} onChange={(event) => setMemberForm((current) => ({ ...current, name: event.target.value }))} placeholder="Enter player's full name" /></label>
      <label className="form-field"><span>Mobile Number</span><input inputMode="numeric" maxLength={10} value={memberForm.mobile} onChange={(event) => setMemberForm((current) => ({ ...current, mobile: event.target.value.replace(/\D/g, '').slice(0, 10) }))} placeholder="10-digit mobile number" /></label>
      <label className="form-field"><span>Age</span><input type="number" min="1" max="120" value={memberForm.age} onChange={(event) => setMemberForm((current) => ({ ...current, age: event.target.value }))} placeholder="Enter age in years" /></label>
      <label className="form-field"><span>Email ID</span><input type="email" value={memberForm.email} onChange={(event) => setMemberForm((current) => ({ ...current, email: event.target.value }))} placeholder="player@example.com" /></label>
      <label className="form-field"><span>Player Type / Role</span><select value={memberForm.role} onChange={(event) => setMemberForm((current) => ({ ...current, role: event.target.value }))}><option>Player</option><option>Captain</option></select></label>
      <label className="form-field"><span>Gender (for mixed events)</span><select value={memberForm.gender} onChange={(event) => setMemberForm((current) => ({ ...current, gender: event.target.value }))}><option value="">Not specified</option><option value="male">Male</option><option value="female">Female</option><option value="other">Other</option></select></label>
      {selectedTeamFormat && <>
        <label className="form-field"><span>Roster assignment</span><select value={memberForm.lineupStatus} onChange={(event) => setMemberForm((current) => ({ ...current, lineupStatus: event.target.value }))}><option value="starter">Starter</option>{selectedTeamFormat.substitutes !== undefined && <option value="substitute">Substitute</option>}<option value="reserve">Reserve</option></select></label>
        {selectedTeamFormat.roles?.length > 0 && <label className="form-field"><span>Sport-specific role</span><select value={memberForm.playerRole} onChange={(event) => setMemberForm((current) => ({ ...current, playerRole: event.target.value }))}><option value="">Select role</option>{selectedTeamFormat.roles.map((role) => <option key={role} value={role}>{role}</option>)}</select></label>}
        {selectedTeamFormat.positions?.length > 0 && <label className="form-field"><span>Position</span><select value={memberForm.position} onChange={(event) => setMemberForm((current) => ({ ...current, position: event.target.value }))}><option value="">Select position</option>{selectedTeamFormat.positions.map((position) => <option key={position} value={position}>{position}</option>)}</select></label>}
        {selectedTeamFormat.specializations?.length > 0 && <label className="form-field"><span>Specialization</span><select value={memberForm.specialization} onChange={(event) => setMemberForm((current) => ({ ...current, specialization: event.target.value }))}><option value="">Select specialization</option>{selectedTeamFormat.specializations.map((specialization) => <option key={specialization} value={specialization}>{specialization}</option>)}</select></label>}
      </>}
    </div>{memberError && <p className="inline-error" role="alert">{memberError}</p>}<div className="owner-team-player-actions"><button type="button" className="btn btn-secondary" onClick={() => setMemberEditor(null)}>Cancel</button><button type="button" className="btn btn-primary" onClick={saveMember}>{memberEditor ? 'Save Player' : 'Add Player'}</button></div></section></div>}
    <Toast toast={toast} onDismiss={() => setToast(null)} />
  </section>;
}

export default PlayerTeams;
