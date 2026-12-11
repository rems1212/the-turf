import { useEffect, useMemo, useRef, useState } from 'react';
import { sports } from './data/homeData';
import GlobalHeader from './GlobalHeader';
import Footer from './Footer';
import { PaginatedList, PaginationControls } from './components/Pagination';
import TeamLineupEditor from './components/TeamLineupEditor';
import {
  getTournamentTeamLineupConfigurationError,
  getTournamentEventSnapshotError,
  validateTournamentTeamLineup,
} from './utils/tournamentTeamLineup';
import SearchIcon from './components/SearchIcon';
import {
  getTournamentRegistrationType,
  isTournamentRegistrationOpen,
} from './data/adminRegistrations';
import {
  findActiveIndividualRegistration,
  findActiveTeamRegistration,
} from './data/tournamentRegistration';
import { formatTournamentFeeAmount, getConfiguredTournamentFeeAmount } from './data/tournamentFees';
import { normalizePath } from './config/routes';
import { Toast } from './admin/AdminUI';
import { authApi, getAuthToken, matchApi, paymentApi, publicApi, registrationApi, teamApi, tournamentApi } from './config/api';
import { adaptMatch, adaptTournament } from './config/resourceAdapters';
import {
  buildPaymentReturnUrl,
  registrationRequiresTournamentPayment,
  startTournamentCheckout,
} from './utils/paymentCheckout';
import {
  getTournamentDisplayStatus,
  getTournamentEventStatus,
  getTournamentRegistrationStatus,
  getTournamentTimeline,
  isTournamentCurrentlyVisible,
  matchesTournamentStatusFilter,
} from './data/tournamentTimeline';

const filterOptions = {
  sports: ['All Sports', ...sports.map((sport) => sport.name)],
  statuses: ['All', 'Upcoming', 'Starting Soon', 'Starts Today', 'Live', 'Registration Open', 'Registration Opens Soon', 'Registration Closed'],
  dates: ['Any Date', 'This Week', 'This Month'],
};

const getVenue = (tournament) => tournament.venue || null;

// The authoritative registration fee is the tournament's configured `entryFee`
// (exactly what the backend reads from MongoDB when it creates a payment). The
// same value drives the tournament card, the registration popup and the payment
// order so they can never disagree. A zero/absent fee is a free registration.
const getRegistrationFeeSummary = (tournament) => {
  const registrationType = getTournamentRegistrationType(tournament);
  const amount = getConfiguredTournamentFeeAmount(tournament.entryFee);
  const unit = registrationType === 'Individual' ? 'per player' : 'per team';
  return {
    label: registrationType === 'Individual' ? 'PLAYER REGISTRATION FEE' : 'TEAM REGISTRATION FEE',
    value: amount === null ? 'Free' : `₹${formatTournamentFeeAmount(amount)} ${unit}`,
    amount: amount ?? 0,
  };
};
const getStartTime = (tournament) => new Date(`${tournament.date}T00:00:00`);
const formatTournamentDate = (value) => {
  if (!value) return 'Not announced';
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? 'Not announced'
    : date.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });
};
const INTEREST_ROLES = new Set(['player', 'turf-owner', 'coach', 'scorer']);
const TOURNAMENT_PAGE_SIZE = 12;
const getPendingInterest = () => {
  try {
    const snapshotError = getTournamentEventSnapshotError(selectedEvent);
    if (snapshotError) {
      setJoinStatus(snapshotError);
      setJoinStep('team');
      return;
    }
    if (!('sessionStorage' in globalThis)) return null;
    const raw = sessionStorage.getItem('cliftPendingInterest');
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
};

const getPendingTeamRegistration = () => {
  try {
    return JSON.parse(sessionStorage.getItem('cliftPendingTournamentRegistration') || 'null');
  } catch {
    return null;
  }
};

const savePendingTeamRegistration = (tournament, eventKey = '') => {
  try {
    sessionStorage.setItem('cliftPendingTournamentRegistration', JSON.stringify({
      tournamentId: tournament.id,
      returnPath: `${import.meta.env.BASE_URL}tournaments/${tournament.id}?registerTeam=1${eventKey ? `&eventKey=${encodeURIComponent(eventKey)}` : ''}`,
      createdAt: Date.now(),
    }));
  } catch {
    return false;
  }
  return true;
};

const setPendingInterest = (tournamentId, response) => {
  try {
    if (!('sessionStorage' in globalThis) || !tournamentId) return false;
    const currentPath = `${window.location.pathname}${window.location.search || ''}` || '/tournaments';
    sessionStorage.setItem('cliftPendingInterest', JSON.stringify({
      tournamentId: String(tournamentId),
      response,
      returnPath: currentPath,
    }));
    return true;
  } catch {
    return false;
  }
};

const clearPendingInterest = () => {
  try {
    if ('sessionStorage' in globalThis) sessionStorage.removeItem('cliftPendingInterest');
  } catch {
    // no-op
  }
};

// Keep live and upcoming public tournaments visible, but hide drafts and events after they finish.
const isUpcoming = (tournament, now) => isTournamentCurrentlyVisible(tournament, now);
const route = (path) => `${import.meta.env.BASE_URL}${String(path).replace(/^\//, '')}`;
const getTournamentDateFilters = (range) => {
  if (range === 'Any Date') return {};
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const end = new Date(today);
  if (range === 'This Week') end.setDate(end.getDate() + 7);
  else end.setMonth(end.getMonth() + 1, 0);
  return {
    startDateFrom: today.toISOString().slice(0, 10),
    startDateTo: end.toISOString().slice(0, 10),
  };
};

function TournamentPage() {
  const [query, setQuery] = useState('');
  const [sport, setSport] = useState('All Sports');
  const [status, setStatus] = useState('All');
  const [dateRange, setDateRange] = useState('Any Date');
  const [selectedId, setSelectedId] = useState(null);
  const [tournaments, setTournaments] = useState([]);
  const [listPage, setListPage] = useState(1);
  const [showAllTournaments, setShowAllTournaments] = useState(false);
  const [listPagination, setListPagination] = useState({ page: 1, pages: 1, total: 0 });
  const [loadError, setLoadError] = useState('');
  const [isLoading, setIsLoading] = useState(true);
  const [retryCount, setRetryCount] = useState(0);
  const [currentUser, setCurrentUser] = useState(null);
  const [interestResponses, setInterestResponses] = useState({});
  const [platformStats, setPlatformStats] = useState(null);
  const [platformStatsError, setPlatformStatsError] = useState('');
  const [currentTime, setCurrentTime] = useState(() => new Date());
  const path = normalizePath();
  const isDetail = path.startsWith('/tournaments/');
  const routeId = path.split('/').filter(Boolean)[1];

  useEffect(() => {
    const interval = window.setInterval(() => setCurrentTime(new Date()), 60_000);
    return () => window.clearInterval(interval);
  }, []);

  useEffect(() => {
    let active = true;
    publicApi.stats()
      .then((stats) => {
        if (active) {
          setPlatformStats(stats);
          setPlatformStatsError('');
        }
      })
      .catch((error) => {
        if (active) setPlatformStatsError(error.message || 'Unable to load platform counts.');
      });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    let active = true;
    setIsLoading(true);
    setLoadError('');
    const request = (isDetail
      ? tournamentApi.get(routeId).then((item) => {
        if (active) setTournaments([adaptTournament(item)]);
      })
      : (async () => {
        const filters = {
          limit: status === 'All' ? TOURNAMENT_PAGE_SIZE : 100,
          q: query.trim(),
          sport: sport === 'All Sports' ? '' : sport,
          status: status === 'Registration Open' ? 'open' : '',
          ...getTournamentDateFilters(dateRange),
        };
        const firstPage = await tournamentApi.listPage({
          ...filters,
          page: status === 'All' ? listPage : 1,
        });
        const results = [firstPage];
        if (status !== 'All') {
          for (let page = 2; page <= (firstPage.pagination?.pages || 1); page += 1) {
            if (!active) return;
            results.push(await tournamentApi.listPage({ ...filters, page }));
          }
        }
        if (active) {
          setTournaments(results.flatMap((result) => result.tournaments || []).map(adaptTournament));
          setListPagination(firstPage.pagination || {
            page: listPage,
            pages: 1,
            total: firstPage.tournaments?.length || 0,
          });
        }
      })())
      .catch((error) => {
        if (active) setLoadError(error.message || 'Unable to load tournaments.');
      })
      .finally(() => {
        if (active) setIsLoading(false);
      });
    return () => { active = false; };
  }, [dateRange, isDetail, listPage, query, retryCount, routeId, sport, status]);

  const selectedTournament = tournaments.find((tournament) => tournament.id === (selectedId || routeId)) || null;

  useEffect(() => {
    const elements = document.querySelectorAll('[data-tournament-reveal]');
    const observer = new IntersectionObserver(
      (entries) => entries.forEach((entry) => {
        if (entry.isIntersecting) {
          entry.target.classList.add('is-visible');
          observer.unobserve(entry.target);
        }
      }),
      { threshold: 0.12, rootMargin: '0px 0px -30px 0px' }
    );
    elements.forEach((element) => observer.observe(element));
    return () => observer.disconnect();
  }, [isDetail, selectedId, tournaments]);

  const navigate = (href) => {
    window.location.href = route(href);
  };

  const filteredTournaments = useMemo(() => {
    const normalized = query.trim().toLowerCase();
    return tournaments.filter((tournament) => {
      if (!isUpcoming(tournament, currentTime)) return false;
      const matchesQuery = !normalized || [tournament.name, tournament.sport, tournament.venueName, tournament.area].some((value) => String(value || '').toLowerCase().includes(normalized));
      const matchesSport = sport === 'All Sports' || tournament.sport === sport;
      const matchesStatus = matchesTournamentStatusFilter(tournament, status, currentTime);
      const timeline = getTournamentTimeline(tournament, currentTime);
      const matchesDate = dateRange === 'Any Date'
        || (dateRange === 'This Week' && timeline.daysUntilStart >= 0 && timeline.daysUntilStart <= 7)
        || (dateRange === 'This Month' && timeline.daysUntilStart >= 0 && timeline.daysUntilStart <= 31);
      return matchesQuery && matchesSport && matchesStatus && matchesDate;
    }).sort((first, second) => getStartTime(first) - getStartTime(second));
  }, [currentTime, dateRange, query, sport, status, tournaments]);

  const pageTournaments = status === 'All'
    ? filteredTournaments
    : filteredTournaments.slice((listPage - 1) * TOURNAMENT_PAGE_SIZE, listPage * TOURNAMENT_PAGE_SIZE);
  const featuredTournament = pageTournaments.length > 1 ? pageTournaments[0] : null;
  const directoryTournaments = featuredTournament ? pageTournaments.slice(1) : pageTournaments;
  const visibleDirectoryTournaments = showAllTournaments
    ? directoryTournaments
    : directoryTournaments.slice(0, 3);
  const featuredFee = featuredTournament ? getRegistrationFeeSummary(featuredTournament) : null;
  const visiblePagination = status === 'All'
    ? listPagination
    : {
      page: listPage,
      pages: Math.ceil(filteredTournaments.length / TOURNAMENT_PAGE_SIZE),
      total: filteredTournaments.length,
    };
  const resultCount = status === 'All' ? listPagination.total : filteredTournaments.length;

  const clearFilters = () => {
    setQuery('');
    setSport('All Sports');
    setStatus('All');
    setDateRange('Any Date');
    setShowAllTournaments(false);
    setListPage(1);
  };

  const resetTournamentDirectory = () => {
    setShowAllTournaments(false);
    setListPage(1);
  };

  const openTournament = (tournament) => {
    setSelectedId(tournament.id);
  };

  const [interestToast, setInterestToast] = useState(null);

  useEffect(() => {
    let active = true;
    authApi.me()
      .then(async ({ user }) => {
        if (!active) return;
        setCurrentUser(user || null);
        if (!user || !INTEREST_ROLES.has(user.role)) {
          setInterestResponses({});
          return;
        }
        const result = await tournamentApi.myInterests();
        if (active) {
          setInterestResponses(Object.fromEntries(
            (result.responses || []).map(({ tournamentId, response }) => [String(tournamentId), response])
          ));
        }
      })
      .catch((error) => {
        if (active && error.status === 401) {
          setCurrentUser(null);
          setInterestResponses({});
        } else if (active) {
          setInterestToast({ tone: 'danger', title: 'Could not load saved tournaments', text: error.message || 'Please try again.' });
        }
      });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    const pending = getPendingInterest();
    if (!currentUser || !pending || isLoading || !INTEREST_ROLES.has(currentUser.role)) return;

    const currentPath = `${window.location.pathname}${window.location.search || ''}`;
    if (pending.returnPath !== currentPath) return;

    const tournament = tournaments.find((item) => String(item.id) === String(pending.tournamentId));
    if (!tournament) {
      clearPendingInterest();
      setInterestToast({ tone: 'danger', title: 'Tournament unavailable', text: 'This tournament could not be found.' });
      return;
    }

    clearPendingInterest();
    setSelectedId(tournament.id);
    tournamentApi.respondInterest(tournament.id, pending.response || 'interested')
      .then(({ responses }) => {
        setInterestResponses(Object.fromEntries(
          (responses || []).map(({ tournamentId, response }) => [String(tournamentId), response])
        ));
        setInterestToast({
          tone: 'success',
          title: 'Response saved',
          text: 'Your tournament response has been saved.',
          duration: 5500,
        });
      })
      .catch((error) => setInterestToast({ tone: 'danger', title: 'Could not save tournament', text: error.message || 'Please try again.' }));
  }, [currentUser, tournaments, isLoading]);

  const handleTournamentResponse = async (tournament, response) => {
    if (!['interested', 'not_interested'].includes(response)) {
      setInterestToast({ tone: 'danger', title: 'Invalid response', text: 'Choose interested or not interested.' });
      return;
    }
    if (!currentUser) {
      if (!setPendingInterest(tournament.id, response)) {
        setInterestToast({ tone: 'danger', title: 'Could not save your selection', text: 'Please enable session storage and try again.' });
        return;
      }
      window.dispatchEvent(new Event('clift:open-login-modal'));
      return;
    }
    if (!INTEREST_ROLES.has(currentUser.role)) {
      setInterestToast({ tone: 'warn', title: 'Response unavailable', text: 'Sign in with a player, turf owner, coach, or scorer account to respond.' });
      return;
    }

    try {
      const { responses } = await tournamentApi.respondInterest(tournament.id, response);
      setInterestResponses(Object.fromEntries(
        (responses || []).map(({ tournamentId, response: savedResponse }) => [String(tournamentId), savedResponse])
      ));
      setInterestToast({
        tone: response === 'interested' ? 'success' : 'warn',
        title: 'Response saved',
        text: response === 'interested' ? 'You marked yourself as interested.' : 'You marked yourself as not interested.',
        duration: 5500,
      });
    } catch (error) {
      setInterestToast({ tone: 'danger', title: 'Could not update tournament', text: error.message || 'Unable to update your interest right now.' });
    }
  };

  if (isDetail && isLoading) {
    return <div className="page-shell tournament-page"><GlobalHeader /><main className="container section-spacing"><p role="status">Loading tournament…</p></main><Footer /></div>;
  }

  if (isDetail && !selectedTournament) {
    return <div className="page-shell tournament-page"><GlobalHeader /><main className="container section-spacing"><p role="alert">{loadError || 'This tournament could not be found.'}</p>{loadError && <button type="button" className="btn btn-secondary" onClick={() => setRetryCount((count) => count + 1)}>Retry</button>}<button type="button" className="btn btn-secondary" onClick={() => navigate('/tournaments')}>Back to tournaments</button></main><Footer /></div>;
  }

  if (isDetail && selectedTournament) {
    return <TournamentDetail
      tournament={selectedTournament}
      now={currentTime}
      navigate={navigate}
      currentUser={currentUser}
      interestResponse={interestResponses[String(selectedTournament.id)] || ''}
      onResponse={(response) => handleTournamentResponse(selectedTournament, response)}
      canRespondInterest={!currentUser || INTEREST_ROLES.has(currentUser.role)}
      interestToast={interestToast}
      onDismissInterestToast={() => setInterestToast(null)}
    />;
  }

  return (
    <div className="page-shell tournament-page">
      <GlobalHeader />
      <main>
        <section className="tournament-hero">
          <div className="tournament-hero-backdrop" />
          <div className="container tournament-hero-content tournament-reveal" data-tournament-reveal>
            <span className="eyebrow">UPCOMING TOURNAMENTS</span>
            <h1>UPCOMING<br /><em>TOURNAMENTS.</em></h1>
            <p>Discover upcoming tournaments across Vadodara and find your next opportunity to compete.</p>
            <div className="hero-actions"><button type="button" className="btn btn-primary" onClick={() => document.querySelector('#upcoming')?.scrollIntoView({ behavior: 'smooth' })}>Explore Tournaments</button><button type="button" className="btn btn-secondary" onClick={() => navigate('/signup')}>Join the Platform</button></div>
          </div>
        </section>

        <section className="tournament-discovery container section-spacing" id="upcoming">
          <div className="tournament-filter-bar tournament-reveal" data-tournament-reveal>
            <label className="tournament-search"><SearchIcon /><input value={query} onChange={(event) => { setQuery(event.target.value); resetTournamentDirectory(); }} placeholder="Search tournaments, sports or venues..." aria-label="Search tournaments" /></label>
            <label><span>Sport</span><select value={sport} onChange={(event) => { setSport(event.target.value); resetTournamentDirectory(); }}>{filterOptions.sports.map((option) => <option key={option}>{option}</option>)}</select></label>
            <label><span>Date</span><select value={dateRange} onChange={(event) => { setDateRange(event.target.value); resetTournamentDirectory(); }}>{filterOptions.dates.map((option) => <option key={option}>{option}</option>)}</select></label>
            <label><span>Status</span><select value={status} onChange={(event) => { setStatus(event.target.value); resetTournamentDirectory(); }}>{filterOptions.statuses.map((option) => <option key={option}>{option}</option>)}</select></label>
            {(query || sport !== 'All Sports' || status !== 'All' || dateRange !== 'Any Date') && <button type="button" className="clear-filters filter-reset" onClick={clearFilters}>Clear All</button>}
          </div>

          {loadError && <div className="form-alert" role="alert">{loadError} <button type="button" className="inline-link" onClick={() => setRetryCount((count) => count + 1)}>Retry</button></div>}
          {isLoading && <p className="section-kicker" role="status">Loading tournaments…</p>}
          {featuredTournament && <section className="featured-tournament featured-tournament-compact tournament-reveal" data-tournament-reveal>
            <div className="featured-image"><img src={featuredTournament.image} alt={`${featuredTournament.sport} tournament action`} /></div>
            <div className="featured-content">
              <span className="section-kicker">FEATURED TOURNAMENT · {featuredTournament.sport}</span>
              <h2>{featuredTournament.name}</h2>
              <p className="featured-description">{featuredTournament.description}</p>
              <div className="featured-tournament-statuses" aria-label="Tournament and registration status">
                <span className={`status-badge status-${getTournamentEventStatus(featuredTournament, currentTime).toLowerCase().replaceAll(' ', '-')}`}>{getTournamentEventStatus(featuredTournament, currentTime)}</span>
                <span className={`status-badge status-${getTournamentRegistrationStatus(featuredTournament, currentTime).toLowerCase().replaceAll(' ', '-')}`}>{getTournamentRegistrationStatus(featuredTournament, currentTime)}</span>
              </div>
              <div className="featured-compact-facts">
                <span>{featuredTournament.venueName || featuredTournament.area}</span>
                <span>{featuredTournament.dateLabel}{featuredTournament.endDate ? ` – ${formatTournamentDate(featuredTournament.endDate)}` : ''}</span>
                <span>{getTournamentTimeline(featuredTournament, currentTime).eventLabel}</span>
                <span>{featuredFee.value}</span>
              </div>
            </div>
            <div className="featured-compact-actions">
              {(!currentUser || INTEREST_ROLES.has(currentUser.role)) && <TournamentResponseButtons response={interestResponses[String(featuredTournament.id)] || ''} onResponse={(response) => handleTournamentResponse(featuredTournament, response)} className="featured-interest-controls" compact />}
              <button type="button" className="btn btn-primary" onClick={() => openTournament(featuredTournament)}>{getTournamentTimeline(featuredTournament, currentTime).registrationOpen ? 'View & Register' : 'View Tournament'}</button>
            </div>
          </section>}

          <div className="section-heading tournament-list-heading tournament-reveal" data-tournament-reveal><div><span className="section-kicker">UPCOMING IN VADODARA</span><h2>FIND YOUR NEXT COMPETITION.</h2></div><span className="result-count">{resultCount} {resultCount === 1 ? 'TOURNAMENT' : 'TOURNAMENTS'}</span></div>
          {!isLoading && !loadError && (directoryTournaments.length ? <>
            <div className="tournament-discovery-grid tournament-directory-grid" id="tournament-directory-list">
              {visibleDirectoryTournaments.map((tournament, index) => <TournamentCard key={tournament.id} tournament={tournament} now={currentTime} index={index} onOpen={openTournament} interestResponse={interestResponses[String(tournament.id)] || ''} onResponse={(response) => handleTournamentResponse(tournament, response)} canRespondInterest={!currentUser || INTEREST_ROLES.has(currentUser.role)} />)}
            </div>
            {directoryTournaments.length > 3 && (
              <div className="view-more-wrap">
                <button
                  type="button"
                  className="view-more-btn"
                  aria-expanded={showAllTournaments}
                  aria-controls="tournament-directory-list"
                  onClick={() => setShowAllTournaments((expanded) => !expanded)}
                >
                  {showAllTournaments ? 'View Less' : 'View More'}
                </button>
              </div>
            )}
          </> : <div className="tournament-empty"><span className="section-kicker">NO UPCOMING TOURNAMENTS</span><p>Check back soon for the next tournament.</p><button type="button" className="btn btn-secondary" onClick={clearFilters}>Clear Filters</button></div>)}
          {!isLoading && !loadError && <PaginationControls page={visiblePagination.page} pageCount={visiblePagination.pages} total={visiblePagination.total} pageSize={TOURNAMENT_PAGE_SIZE} onPage={(page) => { setShowAllTournaments(false); setListPage(page); }} label="Tournament directory pages" />}
        </section>

        <section className="platform-stats-section container section-spacing" aria-label="CLIFT platform statistics">
          <div className="section-heading"><span className="section-kicker">CLIFT COMMUNITY · ALL TIME</span><h2>GROWING TOGETHER.</h2></div>
          {platformStatsError && <p className="form-alert" role="alert">{platformStatsError}</p>}
          <div className="platform-stats-grid">
            {[
              ['Turfs registered', platformStats?.turfs],
              ['Tournaments created', platformStats?.tournaments],
              ['Individual tournament entries', platformStats?.individualRegistrations],
              ['Team tournament entries', platformStats?.teamRegistrations],
              ['Teams created', platformStats?.teams],
              ['Players', platformStats?.players],
              ['Coaches', platformStats?.coaches],
              ['Scorers', platformStats?.scorers],
            ].map(([label, value]) => <div className="platform-stat-card" key={label}><strong>{value ?? '—'}</strong><span>{label}</span></div>)}
          </div>
        </section>

        <section className="tournament-page-cta section-spacing tournament-reveal" data-tournament-reveal><div className="container tournament-page-cta-inner"><span className="section-kicker">VADODARA SPORTS PLATFORM</span><h2>YOUR NEXT GAME<br /><em>STARTS HERE.</em></h2><p>Find your sport, discover your venue and join the competition.</p><button type="button" className="btn btn-primary" onClick={() => navigate('/signup')}>Join the Platform</button></div></section>
      </main>
      <Footer />
      <Toast toast={interestToast} onDismiss={() => setInterestToast(null)} />
      {selectedId && selectedTournament && <TournamentDetail
        key={selectedTournament.id}
        tournament={selectedTournament}
        now={currentTime}
        navigate={navigate}
        currentUser={currentUser}
        isModal
        onClose={() => setSelectedId(null)}
        interestResponse={interestResponses[String(selectedTournament.id)] || ''}
        onResponse={(response) => handleTournamentResponse(selectedTournament, response)}
        canRespondInterest={!currentUser || INTEREST_ROLES.has(currentUser.role)}
        interestToast={interestToast}
        onDismissInterestToast={() => setInterestToast(null)}
      />}
    </div>
  );
}

function TournamentDetail({ tournament: sourceTournament, now = new Date(), navigate, currentUser, isModal = false, onClose, interestResponse, onResponse, canRespondInterest, interestToast, onDismissInterestToast }) {
  const displayStatus = getTournamentDisplayStatus(sourceTournament, now);
  const tournament = { ...sourceTournament, status: displayStatus };
  const venue = getVenue(tournament);
  const player = currentUser?.role === 'player'
    ? { ...currentUser.profile, firstName: currentUser.profile?.firstName || currentUser.fullName?.split(' ')[0] || '', surname: currentUser.profile?.surname || currentUser.fullName?.split(' ').slice(1).join(' ') || '' }
    : null;
  const [selectedEventKey, setSelectedEventKey] = useState(() => (
    new URLSearchParams(window.location.search).get('eventKey') || tournament.events?.[0]?.key || ''
  ));
  const selectedEvent = tournament.events?.find(({ key }) => key === selectedEventKey) || null;
  const registrationType = selectedEvent?.registrationType || getTournamentRegistrationType(tournament);
  const isPlayerRegistration = registrationType === 'Individual';
  const eventFormat = selectedEvent?.configurationSnapshot?.format || {};
  const eventEntryFee = selectedEvent?.entryFee ?? tournament.entryFee;
  const [matchData, setMatchData] = useState([]);
  const [matchLoadError, setMatchLoadError] = useState('');
  const [playerTeams, setPlayerTeams] = useState([]);
  const [teamLoadError, setTeamLoadError] = useState('');
  const [teamLoading, setTeamLoading] = useState(false);
  const [teamReloadKey, setTeamReloadKey] = useState(0);
  const [joinOpen, setJoinOpen] = useState(false);
  const [form, setForm] = useState({
    teamName: '', participantCount: 1, specialization: '',
    weaponCategory: '', disciplineKey: '',
  });
  const [selectedTeamId, setSelectedTeamId] = useState('');
  const [teamLineup, setTeamLineup] = useState({ formation: '', participants: [] });
  const [joinStep, setJoinStep] = useState('slots');
  const [slotAvailability, setSlotAvailability] = useState({ slots: [], availableCount: 0 });
  const [selectedSlotNumber, setSelectedSlotNumber] = useState(null);
  const [joinStatus, setJoinStatus] = useState('');
  const [registrations, setRegistrations] = useState([]);
  const [registrationLoading, setRegistrationLoading] = useState(false);
  const [registrationLoadError, setRegistrationLoadError] = useState('');
  const [registrationReloadKey, setRegistrationReloadKey] = useState(0);
  const [isSubmittingRegistration, setIsSubmittingRegistration] = useState(false);
  const submissionLock = useRef(false);

  useEffect(() => {
    if (!isModal) return undefined;
    const previousOverflow = document.body.style.overflow;
    const closeOnEscape = (event) => {
      if (event.key === 'Escape' && !joinOpen) onClose?.();
    };
    document.body.style.overflow = 'hidden';
    window.addEventListener('keydown', closeOnEscape);
    return () => {
      document.body.style.overflow = previousOverflow;
      window.removeEventListener('keydown', closeOnEscape);
    };
  }, [isModal, joinOpen, onClose]);

  useEffect(() => {
    let active = true;
    setMatchLoadError('');
    matchApi.list({ tournamentId: tournament.id })
      .then((items) => { if (active) setMatchData(items.map(adaptMatch)); })
      .catch((error) => { if (active) setMatchLoadError(error.message || 'Unable to load tournament matches.'); });
    return () => { active = false; };
  }, [tournament.id]);

  useEffect(() => {
    if (!player) {
      setPlayerTeams([]);
      setTeamLoading(false);
      return undefined;
    }
    let active = true;
    setPlayerTeams([]);
    setTeamLoading(true);
    setTeamLoadError('');
    teamApi.list()
      .then((items) => { if (active) setPlayerTeams(items); })
      .catch((error) => { if (active) setTeamLoadError(error.message || 'Unable to load your database teams.'); })
      .finally(() => { if (active) setTeamLoading(false); });
    return () => { active = false; };
  }, [currentUser?._id, currentUser?.id, currentUser?.role, teamReloadKey]);

  const bracketRounds = ['League', 'Quarter Final', 'Semi Final', 'Final']
    .map((name) => ({
      name,
      games: matchData.filter((match) => match.round === name).map((match) => ({
        ...match,
        teams: match.teams,
        result: match.status === 'completed'
          ? { teamAScore: match.scoreA, teamBScore: match.scoreB }
          : null,
      })),
    }))
    .filter((round) => round.games.length);
  const finalMatch = matchData.find((match) => match.round === 'Final' && match.status === 'completed');
  const tournamentResult = finalMatch
    ? { winner: finalMatch.winnerId === finalMatch.teamAId ? finalMatch.teams[0] : finalMatch.teams[1] }
    : null;

  useEffect(() => {
    if (!player) {
      setRegistrations([]);
      setRegistrationLoading(false);
      setRegistrationLoadError('');
      return undefined;
    }
    let active = true;
    setRegistrations([]);
    setRegistrationLoading(true);
    setRegistrationLoadError('');
    registrationApi.list()
      .then((items) => { if (active) setRegistrations(items); })
      .catch((error) => {
        if (!active) return;
        const message = error.message || 'Unable to load your registrations.';
        setRegistrationLoadError(message);
        setJoinStatus(message);
      })
      .finally(() => { if (active) setRegistrationLoading(false); });
    return () => { active = false; };
  }, [currentUser?._id, currentUser?.id, currentUser?.role, registrationReloadKey]);

  useEffect(() => {
    if (!joinOpen) return undefined;
    const previousOverflow = document.body.style.overflow;
    const previousPaddingRight = document.body.style.paddingRight;
    const scrollbarWidth = window.innerWidth - document.documentElement.clientWidth;
    document.body.style.overflow = 'hidden';
    if (scrollbarWidth > 0) document.body.style.paddingRight = `${scrollbarWidth}px`;
    return () => {
      document.body.style.overflow = previousOverflow;
      document.body.style.paddingRight = previousPaddingRight;
    };
  }, [joinOpen]);

  const existingRegistration = useMemo(() => {
    if (!player || !isPlayerRegistration) return null;
    return findActiveIndividualRegistration(registrations, tournament.id, selectedEventKey);
  }, [currentUser?._id, currentUser?.id, isPlayerRegistration, player?.id, registrations, selectedEventKey, tournament.id]);
  const invitedRegistration = useMemo(() => {
    const userId = String(currentUser?._id || currentUser?.id || '');
    if (!userId || !selectedEventKey) return null;
    return registrations.find((registration) => (
      String(registration.tournament?._id || registration.tournament) === String(tournament.id)
      && registration.eventKey === selectedEventKey
      && registration.status === 'pending'
      && registration.partnerConfirmations?.some((partner) => (
        String(partner.user?._id || partner.user) === userId && partner.status === 'pending'
      ))
    )) || null;
  }, [currentUser?._id, currentUser?.id, registrations, selectedEventKey, tournament.id]);
  const registrationFee = getRegistrationFeeSummary({
    ...tournament,
    registrationType,
    entryFee: eventEntryFee,
  });

  const tournamentTimeline = getTournamentTimeline(sourceTournament, now);
  const registrationOpen = tournamentTimeline.registrationOpen;
  const feeAmount = getConfiguredTournamentFeeAmount(eventEntryFee);
  const feeLabel = isPlayerRegistration ? 'Player Registration Fee' : 'Team Registration Fee';
  const formattedFee = feeAmount === null ? 'Free' : `₹${formatTournamentFeeAmount(feeAmount)}`;
  const eligibleTeams = playerTeams.filter((team) => (
    team.status === 'active'
    && String(team.sport || '').trim().toLowerCase() === String(tournament.sport || '').trim().toLowerCase()
  ));
  const selectedTeam = eligibleTeams.find((team) => team.id === selectedTeamId) || null;
  const selectedTeamAlreadyRegistered = Boolean(selectedTeam && findActiveTeamRegistration(
    registrations,
    tournament.id,
    selectedEventKey,
    selectedTeam.id,
  ));
  const expectedStarters = Number(
    eventFormat.startingPlayers
    || (registrationType === 'Team' || selectedEvent?.eventType === 'relay' ? eventFormat.minimumPlayers : 0)
  );
  const weaponSelectionFields = eventFormat.weaponCategories?.length > 0 && (
    <div className="registration-weapon-selection">
      <label className="form-field"><span>Weapon category</span><select value={form.weaponCategory} onChange={(event) => setForm((current) => ({ ...current, weaponCategory: event.target.value, disciplineKey: '' }))}><option value="">Select category</option>{eventFormat.weaponCategories.map((category) => <option key={category} value={category}>{category}</option>)}</select></label>
      <label className="form-field"><span>Shooting discipline</span><select value={form.disciplineKey} onChange={(event) => setForm((current) => ({ ...current, disciplineKey: event.target.value }))} disabled={!form.weaponCategory}><option value="">Select discipline</option>{(eventFormat.disciplines || []).filter(({ weaponCategory }) => weaponCategory === form.weaponCategory).map(({ key, name }) => <option key={key} value={key}>{name}</option>)}</select></label>
    </div>
  );

  useEffect(() => {
    if (!selectedTeam) {
      setTeamLineup({ formation: '', participants: [] });
      return;
    }
    const members = selectedTeam.members || [];
    setTeamLineup({
      formation: selectedTeam.teamFormation || eventFormat.formations?.[0]?.name || '',
      participants: members.map((member, index) => ({
        id: member.id,
        status: member.lineupStatus
          ? member.lineupStatus === 'starter' ? 'starter' : 'reserve'
          : index < expectedStarters ? 'starter' : 'reserve',
        role: member.playerRole || '',
        position: member.position || '',
        specialization: member.specialization || '',
        ...(selectedEvent?.eventType === 'relay' && index < expectedStarters ? { relayOrder: index + 1 } : {}),
      })),
    });
  }, [selectedEventKey, selectedTeamId, playerTeams]);

  const openJoinFlow = async () => {
    const snapshotError = getTournamentEventSnapshotError(selectedEvent);
    if (snapshotError) {
      setJoinStatus(snapshotError);
      return;
    }
    if (existingRegistration) {
      setJoinStatus('You are already registered for this event.');
      return;
    }
    if (player && registrationLoading) {
      setJoinStatus('Checking your existing registrations. Please try again in a moment.');
      return;
    }
    if (player && registrationLoadError) {
      setJoinStatus(`Unable to verify your existing registrations. Reload them before registering: ${registrationLoadError}`);
      return;
    }
    if (!selectedEvent && tournament.events?.length) {
      setJoinStatus('Select a tournament event before registering.');
      return;
    }
    if (registrationType === 'Team' && getConfiguredTournamentFeeAmount(eventEntryFee) === null) {
      setJoinStatus('This team tournament does not have a valid registration fee configured yet.');
      return;
    }
    if (!player) {
      if (getAuthToken()) {
        setJoinStatus('Tournament registration is available for player accounts. Sign in with a player account to register.');
        return;
      }
      if (!savePendingTeamRegistration(tournament, selectedEventKey)) {
        setJoinStatus('Could not preserve this tournament. Please enable session storage and try again.');
        return;
      }
      window.dispatchEvent(new Event('clift:open-login-modal'));
      return;
    }
    if (!isTournamentRegistrationOpen(tournament)) {
      setJoinStatus('Registration is closed.');
      return;
    }
    let availability;
    try {
      availability = await registrationApi.availability(tournament.id, selectedEventKey);
    } catch (error) {
      setJoinStatus(error.message || 'Unable to check tournament availability.');
      return;
    }
    if (!availability.registrationOpen || availability.availableCount === 0) {
      setJoinStatus(availability.availableCount === 0 ? 'No slots available.' : 'Registration is closed.');
      return;
    }
    setSlotAvailability(availability);
    const isTeamEvent = registrationType === 'Team';
    setSelectedSlotNumber(isTeamEvent ? availability.slots.find((slot) => slot.available)?.slotNumber || null : null);
    setSelectedTeamId('');
    setJoinStep(isTeamEvent ? 'team' : 'slots');
    setJoinOpen(true);
    setJoinStatus('');
    setForm({
      teamName: `${player.firstName} ${player.surname}`,
      participantCount: 1,
      partnerEmails: '',
      specialization: '',
      weaponCategory: '',
      disciplineKey: '',
    });
  };

  const confirmPartnerInvitation = async () => {
    if (!invitedRegistration) return;
    try {
      await registrationApi.respondPartner(invitedRegistration._id || invitedRegistration.id, 'confirm');
      setRegistrations(await registrationApi.list());
      setRegistrationLoadError('');
      setJoinStatus('Your event participation is confirmed.');
    } catch (error) {
      setJoinStatus(error.message || 'Unable to confirm this partner invitation.');
    }
  };
  const rejectPartnerInvitation = async () => {
    if (!invitedRegistration) return;
    try {
      await registrationApi.respondPartner(invitedRegistration._id || invitedRegistration.id, 'reject');
      setRegistrations(await registrationApi.list());
      setRegistrationLoadError('');
      setJoinStatus('Invitation declined. The team captain can now invite a replacement.');
    } catch (error) {
      setJoinStatus(error.message || 'Unable to reject this partner invitation.');
    }
  };

  useEffect(() => {
    const pending = getPendingTeamRegistration();
    const shouldResumeFromUrl = new URLSearchParams(window.location.search).get('registerTeam') === '1';
    if (!player || (!shouldResumeFromUrl && pending?.tournamentId !== tournament.id)) return;
    if (pending?.tournamentId === tournament.id) {
      try {
        sessionStorage.removeItem('cliftPendingTournamentRegistration');
      } catch {
        setJoinStatus('Tournament selected. Continue registration to resume.');
      }
    }
    openJoinFlow();
  }, [Boolean(player), tournament.id]);

  const refreshSelectedSlot = async () => {
    if (!isTournamentRegistrationOpen(tournament)) {
      setJoinStatus('Registration is closed.');
      return false;
    }
    let latestAvailability;
    try {
      latestAvailability = await registrationApi.availability(tournament.id, selectedEventKey);
    } catch (error) {
      setJoinStatus(error.message || 'Unable to check tournament availability.');
      return false;
    }
    setSlotAvailability(latestAvailability);
    if (!latestAvailability.slots.some((slot) => slot.slotNumber === selectedSlotNumber && slot.available)) {
      setSelectedSlotNumber(null);
      setJoinStep(registrationType === 'Team' ? 'team' : 'slots');
      setJoinStatus(latestAvailability.availableCount === 0
        ? 'No slots available.'
        : 'That slot is no longer available. Please select another slot.');
      return false;
    }
    return true;
  };

  const continueToDetails = async () => {
    if (!await refreshSelectedSlot()) return;
    setJoinStatus('');
    setJoinStep('details');
  };

  const continueToPayment = async () => {
    if (eventFormat.weaponCategories?.length
      && (!form.weaponCategory || !form.disciplineKey
        || !eventFormat.disciplines?.some(({ key, weaponCategory }) => (
          key === form.disciplineKey && weaponCategory === form.weaponCategory
        )))) {
      setJoinStatus('Select a supported weapon category and discipline for this event.');
      return;
    }
    if (registrationType === 'Team') {
      if (!selectedTeam || !playerTeams.some((team) => team.id === selectedTeam.id)) {
        setJoinStatus('Select a team belonging to your player account.');
        return;
      }
      if (String(selectedTeam.sport || '').trim().toLowerCase() !== String(tournament.sport || '').trim().toLowerCase()) {
        setJoinStatus('The team game must match the tournament game.');
        return;
      }
      if (selectedTeamAlreadyRegistered) {
        setJoinStatus('This team is already registered for this tournament.');
        return;
      }
      if (!isTournamentRegistrationOpen(tournament)) {
        setJoinStatus('Registration is closed.');
        return;
      }
      if (!await refreshSelectedSlot()) return;
      setJoinStatus('');
      setJoinStep('payment');
      return;
    }
    if (!form.teamName.trim()) {
      setJoinStatus(isPlayerRegistration ? 'Enter the player name to continue.' : 'Enter a team name to continue.');
      return;
    }
    if (!isPlayerRegistration && (!Number.isInteger(Number(form.participantCount)) || Number(form.participantCount) < 1)) {
      setJoinStatus('Enter a valid number of players for this team.');
      return;
    }
    if (isPlayerRegistration && eventFormat.minimumPlayers > 1) {
      const partnerCount = form.partnerEmails.split(',').map((email) => email.trim()).filter(Boolean).length;
      if (partnerCount !== eventFormat.minimumPlayers - 1) {
        setJoinStatus(`Enter ${eventFormat.minimumPlayers - 1} partner email address(es) to continue.`);
        return;
      }
    }
    if (isPlayerRegistration && eventFormat.specializationRequired && !form.specialization) {
      setJoinStatus('Select a specialization for this event to continue.');
      return;
    }
    if (!await refreshSelectedSlot()) return;
    setJoinStatus('');
    setJoinStep('payment');
  };

  const submitRegistration = async () => {
    if (!player) {
      if (!savePendingTeamRegistration(tournament)) {
        setJoinStatus('Could not preserve this tournament. Please enable session storage and try again.');
        return;
      }
      window.dispatchEvent(new Event('clift:open-login-modal'));
      return;
    }

    if (!isTournamentRegistrationOpen(tournament)) {
      setJoinStatus('Registration is closed.');
      setJoinStep(registrationType === 'Team' ? 'team' : 'slots');
      return;
    }
    if (submissionLock.current) return;
    submissionLock.current = true;
    setIsSubmittingRegistration(true);
    try {
      if (registrationType === 'Team') {
        const configurationError = getTournamentTeamLineupConfigurationError(eventFormat, selectedEvent?.eventType);
        if (configurationError) {
          setJoinStatus(configurationError);
          setJoinStep('team');
          return;
        }
      }
      if (!await refreshSelectedSlot()) return;
      if (registrationType === 'Team' && (!selectedTeam || selectedTeamAlreadyRegistered)) {
        setJoinStatus(selectedTeamAlreadyRegistered
          ? 'This team is already registered for this tournament.'
          : 'Select an eligible team before continuing.');
        setJoinStep('team');
        return;
      }
      if (registrationType === 'Team') {
        const lineupError = validateTournamentTeamLineup({
          team: selectedTeam,
          format: eventFormat,
          eventType: selectedEvent?.eventType,
          lineup: teamLineup,
        });
        if (lineupError) {
          setJoinStatus(lineupError);
          setJoinStep('team');
          return;
        }
      }

      const registration = await registrationApi.create({
        tournament: tournament.id,
        ...(selectedEvent ? { eventKey: selectedEvent.key } : {}),
        teamName: isPlayerRegistration ? form.teamName.trim() : selectedTeam?.name || '',
        teamId: selectedTeam?.id,
        ...(selectedTeam ? {
          teamLineup: {
            ...(teamLineup.formation ? { formation: teamLineup.formation } : {}),
            participants: teamLineup.participants.map(({ id, ...participant }) => ({
              id,
              ...participant,
              ...(participant.relayOrder === '' || participant.relayOrder === undefined
                ? { relayOrder: undefined }
                : { relayOrder: Number(participant.relayOrder) }),
            })),
          },
        } : {}),
        partnerEmails: isPlayerRegistration ? form.partnerEmails.split(',').map((email) => email.trim()).filter(Boolean) : [],
        ...(isPlayerRegistration && form.specialization ? { specialization: form.specialization } : {}),
        ...(form.weaponCategory ? { weaponCategory: form.weaponCategory } : {}),
        ...(form.disciplineKey ? { disciplineKey: form.disciplineKey } : {}),
        participantCount: isPlayerRegistration ? 1 + (form.partnerEmails ? form.partnerEmails.split(',').filter((email) => email.trim()).length : 0) : Math.max(Number(form.participantCount) || 1, 1),
        slotNumber: selectedSlotNumber,
        registrationType,
      });

      const registrationId = String(registration?._id || registration?.id || '');
      const requiresPayment = registrationRequiresTournamentPayment(registration);
      const hasPendingPartners = registration?.partnerConfirmations?.some(
        ({ status }) => status !== 'confirmed',
      );
      if (requiresPayment && !hasPendingPartners) {
        if (!registrationId) throw new Error('The saved registration is missing its payment reference.');
        try {
          const returnUrl = buildPaymentReturnUrl(
            registrationId,
            window.location.origin,
            route('/player/dashboard'),
          );
          await startTournamentCheckout({
            registrationId,
            returnUrl,
            initiatePayment: (id, url) => paymentApi.initiate({ registrationId: id, returnUrl: url }),
          });
          return;
        } catch (checkoutError) {
          setJoinOpen(false);
          setJoinStatus(`Registration saved, but payment checkout could not start: ${checkoutError.message}`);
        }
      } else {
        setJoinOpen(false);
        setJoinStatus(hasPendingPartners
          ? 'Partner invitations sent. Registration will proceed after all partners confirm.'
          : (!requiresPayment
            ? 'Registration confirmed.'
            : 'Registration saved. Pay after all invited partners confirm.'));
      }

      registrationApi.list()
        .then((items) => {
          setRegistrations(items);
          setRegistrationLoadError('');
        })
        .catch((error) => {
          setJoinStatus((current) => `${current || 'Registration was saved.'} Latest status could not be loaded: ${error.message}`);
          setRegistrationLoadError(error.message || 'Unable to refresh your registrations.');
        });
    } catch (error) {
      setJoinStatus(error?.message || 'Registration could not be completed. Please try again.');
    } finally {
      submissionLock.current = false;
      setIsSubmittingRegistration(false);
    }
  };

  return (
    <div
      className={`page-shell tournament-page tournament-detail-page ${isModal ? 'tournament-detail-overlay' : ''}`}
      role={isModal ? 'dialog' : undefined}
      aria-modal={isModal || undefined}
      aria-labelledby={isModal ? 'tournament-detail-title' : undefined}
      onMouseDown={isModal ? (event) => { if (event.target === event.currentTarget && !joinOpen) onClose?.(); } : undefined}
    >
      {!isModal && <GlobalHeader />}
      <main className={isModal ? 'tournament-detail-modal-content' : ''}>
        {isModal && <button type="button" className="popup-close-button tournament-detail-close" onClick={onClose} aria-label="Close" title="Close">×</button>}
        <section className="detail-hero">
          <div className="detail-hero-backdrop" style={{ backgroundImage: `linear-gradient(90deg, rgba(4, 9, 8, 0.96), rgba(4, 9, 8, 0.72) 58%, rgba(4, 9, 8, 0.52)), url('${tournament.image}')` }} />
          <div className="container detail-hero-content tournament-reveal" data-tournament-reveal>
            {!isModal && <button type="button" className="back-link" onClick={() => navigate('/tournaments')}>← Back to Tournaments</button>}
            <span className="eyebrow">{tournament.sport} TOURNAMENT</span>
            <h1 id={isModal ? 'tournament-detail-title' : undefined}>{tournament.name}</h1>
            <p className="detail-hero-date">
              {formatTournamentDate(tournament.startDate || tournament.date)}
              {tournament.endDate && tournament.endDate !== tournament.startDate ? ` – ${formatTournamentDate(tournament.endDate)}` : ''}
              <span aria-hidden="true">/</span>
              {venue?.name || tournament.venueName}
            </p>
            <StatusBadge status={tournament.status} />
            {tournamentTimeline.startsToday && <span className="tournament-start-highlight" role="status">TOURNAMENT STARTS TODAY</span>}
            <div className="detail-hero-highlights" aria-label="Tournament highlights">
              <div><span>VENUE</span><strong>{venue?.name || tournament.venueName}</strong></div>
              <div><span>ENTRY FEE</span><strong>{registrationFee.value}</strong></div>
              <div><span>{tournament.registrationType === 'Individual' ? 'PLAYERS' : 'TEAM CAPACITY'}</span><strong>{tournament.teamCapacity} {tournament.registrationType === 'Individual' ? 'Players' : 'Teams'}</strong></div>
              <div><span>PRIZE</span><strong>{tournament.prizePool || '—'}</strong></div>
            </div>
          </div>
        </section>
        <section className="detail-info-strip"><div className="container detail-info-grid"><Meta icon="◷" label="EVENT START" value={formatTournamentDate(tournament.startDate || tournament.date)} /><Meta icon="◷" label="EVENT END" value={formatTournamentDate(tournament.endDate)} /><Meta icon="⌛" label="REGISTRATION OPENS" value={formatTournamentDate(tournament.registrationStart)} /><Meta icon="⌛" label="REGISTRATION CLOSES" value={formatTournamentDate(tournament.registrationDeadline || tournament.registrationEnd)} /><Meta icon="⌖" label="VENUE" value={venue?.name || tournament.venueName} /><Meta icon="✦" label="SPORT" value={tournament.sport} /><Meta icon="◇" label="FORMAT" value={tournament.format} /><Meta icon="♙" label={registrationType === 'Individual' ? 'PLAYERS' : 'TEAMS'} value={`${selectedEvent?.capacity ?? tournament.teamCapacity} ${registrationType === 'Individual' ? 'Players' : 'Teams'}`} /><Meta icon="₹" label={registrationFee.label} value={registrationFee.value} /><Meta icon="◆" label="PRIZE" value={tournament.prizePool || '—'} /></div></section>
        {tournament.events?.length > 0 && <section className="container section-spacing tournament-event-config">
          <div className="section-heading"><span className="section-kicker">REGISTER BY EVENT</span><h2>CHOOSE YOUR EVENT.</h2><p>Each event has its own entry fee, capacity and saved competition rules.</p></div>
          <div className="tournament-event-grid">
            {tournament.events.map((event) => {
              const format = event.configurationSnapshot?.format || {};
              return <button type="button" className={`tournament-event-card ${selectedEventKey === event.key ? 'is-selected' : ''}`} key={event.key} aria-pressed={selectedEventKey === event.key} onClick={() => { setSelectedEventKey(event.key); setJoinStatus(''); }}>
                <strong>{event.name}</strong>
                <span>{event.eventType} · {event.registrationType}</span>
                <span>{event.capacity} registration slots · {event.entryFee > 0 ? `₹${formatTournamentFeeAmount(event.entryFee)}` : 'Free'}</span>
                {format.minimumPlayers && <span>{format.minimumPlayers}{(format.maximumPlayers || format.squadSize) ? `–${format.maximumPlayers || format.squadSize}` : '+'} participants</span>}
                {format.genderEligibility && format.genderEligibility !== 'open' && <span>{format.genderEligibility} eligibility</span>}
                {format.specializations?.length > 0 && <span>{format.specializations.join(' · ')}</span>}
              </button>;
            })}
          </div>
          {invitedRegistration && <div className="registration-flow-summary" role="status">
            <p>You were invited to join {selectedEvent?.name || 'this event'} as a partner.</p>
            <button type="button" className="btn btn-primary" onClick={confirmPartnerInvitation}>Confirm participation</button>
            <button type="button" className="btn btn-secondary" onClick={rejectPartnerInvitation}>Decline invitation</button>
          </div>}
        </section>}
        <section className="detail-content container section-spacing"><div className="detail-main-column"><section className="detail-block tournament-reveal" data-tournament-reveal><span className="section-kicker">TOURNAMENT OVERVIEW</span><h2>BUILT FOR THE NEXT<br />GREAT MATCH.</h2><p>{tournament.description || 'Tournament information will be updated by the organizer.'}</p><div className="overview-facts"><Meta icon="◇" label="TOURNAMENT FORMAT" value={tournament.format} /><Meta icon="♙" label={tournament.registrationType === 'Individual' ? 'PLAYER CAPACITY' : 'TEAM CAPACITY'} value={`${tournament.teamCapacity} ${tournament.registrationType === 'Individual' ? 'Players' : 'Teams'}`} /><Meta icon="⚑" label="MATCH TYPE" value={tournament.matchType || '—'} /><Meta icon="✓" label="REGISTRATION" value={registrationOpen ? 'Registration Open' : 'Registration Closed'} /><Meta icon="⌛" label="REGISTRATION OPENS" value={formatTournamentDate(tournament.registrationStart)} /><Meta icon="⌛" label="REGISTRATION CLOSES" value={formatTournamentDate(tournament.registrationDeadline || tournament.registrationEnd)} /><Meta icon="◷" label="EVENT ENDS" value={formatTournamentDate(tournament.endDate)} /></div></section><section className="detail-block tournament-reveal" data-tournament-reveal><span className="section-kicker">PARTICIPANTS</span><h2>{tournament.registrationType === 'Individual' ? 'PLAYERS IN THE TOURNAMENT.' : 'TEAMS IN THE TOURNAMENT.'}</h2><PaginatedList items={tournament.teams} pageSize={8} label="Tournament participant pages">{(pageTeams) => <div className="teams-grid">{pageTeams.map((team) => <article className="team-card" key={team.name}><span className="team-mark">{team.name.slice(0, 2).toUpperCase()}</span><div><h3>{team.name}</h3><p>Captain <strong>{team.captain}</strong></p><span className="team-status">{team.status}</span></div></article>)}</div>}</PaginatedList></section></div><aside className="detail-side-column"><div className="join-panel"><span className="section-kicker">READY TO COMPETE?</span><h3>Take your place in the next game.</h3><p>{registrationOpen ? 'Register to compete in this tournament.' : 'Registration is closed for this tournament.'}</p>{existingRegistration ? <button type="button" className="btn btn-secondary" disabled>{existingRegistration.status === 'approved' ? 'Registered' : 'Registration Pending'}</button> : <button type="button" className="btn btn-primary" onClick={openJoinFlow} disabled={!registrationOpen}>{registrationOpen ? 'Register for Tournament' : 'Registration Closed'}</button>}{canRespondInterest && <TournamentResponseButtons response={interestResponse} onResponse={onResponse} className="tournament-interest-inline" />}{joinStatus && <p className="admin-detail-note" role="status" style={{ marginTop: '12px' }}>{joinStatus}</p>}</div><div className="venue-panel"><span className="section-kicker">PLAYING AT</span><h3>{venue?.name || tournament.venueName}</h3><p>{venue?.area || tournament.area}, Vadodara</p><span>{venue?.openingHours || 'Tournament venue'}</span></div></aside></section>
        <section className="format-section section-spacing"><div className="container"><div className="section-heading centered-heading"><span className="section-kicker">TOURNAMENT FORMAT</span><h2>HOW THE TOURNAMENT WORKS.</h2><p>Fixture rounds and results are published here as they are scheduled.</p></div>{bracketRounds.length ? <div className="format-flow">{bracketRounds.map((round, index) => <div className="format-step" key={round.name}><span>{String(index + 1).padStart(2, '0')}</span><strong>{round.name}</strong>{index < bracketRounds.length - 1 && <i>↓</i>}</div>)}</div> : <p className="tournament-empty">{matchLoadError || 'Fixtures will appear here when they are scheduled.'}</p>}</div></section>
        <section className="bracket-section section-spacing container"><div className="section-heading"><span className="section-kicker">FIXTURES & RESULTS</span><h2>FOLLOW THE COMPETITION.</h2>{tournamentResult?.winner && <p>Champion: <strong>{tournamentResult.winner}</strong></p>}</div>{matchLoadError && <p className="form-alert" role="alert">{matchLoadError}</p>}{bracketRounds.length ? <div className="bracket-scroll"><div className="bracket-board">{bracketRounds.map((round) => <div className="bracket-round" key={round.name}><h3>{round.name}</h3>{round.games.map((game, index) => <div className="bracket-game" key={`${round.name}-${index}`}><span>{game.teams[0] || '—'}{game.result?.teamAScore !== null && game.result?.teamAScore !== undefined ? ` · ${game.result.teamAScore}` : ''}</span><span>{game.teams[1] || '—'}{game.result?.teamBScore !== null && game.result?.teamBScore !== undefined ? ` · ${game.result.teamBScore}` : ''}</span></div>)}</div>)}{tournamentResult?.winner && <div className="bracket-round champion-round"><h3>CHAMPION</h3><div className="bracket-game"><span>{tournamentResult.winner}</span></div></div>}</div></div> : !matchLoadError && <p className="tournament-empty">No fixtures have been scheduled for this tournament yet.</p>}</section>
        {!isModal && <section className="detail-bottom-cta section-spacing"><div className="container"><span className="section-kicker">MAKE YOUR MARK</span><h2>READY TO COMPETE?</h2><p>Join the platform and discover upcoming sporting opportunities in Vadodara.</p><div className="cta-actions"><button type="button" className="btn btn-primary" onClick={openJoinFlow} disabled={!existingRegistration && !registrationOpen}>{existingRegistration ? (existingRegistration.status === 'approved' ? 'Registered' : 'Registration Pending') : registrationOpen ? 'Register for Tournament' : 'Registration Closed'}</button><button type="button" className="btn btn-secondary" onClick={() => navigate('/tournaments')}>Explore More Tournaments</button></div></div></section>}
      </main>
      {joinOpen && (
        <div className="review-modal-backdrop">
          <section className="review-modal payment-modal tournament-registration-modal" role="dialog" aria-modal="true" aria-labelledby="tournament-registration-title">
            <button type="button" className="popup-close-button modal-close" onClick={() => setJoinOpen(false)} aria-label="Close" title="Close">×</button>
            <span className="section-kicker">{joinStep === 'team' ? 'STEP 1 OF 2 · CONFIRM TEAM' : joinStep === 'slots' ? 'STEP 1 OF 3 · SELECT A SLOT' : joinStep === 'details' ? 'STEP 2 OF 3 · REGISTRATION DETAILS' : `STEP ${isPlayerRegistration ? '3 OF 3' : '2 OF 2'} · PAYMENT`}</span>
            <h2 id="tournament-registration-title">{tournament.name}</h2>
            {joinStep === 'team' && (
              <div className="player-team-registration-step">
                <div className="registration-flow-summary">
                  <strong>Tournament:</strong> {tournament.name}<br />
                  <strong>Game:</strong> {tournament.sport}<br />
                  <strong>Registration fee:</strong> {formattedFee}<br />
                  <strong>Deadline:</strong> {tournament.registrationEnd || tournament.date || tournament.startDate || 'Not listed'}<br />
                  <strong>Available slots:</strong> {slotAvailability.availableCount} of {slotAvailability.capacity}
                </div>
                {teamLoadError ? (
                  <div className="registration-slot-empty">
                    <p role="alert">{teamLoadError}</p>
                    <button type="button" className="btn btn-secondary" onClick={() => setTeamReloadKey((value) => value + 1)}>Retry</button>
                  </div>
                ) : teamLoading ? (
                  <p role="status">Loading your teams…</p>
                ) : playerTeams.length === 0 ? (
                  <div className="registration-slot-empty">
                    <p>You need to create a team before registering for a tournament.</p>
                    <button type="button" className="btn btn-secondary" onClick={() => {
                      if (savePendingTeamRegistration(tournament)) navigate('/player/dashboard#player-teams');
                      else setJoinStatus('Could not preserve this tournament. Please enable session storage and try again.');
                    }}>Create Team</button>
                  </div>
                ) : eligibleTeams.length === 0 ? (
                  <div className="registration-slot-empty">
                    <p>No eligible team found for this tournament. Please create a team for {tournament.sport}.</p>
                    <button type="button" className="btn btn-secondary" onClick={() => {
                      if (savePendingTeamRegistration(tournament)) navigate('/player/dashboard#player-teams');
                      else setJoinStatus('Could not preserve this tournament. Please enable session storage and try again.');
                    }}>Create Team</button>
                  </div>
                ) : <>
                  <label className="form-field">
                    <span>Select eligible team</span>
                    <select value={selectedTeamId} onChange={(event) => { setSelectedTeamId(event.target.value); setJoinStatus(''); }}>
                      <option value="">Select your {tournament.sport} team</option>
                      {eligibleTeams.map((team) => {
                        const registered = Boolean(findActiveTeamRegistration(
                          registrations,
                          tournament.id,
                          selectedEventKey,
                          team.id,
                        ));
                        return <option key={team.id} value={team.id} disabled={registered}>{team.name}{registered ? ' (already registered)' : ''}</option>;
                      })}
                    </select>
                  </label>
                  {selectedTeam && <article className="player-team-registration-preview">
                    {selectedTeam.logo ? <img src={selectedTeam.logo} alt={`${selectedTeam.name} logo`} /> : <span className="owner-team-logo-placeholder">TEAM</span>}
                    <div><strong>{selectedTeam.name}</strong><span>{selectedTeam.sport} · {selectedTeam.members?.length || selectedTeam.memberIds?.length || 0} players</span><span>Captain: {selectedTeam.captainDetails?.name || selectedTeam.captain || 'Not assigned'}</span></div>
                  </article>}
                  {selectedTeam && <TeamLineupEditor
                    team={selectedTeam}
                    format={eventFormat}
                    eventType={selectedEvent?.eventType}
                    lineup={teamLineup}
                    onChange={setTeamLineup}
                  />}
                  {weaponSelectionFields}
                  <label className="form-field">
                    <span>Available slot</span>
                    <select value={selectedSlotNumber || ''} onChange={(event) => { setSelectedSlotNumber(Number(event.target.value) || null); setJoinStatus(''); }}>
                      <option value="">Select available slot</option>
                      {slotAvailability.slots.filter((slot) => slot.available).map((slot) => <option key={slot.slotNumber} value={slot.slotNumber}>{slot.label}</option>)}
                    </select>
                  </label>
                </>}
              </div>
            )}
            {joinStep === 'slots' && (
              <div className="registration-slot-step">
                <p className="registration-flow-summary"><strong>Tournament:</strong> {tournament.name}<br /><strong>Registration type:</strong> {isPlayerRegistration ? 'Individual player' : 'Team'}</p>
                <h3>Available slots</h3>
                {slotAvailability.availableCount > 0 ? (
                  <div className="registration-slot-grid">
                    {slotAvailability.slots.map((slot) => (
                      <button
                        key={slot.slotNumber}
                        type="button"
                        className={`registration-slot-option ${slot.available ? 'is-available' : 'is-occupied'} ${selectedSlotNumber === slot.slotNumber ? 'is-selected' : ''}`}
                        disabled={!slot.available}
                        aria-pressed={selectedSlotNumber === slot.slotNumber}
                        onClick={() => { setSelectedSlotNumber(slot.slotNumber); setJoinStatus(''); }}
                      >
                        <strong>{slot.label}</strong>
                        <span>{slot.available ? 'Available' : 'Occupied'}</span>
                      </button>
                    ))}
                  </div>
                ) : (
                  <div className="registration-slot-empty">No slots are currently available for this tournament.</div>
                )}
                <p className="registration-slot-count">{slotAvailability.availableCount || 0} of {slotAvailability.capacity || 0} slots available</p>
              </div>
            )}

            {joinStep === 'details' && (
              <div className="registration-details-step">
                <div className="registration-flow-summary">
                  <strong>Tournament:</strong> {tournament.name}<br />
                  <strong>Selected slot:</strong> {slotAvailability.slots.find((slot) => slot.slotNumber === selectedSlotNumber)?.label}<br />
                  <strong>Registration type:</strong> {isPlayerRegistration ? 'Individual player' : 'Team'}
                </div>
                <label className="form-field">
                  <span>{isPlayerRegistration ? 'Player name' : 'Team name'}</span>
                  <input value={form.teamName} onChange={(event) => setForm((current) => ({ ...current, teamName: event.target.value }))} placeholder={isPlayerRegistration ? 'Player name' : 'Enter team name'} required />
                </label>
                {!isPlayerRegistration && (
                  <label className="form-field">
                    <span>Number of players</span>
                    <input type="number" min="1" value={form.participantCount} onChange={(event) => setForm((current) => ({ ...current, participantCount: event.target.value }))} placeholder="e.g. 11" required />
                  </label>
                )}
                {isPlayerRegistration && eventFormat.minimumPlayers > 1 && <label className="form-field">
                  <span>Partner email address(es) · {eventFormat.minimumPlayers - 1} required</span>
                  <input type="text" value={form.partnerEmails} onChange={(event) => setForm((current) => ({ ...current, partnerEmails: event.target.value }))} placeholder="partner@example.com" required />
                  <small>Each partner must have an active Player account with a verified email. They must confirm before this registration is complete.</small>
                  {eventFormat.mixedComposition?.length > 0 && <small>Required composition: {eventFormat.mixedComposition.map(({ gender, count }) => `${count} ${gender}`).join(', ')}.</small>}
                </label>}
                {isPlayerRegistration && eventFormat.specializations?.length > 0 && <label className="form-field">
                  <span>{eventFormat.specializationRequired ? 'Event specialization' : 'Playing style / specialization (optional)'}</span>
                  <select
                    required={Boolean(eventFormat.specializationRequired)}
                    value={form.specialization}
                    onChange={(event) => setForm((current) => ({ ...current, specialization: event.target.value }))}
                  >
                    <option value="">{eventFormat.specializationRequired ? 'Select specialization' : 'No preference'}</option>
                    {eventFormat.specializations.map((specialization) => <option key={specialization} value={specialization}>{specialization}</option>)}
                  </select>
                </label>}
                {weaponSelectionFields}
                <div className="registration-fee-summary">
                  <span>{feeLabel}</span>
                  <strong>{formattedFee}</strong>
                </div>
              </div>
            )}

            {joinStep === 'payment' && (
              <div className="player-payment-modal-body">
                <div className="qr-code player-payment-qr cashfree-checkout-mark" aria-hidden="true">{feeAmount !== null && feeAmount > 0 ? '₹' : '✓'}</div>
                <div className="player-payment-amount">
                  <strong>{feeLabel}: {formattedFee}</strong>
                  <div className="registration-flow-summary">
                    <strong>Tournament:</strong> {tournament.name}<br />
                    <strong>Selected slot:</strong> {slotAvailability.slots.find((slot) => slot.slotNumber === selectedSlotNumber)?.label}<br />
                    <strong>Registration type:</strong> {isPlayerRegistration ? 'Individual player' : 'Team'}
                  </div>
                  <p>{feeAmount !== null && feeAmount > 0
                    ? 'Submitting creates your registration and opens secure Cashfree checkout. Your registration is confirmed only after the backend verifies payment.'
                    : 'No payment is required. Submitting confirms your free registration.'}</p>
                  {!isPlayerRegistration && selectedTeam && <div className="registration-flow-summary"><strong>Team:</strong> {selectedTeam.name}<br /><strong>Captain:</strong> {selectedTeam.captainDetails?.name || selectedTeam.captain || 'Not assigned'}<br /><strong>Players:</strong> {selectedTeam.members?.length || selectedTeam.memberIds?.length || 0}</div>}
                </div>
              </div>
            )}

            {joinStatus && <p className="admin-detail-note danger" style={{ marginBottom: 12 }}>{joinStatus}</p>}
            <div className="review-actions payment-actions">
              {(joinStep === 'slots' || joinStep === 'team') && <button type="button" className="btn btn-secondary" onClick={() => setJoinOpen(false)}>Cancel</button>}
              {joinStep === 'team' && <button type="button" className="btn btn-primary" disabled={!selectedTeam || !selectedSlotNumber || selectedTeamAlreadyRegistered} onClick={continueToPayment}>Continue to payment</button>}
              {joinStep === 'details' && <button type="button" className="btn btn-secondary" onClick={() => { setJoinStatus(''); setJoinStep('slots'); }}>Back to slots</button>}
              {joinStep === 'payment' && <button type="button" className="btn btn-secondary" onClick={() => { setJoinStatus(''); setJoinStep(isPlayerRegistration ? 'details' : 'team'); }}>Back</button>}
              {joinStep === 'slots' && <button type="button" className="btn btn-primary" disabled={!selectedSlotNumber || slotAvailability.availableCount === 0} onClick={continueToDetails}>Continue to details</button>}
              {joinStep === 'details' && <button type="button" className="btn btn-primary" onClick={continueToPayment}>Continue to payment</button>}
              {joinStep === 'payment' && <button type="button" className="btn btn-primary" disabled={isSubmittingRegistration} onClick={submitRegistration}>{isSubmittingRegistration ? 'Submitting…' : 'Submit Registration'}</button>}
            </div>
          </section>
        </div>
      )}
      {!isModal && <Footer />}
      {!isModal && <Toast toast={interestToast} onDismiss={onDismissInterestToast} />}
    </div>
  );
}

function TournamentCard({ tournament, now, index, onOpen, interestResponse, onResponse, canRespondInterest }) {
  const registrationType = getTournamentRegistrationType(tournament);
  const fee = getRegistrationFeeSummary(tournament);
  const timeline = getTournamentTimeline(tournament, now);
  const eventStart = tournament.startDate || tournament.date;
  const eventDates = tournament.endDate && tournament.endDate !== eventStart
    ? `${formatTournamentDate(eventStart)} – ${formatTournamentDate(tournament.endDate)}`
    : formatTournamentDate(eventStart);
  return <article className="tournament-discovery-card tournament-directory-card tournament-reveal" data-tournament-reveal style={{ '--card-delay': `${index * 80}ms` }}>
    <div className="discovery-card-image"><img src={tournament.image} alt={`${tournament.sport} tournament`} loading="lazy" /></div>
    <div className="discovery-card-body">
      <div className="discovery-card-title-row"><h3>{tournament.name}</h3><span className="sport-chip">{tournament.sport}</span></div>
      <div className="card-meta tournament-directory-meta">
        <span><small>Event dates</small><strong>{eventDates}</strong><em className={`tournament-directory-timeline ${timeline.startsToday ? 'is-starting-today' : ''}`}>{timeline.eventLabel}</em></span>
        <span><small>Venue</small><strong>{tournament.venueName || tournament.area || 'Not announced'}</strong></span>
        <span><small>Format</small><strong>{tournament.format || 'Not announced'} · {registrationType === 'Individual' ? 'Individual' : 'Team'} entry</strong></span>
        <span><small>{registrationType === 'Individual' ? 'Player fee' : 'Team fee'}</small><strong>{fee.value}</strong></span>
        <span><small>Registration opens</small><strong>{formatTournamentDate(tournament.registrationStart)}</strong></span>
        <span><small>Registration closes</small><strong>{formatTournamentDate(tournament.registrationDeadline || tournament.registrationEnd)}</strong></span>
      </div>
      <div className="discovery-card-footer tournament-directory-footer"><div className="tournament-directory-statuses"><StatusBadge status={getTournamentEventStatus(tournament, now)} /><StatusBadge status={getTournamentRegistrationStatus(tournament, now)} /></div><button type="button" className="btn btn-primary" onClick={() => onOpen(tournament)}>View Tournament</button></div>
      {canRespondInterest && <TournamentResponseButtons response={interestResponse} onResponse={onResponse} className="tournament-card-interest tournament-directory-interest" compact />}
    </div>
  </article>;
}

function TournamentResponseButtons({ response, onResponse, className, compact = false }) {
  return (
    <div className={className} role="group" aria-label="Tournament interest response">
      <button
        type="button"
        className={`btn btn-secondary tournament-interest-btn tournament-response-button ${response === 'interested' ? 'is-active' : ''}`}
        aria-pressed={response === 'interested'}
        onClick={() => onResponse('interested')}
      >
        {compact ? 'Interested' : "I'm Interested"}
      </button>
      <button
        type="button"
        className={`btn btn-secondary tournament-interest-btn tournament-response-button ${response === 'not_interested' ? 'is-negative' : ''}`}
        aria-pressed={response === 'not_interested'}
        onClick={() => onResponse('not_interested')}
      >
        Not interested
      </button>
      <small>{response ? 'Your response is saved.' : 'Sign in or register to respond.'}</small>
    </div>
  );
}

function Meta({ icon, label, value }) {
  return <div className="tournament-meta"><span className="meta-icon" aria-hidden="true">{icon}</span><div><span>{label}</span><strong>{value}</strong></div></div>;
}

function StatusBadge({ status }) {
  return <span className={`status-badge status-${status.toLowerCase().replaceAll(' ', '-')}`}>{status}</span>;
}

export default TournamentPage;
