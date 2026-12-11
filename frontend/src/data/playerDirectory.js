export const formatPlayerDisplayName = (player = {}) => {
  const name = player.fullName || `${player.firstName || ''} ${player.surname || ''}`.trim() || 'CLIFT Player';
  return name.replace(/(^|[\s'-])([A-Za-z][A-Za-z]*)/g, (match, separator, part) => {
    if (part !== part.toUpperCase() && part !== part.toLowerCase()) return match;
    return `${separator}${part[0].toUpperCase()}${part.slice(1).toLowerCase()}`;
  });
};

export const getPlayerSports = (player = {}) => {
  const values = [
    player.sportId,
    ...(Array.isArray(player.sportIds) ? player.sportIds : []),
    ...(Array.isArray(player.sports) ? player.sports : []),
  ];
  const sports = new Map();
  values.map((sport) => String(sport || '').trim().replace(/\s+/g, ' '))
    .filter(Boolean)
    .forEach((sport) => {
      const label = sport.toLowerCase().replace(/(^|[\s/.-])([a-z])/g, (match, separator, letter) => `${separator}${letter.toUpperCase()}`);
      const key = label.toLowerCase();
      if (!sports.has(key)) sports.set(key, label);
    });
  return [...sports.values()];
};
