import { useEffect, useMemo, useState } from 'react';
import { playerApi } from './config/api';
import { normalizePath } from './config/routes';
import { sports } from './data/homeData';
import GlobalHeader from './GlobalHeader';
import Footer from './Footer';
import { PaginationControls } from './components/Pagination';
import SearchIcon from './components/SearchIcon';
import { formatPlayerDisplayName, getPlayerSports } from './data/playerDirectory';

const baseUrl = import.meta.env.BASE_URL;
const route = (path) => `${baseUrl}${path.replace(/^\//, '')}`;

const fullName = formatPlayerDisplayName;
const initials = (player) => fullName(player).split(' ').map((part) => part[0]).join('').slice(0, 2).toUpperCase();

function PlayersPage() {
  const [query, setQuery] = useState('');
  const [sportFilter, setSportFilter] = useState('All');
  const [page, setPage] = useState(1);
  const [showAllPlayers, setShowAllPlayers] = useState(false);
  const [pageData, setPageData] = useState({ players: [], pagination: { page: 1, pages: 1, total: 0 } });
  const [selectedPlayer, setSelectedPlayer] = useState(null);
  const [isLoading, setIsLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [retryCount, setRetryCount] = useState(0);
  const path = normalizePath();
  const profileId = path.startsWith('/players/') ? path.split('/').filter(Boolean)[1] : '';

  useEffect(() => {
    let active = true;
    setIsLoading(true);
    setLoadError('');
    const timer = window.setTimeout(() => {
      const request = profileId
        ? playerApi.get(profileId).then((player) => {
          if (active) setSelectedPlayer({
            ...player,
            id: player.id || player._id,
            ...(player.profile || {}),
          });
        })
        : playerApi.listPage({
          q: query,
          sport: sportFilter === 'All' ? '' : sportFilter,
          city: 'Vadodara',
          page,
          limit: 12,
        }).then((result) => {
          if (active) {
            setPageData({
              players: (result.players || []).map((player) => ({
                ...player,
                id: player.id || player._id,
                ...(player.profile || {}),
              })),
              pagination: result.pagination || { page, pages: 1, total: result.players?.length || 0 },
            });
          }
        });
      request.catch((error) => {
        if (active) setLoadError(error.message || 'Unable to load player profiles.');
      }).finally(() => {
        if (active) setIsLoading(false);
      });
    }, profileId ? 0 : 250);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [page, profileId, query, retryCount, sportFilter]);

  const players = pageData.players;

  const sportOptions = useMemo(() => [
    'All',
    ...new Set(players.flatMap((player) => getPlayerSports(player))),
    ...sports.map((sport) => sport.name).filter((sport) => !players.some((player) => getPlayerSports(player).includes(sport))),
  ], [players]);

  const normalizedQuery = query.trim().toLowerCase();

  const visiblePlayers = useMemo(() => players.filter((player) => {
    const name = fullName(player).toLowerCase();
    const searchable = [
      name,
      ...getPlayerSports(player).map((sport) => sport.toLowerCase()),
      String(player.city || '').toLowerCase(),
      String(player.state || '').toLowerCase(),
      String(player.team || '').toLowerCase(),
      String(player.position || '').toLowerCase(),
    ];

    const matchesSearch = !normalizedQuery || searchable.some((value) => value.includes(normalizedQuery));
    const matchesSport = sportFilter === 'All' || getPlayerSports(player).includes(sportFilter);
    return matchesSearch && matchesSport;
  }), [players, normalizedQuery, sportFilter]);

  const showFeatured = !normalizedQuery && sportFilter === 'All' && page === 1 && pageData.pagination.total >= 6;
  const featuredPlayers = useMemo(() => showFeatured ? players.slice(0, 3) : [], [players, showFeatured]);
  const featuredPlayerIds = useMemo(() => new Set(featuredPlayers.map((player) => String(player.id))), [featuredPlayers]);

  const groupedPlayers = useMemo(() => {
    const directoryPlayers = visiblePlayers.filter((player) => (
      !showFeatured || !featuredPlayerIds.has(String(player.id))
    ));
    return directoryPlayers.length
      ? [{ sport: 'All Games Player', players: directoryPlayers }]
      : [];
  }, [featuredPlayerIds, showFeatured, visiblePlayers]);

  const initialDirectoryCount = Math.max(0, 6 - featuredPlayers.length);
  const hasMorePlayers = groupedPlayers.some((group) => group.players.length > initialDirectoryCount);

  const clearFilters = () => {
    setQuery('');
    setSportFilter('All');
    setShowAllPlayers(false);
    setPage(1);
  };

  if (profileId) {
    return (
      <div className="page-shell players-page">
        <GlobalHeader />
        <main className="players-main">
          <section className="players-directory">
            <div className="container">
              <a className="inline-link" href={route('/players')}>← Back to players</a>
              {isLoading && <p role="status">Loading player profile…</p>}
              {loadError && <div className="players-empty" role="alert"><p>{loadError}</p><button type="button" className="btn btn-secondary" onClick={() => setRetryCount((count) => count + 1)}>Retry</button></div>}
              {!isLoading && !loadError && selectedPlayer && <PlayerCard player={selectedPlayer} />}
              {!isLoading && !loadError && !selectedPlayer && <div className="players-empty"><h3>Player profile unavailable</h3><p>This profile is not public or could not be found.</p></div>}
            </div>
          </section>
        </main>
        <Footer />
      </div>
    );
  }

  return (
    <div className="page-shell players-page">
      <GlobalHeader />
      <main className="players-main">
        <section className="players-hero">
          <div className="container players-hero-inner">
            <div className="players-hero-copy">
              <span className="eyebrow">PLAYER COMMUNITY</span>
              <h1>Find players. Join the match.</h1>
              <p>
                Explore the Vadodara sports community, discover standout athletes and connect with players who are ready to compete at every level.
              </p>

              <div className="hero-actions">
                <a className="btn btn-primary" href={route('/player/register')}>Register as a Player</a>
                <a className="btn btn-secondary" href={route('/tournaments')}>View Tournaments</a>
              </div>

              <div className="players-stats-row" aria-label="Players community stats">
                <div className="players-stat-box">
                  <strong>{pageData.pagination.total}</strong>
                  <span>Players</span>
                </div>
                <div className="players-stat-box">
                  <strong>{new Set(players.flatMap((player) => getPlayerSports(player))).size}</strong>
                  <span>Sports on this page</span>
                </div>
                <div className="players-stat-box">
                  <strong>{new Set(players.map((player) => player.city).filter(Boolean)).size}</strong>
                  <span>Cities on this page</span>
                </div>
              </div>
            </div>

          </div>
        </section>

        <section className="players-directory">
          <div className="container">
            <div className="players-directory-header">
              <div>
                <span className="section-kicker">Search players</span>
                <h2>{visiblePlayers.length} {visiblePlayers.length === 1 ? 'athlete' : 'athletes'}</h2>
              </div>
              <span className="players-directory-result">{pageData.pagination.total
                ? `Showing ${pageData.pagination.total} ${pageData.pagination.total === 1 ? 'player' : 'players'}`
                : 'No results'}</span>
            </div>

            <div className="players-filters">
              <label className="players-search">
                <SearchIcon />
                <input
                  value={query}
                  onChange={(event) => { setQuery(event.target.value); setShowAllPlayers(false); setPage(1); }}
                  placeholder="Search player name..."
                  aria-label="Search player names"
                />
              </label>

              <label className="players-select-wrap">
                <span>Sport</span>
                <select value={sportFilter} onChange={(event) => { setSportFilter(event.target.value); setShowAllPlayers(false); setPage(1); }}>
                  {sportOptions.map((option) => (
                    <option key={option} value={option}>
                      {option === 'All' ? 'All sports' : option.toUpperCase()}
                    </option>
                  ))}
                </select>
              </label>

              {(query || sportFilter !== 'All') && (
                <button
                  type="button"
                  className="players-reset filter-reset"
                  onClick={() => {
                    clearFilters();
                  }}
                >
                  Clear filters
                </button>
              )}
            </div>

            {isLoading && <p className="section-kicker" role="status">Loading players…</p>}
            {loadError && <div className="players-empty" role="alert"><p>{loadError}</p><button type="button" className="btn btn-secondary" onClick={() => setRetryCount((count) => count + 1)}>Retry</button></div>}
            {!isLoading && !loadError && featuredPlayers.length > 0 && (
              <div className="featured-players-wrap">
                <div className="section-row featured-section-heading">
                  <div>
                    <span className="section-kicker">Featured athletes</span>
                    <h3>Standout players in every game</h3>
                  </div>
                  <p>Public profiles from the CLIFT community.</p>
                </div>
                <div className="featured-players-grid">
                  {featuredPlayers.map((player) => (
                    <FeaturedPlayerCard key={player.id} player={player} />
                  ))}
                </div>
              </div>
            )}

            {!isLoading && !loadError && groupedPlayers.length ? (
              <div className="player-groups" id="directory">
                {groupedPlayers.map((group) => (
                  <section className="player-group" key={group.sport}>
                    <div className="player-group-header">
                      <div>
                        <span className="section-kicker">Game directory</span>
                        <h3>{group.sport}</h3>
                      </div>
                    </div>

                    <div className="players-grid" id="player-directory-list">
                      {(showAllPlayers ? group.players : group.players.slice(0, initialDirectoryCount)).map((player) => (
                        <PlayerCard key={player.id} player={player} />
                      ))}
                    </div>
                  </section>
                ))}
              </div>
            ) : !isLoading && !loadError ? (
              <div className="players-empty">
                <span className="section-kicker">No players found</span>
                <h3>{query || sportFilter !== 'All' ? 'No players match these filters.' : 'No public player profiles yet.'}</h3>
                <p>{query || sportFilter !== 'All' ? 'Try another sport or search term to explore the player community.' : 'Check back soon as more athletes join the CLIFT community.'}</p>
                <div className="players-empty-actions">
                  {(query || sportFilter !== 'All') && <button type="button" className="btn btn-secondary" onClick={clearFilters}>Clear search and filters</button>}
                  <a className="btn btn-primary" href={route('/player/register')}>Register as a Player</a>
                </div>
              </div>
            ) : null}
            {!isLoading && !loadError && hasMorePlayers && (
              <div className="view-more-wrap">
                <button
                  type="button"
                  className="view-more-btn"
                  aria-expanded={showAllPlayers}
                  aria-controls="player-directory-list"
                  onClick={() => setShowAllPlayers((expanded) => !expanded)}
                >
                  {showAllPlayers ? 'View Less' : 'View More'}
                </button>
              </div>
            )}
            {!isLoading && !loadError && <PaginationControls page={pageData.pagination.page} pageCount={pageData.pagination.pages} total={pageData.pagination.total} pageSize={12} onPage={(nextPage) => { setShowAllPlayers(false); setPage(nextPage); }} label="Player directory pages" />}
          </div>
        </section>

        <section className="player-directory-cta">
          <div className="container player-directory-cta-inner">
            <div>
              <span className="section-kicker">Ready to play?</span>
              <h3>Create your player profile.</h3>
              <p>Get discovered by teams, communities and sports venues across CLIFT.</p>
            </div>
            <a className="btn btn-primary" href={route('/player/register')}>Become a player</a>
          </div>
        </section>
      </main>
      <Footer />
    </div>
  );
}

function PlayerCard({ player }) {
  const name = fullName(player);
  const playerSports = getPlayerSports(player);

  return (
    <article className="player-directory-card">
      <div className="player-avatar">
        {player.profileImage ? (
          <img src={player.profileImage} alt={`${name} profile`} loading="lazy" />
        ) : (
          <span>{initials(player)}</span>
        )}
      </div>

      <div className="player-card-content">
        <div className="player-card-sports">
          {(playerSports.length ? playerSports : ['Sports player']).map((sport) => <span className="player-sport-chip" key={sport}>{sport}</span>)}
        </div>
        <h4>{name}</h4>
        <p>{player.city || 'Vadodara'}{player.state ? `, ${player.state}` : ', Gujarat'}</p>
        {player.position ? <p className="player-meta">{player.position}</p> : null}
        {player.skillLevel ? <p className="player-meta">Skill level: {player.skillLevel}</p> : null}
        {player.availability ? <p className="player-meta">Availability: {player.availability}</p> : null}
        <a className="link-button" href={route(`/players/${player.id}`)}>View profile</a>
      </div>
    </article>
  );
}

function FeaturedPlayerCard({ player }) {
  const name = fullName(player);
  const playerSports = getPlayerSports(player);

  return (
    <article className="featured-player-card">
      <div className="featured-player-image">
        {player.profileImage ? (
          <img src={player.profileImage} alt={`${name} profile`} loading="lazy" />
        ) : (
          <span>{initials(player)}</span>
        )}
      </div>

      <div className="featured-player-body">
        <div className="player-card-sports">
          {(playerSports.length ? playerSports : ['Sports player']).map((sport) => <span className="player-sport-chip" key={sport}>{sport}</span>)}
        </div>
        <h4>{name}</h4>
        <p>{player.city || 'Vadodara'}{player.state ? `, ${player.state}` : ', Gujarat'}</p>
        {player.position ? <p className="player-meta">{player.position}</p> : null}
        {player.skillLevel ? <p className="player-meta">Skill level: {player.skillLevel}</p> : null}
        {player.availability ? <p className="player-meta">Availability: {player.availability}</p> : null}
        <a className="link-button" href={route(`/players/${player.id}`)}>View profile</a>
      </div>
    </article>
  );
}

export default PlayersPage;
