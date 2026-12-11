const footballPositions = [
  'GK', 'CB', 'LB', 'RB', 'LWB', 'RWB', 'CDM', 'CM', 'CAM', 'LM', 'RM', 'LW', 'RW', 'ST', 'CF',
];

const formations = [
  ['4-4-2', [['CB', 2], ['LB', 1], ['RB', 1], ['CM', 2], ['LM', 1], ['RM', 1], ['ST', 2]]],
  ['4-3-3', [['CB', 2], ['LB', 1], ['RB', 1], ['CDM', 1], ['CM', 2], ['LW', 1], ['RW', 1], ['ST', 1]]],
  ['4-2-3-1', [['CB', 2], ['LB', 1], ['RB', 1], ['CDM', 2], ['CAM', 1], ['LW', 1], ['RW', 1], ['ST', 1]]],
  ['3-5-2', [['CB', 3], ['LWB', 1], ['RWB', 1], ['CDM', 1], ['CM', 2], ['ST', 2]]],
  ['3-4-3', [['CB', 3], ['LM', 1], ['RM', 1], ['CM', 2], ['LW', 1], ['RW', 1], ['ST', 1]]],
].map(([name, positions]) => ({
  name,
  positions: [{ position: 'GK', count: 1 }, ...positions.map(([position, count]) => ({ position, count }))],
}));

const doublesFormat = (key, name, genderEligibility = 'open') => ({
  key,
  name,
  registrationType: 'Individual',
  eventType: genderEligibility === 'mixed' ? 'mixed-team' : 'doubles',
  minimumPlayers: 2,
  maximumPlayers: 2,
  genderEligibility,
  mixedComposition: genderEligibility === 'mixed'
    ? [{ gender: 'male', count: 1 }, { gender: 'female', count: 1 }]
    : [],
  partnerConfirmationRequired: true,
});

const singlesFormat = (key, name, genderEligibility = 'open') => ({
  key,
  name,
  registrationType: 'Individual',
  eventType: 'individual',
  minimumPlayers: 1,
  maximumPlayers: 1,
  genderEligibility,
});

export const defaultSportsCatalog = [
  {
    key: 'cricket',
    name: 'Cricket',
    category: 'team',
    formats: [{
      key: 'team',
      name: 'Cricket Team',
      registrationType: 'Team',
      eventType: 'team',
      minimumPlayers: 11,
      maximumPlayers: 15,
      startingPlayers: 11,
      squadSize: 15,
      reserves: 4,
      captainRequired: true,
      roles: ['Batsman', 'Bowler', 'All-Rounder', 'Wicketkeeper'],
      positions: [
        'Opening Batsman', 'Top Order Batsman', 'Middle Order Batsman', 'Finisher', 'Fast Bowler',
        'Medium Pacer', 'Spin Bowler', 'Wicketkeeper', 'Batting All-Rounder', 'Bowling All-Rounder',
      ],
      specializations: ['Batsman', 'Bowler', 'All-Rounder', 'Wicketkeeper'],
    }],
    officialReferences: [{ label: 'International Cricket Council', url: 'https://www.icc-cricket.com/' }],
  },
  {
    key: 'football',
    name: 'Football',
    category: 'team',
    formats: [{
      key: 'team',
      name: 'Football Team',
      registrationType: 'Team',
      eventType: 'team',
      minimumPlayers: 11,
      startingPlayers: 11,
      substitutes: 5,
      goalkeeperCount: 1,
      captainRequired: true,
      positions: footballPositions,
      positionRoles: [
        { position: 'GK', roles: ['Goalkeeper'] },
        ...['CB', 'LB', 'RB', 'LWB', 'RWB'].map((position) => ({ position, roles: ['Defender'] })),
        ...['CDM', 'CM', 'CAM', 'LM', 'RM'].map((position) => ({ position, roles: ['Midfielder'] })),
        ...['LW', 'RW', 'ST', 'CF'].map((position) => ({ position, roles: ['Forward'] })),
      ],
      roles: ['Goalkeeper', 'Defender', 'Midfielder', 'Forward'],
      formations,
    }],
    officialReferences: [{ label: 'IFAB Laws of the Game', url: 'https://www.theifab.com/laws/latest/the-players/' }],
  },
  {
    key: 'pickleball',
    name: 'Pickleball',
    category: 'mixed',
    formats: [
      singlesFormat('singles', 'Singles'),
      doublesFormat('doubles', 'Doubles'),
      doublesFormat('mixed-doubles', 'Mixed Doubles', 'mixed'),
    ].map((format) => ({ ...format, specializations: ['Aggressive Player', 'Defensive Player', 'All-Court Player', 'Power Player', 'Control Player'] })),
    officialReferences: [{ label: 'USA Pickleball', url: 'https://usapickleball.org/what-is-pickleball/official-rules/' }],
  },
  {
    key: 'tennis',
    name: 'Tennis',
    category: 'mixed',
    formats: [
      singlesFormat('mens-singles', "Men's Singles", 'male'),
      singlesFormat('womens-singles', "Women's Singles", 'female'),
      doublesFormat('mens-doubles', "Men's Doubles", 'male'),
      doublesFormat('womens-doubles', "Women's Doubles", 'female'),
      doublesFormat('mixed-doubles', 'Mixed Doubles', 'mixed'),
    ].map((format) => ({ ...format, specializations: ['Baseline Player', 'Serve and Volley', 'All-Court Player', 'Aggressive Player', 'Defensive Player'] })),
    officialReferences: [{ label: 'International Tennis Federation', url: 'https://www.itftennis.com/en/about-us/governance/rules-and-regulations/' }],
  },
  {
    key: 'swimming',
    name: 'Swimming',
    category: 'mixed',
    formats: [
      ...['Freestyle', 'Backstroke', 'Breaststroke', 'Butterfly', 'Individual Medley']
        .map((stroke) => singlesFormat(stroke.toLowerCase().replace(/\s+/g, '-'), stroke)),
      { key: 'freestyle-relay', name: 'Freestyle Relay', registrationType: 'Team', eventType: 'relay', minimumPlayers: 4, maximumPlayers: 4, startingPlayers: 4, captainRequired: true },
      { key: 'medley-relay', name: 'Medley Relay', registrationType: 'Team', eventType: 'relay', minimumPlayers: 4, maximumPlayers: 4, startingPlayers: 4, captainRequired: true, specializations: ['Backstroke', 'Breaststroke', 'Butterfly', 'Freestyle'] },
      { key: 'mixed-relay', name: 'Mixed Relay', registrationType: 'Team', eventType: 'relay', minimumPlayers: 4, maximumPlayers: 4, startingPlayers: 4, genderEligibility: 'mixed', mixedComposition: [{ gender: 'male', count: 2 }, { gender: 'female', count: 2 }], captainRequired: true },
    ],
    officialReferences: [{ label: 'World Aquatics Competition Regulations', url: 'https://www.worldaquatics.com/rules/competition-regulations' }],
  },
  {
    key: 'rifle-pistol-shooting',
    name: 'Rifle / Pistol Shooting',
    category: 'mixed',
    formats: [
      singlesFormat('individual-shooter', 'Individual Shooter'),
      { key: 'team-three', name: 'Three-Shooter Team', registrationType: 'Team', eventType: 'team', minimumPlayers: 3, maximumPlayers: 3, captainRequired: true },
      { key: 'mixed-team', name: 'Mixed Team', registrationType: 'Team', eventType: 'mixed-team', minimumPlayers: 2, maximumPlayers: 2, genderEligibility: 'mixed', mixedComposition: [{ gender: 'male', count: 1 }, { gender: 'female', count: 1 }], captainRequired: true },
    ].map((format) => ({
      ...format,
      weaponCategories: ['Rifle', 'Pistol'],
      disciplines: [
        { key: '10m-air-rifle', name: '10m Air Rifle', weaponCategory: 'Rifle' },
        { key: '50m-rifle-3-positions', name: '50m Rifle 3 Positions', weaponCategory: 'Rifle' },
        { key: '10m-air-pistol', name: '10m Air Pistol', weaponCategory: 'Pistol' },
        { key: '25m-pistol', name: '25m Pistol', weaponCategory: 'Pistol' },
        { key: '25m-rapid-fire-pistol', name: '25m Rapid Fire Pistol', weaponCategory: 'Pistol' },
      ],
      specializations: [],
    })),
    officialReferences: [{ label: 'International Shooting Sport Federation', url: 'https://www.issf-sports.org/theissf/rules.ashx' }],
  },
  {
    key: 'badminton',
    name: 'Badminton',
    category: 'mixed',
    formats: [
      singlesFormat('mens-singles', "Men's Singles", 'male'),
      singlesFormat('womens-singles', "Women's Singles", 'female'),
      doublesFormat('mens-doubles', "Men's Doubles", 'male'),
      doublesFormat('womens-doubles', "Women's Doubles", 'female'),
      doublesFormat('mixed-doubles', 'Mixed Doubles', 'mixed'),
    ].map((format) => ({ ...format, specializations: ['Attacking Player', 'Defensive Player', 'All-Round Player', 'Net Player', 'Rear-Court Player'] })),
    officialReferences: [{ label: 'Badminton World Federation Statutes and Laws', url: 'https://corporate.bwfbadminton.com/statutes/' }],
  },
];
