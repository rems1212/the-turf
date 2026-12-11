import {
  getTournamentTeamLineupConfigurationError,
  hasTournamentTeamLineupRules,
} from '../utils/tournamentTeamLineup.js';

function TeamLineupEditor({ team, format = {}, eventType, lineup, onChange }) {
  const maximumSquad = format.maximumPlayers || format.squadSize;
  const configurationError = getTournamentTeamLineupConfigurationError(format, eventType);
  if (!team) return null;
  if (configurationError) {
    return <section className="registration-team-lineup">
      <h3>Event lineup</h3>
      <p className="form-alert" role="alert">{configurationError}</p>
    </section>;
  }
  if (!hasTournamentTeamLineupRules(format)) return null;

  const expectedStarters = Number(
    format.startingPlayers
    || (format.registrationType === 'Team' || eventType === 'relay' ? format.minimumPlayers : 0)
  );
  const updateParticipant = (memberId, field, value) => onChange({
    ...lineup,
    participants: lineup.participants.map((participant) => (
      participant.id === memberId ? { ...participant, [field]: value } : participant
    )),
  });

  return <section className="registration-team-lineup">
    <h3>Event lineup</h3>
    <p>
      Select {expectedStarters || format.minimumPlayers || 'the required number of'} starters
      {maximumSquad ? ` · maximum squad ${maximumSquad}` : ''}.
      {format.genderEligibility === 'mixed' && format.mixedComposition?.length
        ? ` Required composition: ${format.mixedComposition.map(({ gender, count }) => `${count} ${gender}`).join(', ')}.`
        : ''}
    </p>
    {format.formations?.length > 0 && <label className="form-field">
      <span>Formation</span>
      <select value={lineup.formation} onChange={(event) => onChange({ ...lineup, formation: event.target.value })}>
        <option value="">Select formation</option>
        {format.formations.map(({ name }) => <option key={name} value={name}>{name}</option>)}
      </select>
    </label>}
    <div className="registration-lineup-list">
      {(team.members || []).map((member) => {
        const participant = lineup.participants.find(({ id }) => id === member.id) || {};
        return <article className="registration-lineup-player" key={member.id}>
          <strong>{member.name}{member.role === 'Captain' ? ' · Captain' : ''}</strong>
          <label className="form-field">
            <span>Squad role</span>
            <select value={participant.status || 'reserve'} onChange={(event) => updateParticipant(member.id, 'status', event.target.value)}>
              <option value="starter">Starting lineup</option>
              <option value="reserve">Reserve / substitute</option>
            </select>
          </label>
          {participant.status === 'starter' && format.roles?.length > 0 && <label className="form-field">
            <span>Player role</span>
            <select value={participant.role || ''} onChange={(event) => updateParticipant(member.id, 'role', event.target.value)}>
              <option value="">Select role</option>
              {format.roles.map((role) => <option key={role} value={role}>{role}</option>)}
            </select>
          </label>}
          {participant.status === 'starter' && format.positions?.length > 0 && <label className="form-field">
            <span>Position</span>
            <select value={participant.position || ''} onChange={(event) => updateParticipant(member.id, 'position', event.target.value)}>
              <option value="">Select position</option>
              {format.positions.map((position) => <option key={position} value={position}>{position}</option>)}
            </select>
          </label>}
          {participant.status === 'starter' && format.specializations?.length > 0 && <label className="form-field">
            <span>Specialization / stroke</span>
            <select value={participant.specialization || ''} onChange={(event) => updateParticipant(member.id, 'specialization', event.target.value)}>
              <option value="">Select specialization</option>
              {format.specializations.map((specialization) => <option key={specialization} value={specialization}>{specialization}</option>)}
            </select>
          </label>}
          {participant.status === 'starter' && eventType === 'relay' && <label className="form-field">
            <span>Relay order</span>
            <select value={participant.relayOrder || ''} onChange={(event) => updateParticipant(member.id, 'relayOrder', event.target.value)}>
              <option value="">Select order</option>
              {Array.from({ length: expectedStarters }, (_, index) => <option key={index + 1} value={index + 1}>Swimmer {index + 1}</option>)}
            </select>
          </label>}
        </article>;
      })}
    </div>
  </section>;
}

export default TeamLineupEditor;
