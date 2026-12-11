export const validateTeamRoster = (format, members, formation) => {
  if (!format) return '';
  const starters = members.filter(({ lineupStatus }) => lineupStatus === 'starter');
  const substitutes = members.filter(({ lineupStatus }) => lineupStatus === 'substitute');
  const reserves = members.filter(({ lineupStatus }) => lineupStatus === 'reserve');
  const starterLimit = Number(format.startingPlayers || format.minimumPlayers) || 0;
  const squadLimit = Number(format.maximumPlayers || format.squadSize) || 0;

  if (members.length > squadLimit) return `This event allows at most ${squadLimit} squad members.`;
  if (starterLimit && starters.length > starterLimit) return `This event allows at most ${starterLimit} starters.`;
  if (format.substitutes !== undefined && substitutes.length > format.substitutes) {
    return `This event allows at most ${format.substitutes} substitutes.`;
  }
  if (format.reserves !== undefined && reserves.length > format.reserves) {
    return `This event allows at most ${format.reserves} reserves.`;
  }
  const completeStartingLineup = starterLimit > 0 && starters.length === starterLimit;
  for (const member of starters) {
    if (format.roles?.length
      && ((member.playerRole && !format.roles.includes(member.playerRole))
        || (completeStartingLineup && !member.playerRole))) return `Assign a valid role to ${member.name}.`;
    if (format.positions?.length
      && ((member.position && !format.positions.includes(member.position))
        || (completeStartingLineup && !member.position))) return `Assign a valid position to ${member.name}.`;
    if (member.specialization && format.specializations?.length
      && !format.specializations.includes(member.specialization)) return `Assign a valid specialization to ${member.name}.`;
    const compatibleRoles = format.positionRoles?.find(({ position }) => position === member.position)?.roles;
    if (compatibleRoles?.length && !compatibleRoles.includes(member.playerRole)) {
      return `${member.position} is not compatible with ${member.playerRole || 'the selected role'}.`;
    }
  }
  if (starterLimit && starters.length === starterLimit && Number(format.goalkeeperCount) > 0) {
    const goalkeepers = starters.filter(({ position }) => position === 'GK').length;
    if (goalkeepers !== Number(format.goalkeeperCount)) {
      return `Select exactly ${format.goalkeeperCount} goalkeeper(s) among the starters.`;
    }
  }
  if (formation) {
    const selectedFormation = format.formations?.find(({ name }) => name === formation);
    if (!selectedFormation) return 'Select a supported formation.';
    if (starterLimit && starters.length === starterLimit) {
      const actual = new Map();
      for (const member of starters) actual.set(member.position, (actual.get(member.position) || 0) + 1);
      const expected = new Map(selectedFormation.positions.map(({ position, count }) => [position, count]));
      if (actual.size !== expected.size || [...expected].some(([position, count]) => actual.get(position) !== count)) {
        return `Starting player positions must match the ${formation} formation.`;
      }
    }
  }
  return '';
};

function TeamRosterRulesPanel({ format, members, formation, onFormationChange }) {
  if (!format) return <p className="form-section-note">This sport uses individual or partner registration rather than a team roster.</p>;

  const starters = members.filter(({ lineupStatus }) => lineupStatus === 'starter').length;
  const substitutes = members.filter(({ lineupStatus }) => lineupStatus === 'substitute').length;
  const reserves = members.filter(({ lineupStatus }) => lineupStatus === 'reserve').length;
  const squadLimit = Number(format.maximumPlayers || format.squadSize) || 0;
  const startingLimit = format.startingPlayers || format.minimumPlayers;
  const reserveLimit = format.reserves;

  return <section className="team-roster-rules" aria-label={`${format.name} roster limits`}>
    <div className="team-roster-counters">
      {startingLimit > 0 && <span>Starting players: <strong>{starters}/{startingLimit}</strong></span>}
      {squadLimit > 0 && <span>Total squad: <strong>{members.length}/{squadLimit}</strong></span>}
      {format.substitutes !== undefined && <span>Substitutes: <strong>{substitutes}/{format.substitutes}</strong></span>}
      {reserveLimit !== undefined && <span>Reserves: <strong>{reserves}/{reserveLimit}</strong></span>}
      {format.goalkeeperCount > 0 && <span>Goalkeepers: <strong>{members.filter(({ lineupStatus, position }) => lineupStatus === 'starter' && position === 'GK').length}/{format.goalkeeperCount}</strong></span>}
    </div>
    <p>{format.name}{format.captainRequired ? ' · Captain required' : ''}{format.genderEligibility && format.genderEligibility !== 'open' ? ` · ${format.genderEligibility} eligibility` : ''}</p>
    {format.formations?.length > 0 && <label className="form-field">
      <span>Team formation</span>
      <select value={formation} onChange={(event) => onFormationChange(event.target.value)}>
        <option value="">Select formation</option>
        {format.formations.map(({ name }) => <option key={name} value={name}>{name}</option>)}
      </select>
    </label>}
  </section>;
}

export default TeamRosterRulesPanel;
