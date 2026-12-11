import { useEffect, useMemo, useRef, useState } from 'react';
import { getTournamentRegistrationType } from './data/adminRegistrations';
import { createId } from './data/demoStore';
import { formatTournamentFeeAmount, getConfiguredTournamentFeeAmount } from './data/tournamentFees';
import { createTeamLogoDataUrl } from './data/teamAssets';
import { authApi, bookingApi, paymentApi, registrationApi, sportApi, teamApi, tournamentApi, turfApi, turfPlayerRequestApi } from './config/api';
import { route } from './config/routes';
import { adaptTournament, adaptTurf } from './config/resourceAdapters';
import { isTournamentCurrentlyVisible } from './data/tournamentTimeline';
import { Toast } from './admin/AdminUI';
import AdminIcon from './admin/AdminIcon';
import logo from './data/Logo.png';
import AccountNotifications from './AccountNotifications';
import { PaginatedList } from './components/Pagination';
import TeamLineupEditor from './components/TeamLineupEditor';
import TeamRosterRulesPanel, { validateTeamRoster } from './components/TeamRosterRulesPanel';
import { maskBankAccountNumber, normalizeStaffBankDetails } from './data/staffBankDetails';
import {
  buildPaymentReturnUrl,
  getPendingTournamentPaymentId,
  registrationRequiresTournamentPayment,
  startTournamentCheckout,
  verifyPendingTournamentPayment,
} from './utils/paymentCheckout';

const sections = ['Overview', 'My Turf', 'Bookings', 'Players', 'Player Requests', 'Teams', 'Tournaments', 'Availability', 'Bank Details'];
const formatDate = (value) => value ? new Date(/^\d{4}-\d{2}-\d{2}$/.test(String(value)) ? `${value}T00:00:00` : value).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' }) : 'Not selected';
const fullName = (player) => `${player?.firstName || ''} ${player?.surname || ''}`.trim() || 'Player';
const normalizeTurf = (turf = {}) => ({
  ...turf,
  name: turf.name || turf.turfName,
  sports: turf.sports?.length ? turf.sports : (turf.games || ['Cricket']),
  image: turf.image || turf.images?.[0] || turf.primaryImage || '',
  area: turf.area || turf.turfAddress?.area || turf.location || 'Vadodara',
});

function OwnerDashboard({ state, session, refresh, logout, onProfileUpdated }) {
  const owner = state.owners.find((item) => item.id === session.userId);
  const [managedTurfs, setManagedTurfs] = useState([]);
  const [turfLoadError, setTurfLoadError] = useState('');
  const [turfLoading, setTurfLoading] = useState(true);
  const [turfRetry, setTurfRetry] = useState(0);
  useEffect(() => {
    let active = true;
    setTurfLoading(true);
    setTurfLoadError('');
    turfApi.listManaged().then((items) => {
      if (active) setManagedTurfs(items.map((item) => ({
        ...adaptTurf(item),
        id: String(item._id || item.id),
        ownerId: owner?.id,
        registrationStatus: item.status,
      })));
    }).catch((error) => {
      if (active) setTurfLoadError(error.message || 'Unable to load your turfs.');
    }).finally(() => {
      if (active) setTurfLoading(false);
    });
    return () => { active = false; };
  }, [owner?.id, turfRetry]);
  const ownerTurfs = managedTurfs.map(normalizeTurf);
  const [section, setSection] = useState(() => (
    new URLSearchParams(window.location.search).get('paymentReturn') === '1' ? 'Tournaments' : 'Overview'
  ));
  const [selectedTurfId, setSelectedTurfId] = useState(() => new URLSearchParams(window.location.search).get('turfId') || session.turfId || ownerTurfs[0]?.id);
  const turf = ownerTurfs.find((item) => item.id === selectedTurfId) || ownerTurfs[0];
  const [menuOpen, setMenuOpen] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  const [updatedTurfs, setUpdatedTurfs] = useState({});

  useEffect(() => {
    if (!menuOpen) return undefined;
    const closeOnEscape = (event) => {
      if (event.key === 'Escape') setMenuOpen(false);
    };
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    document.addEventListener('keydown', closeOnEscape);
    return () => {
      document.body.style.overflow = previousOverflow;
      document.removeEventListener('keydown', closeOnEscape);
    };
  }, [menuOpen]);

  if (turfLoading) return <OwnerDashboardMessage logout={logout} message="Loading your turfs…" />;
  if (turfLoadError) return <OwnerDashboardMessage logout={logout} message={turfLoadError} retry={() => setTurfRetry((attempt) => attempt + 1)} />;
  if (!owner || !turf) return <OwnerDashboardMessage logout={logout} message="No turf is linked to this owner account yet." />;
  const displayedTurf = normalizeTurf({ ...turf, ...(updatedTurfs[turf.id] || {}) });

  const chooseSection = (next) => {
    setSection(next);
    setMenuOpen(false);
  };

  const navIcons = {
    Overview: 'grid',
    'My Turf': 'turf',
    Bookings: 'clipboard',
    Players: 'users',
    'Player Requests': 'user',
    Teams: 'users',
    Tournaments: 'trophy',
    Availability: 'pulse',
    'Bank Details': 'shield',
  };

  return <div className={`owner-dashboard dashboard-app dashboard-shell dashboard-page ${collapsed ? 'sidebar-collapsed' : ''}`}>
    <header className="app-topbar dashboard-topbar owner-dashboard-bar">
      <div className="topbar-inner">
        <button type="button" className="mobile-dashboard-menu" onClick={() => setMenuOpen((value) => !value)} aria-label="Toggle owner navigation" aria-expanded={menuOpen} aria-controls="owner-dashboard-navigation">
          <AdminIcon name="menu" size={20} />
        </button>
        <span className="dashboard-role-title">Turf Owner Dashboard</span>
        <span className="owner-topbar-spacer" aria-hidden="true" />
        <div className="owner-topbar-actions">
          <div className="topbar-account">
            {owner.profilePhoto
              ? <img className="topbar-avatar" src={owner.profilePhoto} alt={`${owner.name} profile`} />
              : <span className="topbar-avatar-initials">{owner.name.slice(0, 1).toUpperCase()}</span>}
            <span className="topbar-account-name">{owner.name}</span>
          </div>
          <button type="button" className="dashboard-logout-btn" onClick={logout}>
            <AdminIcon name="logout" size={18} />
            <span>Logout</span>
          </button>
        </div>
      </div>
    </header>
    {menuOpen && <button type="button" className="dashboard-drawer-scrim" aria-label="Close owner navigation" onClick={() => setMenuOpen(false)} />}
    <aside className={`dashboard-sidebar-wrap owner-sidebar-wrap ${menuOpen ? 'open' : ''} ${collapsed ? 'is-collapsed' : ''}`} id="owner-dashboard-navigation" aria-label="Turf owner dashboard navigation">
      <div className="dashboard-sidebar">
        <div className="dashboard-sidebar-brand">
          <button
            type="button"
            className="dashboard-collapse-btn owner-sidebar-collapse"
            onClick={() => setCollapsed((value) => !value)}
            aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
            aria-pressed={collapsed}
          >
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M9 5l7 7-7 7" />
              <path d="M15 5l7 7-7 7" />
            </svg>
          </button>
          <img className="brand-logo-img" src={logo} alt="CLIFT" />
        </div>
        <div className="owner-turf-switcher">
          <span>MANAGE TURF</span>
          <span className="owner-turf-compact-icon" aria-hidden="true"><AdminIcon name="turf" size={20} /></span>
          <select aria-label="Choose turf to manage" value={turf.id} onChange={(event) => setSelectedTurfId(event.target.value)}>
            {ownerTurfs.map((item) => <option key={item.id} value={item.id}>{item.name} · {item.registrationStatus}</option>)}
          </select>
        </div>
        <nav className="dashboard-sidebar-nav">
          <ul className="nav-list">
            {sections.map((item) => <li key={item}>
              <button type="button" className={`nav-item ${section === item ? 'active' : ''}`} aria-current={section === item ? 'page' : undefined} title={collapsed ? item : undefined} onClick={() => chooseSection(item)}>
                <span className="nav-icon"><AdminIcon name={navIcons[item]} size={18} /></span>
                <span className="nav-label">{item}</span>
              </button>
            </li>)}
          </ul>
        </nav>
        <div className="dashboard-sidebar-footer">
          <div className="dashboard-sidebar-account">
            {owner.profilePhoto
              ? <img className="dashboard-sidebar-avatar profile-avatar-image" src={owner.profilePhoto} alt={`${owner.name} profile`} />
              : <span className="dashboard-sidebar-avatar">{owner.name.slice(0, 2).toUpperCase()}</span>}
            <div className="account-meta"><strong>{owner.name}</strong><small>Turf owner</small></div>
          </div>
        </div>
      </div>
    </aside>
    <main className={`dashboard-main with-sidebar owner-dashboard-main ${collapsed ? 'has-collapsed-sidebar' : ''}`}>
      <div className="dashboard-container">
        <div className="content-padding">
          <div className="page-title-row"><div><span className="section-kicker">OWNER DASHBOARD / {displayedTurf.area}</span><h1>{section.toUpperCase()}.</h1><p>Manage this venue through one connected workspace. Login email: {owner.email}</p></div><span className="owner-badge">{displayedTurf.registrationStatus || 'REGISTERED'}</span></div>
          {section === 'Overview' && <Overview state={state} owner={owner} turf={displayedTurf} onNavigate={chooseSection} />}
          {section === 'Overview' && <AccountNotifications />}
          {section === 'My Turf' && <MyTurf state={state} owner={owner} turf={displayedTurf} refresh={refresh} onUpdated={(updated) => { setUpdatedTurfs((current) => ({ ...current, [turf.id]: updated })); setManagedTurfs((current) => current.map((item) => item.id === turf.id ? normalizeTurf(updated) : item)); }} onProfileUpdated={onProfileUpdated} />}
          {section === 'Bookings' && <Bookings state={state} owner={owner} turf={displayedTurf} refresh={refresh} />}
          {section === 'Players' && <Players turf={displayedTurf} />}
          {section === 'Player Requests' && <PlayerRequests turf={displayedTurf} />}
          {section === 'Teams' && <Teams owner={owner} turf={displayedTurf} refresh={refresh} />}
          {section === 'Tournaments' && <OwnerTournaments turf={displayedTurf} refresh={refresh} onNavigate={chooseSection} />}
          {section === 'Availability' && <Availability state={state} owner={owner} turf={displayedTurf} refresh={refresh} />}
          {section === 'Bank Details' && <OwnerBankDetails owner={owner} />}
        </div>
      </div>
    </main>
  </div>;
}

function Overview({ state, owner, turf, onNavigate }) {
  const dashboard = useDatabaseOwnerDashboard(turf.id);
  const bookings = dashboard.bookings;
  const teams = dashboard.teams;
  const teamPlayers = new Set(teams.flatMap((team) => team.members.map((member) => member.userId))).size;
  const today = new Date().toISOString().slice(0, 10);
  const todaysReservations = bookings.filter((item) => item.status === 'approved' && new Date(item.date).toISOString().slice(0, 10) === today).length;
  const blockedSlots = turf.blockedSlots?.length || 0;
  const cards = [
    ['Team players', teamPlayers, 'Teams'],
    ['Teams', teams.length, 'Teams'],
    ['Pending bookings', bookings.filter((item) => item.status === 'pending').length, 'Bookings'],
    ['Confirmed bookings', bookings.filter((item) => item.status === 'approved').length, 'Bookings'],
    ["Today's reservations", todaysReservations, 'Bookings'],
    ['Unavailable slots', blockedSlots, 'Availability'],
  ];
  return <>
    <section className="owner-overview-hero"><img src={turf.image} alt={turf.name} /><div><span className="section-kicker">YOUR TURF</span><h2>{turf.name}</h2><p>{turf.location || turf.area}, {turf.city} · {(turf.sports || []).join(' · ')}</p><strong>{turf.openingHours || 'Opening hours not set'}</strong></div></section>
    {dashboard.error && <p className="form-alert" role="alert">{dashboard.error} <button type="button" className="text-button" onClick={dashboard.retry}>Retry</button></p>}
    {dashboard.loading ? <p role="status">Loading dashboard statistics…</p> : <section className="owner-stat-grid">{cards.map(([label, value, target]) => <button type="button" className="owner-stat-card" key={label} onClick={() => onNavigate(target)}><span>{label}</span><strong>{value}</strong><small>Open {target}</small></button>)}</section>}
    <section className="owner-overview-grid"><article className="dashboard-block owner-info-panel"><SectionHeading kicker="TURF SUMMARY" title="READY FOR THE NEXT GAME." /><div className="detail-lines"><DetailLine label="Location" value={`${turf.area}, ${turf.city}`} /><DetailLine label="Games" value={(turf.sports || []).join(' · ')} /><DetailLine label="Facilities" value={(turf.facilities || []).join(' · ') || 'Not listed'} /><DetailLine label="Status" value={turf.registrationStatus || 'Registered'} /></div></article><article className="dashboard-block owner-info-panel"><SectionHeading kicker="RECENT ACTIVITY" title="WHAT NEEDS YOUR ATTENTION." /><ActivityLine label="Booking requests" value={bookings.filter((item) => item.status === 'pending').length} onClick={() => onNavigate('Bookings')} /><ActivityLine label="Team players" value={teamPlayers} onClick={() => onNavigate('Teams')} /><ActivityLine label="Unavailable slots" value={blockedSlots} onClick={() => onNavigate('Availability')} /></article></section>
  </>;
}

function useDatabaseOwnerDashboard(turfId) {
  const [data, setData] = useState({ bookings: [], teams: [], loading: true, error: '' });
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    let active = true;
    setData((current) => ({ ...current, loading: true, error: '' }));
    Promise.all([bookingApi.list({ turfId }), teamApi.list()]).then(([bookings, allTeams]) => {
      if (active) setData({
        bookings,
        teams: allTeams.filter((team) => team.turf?.id === turfId),
        loading: false,
        error: '',
      });
    }).catch((error) => {
      if (active) setData({ bookings: [], teams: [], loading: false, error: error.message || 'Unable to load dashboard statistics.' });
    });
    return () => { active = false; };
  }, [turfId, retry]);
  return { ...data, retry: () => setRetry((attempt) => attempt + 1) };
}

function MyTurf({ state, owner, turf, refresh, onUpdated, onProfileUpdated }) {
  const [editing, setEditing] = useState(false);
  const [form, setForm] = useState({ name: turf.name, description: turf.turfDescription || turf.description || '', location: turf.location || '', contact: turf.turfContactNumber || owner.mobile || '', instructions: turf.bookingInstructions || '', rules: turf.rules || '', pricePerHour: String(turf.pricePerHour || 0), paymentQrCode: turf.paymentQrCode || '', whatsappQrCode: turf.whatsappQrCode || '', whatsappNumber: turf.whatsappNumber || '' });
  const [error, setError] = useState('');
  const [saveNotice, setSaveNotice] = useState('');
  const [isSaving, setIsSaving] = useState(false);
  const [isDeactivating, setIsDeactivating] = useState(false);
  const [managedTurf, setManagedTurf] = useState(null);
  const [isLoading, setIsLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [loadAttempt, setLoadAttempt] = useState(0);
  useEffect(() => {
    let cancelled = false;
    setIsLoading(true);
    setLoadError('');
    setManagedTurf(null);
    turfApi.getManaged(turf.id).then((record) => {
      if (cancelled) return;
      setManagedTurf(record);
      setForm({
        name: record.name || '',
        description: record.description || '',
        location: record.area || '',
        contact: record.contactNumber || '',
        instructions: record.bookingInstructions || '',
        rules: record.rules || '',
        pricePerHour: String(record.pricePerHour || 0),
        paymentQrCode: record.paymentQrCode || '',
        whatsappQrCode: record.whatsappQrCode || '',
        whatsappNumber: record.whatsappNumber || '',
      });
    }).catch((loadFailure) => {
      if (!cancelled) setLoadError(loadFailure.message || 'Unable to load this turf profile.');
    }).finally(() => {
      if (!cancelled) setIsLoading(false);
    });
    return () => { cancelled = true; };
  }, [turf.id, loadAttempt]);
  const profileTurf = managedTurf
    ? {
      ...adaptTurf(managedTurf),
      turfDescription: managedTurf.description,
      turfContactNumber: managedTurf.contactNumber,
      turfAddress: managedTurf.turfAddress,
    }
    : normalizeTurf(turf);
  const save = async () => {
    setError('');
    setSaveNotice('');
    setIsSaving(true);
    try {
      await turfApi.update(turf.id, {
        name: form.name.trim(),
        area: form.location.trim(),
        contactNumber: form.contact.trim(),
        description: form.description.trim(),
        bookingInstructions: form.instructions.trim(),
        rules: form.rules.trim(),
        pricePerHour: Number(form.pricePerHour),
        paymentQrCode: form.paymentQrCode,
        whatsappQrCode: form.whatsappQrCode,
        whatsappNumber: form.whatsappNumber.replace(/\s/g, ''),
      });
      const saved = await turfApi.getManaged(turf.id);
      if (saved.paymentQrCode !== form.paymentQrCode
        || saved.whatsappQrCode !== form.whatsappQrCode
        || saved.whatsappNumber !== form.whatsappNumber.replace(/\s/g, '')) {
        throw new Error('Turf settings were not confirmed in the database. Keep this page open and try saving again.');
      }
      if (saved.status === 'active') {
        const publicTurf = await turfApi.get(turf.id);
        if (publicTurf.paymentQrCode !== form.paymentQrCode) {
          throw new Error('The turf profile saved, but its payment QR is not available on the public booking page. Contact support before accepting online payments.');
        }
      }
      const updated = {
        ...saved,
        id: String(saved._id || saved.id || turf.id),
        turfName: saved.name,
        turfDescription: saved.description,
        location: saved.area,
        turfContactNumber: saved.contactNumber,
        area: saved.area,
        ownerId: owner.id,
        ownerName: owner.name,
      };
      setManagedTurf(saved);
      onUpdated(updated);
      setEditing(false);
      setSaveNotice(`${saved.name} changes were saved and verified from the database. Payment QR codes are saved per turf; a different turf needs its own QR.`);
    } catch (saveError) {
      setError(saveError.status === 401
        ? `Your turf-owner login has expired or is no longer active. Turf changes were not saved. Sign in with the account that owns ${turf.name}, then reopen My Turf and save the QR again. ${saveError.message}`
        : saveError.message || 'Unable to save turf changes. Please try again.');
    } finally {
      setIsSaving(false);
    }
  };
  const cancelEditing = () => {
    const record = managedTurf || turf;
    setForm({
      name: record.name || '',
      description: record.description || record.turfDescription || '',
      location: record.area || record.location || '',
      contact: record.contactNumber || record.turfContactNumber || owner.mobile || '',
      instructions: record.bookingInstructions || '',
      rules: record.rules || '',
      pricePerHour: String(record.pricePerHour || 0),
      paymentQrCode: record.paymentQrCode || '',
      whatsappQrCode: record.whatsappQrCode || '',
      whatsappNumber: record.whatsappNumber || '',
    });
    setEditing(false);
    setError('');
  };
  const deactivate = async () => {
    if (!window.confirm(`Deactivate ${turf.name}? It will no longer appear in public turf listings or accept new bookings.`)) return;
    setIsDeactivating(true);
    setError('');
    try {
      const saved = await turfApi.deactivate(turf.id);
      setManagedTurf(saved);
      onUpdated({ ...saved, id: String(saved._id || saved.id || turf.id) });
    } catch (deactivateError) {
      setError(deactivateError.message || 'Unable to deactivate this turf.');
    } finally {
      setIsDeactivating(false);
    }
  };
  return <>
    <section className="owner-detail-layout">
      <article className="owner-profile-card">
        {!isLoading && !loadError && profileTurf.image && <img src={profileTurf.image} alt={profileTurf.name} />}
        <span className="section-kicker">REGISTERED TURF</span>
        <h2>{isLoading ? 'Loading turf profile…' : loadError ? 'Turf profile unavailable' : profileTurf.name}</h2>
        <p>{isLoading ? 'Loading current venue details.' : loadError ? 'Current venue details could not be loaded.' : `${profileTurf.area || 'Not provided'}, ${profileTurf.city || 'Not provided'}`}</p>
        <button type="button" className="btn btn-primary" disabled={isLoading || Boolean(loadError)} onClick={() => { setError(''); setEditing(true); }}>Edit Turf</button>
      </article>
      <article className="owner-details-panel">
        <SectionHeading kicker="TURF PROFILE" title="EVERY DETAIL IN ONE PLACE." />
        {loadError && <p className="form-alert" role="alert">{loadError} <button type="button" className="text-button" onClick={() => setLoadAttempt((attempt) => attempt + 1)}>Retry</button></p>}
        {isLoading && <p role="status">Loading turf profile…</p>}
        {!isLoading && !loadError && <>
          {error && !editing && <p className="form-alert" role="alert">{error}</p>}
          {saveNotice && <p className="form-alert form-alert-success" role="status">{saveNotice}</p>}
          <OwnerAccountProfile owner={owner} onProfileUpdated={onProfileUpdated} />
          {managedTurf?.status === 'active' && <button type="button" className="btn btn-secondary" disabled={isDeactivating} onClick={deactivate}>{isDeactivating ? 'Deactivating…' : 'Deactivate Turf'}</button>}
          {managedTurf?.status === 'inactive' && <p role="status">This turf is inactive and hidden from public listings. Contact an administrator to reactivate it.</p>}
          <DetailGroup title="Turf Information">
            <DetailLine label="Description" value={profileTurf.turfDescription || profileTurf.description || 'Not provided'} />
            <DetailLine label="Type / size" value={`${profileTurf.turfType || 'Turf'} · ${profileTurf.turfSize || 'Not provided'}`} />
            <DetailLine label="Sports" value={(profileTurf.sports || []).join(' · ') || 'Not provided'} />
            <DetailLine label="Facilities" value={(profileTurf.facilities || []).join(' · ') || 'Not provided'} />
            <DetailLine label="Opening hours" value={profileTurf.openingHours || 'Not provided'} />
            <DetailLine label="Turf address" value={profileTurf.address || formatAddress(profileTurf.turfAddress)} />
            <DetailLine label="Contact" value={profileTurf.turfContactNumber || 'Not provided'} />
            <DetailLine label="Instructions / rules" value={`${profileTurf.bookingInstructions || 'None'} / ${profileTurf.rules || 'None'}`} />
          </DetailGroup>
        </>}
      </article>
    </section>
    {editing && (
      <div className="review-modal-backdrop">
        <section className="review-modal owner-edit-modal" role="dialog" aria-modal="true" aria-labelledby="owner-turf-edit-title">
          <button type="button" className="popup-close-button modal-close" onClick={cancelEditing} aria-label="Close" title="Close" disabled={isSaving}>×</button>
          <span className="section-kicker">TURF SETTINGS</span>
          <h2 id="owner-turf-edit-title">EDIT TURF DETAILS</h2>
          {error && <p className="form-alert" role="alert">{error}</p>}
          <div className="owner-edit-grid">
            <OwnerField label="Turf Name" value={form.name} onChange={(value) => setForm((current) => ({ ...current, name: value }))} />
            <OwnerField label="Location" value={form.location} onChange={(value) => setForm((current) => ({ ...current, location: value }))} />
            <OwnerField label="Contact" value={form.contact} onChange={(value) => setForm((current) => ({ ...current, contact: value }))} />
            <OwnerField label="Price Per Hour (₹)" type="number" value={form.pricePerHour} onChange={(value) => setForm((current) => ({ ...current, pricePerHour: value }))} />
            <OwnerField label="WhatsApp Number" type="tel" value={form.whatsappNumber} onChange={(value) => setForm((current) => ({ ...current, whatsappNumber: value }))} />
            <OwnerQrUpload label="Payment QR Code" value={form.paymentQrCode} onChange={(value) => setForm((current) => ({ ...current, paymentQrCode: value }))} />
            <OwnerQrUpload label="WhatsApp QR Code" value={form.whatsappQrCode} onChange={(value) => setForm((current) => ({ ...current, whatsappQrCode: value }))} />
            <OwnerField label="Description" value={form.description} onChange={(value) => setForm((current) => ({ ...current, description: value }))} />
            <OwnerField label="Booking Instructions" value={form.instructions} onChange={(value) => setForm((current) => ({ ...current, instructions: value }))} />
            <OwnerField label="Rules" value={form.rules} onChange={(value) => setForm((current) => ({ ...current, rules: value }))} />
          </div>
          <div className="owner-bank-actions">
            <button type="button" className="btn btn-secondary" disabled={isSaving} onClick={cancelEditing}>Cancel</button>
            <button type="button" className="btn btn-primary" disabled={isSaving} onClick={save}>{isSaving ? 'Saving…' : 'Save Turf Changes'}</button>
          </div>
        </section>
      </div>
    )}
  </>;
}

function OwnerAccountProfile({ owner, onProfileUpdated }) {
  const [editing, setEditing] = useState(false);
  const [form, setForm] = useState({
    fullName: owner.name || '',
    mobile: owner.mobile || '',
    address: owner.ownerAddress || '',
  });
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const openEditor = () => {
    setForm({
      fullName: owner.name || '',
      mobile: owner.mobile || '',
      address: owner.ownerAddress || '',
    });
    setError('');
    setEditing(true);
  };
  const closeEditor = () => {
    setEditing(false);
    setError('');
  };
  const save = async () => {
    setSaving(true);
    setError('');
    try {
      const { user } = await authApi.updateProfile({
        fullName: form.fullName.trim(),
        phone: form.mobile.trim(),
        profile: { ownerAddress: form.address.trim() },
      });
      onProfileUpdated(user);
      setEditing(false);
    } catch (saveError) {
      setError(saveError.message || 'Unable to update owner profile.');
    } finally {
      setSaving(false);
    }
  };
  return <>
    <section className="detail-group">
      <div className="staff-bank-heading"><h3>Owner Information</h3><button type="button" className="btn btn-secondary" onClick={openEditor}>Edit Profile</button></div>
      <div className="detail-lines"><DetailLine label="Name" value={owner.name} /><DetailLine label="Mobile" value={owner.mobile} /><DetailLine label="Email" value={owner.email} /><DetailLine label="Address" value={owner.ownerAddress || 'Not provided'} /></div>
    </section>
    {editing && (
      <div className="review-modal-backdrop">
        <section className="review-modal staff-profile-modal" role="dialog" aria-modal="true" aria-labelledby="owner-profile-title">
          <button type="button" className="popup-close-button modal-close" onClick={closeEditor} aria-label="Close" title="Close" disabled={saving}>×</button>
          <span className="section-kicker">OWNER PROFILE</span>
          <h2 id="owner-profile-title">EDIT OWNER PROFILE</h2>
          {error && <p className="form-alert" role="alert">{error}</p>}
          <div className="owner-edit-grid">
            <OwnerField label="Full Name" value={form.fullName} onChange={(value) => setForm((current) => ({ ...current, fullName: value }))} />
            <OwnerField label="Mobile" value={form.mobile} onChange={(value) => setForm((current) => ({ ...current, mobile: value }))} />
            <OwnerField label="Address" value={form.address} onChange={(value) => setForm((current) => ({ ...current, address: value }))} />
            <OwnerField label="Email" value={owner.email} readOnly />
          </div>
          <div className="owner-bank-actions">
            <button type="button" className="btn btn-secondary" onClick={closeEditor} disabled={saving}>Cancel</button>
            <button type="button" className="btn btn-primary" disabled={saving} onClick={save}>{saving ? 'Saving…' : 'Save Owner Profile'}</button>
          </div>
        </section>
      </div>
    )}
  </>;
}

function OwnerBankDetails({ owner }) {
  const [bankDetails, setBankDetails] = useState({});
  const [bankForm, setBankForm] = useState({
    bankName: '', accountHolderName: '', accountNumber: '', ifscCode: '', mobileNumber: '',
  });
  const [errors, setErrors] = useState({});
  const [loading, setLoading] = useState(true);
  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  useEffect(() => {
    let active = true;
    setLoading(true);
    authApi.privateProfile()
      .then(({ profile }) => {
        if (!active) return;
        const details = profile.bankDetails || {};
        setBankDetails(details);
        setBankForm({
          bankName: details.bankName || '',
          accountHolderName: details.accountHolderName || '',
          accountNumber: details.accountNumber || '',
          ifscCode: details.ifscCode || '',
          mobileNumber: details.mobileNumber || '',
        });
      })
      .catch((loadError) => {
        if (active) setError(loadError.message || 'Unable to load private bank details.');
      })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [owner.id]);

  const updateField = (field, value) => {
    setBankForm((current) => ({ ...current, [field]: value }));
    setErrors((current) => ({ ...current, [field]: '' }));
    setError('');
    setNotice('');
  };

  const startEditing = () => {
    setBankForm({
      bankName: bankDetails.bankName || '',
      accountHolderName: bankDetails.accountHolderName || '',
      accountNumber: bankDetails.accountNumber || '',
      ifscCode: bankDetails.ifscCode || '',
      mobileNumber: bankDetails.mobileNumber || '',
    });
    setErrors({});
    setError('');
    setNotice('');
    setEditing(true);
  };

  const cancelEditing = () => {
    setBankForm({
      bankName: bankDetails.bankName || '',
      accountHolderName: bankDetails.accountHolderName || '',
      accountNumber: bankDetails.accountNumber || '',
      ifscCode: bankDetails.ifscCode || '',
      mobileNumber: bankDetails.mobileNumber || '',
    });
    setErrors({});
    setError('');
    setEditing(false);
  };

  const save = async (event) => {
    event.preventDefault();
    const normalized = normalizeStaffBankDetails(bankForm);
    setErrors(normalized.errors);
    if (!normalized.valid) return;
    setSaving(true);
    setError('');
    setNotice('');
    try {
      const { user } = await authApi.updateProfile({ profile: { bankDetails: normalized.bankDetails } });
      const savedDetails = user.profile.bankDetails || normalized.bankDetails;
      setBankDetails(savedDetails);
      setBankForm(savedDetails);
      setEditing(false);
      setNotice('Bank details updated.');
    } catch (saveError) {
      setError(saveError.message || 'Unable to save bank details.');
    } finally {
      setSaving(false);
    }
  };

  return <>
    <section className="dashboard-block owner-info-panel owner-bank-panel">
      <div className="dashboard-section-heading">
        <div><span className="section-kicker">PRIVATE PAYMENT INFORMATION</span><h2>Bank details</h2></div>
        {!loading && <button type="button" className="btn btn-secondary" onClick={startEditing}>
          {bankDetails.accountNumber ? 'Edit bank details' : 'Add bank details'}
        </button>}
      </div>
      <p className="owner-bank-intro">Your bank information is visible only to you and is not shown on your public profile.</p>
      {error && !editing && <p className="form-alert" role="alert">{error}</p>}
      {notice && <p className="coach-notice" role="status">{notice}</p>}
      {loading ? <p role="status">Loading private bank details…</p> : bankDetails.accountNumber ? (
        <div className="review-grid staff-bank-details">
          <OwnerBankDetail label="Account Holder Name" value={bankDetails.accountHolderName} />
          <OwnerBankDetail label="Bank Name" value={bankDetails.bankName} />
          <OwnerBankDetail label="Account Number" value={maskBankAccountNumber(bankDetails.accountNumber)} />
          <OwnerBankDetail label="IFSC Code" value={bankDetails.ifscCode} />
          <OwnerBankDetail label="Bank Mobile Number" value={bankDetails.mobileNumber} />
        </div>
      ) : <div className="dashboard-empty owner-bank-empty"><strong>Bank details not added yet</strong><span>Add your account information to keep payment details current.</span></div>}
    </section>
    {editing && (
      <div className="review-modal-backdrop">
        <section className="review-modal owner-edit-modal" role="dialog" aria-modal="true" aria-labelledby="owner-bank-title">
          <button type="button" className="popup-close-button modal-close" onClick={cancelEditing} aria-label="Close" title="Close" disabled={saving}>×</button>
          <span className="section-kicker">PRIVATE PAYMENT INFORMATION</span>
          <h2 id="owner-bank-title">{bankDetails.accountNumber ? 'EDIT BANK DETAILS' : 'ADD BANK DETAILS'}</h2>
          <p className="owner-bank-intro">Your bank information is visible only to you and is not shown on your public profile.</p>
          {error && <p className="form-alert" role="alert">{error}</p>}
          <form className="owner-bank-form" onSubmit={save} noValidate>
            <div className="owner-edit-grid">
              <OwnerBankField label="Bank Name" value={bankForm.bankName} onChange={(value) => updateField('bankName', value)} error={errors.bankName} />
              <OwnerBankField label="Account Holder Name" value={bankForm.accountHolderName} onChange={(value) => updateField('accountHolderName', value)} error={errors.accountHolderName} />
              <OwnerBankField label="Bank Account Number" value={bankForm.accountNumber} onChange={(value) => updateField('accountNumber', value.replace(/\D/g, '').slice(0, 18))} inputMode="numeric" maxLength={18} error={errors.accountNumber} />
              <OwnerBankField label="IFSC Code" value={bankForm.ifscCode} onChange={(value) => updateField('ifscCode', value.replace(/[^a-z\d]/gi, '').toUpperCase().slice(0, 11))} maxLength={11} error={errors.ifscCode} />
              <OwnerBankField label="Bank Mobile Number" value={bankForm.mobileNumber} onChange={(value) => updateField('mobileNumber', value.replace(/\D/g, '').slice(0, 10))} inputMode="numeric" maxLength={10} error={errors.mobileNumber} />
            </div>
            <div className="owner-bank-actions">
              <button type="button" className="btn btn-secondary" disabled={saving} onClick={cancelEditing}>Cancel</button>
              <button type="submit" className="btn btn-primary" disabled={saving}>{saving ? 'Saving…' : 'Save bank details'}</button>
            </div>
          </form>
        </section>
      </div>
    )}
  </>;
}

function OwnerBankField({ label, value, onChange, error, inputMode, maxLength }) {
  return (
    <label className="form-field">
      <span>{label}<b>*</b></span>
      <input
        value={value}
        onChange={(event) => onChange(event.target.value)}
        inputMode={inputMode}
        maxLength={maxLength || 100}
        required
      />
      {error && <small className="inline-error" role="alert">{error}</small>}
    </label>
  );
}

function OwnerBankDetail({ label, value }) {
  return <div><span>{label}</span><strong>{value || 'Not provided'}</strong></div>;
}

function Bookings({ state, owner, turf }) {
  const [bookings, setBookings] = useState([]);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  const [savingId, setSavingId] = useState('');
  useEffect(() => {
    let active = true;
    setIsLoading(true);
    setError('');
    bookingApi.list({ turfId: turf.id }).then((items) => {
      if (active) setBookings(items);
    }).catch((loadError) => {
      if (active) setError(loadError.message || 'Unable to load bookings.');
    }).finally(() => {
      if (active) setIsLoading(false);
    });
    return () => { active = false; };
  }, [turf.id, retry]);
  const respond = async (bookingId, status) => {
    setSavingId(bookingId);
    setError('');
    try {
      const updated = await bookingApi.updateStatus(bookingId, status);
      setBookings((current) => current.map((item) => String(item._id || item.id) === String(bookingId) ? updated : item));
    } catch (saveError) {
      setError(saveError.message || 'Unable to update this booking.');
    } finally {
      setSavingId('');
    }
  };
  return <section className="dashboard-block"><SectionHeading kicker="BOOKING REQUESTS" title="REVIEW EVERY RESERVATION." />{error && <p className="form-alert" role="alert">{error} <button type="button" className="text-button" onClick={() => setRetry((value) => value + 1)}>Retry</button></p>}{isLoading ? <p role="status">Loading bookings…</p> : bookings.length ? <PaginatedList items={bookings} pageSize={10} label="Booking request pages">{(pageBookings) => <div className="owner-record-list">{pageBookings.map((booking) => <article className="owner-record" key={booking._id || booking.id}><div><span className="section-kicker">{booking._id || booking.id}</span><h3>{booking.customerName}</h3><p>{booking.phone} · {booking.email}</p><p>{booking.sport} · {formatDate(booking.date)} · {booking.fromTime} to {booking.toTime}</p><small>{booking.paymentMethod} · {booking.paymentStatus}</small></div><div className="owner-record-actions"><StatusPill status={booking.status} />{booking.status === 'pending' && <><button type="button" className="btn btn-primary" disabled={savingId === String(booking._id || booking.id)} onClick={() => respond(booking._id || booking.id, 'approved')}>Accept</button><button type="button" className="btn btn-secondary" disabled={savingId === String(booking._id || booking.id)} onClick={() => respond(booking._id || booking.id, 'rejected')}>Reject</button></>}</div></article>)}</div>}</PaginatedList> : <EmptyState title="No booking requests yet" text="Bookings for this turf will appear here." />}</section>;
}

function PlayerRequests({ turf }) {
  const [requests, setRequests] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [savingId, setSavingId] = useState('');
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    let active = true;
    setLoading(true);
    setError('');
    turfPlayerRequestApi.listManaged({ turfId: turf.id, status: 'pending' })
      .then((items) => { if (active) setRequests(items); })
      .catch((requestError) => { if (active) setError(requestError.message || 'Unable to load player requests.'); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [retry, turf.id]);
  const respond = async (id, status) => {
    setSavingId(id);
    setError('');
    try {
      await turfPlayerRequestApi.respond(id, status);
      setRequests((current) => current.filter((request) => request.id !== id));
    } catch (requestError) {
      setError(requestError.message || 'Unable to update this player request.');
    } finally {
      setSavingId('');
    }
  };
  return <section className="dashboard-block"><SectionHeading kicker="PLAYER REQUESTS" title="WHO WANTS TO PLAY HERE." />{error && <p className="form-alert" role="alert">{error} <button type="button" className="text-button" onClick={() => setRetry((value) => value + 1)}>Retry</button></p>}{loading ? <p role="status">Loading player requests…</p> : requests.length ? <PaginatedList items={requests} pageSize={10} label="Player request pages">{(pageRequests) => <div className="owner-record-list">{pageRequests.map((request) => { const player = mapRequestedPlayer(request.player, request.playerId); return <article className="owner-record" key={request.id}><div className="owner-player-record">{player.profileImage ? <img className="large-avatar profile-avatar-image" src={player.profileImage} alt={`${fullName(player)} profile`} /> : <span className="large-avatar">{fullName(player).slice(0, 2).toUpperCase()}</span>}<div><h3>{fullName(player)}</h3><p>{player.age} years · {request.sportId} · {player.mobile}</p><p>{player.email} · {player.house}, {player.street}, {player.city}</p><small>Requested {formatDate(request.createdAt?.slice(0, 10))}</small></div></div><div className="owner-record-actions"><StatusPill status={request.status} /><button type="button" className="btn btn-primary" disabled={savingId === request.id} onClick={() => respond(request.id, 'accepted')}>Accept</button><button type="button" className="btn btn-secondary" disabled={savingId === request.id} onClick={() => respond(request.id, 'rejected')}>Reject</button></div></article>; })}</div>}</PaginatedList> : <EmptyState title="No player requests yet" text="Requests for this turf stay private to this owner." />}</section>;
}

function mapRequestedPlayer(user = {}, id) {
  const profile = user.profile || {};
  return {
    id: String(user._id || user.id || id),
    firstName: profile.firstName || user.fullName?.split(' ')[0] || '',
    surname: profile.surname || user.fullName?.split(' ').slice(1).join(' ') || '',
    profileImage: profile.profileImage || '',
    age: profile.age || '',
    sportId: (profile.sports || [profile.sportId]).filter(Boolean).join(', '),
    mobile: user.phone || '',
    email: user.email || '',
    house: profile.house || '',
    street: profile.street || '',
    city: profile.city || '',
  };
}

function Players({ turf }) {
  const [players, setPlayers] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    let active = true;
    setLoading(true);
    setError('');
    turfPlayerRequestApi.listManaged({ turfId: turf.id, status: 'accepted' })
      .then((requests) => { if (active) setPlayers(requests.map((request) => mapRequestedPlayer(request.player, request.playerId))); })
      .catch((requestError) => { if (active) setError(requestError.message || 'Unable to load connected players.'); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [retry, turf.id]);
  return <section className="dashboard-block"><SectionHeading kicker="YOUR PLAYERS" title="PLAYERS CONNECTED TO THIS TURF." />{error && <p className="form-alert" role="alert">{error} <button type="button" className="text-button" onClick={() => setRetry((value) => value + 1)}>Retry</button></p>}{loading ? <p role="status">Loading connected players…</p> : players.length ? <PaginatedList items={players} pageSize={10} label="Connected player pages">{(pagePlayers) => <div className="owner-record-list">{pagePlayers.map((player) => <article className="owner-record" key={player.id}><div className="owner-player-record">{player.profileImage ? <img className="large-avatar profile-avatar-image" src={player.profileImage} alt={`${fullName(player)} profile`} /> : <span className="large-avatar">{fullName(player).slice(0, 2).toUpperCase()}</span>}<div><h3>{fullName(player)}</h3><p>{player.sportId} · {player.mobile} · {player.email}</p></div></div><StatusPill status="accepted" /></article>)}</div>}</PaginatedList> : <EmptyState title="No accepted players yet" text="Accepted player requests will appear here." />}</section>;
}

function Teams({ owner, turf, refresh }) {
  const [teams, setTeams] = useState([]);
  const [registrations, setRegistrations] = useState([]);
  const [teamsLoading, setTeamsLoading] = useState(true);
  const [teamsError, setTeamsError] = useState('');
  const [registrationsError, setRegistrationsError] = useState('');
  const [teamsRetry, setTeamsRetry] = useState(0);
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
    setRegistrationsError('');
    Promise.allSettled([teamApi.list(), registrationApi.list()]).then(([teamResult, registrationResult]) => {
      if (!active) return;
      if (teamResult.status === 'fulfilled') {
        setTeams(teamResult.value.filter((team) => team.turf?.id === turf.id));
      } else {
        setTeamsError(teamResult.reason?.message || 'Unable to load teams.');
      }
      if (registrationResult.status === 'fulfilled') {
        setRegistrations(registrationResult.value || []);
      } else {
        setRegistrations([]);
        setRegistrationsError(registrationResult.reason?.message || 'Unable to load team registrations.');
      }
    }).finally(() => {
      if (active) setTeamsLoading(false);
    });
    return () => { active = false; };
  }, [turf.id, teamsRetry]);
  const [editing, setEditing] = useState(null);
  const [formOpen, setFormOpen] = useState(false);
  const [form, setForm] = useState({
    name: '', sport: '', rosterFormatKey: '', teamFormation: '',
    description: '', logo: '', members: [],
    captainBankDetails: { bankName: '', accountNumber: '', ifscCode: '' },
  });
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
  const getTeamMembers = (team) => {
    if (Array.isArray(team.members)) return team.members;
    return [];
  };
  const blankTeam = () => ({
    name: '',
    sport: '',
    rosterFormatKey: '',
    teamFormation: '',
    description: '',
    logo: '',
    members: [],
    captainBankDetails: { bankName: '', accountNumber: '', ifscCode: '' },
  });
  const openCreate = () => {
    setEditing(null);
    setForm(blankTeam());
    setMemberSearch('');
    setFormError('');
    setFormOpen(true);
  };
  const edit = (team) => {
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
        turf: turf.id,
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
      const savedTeam = editing
        ? await teamApi.update(editing, payload)
        : await teamApi.create(payload);
      setTeams((current) => editing
        ? current.map((team) => team.id === savedTeam.id ? savedTeam : team)
        : [savedTeam, ...current]);
      setFormOpen(false);
      setEditing(null);
      setFormError('');
      setToast({ tone: 'success', title: editing ? 'Team updated successfully.' : 'Team created successfully.' });
      refresh();
    } catch (error) {
      setFormError(error.message || 'Unable to save this team.');
      setToast({ tone: 'danger', title: 'Team not saved', text: error.message || 'Unable to save this team.' });
    } finally {
      setSaving(false);
    }
  };
  const remove = async (team) => {
    if (!window.confirm(`Delete ${team.name}? Players will remain in their own profiles.`)) return;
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
    const duplicateCaptain = member.role === 'Captain' && form.members.some((item) => item.role === 'Captain' && item.id !== memberEditor);
    if (duplicateCaptain) {
      setMemberError('This team already has a captain. Update the existing captain before assigning another.');
      return;
    }
    const duplicatePerson = form.members.some((item) => (
      item.id !== memberEditor && ((member.email && item.email.toLowerCase() === member.email) || item.mobile === member.mobile)
    ));
    if (duplicatePerson) {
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
          ? { bankName: '', accountNumber: '', ifscCode: '' }
          : current.captainBankDetails,
      }));
      setToast({ tone: 'success', title: 'Player updated.' });
    } else {
      setForm((current) => ({ ...current, members: candidateMembers }));
      setToast({ tone: 'success', title: 'Player added.' });
    }
    setMemberEditor(null);
  };
  const removeMember = (member) => {
    if (!window.confirm(`Are you sure you want to remove ${member.name} from the team?`)) return;
    setForm((current) => ({
      ...current,
      members: current.members.filter((item) => item.id !== member.id),
      captainBankDetails: member.role === 'Captain'
        ? { bankName: '', accountNumber: '', ifscCode: '' }
        : current.captainBankDetails,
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

  return <section className="dashboard-block">
    <div className="section-action-row"><SectionHeading kicker="TEAM MANAGEMENT" title="BUILD TEAMS FOR YOUR GAMES." /><button type="button" className="btn btn-primary" onClick={openCreate}>Create Team</button></div>
    {teamsError && <p className="form-alert" role="alert">{teamsError} <button type="button" className="text-button" onClick={() => setTeamsRetry((value) => value + 1)}>Retry</button></p>}
    {registrationsError && <p className="form-alert" role="alert">{registrationsError} <button type="button" className="text-button" onClick={() => setTeamsRetry((value) => value + 1)}>Retry</button></p>}
    {teamsLoading && <p role="status">Loading teams…</p>}
    {formOpen && <div className="review-modal-backdrop"><article className="review-modal owner-edit-modal owner-team-form" role="dialog" aria-modal="true" aria-label="Owner team editor">
      <button type="button" className="popup-close-button modal-close" onClick={() => setFormOpen(false)} aria-label="Close" title="Close">×</button>
      <div className="owner-team-form-heading"><SectionHeading kicker={editing ? 'UPDATE YOUR TEAM' : 'NEW TEAM'} title={editing ? 'EDIT TEAM DETAILS.' : 'CREATE YOUR TEAM.'} /></div>
      <div className="owner-edit-grid">
        <label className="form-field"><span>Team Name<b>*</b></span><input value={form.name} onChange={(event) => setForm((current) => ({ ...current, name: event.target.value }))} placeholder="Enter team name" aria-invalid={Boolean(formError && !form.name.trim())} /></label>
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
        }}><option value="">{sportsLoading ? 'Loading sports…' : 'Select Game'}</option>{sportConfigurations.filter(({ active }) => active).map((item) => <option key={item.key} value={item.name}>{item.name}</option>)}</select></label>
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
      <div className="owner-team-members-heading"><div><SectionHeading kicker="TEAM ROSTER" title="TEAM PLAYERS." /><p>The captain must have an active Player account with verified email. Other teammates can be added as guests; their email is optional and does not need verification.</p></div><button type="button" className="btn btn-secondary" onClick={() => openMemberEditor()}>Add Team Player</button></div>
      {form.members.length > 0 && <label className="form-field team-roster-search"><span>Search team players</span><input type="search" value={memberSearch} onChange={(event) => setMemberSearch(event.target.value)} placeholder="Name, email, role or position" /></label>}
      {form.members.length ? <div className="owner-team-member-list">{form.members.filter((member) => `${member.name} ${member.email} ${member.playerRole} ${member.position}`.toLowerCase().includes(memberSearch.trim().toLowerCase())).map((member) => <article className="owner-team-member" key={member.id}><div><strong>{member.name}</strong><span>{member.mobile} · Age {member.age} · {member.email}</span><small>{member.lineupStatus || 'unassigned'}{member.playerRole ? ` · ${member.playerRole}` : ''}{member.position ? ` · ${member.position}` : ''}{member.specialization ? ` · ${member.specialization}` : ''}</small></div><span className={`status-pill ${member.role === 'Captain' ? 'status-approved' : ''}`}>{member.role.toUpperCase()}</span><div className="owner-record-actions"><button type="button" className="btn btn-secondary" onClick={() => openMemberEditor(member)}>Edit</button><button type="button" className="btn btn-secondary" onClick={() => removeMember(member)}>Remove</button></div></article>)}</div> : <EmptyState title="No players added yet" text="Use Add Team Player to build the roster." />}
      <div className="owner-captain-details">
        <SectionHeading kicker="TEAM LEAD" title="CAPTAIN DETAILS." />
        <div className="owner-captain-fields">
          {(() => {
            const captain = form.members.find((member) => member.role === 'Captain');
            return captain ? <>
              <DetailLine label="Captain Name" value={captain.name} />
              <DetailLine label="Captain Age" value={captain.age} />
              <DetailLine label="Captain Mobile Number" value={captain.mobile} />
              <DetailLine label="Captain Email ID" value={captain.email} />
            </> : <p className="form-section-note">No captain assigned yet. Add a team player and set their role to Captain.</p>;
          })()}
          <OwnerField
            label="Bank Name"
            value={form.captainBankDetails.bankName}
            onChange={(value) => setForm((current) => ({ ...current, captainBankDetails: { ...current.captainBankDetails, bankName: value } }))}
            placeholder="Enter bank name"
          />
          <OwnerField
            label="Account Number"
            type="text"
            value={form.captainBankDetails.accountNumber}
            onChange={(value) => setForm((current) => ({ ...current, captainBankDetails: { ...current.captainBankDetails, accountNumber: value.replace(/\D/g, '').slice(0, 18) } }))}
            placeholder="Enter account number (9–18 digits)"
            inputMode="numeric"
            maxLength={18}
          />
          <OwnerField
            label="IFSC Code"
            value={form.captainBankDetails.ifscCode}
            onChange={(value) => setForm((current) => ({ ...current, captainBankDetails: { ...current.captainBankDetails, ifscCode: value.replace(/[^a-z\d]/gi, '').toUpperCase().slice(0, 11) } }))}
            placeholder="e.g. SBIN0001234"
            maxLength={11}
          />
        </div>
      </div>
      <button type="button" className="btn btn-primary" onClick={save} disabled={saving}>{saving ? 'Saving…' : editing ? 'Update Team' : 'Submit Team'}</button>
    </article></div>}
    {!teamsLoading && !teamsError && (teams.length ? <PaginatedList items={teams} pageSize={8} label="Team pages">{(pageTeams) => <div className="team-grid">{pageTeams.map((team) => {
      const members = getTeamMembers(team);
      const captain = members.find((member) => member.role === 'Captain') || team.captainDetails;
      const hasActiveRegistration = registrations.some((registration) => (
        String(registration.team?._id || registration.team || registration.teamId || '') === String(team.id)
        && ['pending_payment', 'pending', 'confirmed', 'approved'].includes(registration.status)
      ));
      return <article className="team-card owner-team-card" key={team.id}><div className="owner-team-card-heading">{team.logo ? <img className="owner-team-logo" src={team.logo} alt={`${team.name} logo`} /> : <span className="owner-team-logo-placeholder">TEAM</span>}<div><span className="sport-chip">{team.sport}</span><h3>{team.name}</h3></div></div><p>{team.description || 'No description added.'}</p><small>{members.length} player(s) · Captain: {captain?.name || 'Not assigned'}</small><div className="owner-record-actions"><button type="button" className="btn btn-secondary" onClick={() => edit(team)}>View / Edit</button><button type="button" className="btn btn-secondary" onClick={() => remove(team)} disabled={hasActiveRegistration || Boolean(registrationsError)}>{hasActiveRegistration ? 'Active registration' : registrationsError ? 'Registrations unavailable' : 'Delete'}</button></div></article>;
    })}</div>}</PaginatedList> : !formOpen && <EmptyState title="No teams yet" text="Create a team for your turf and games." />)}
    {memberEditor !== null && <div className="review-modal-backdrop">
      <section className="review-modal owner-team-player-modal" role="dialog" aria-modal="true" aria-labelledby="owner-team-player-title">
        <button type="button" className="popup-close-button modal-close" onClick={() => setMemberEditor(null)} aria-label="Close" title="Close">×</button>
        <span className="section-kicker">TEAM ROSTER</span>
        <h2 id="owner-team-player-title">{memberEditor ? 'EDIT TEAM PLAYER' : 'ADD TEAM PLAYER'}</h2>
        <p className="form-section-note">Only the captain needs a verified Player account. Other teammates may be guest entries.</p>
        <div className="owner-team-player-fields">
          <OwnerField label="Player Name" value={memberForm.name} onChange={(value) => setMemberForm((current) => ({ ...current, name: value }))} placeholder="Enter player's full name" />
          <label className="form-field"><span>Mobile Number</span><input inputMode="numeric" maxLength={10} value={memberForm.mobile} onChange={(event) => setMemberForm((current) => ({ ...current, mobile: event.target.value.replace(/\D/g, '').slice(0, 10) }))} placeholder="10-digit mobile number" /></label>
          <label className="form-field"><span>Age</span><input type="number" min="1" max="120" value={memberForm.age} onChange={(event) => setMemberForm((current) => ({ ...current, age: event.target.value }))} placeholder="Enter age in years" /></label>
          <OwnerField label="Email ID" type="email" value={memberForm.email} onChange={(value) => setMemberForm((current) => ({ ...current, email: value }))} placeholder="player@example.com" />
          <label className="form-field"><span>Player Type / Role</span><select value={memberForm.role} onChange={(event) => setMemberForm((current) => ({ ...current, role: event.target.value }))}><option>Player</option><option>Captain</option></select></label>
          <label className="form-field"><span>Gender (for mixed events)</span><select value={memberForm.gender} onChange={(event) => setMemberForm((current) => ({ ...current, gender: event.target.value }))}><option value="">Not specified</option><option value="male">Male</option><option value="female">Female</option><option value="other">Other</option></select></label>
          {selectedTeamFormat && <>
            <label className="form-field"><span>Roster assignment</span><select value={memberForm.lineupStatus} onChange={(event) => setMemberForm((current) => ({ ...current, lineupStatus: event.target.value }))}><option value="starter">Starter</option>{selectedTeamFormat.substitutes !== undefined && <option value="substitute">Substitute</option>}<option value="reserve">Reserve</option></select></label>
            {selectedTeamFormat.roles?.length > 0 && <label className="form-field"><span>Sport-specific role</span><select value={memberForm.playerRole} onChange={(event) => setMemberForm((current) => ({ ...current, playerRole: event.target.value }))}><option value="">Select role</option>{selectedTeamFormat.roles.map((role) => <option key={role} value={role}>{role}</option>)}</select></label>}
            {selectedTeamFormat.positions?.length > 0 && <label className="form-field"><span>Position</span><select value={memberForm.position} onChange={(event) => setMemberForm((current) => ({ ...current, position: event.target.value }))}><option value="">Select position</option>{selectedTeamFormat.positions.map((position) => <option key={position} value={position}>{position}</option>)}</select></label>}
            {selectedTeamFormat.specializations?.length > 0 && <label className="form-field"><span>Specialization</span><select value={memberForm.specialization} onChange={(event) => setMemberForm((current) => ({ ...current, specialization: event.target.value }))}><option value="">Select specialization</option>{selectedTeamFormat.specializations.map((specialization) => <option key={specialization} value={specialization}>{specialization}</option>)}</select></label>}
          </>}
        </div>
        {memberError && <p className="inline-error" role="alert">{memberError}</p>}
        <div className="owner-team-player-actions"><button type="button" className="btn btn-secondary" onClick={() => setMemberEditor(null)}>Cancel</button><button type="button" className="btn btn-primary" onClick={saveMember}>{memberEditor ? 'Save Player' : 'Add Player'}</button></div>
      </section>
    </div>}
    <Toast toast={toast} onDismiss={() => setToast(null)} />
  </section>;
}

function OwnerTournaments({ turf, refresh, onNavigate }) {
  const [teams, setTeams] = useState([]);
  const [teamsLoading, setTeamsLoading] = useState(true);
  const [teamsError, setTeamsError] = useState('');
  const [teamsRetry, setTeamsRetry] = useState(0);
  const [tournaments, setTournaments] = useState([]);
  const [registrations, setRegistrations] = useState([]);
  const [tournamentDataLoading, setTournamentDataLoading] = useState(true);
  const [tournamentDataError, setTournamentDataError] = useState('');
  const [tournamentRetry, setTournamentRetry] = useState(0);
  const [availabilityByTournament, setAvailabilityByTournament] = useState({});
  const [teamEventByTournament, setTeamEventByTournament] = useState({});
  const [selectedEventKey, setSelectedEventKey] = useState('');
  const [availabilityLoading, setAvailabilityLoading] = useState(false);
  const [availabilityError, setAvailabilityError] = useState('');
  const [registering, setRegistering] = useState(null);
  const [step, setStep] = useState('team');
  const [teamId, setTeamId] = useState('');
  const [slotNumber, setSlotNumber] = useState('');
  const [teamLineup, setTeamLineup] = useState({ formation: '', participants: [] });
  const [availability, setAvailability] = useState({ slots: [], availableCount: 0, registrationOpen: false });
  const [toast, setToast] = useState(null);
  const [paymentProcessingId, setPaymentProcessingId] = useState('');
  const [paymentError, setPaymentError] = useState('');
  const [paymentNotice, setPaymentNotice] = useState('');
  const [submittingRegistration, setSubmittingRegistration] = useState(false);
  const [paymentReturnHandled, setPaymentReturnHandled] = useState(false);
  const registrationSubmissionLock = useRef(false);
  const paymentActionLock = useRef(false);
  useEffect(() => {
    let active = true;
    setTeamsLoading(true);
    setTeamsError('');
    teamApi.list().then((items) => {
      if (active) setTeams(items.filter((team) => team.turf?.id === turf.id));
    }).catch((error) => {
      if (active) setTeamsError(error.message || 'Unable to load teams for tournament registration.');
    }).finally(() => {
      if (active) setTeamsLoading(false);
    });
    return () => { active = false; };
  }, [turf.id, teamsRetry]);
  useEffect(() => {
    let active = true;
    setTournamentDataLoading(true);
    setTournamentDataError('');
    const loadTournamentPages = async () => {
      const firstPage = await tournamentApi.listPage({ page: 1, limit: 100 });
      const items = [...(firstPage.tournaments || [])];
      for (let page = 2; page <= (firstPage.pagination?.pages || 1); page += 1) {
        const nextPage = await tournamentApi.listPage({ page, limit: 100 });
        items.push(...(nextPage.tournaments || []));
      }
      return items.map(adaptTournament);
    };
    Promise.allSettled([loadTournamentPages(), registrationApi.list()])
      .then(([tournamentResult, registrationResult]) => {
        if (!active) return;
        const errors = [];
        if (tournamentResult.status === 'fulfilled') {
          setTournaments(tournamentResult.value.filter(isTournamentCurrentlyVisible)
            .sort((first, second) => String(first.date).localeCompare(String(second.date))));
        } else {
          setTournaments([]);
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
      .finally(() => { if (active) setTournamentDataLoading(false); });
    return () => { active = false; };
  }, [turf.id, tournamentRetry]);
  useEffect(() => {
    if (tournamentDataLoading || paymentReturnHandled) return;
    const returnUrl = new URL(window.location.href);
    if (returnUrl.searchParams.get('paymentReturn') !== '1') {
      setPaymentReturnHandled(true);
      return;
    }

    const registrationId = returnUrl.searchParams.get('registrationId');
    returnUrl.searchParams.delete('paymentReturn');
    returnUrl.searchParams.delete('registrationId');
    window.history.replaceState(
      window.history.state,
      '',
      `${returnUrl.pathname}${returnUrl.search}${returnUrl.hash}`,
    );
    setPaymentReturnHandled(true);
    if (!registrationId) {
      setPaymentError('The payment return did not include a registration reference.');
      return;
    }

    paymentActionLock.current = true;
    setPaymentProcessingId(registrationId);
    setPaymentError('');
    setPaymentNotice('');
    (async () => {
      try {
        const { result, clearError } = await verifyPendingTournamentPayment({
          registrationId,
          verifyPayment: paymentApi.verify,
        });
        if (clearError) {
          setPaymentError(clearError.message || 'Payment was verified, but its saved reference could not be cleared.');
        }
        setPaymentNotice(result.verified
          ? 'Tournament payment confirmed.'
          : `Payment status is ${result.status || 'pending'}. You can retry from this registration.`);
        setRegistrations((await registrationApi.list()) || []);
      } catch (verificationError) {
        setPaymentError(verificationError.message || 'Unable to verify the returned payment.');
      } finally {
        paymentActionLock.current = false;
        setPaymentProcessingId('');
      }
    })();
  }, [paymentReturnHandled, tournamentDataLoading, tournamentRetry, turf.id]);
  useEffect(() => {
    let active = true;
    if (!tournaments.length) {
      setAvailabilityByTournament({});
      setAvailabilityError('');
      setAvailabilityLoading(false);
      return undefined;
    }
    setAvailabilityLoading(true);
    setAvailabilityError('');
    const teamEvents = tournaments.map((tournament) => ({
      tournament,
      event: tournament.events?.find(({ registrationType }) => registrationType === 'Team') || null,
    })).filter(({ tournament, event }) => event || !tournament.events?.length);
    Promise.allSettled(teamEvents.map(async ({ tournament, event }) => [
      `${tournament.id}:${event?.key || 'default'}`,
      await registrationApi.availability(tournament.id, event?.key),
    ])).then((results) => {
      if (!active) return;
      const nextAvailability = {};
      const errors = [];
      results.forEach((result, index) => {
        if (result.status === 'fulfilled') nextAvailability[result.value[0]] = result.value[1];
        else errors.push(result.reason?.message || `Unable to load availability for ${teamEvents[index].tournament.name}.`);
      });
      setAvailabilityByTournament(nextAvailability);
      setAvailabilityError(errors.join(' '));
    }).finally(() => { if (active) setAvailabilityLoading(false); });
    return () => { active = false; };
  }, [tournaments, tournamentRetry]);
  const selectedTeam = teams.find((team) => team.id === teamId);
  const registeringEvent = registering?.events?.find((event) => event.key === selectedEventKey) || null;
  const eventFormat = registeringEvent?.configurationSnapshot?.format || {};
  useEffect(() => {
    if (!selectedTeam) {
      setTeamLineup({ formation: '', participants: [] });
      return;
    }
    const expectedStarters = Number(
      eventFormat.startingPlayers
      || (eventFormat.registrationType === 'Team' || registeringEvent?.eventType === 'relay'
        ? eventFormat.minimumPlayers
        : 0)
    );
    setTeamLineup({
      formation: selectedTeam.teamFormation || eventFormat.formations?.[0]?.name || '',
      participants: (selectedTeam.members || []).map((member, index) => ({
        id: member.id,
        status: member.lineupStatus
          ? member.lineupStatus === 'starter' ? 'starter' : 'reserve'
          : index < expectedStarters ? 'starter' : 'reserve',
        role: member.playerRole || '',
        position: member.position || '',
        specialization: member.specialization || '',
        ...(registeringEvent?.eventType === 'relay' && index < expectedStarters ? { relayOrder: index + 1 } : {}),
      })),
    });
  }, [registeringEvent?.key, selectedTeam?.id, teams]);
  const fee = registering
    ? getConfiguredTournamentFeeAmount(registeringEvent?.entryFee ?? registering.entryFee) || 0
    : 0;
  const selectTeamEvent = async (tournament, eventKey) => {
    setTeamEventByTournament((current) => ({ ...current, [tournament.id]: eventKey }));
    setAvailabilityLoading(true);
    try {
      const slots = await registrationApi.availability(tournament.id, eventKey);
      setAvailabilityByTournament((current) => ({ ...current, [`${tournament.id}:${eventKey}`]: slots }));
      setAvailabilityError('');
    } catch (error) {
      setAvailabilityError(error.message || `Unable to load availability for ${tournament.name}.`);
    } finally {
      setAvailabilityLoading(false);
    }
  };

  const openRegistration = async (tournament, eventKey) => {
    const event = tournament.events?.find((item) => item.key === eventKey) || null;
    if (event ? event.registrationType !== 'Team' : getTournamentRegistrationType(tournament) !== 'Team') {
      setToast({ tone: 'warn', title: 'Team registration unavailable', text: 'This tournament accepts individual players, not turf teams.' });
      return;
    }
    if (getConfiguredTournamentFeeAmount(event?.entryFee ?? tournament.entryFee) === null) {
      setToast({ tone: 'warn', title: 'Registration fee unavailable', text: 'This tournament needs a valid registration fee before teams can register.' });
      return;
    }
    let slots;
    try {
      slots = await registrationApi.availability(tournament.id, event?.key);
      setAvailabilityByTournament((current) => ({ ...current, [`${tournament.id}:${event?.key || 'default'}`]: slots }));
    } catch (error) {
      setToast({ tone: 'danger', title: 'Unable to check slots', text: error.message || 'Tournament availability could not be loaded.' });
      return;
    }
    if (!slots.registrationOpen) {
      setToast({ tone: 'warn', title: 'Registration closed', text: 'Tournament registration is closed.' });
      return;
    }
    if (slots.availableCount === 0) {
      setToast({ tone: 'warn', title: 'Tournament full', text: 'Tournament registration is full.' });
      return;
    }
    setRegistering(tournament);
    setSelectedEventKey(event?.key || '');
    setAvailability(slots);
    setSlotNumber(String(slots.slots.find((slot) => slot.available)?.slotNumber || ''));
    setTeamId('');
    setStep('team');
  };
  const submitRegistration = async () => {
    if (!registering || !selectedTeam || registrationSubmissionLock.current) return;
    registrationSubmissionLock.current = true;
    setSubmittingRegistration(true);
    setPaymentError('');
    setPaymentNotice('');
    let registrationSaved = false;
    try {
      const latest = await registrationApi.availability(registering.id, selectedEventKey);
      setAvailability(latest);
      if (!latest.registrationOpen || !latest.slots.some((slot) => slot.slotNumber === Number(slotNumber) && slot.available)) {
        setToast({ tone: 'warn', title: 'Slot unavailable', text: latest.registrationOpen ? 'That slot is no longer available. Select another slot.' : 'Tournament registration is closed.' });
        setAvailabilityByTournament((current) => ({ ...current, [`${registering.id}:${selectedEventKey || 'default'}`]: latest }));
        setSlotNumber(String(latest.slots.find((slot) => slot.available)?.slotNumber || ''));
        return;
      }
      const saved = await registrationApi.create({
        tournament: registering.id,
        ...(registeringEvent ? { eventKey: registeringEvent.key } : {}),
        teamId: selectedTeam.id,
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
        participantCount: selectedTeam.members?.length || 1,
        slotNumber: Number(slotNumber),
        registrationType: 'Team',
      });
      setRegistrations((current) => [saved, ...current]);
      registrationSaved = true;
      setAvailabilityByTournament((current) => ({ ...current, [`${registering.id}:${selectedEventKey || 'default'}`]: latest }));
      setRegistering(null);
      setStep('team');
      refresh();
      const registrationId = String(saved?._id || saved?.id || '');
      if (!registrationId) {
        throw new Error('Registration was saved, but its payment reference is missing.');
      }
      if (registrationRequiresTournamentPayment(saved)) {
        setToast({ tone: 'success', title: 'Team registration submitted', text: 'Opening secure Cashfree checkout.' });
        const returnUrl = buildPaymentReturnUrl(
          registrationId,
          window.location.origin,
          route('/turf-owner/dashboard'),
        );
        paymentActionLock.current = true;
        setPaymentProcessingId(registrationId);
        try {
          await startTournamentCheckout({
            registrationId,
            returnUrl,
            initiatePayment: (id, url) => paymentApi.initiate({ registrationId: id, returnUrl: url }),
          });
          setPaymentNotice('If checkout was closed, use Pay now or Check payment below.');
        } catch (checkoutError) {
          setPaymentError(`Registration was saved, but checkout could not start: ${checkoutError.message}`);
          setToast({ tone: 'danger', title: 'Payment checkout unavailable', text: 'Your registration is saved. Use Pay now to retry.' });
        } finally {
          paymentActionLock.current = false;
          setPaymentProcessingId('');
        }
      } else {
        setPaymentNotice('Team registration saved. No payment is required.');
        setToast({ tone: 'success', title: 'Team registration submitted', text: 'No payment is required for this registration.' });
      }
    } catch (error) {
      if (registrationSaved) {
        setPaymentError(error.message || 'Registration was saved, but payment could not be started.');
        setToast({ tone: 'danger', title: 'Registration saved', text: error.message || 'Payment could not be started.' });
      } else {
        setToast({ tone: 'danger', title: 'Registration not submitted', text: error.message || 'Unable to submit this team registration.' });
      }
      if (!registrationSaved && /slot|full|registration is closed/i.test(error.message || '')) {
        try {
          const refreshedAvailability = await registrationApi.availability(registering.id, selectedEventKey);
          setAvailability(refreshedAvailability);
          setAvailabilityByTournament((current) => ({ ...current, [`${registering.id}:${selectedEventKey || 'default'}`]: refreshedAvailability }));
          setSlotNumber(String(refreshedAvailability.slots.find((slot) => slot.available)?.slotNumber || ''));
        } catch (availabilityError) {
          setToast({ tone: 'danger', title: 'Availability not refreshed', text: availabilityError.message || 'Unable to refresh tournament availability.' });
        }
      }
    } finally {
      registrationSubmissionLock.current = false;
      setSubmittingRegistration(false);
    }
  };
  const payForRegistration = async (registration) => {
    if (paymentActionLock.current) return;
    const registrationId = String(registration._id || registration.id || '');
    if (!registrationId) {
      setPaymentError('This registration is missing its payment reference.');
      return;
    }
    paymentActionLock.current = true;
    setPaymentProcessingId(registrationId);
    setPaymentError('');
    setPaymentNotice('');
    try {
      const returnUrl = buildPaymentReturnUrl(
        registrationId,
        window.location.origin,
        route('/turf-owner/dashboard'),
      );
      await startTournamentCheckout({
        registrationId,
        returnUrl,
        initiatePayment: (id, url) => paymentApi.initiate({ registrationId: id, returnUrl: url }),
      });
      setPaymentNotice('If checkout was closed, use Check payment to confirm its status.');
    } catch (checkoutError) {
      setPaymentError(checkoutError.message || 'Unable to start tournament payment.');
    } finally {
      paymentActionLock.current = false;
      setPaymentProcessingId('');
    }
  };
  const verifyRegistrationPayment = async (registration) => {
    if (paymentActionLock.current) return;
    const registrationId = String(registration._id || registration.id || '');
    paymentActionLock.current = true;
    setPaymentProcessingId(registrationId);
    setPaymentError('');
    setPaymentNotice('');
    try {
      const { result, clearError } = await verifyPendingTournamentPayment({
        registrationId,
        verifyPayment: paymentApi.verify,
      });
      if (clearError) {
        setPaymentError(clearError.message || 'Payment was verified, but its saved reference could not be cleared.');
      }
      setPaymentNotice(result.verified
        ? 'Tournament payment confirmed.'
        : `Payment status is ${result.status || 'pending'}.`);
      setRegistrations((await registrationApi.list()) || []);
    } catch (verificationError) {
      setPaymentError(verificationError.message || 'Unable to verify tournament payment.');
    } finally {
      paymentActionLock.current = false;
      setPaymentProcessingId('');
    }
  };
  const registrationsAwaitingPayment = registrations.filter((registration) => (
    Number(registration.feeAmountMinor) > 0
    && ['pending_payment', 'pending'].includes(registration.status)
    && !['paid', 'free', 'refunded'].includes(registration.paymentStatus)
    && !registration.partnerConfirmations?.some(({ status }) => status !== 'confirmed')
  ));

  return <section className="dashboard-block owner-tournaments">
    <SectionHeading kicker="UPCOMING TOURNAMENTS" title="REGISTER YOUR TEAM." />
    {paymentError && <p className="form-alert" role="alert">{paymentError}</p>}
    {paymentNotice && <p className="form-alert" role="status">{paymentNotice}</p>}
    {teamsError && <p className="form-alert" role="alert">{teamsError} <button type="button" className="text-button" onClick={() => setTeamsRetry((value) => value + 1)}>Retry</button></p>}
    {tournamentDataError && <p className="form-alert" role="alert">{tournamentDataError} <button type="button" className="text-button" onClick={() => setTournamentRetry((value) => value + 1)}>Retry</button></p>}
    {availabilityError && <p className="form-alert" role="alert">{availabilityError} <button type="button" className="text-button" onClick={() => setTournamentRetry((value) => value + 1)}>Retry</button></p>}
    {teamsLoading && <p role="status">Loading teams…</p>}
    {tournamentDataLoading ? <p role="status">Loading tournaments…</p> : tournaments.length ? <PaginatedList items={tournaments} pageSize={8} label="Tournament pages">{(pageTournaments) => <div className="owner-tournament-grid">{pageTournaments.map((tournament) => {
      const eligibleTeams = teams.filter((team) => String(team.sport || '').toLowerCase() === String(tournament.sport || '').toLowerCase());
      const teamEvents = tournament.events?.filter(({ registrationType }) => registrationType === 'Team') || [];
      const defaultTeamEvent = teamEvents.find(({ key }) => key === teamEventByTournament[tournament.id]) || teamEvents[0] || null;
      const registeredIds = new Set(registrations.filter((registration) => (
        String(registration.tournament?._id || registration.tournament) === String(tournament.id)
        && (registration.eventKey || 'default') === (defaultTeamEvent?.key || 'default')
        && ['pending_payment', 'pending', 'confirmed', 'approved'].includes(registration.status)
      )).map((registration) => String(registration.team?._id || registration.team || registration.teamId || '')));
      const available = availabilityByTournament[`${tournament.id}:${defaultTeamEvent?.key || 'default'}`];
      const isTeamTournament = teamEvents.length > 0 || !tournament.events?.length && getTournamentRegistrationType(tournament) === 'Team';
      const tournamentFee = getConfiguredTournamentFeeAmount(defaultTeamEvent?.entryFee ?? tournament.entryFee);
      const feeConfigured = tournamentFee !== null;
      const open = isTeamTournament && feeConfigured && Boolean(available?.registrationOpen) && available?.availableCount > 0;
      const endDate = tournament.registrationDeadline || tournament.registrationStart || tournament.date;
      const eventDate = tournament.dateLabel || tournament.date;
      const alreadyRegisteredTeams = eligibleTeams.filter((team) => registeredIds.has(team.id));
      return <article className="owner-tournament-card" key={tournament.id}>
        <div className="owner-tournament-art">
          <span aria-hidden="true">TOURNAMENT</span>
          {tournament.image && <img className="owner-tournament-image" src={tournament.image} alt={`${tournament.name} tournament`} loading="lazy" onError={(event) => { event.currentTarget.hidden = true; }} />}
        </div>
        <div className="owner-tournament-card-content">
          <span className="sport-chip">{tournament.sport}</span>
          <h3>{tournament.name}</h3>
          <div className="owner-tournament-facts">
            <span><strong>Date</strong>{formatDate(eventDate)}</span>
            <span><strong>Venue</strong>{tournament.venueName || 'Venue to be announced'}</span>
            <span><strong>{defaultTeamEvent ? defaultTeamEvent.name : 'Team fee'}</strong>{tournamentFee === null ? 'Not configured' : `₹${formatTournamentFeeAmount(tournamentFee)} per team`}</span>
            <span><strong>Deadline</strong>{formatDate(endDate)}</span>
            <span><strong>Available slots</strong>{availabilityLoading && !available ? 'Loading…' : available ? available.availableCount : 'Unavailable'}</span>
          </div>
          {teamEvents.length > 1 && <label className="form-field owner-team-select"><span>Team event</span><select value={defaultTeamEvent?.key || ''} onChange={(event) => selectTeamEvent(tournament, event.target.value)}>{teamEvents.map((event) => <option key={event.key} value={event.key}>{event.name}</option>)}</select></label>}
          {!open && <span className="status-pill status-cancelled">{!isTeamTournament ? 'Individual Registration' : !feeConfigured ? 'Fee Not Configured' : available && available.availableCount === 0 ? 'Full' : available ? 'Registration Closed' : 'Availability Unavailable'}</span>}
          {eligibleTeams.length ? <>
            <small>{eligibleTeams.length} game-matched team(s)</small>
            {alreadyRegisteredTeams.length > 0 && <small>Already registered: {alreadyRegisteredTeams.map((team) => team.name).join(', ')}</small>}
            <div className="owner-tournament-action"><button type="button" className="btn btn-primary" onClick={() => openRegistration(tournament, defaultTeamEvent?.key)} disabled={teamsLoading || Boolean(teamsError) || tournamentDataLoading || Boolean(tournamentDataError) || availabilityLoading || !open || alreadyRegisteredTeams.length === eligibleTeams.length}>{alreadyRegisteredTeams.length === eligibleTeams.length ? 'Already Registered' : teamsLoading ? 'Loading Teams' : availabilityLoading && !available ? 'Checking Availability' : !available ? 'Availability Unavailable' : !open ? 'Registration Unavailable' : 'Register Team'}</button></div>
          </> : isTeamTournament
            ? <div className="owner-tournament-action"><button type="button" className="btn btn-primary" onClick={() => onNavigate('Teams')} disabled={teamsLoading || Boolean(teamsError)}>Create Matching Team</button></div>
            : <p className="owner-no-eligible-team">This tournament accepts individual player registrations.</p>}
        </div>
      </article>;
    })}</div>}</PaginatedList> : !tournamentDataError && <EmptyState title="No upcoming tournaments" text="Published tournaments will appear here when they are available." />}
    {registrationsAwaitingPayment.length > 0 && <section className="owner-form-panel">
      <SectionHeading kicker="REGISTRATION PAYMENTS" title="CHECK YOUR TEAM REGISTRATIONS." />
      <div className="owner-record-list">
        {registrationsAwaitingPayment.map((registration) => {
          const registrationId = String(registration._id || registration.id || '');
          return <article className="owner-record" key={registrationId}>
            <div>
              <h3>{registration.tournament?.name || 'Tournament registration'}</h3>
              <p>{registration.team?.name || registration.teamName || 'Team'} · {registration.eventName || 'Team event'}</p>
              <small>Payment: {registration.paymentStatus || 'pending'} · ₹{formatTournamentFeeAmount(Number(registration.feeAmountMinor) / 100)}</small>
            </div>
            <div className="owner-record-actions">
              <StatusPill status={registration.paymentStatus || 'pending'} />
              <button
                type="button"
                className="btn btn-primary"
                disabled={Boolean(paymentProcessingId) || submittingRegistration}
                onClick={() => payForRegistration(registration)}
              >{paymentProcessingId === registrationId ? 'Opening checkout…' : 'Pay now'}</button>
              <button
                type="button"
                className="btn btn-secondary"
                disabled={Boolean(paymentProcessingId) || submittingRegistration}
                onClick={() => verifyRegistrationPayment(registration)}
              >{paymentProcessingId === registrationId ? 'Checking…' : 'Check payment'}</button>
            </div>
          </article>;
        })}
      </div>
    </section>}
    {registering && <div className="review-modal-backdrop">
      <section className="review-modal owner-registration-modal" role="dialog" aria-modal="true" aria-labelledby="owner-registration-title">
        <button type="button" className="popup-close-button modal-close" onClick={() => setRegistering(null)} aria-label="Close" title="Close">×</button>
        <span className="section-kicker">{step === 'team' ? 'STEP 1 OF 2 · SELECT YOUR TEAM' : 'STEP 2 OF 2 · PAYMENT'}</span>
        <h2 id="owner-registration-title">{registering.name}</h2>
        {step === 'team' ? <>
          <div className="owner-registration-summary">
            <DetailLine label="Tournament game" value={registering.sport} />
            <DetailLine label="Registration fee" value={`₹${formatTournamentFeeAmount(fee)} per team`} />
            <DetailLine label="Registration" value={`${availability.availableCount} slot(s) available`} />
          </div>
          <label className="form-field owner-team-select">
            <span>Select Team</span>
            <select value={teamId} onChange={(event) => setTeamId(event.target.value)}>
              <option value="">Select eligible team</option>
              {teams.filter((team) => String(team.sport || '').toLowerCase() === String(registering.sport || '').toLowerCase()).map((team) => <option key={team.id} value={team.id} disabled={registrations.some((registration) => String(registration.tournament?._id || registration.tournament) === String(registering.id) && String(registration.team?._id || registration.team || registration.teamId || '') === String(team.id) && ['pending_payment', 'pending', 'confirmed', 'approved'].includes(registration.status))}>{team.name}</option>)}
            </select>
          </label>
          {selectedTeam && <article className="owner-team-preview">
            {selectedTeam.logo ? <img src={selectedTeam.logo} alt={`${selectedTeam.name} logo`} /> : <span className="owner-team-logo-placeholder">TEAM</span>}
            <div><strong>{selectedTeam.name}</strong><span>{selectedTeam.sport} · {selectedTeam.members?.length || selectedTeam.memberIds?.length || 0} player(s)</span><span>Captain: {selectedTeam.captainDetails?.name || selectedTeam.captain || 'Not assigned'}</span></div>
          </article>}
          <TeamLineupEditor
            team={selectedTeam}
            format={eventFormat}
            eventType={registeringEvent?.eventType}
            lineup={teamLineup}
            onChange={setTeamLineup}
          />
          <label className="form-field owner-team-select">
            <span>Available Slot</span>
            <select value={slotNumber} onChange={(event) => setSlotNumber(event.target.value)}>
              <option value="">Select available slot</option>
              {availability.slots.filter((slot) => slot.available).map((slot) => <option key={slot.slotNumber} value={slot.slotNumber}>{slot.label}</option>)}
            </select>
          </label>
          <div className="owner-registration-actions">
            <button type="button" className="btn btn-secondary" onClick={() => setRegistering(null)}>Cancel</button>
            <button type="button" className="btn btn-primary" disabled={!selectedTeam || !slotNumber} onClick={() => setStep('payment')}>Continue to Payment</button>
          </div>
        </> : <>
          <div className="owner-payment-preview">
            <div><strong>{registering.name}</strong><p>{selectedTeam?.name} · {selectedTeam?.sport}</p><strong>Registration Fee: ₹{formatTournamentFeeAmount(fee)} per team</strong><p>{fee > 0 ? 'After saving, you will continue to secure Cashfree checkout. Payment status is verified by CLIFT.' : 'No payment is required for this registration.'}</p></div>
          </div>
          <div className="owner-registration-actions">
            <button type="button" className="btn btn-secondary" onClick={() => setStep('team')}>Back</button>
            <button type="button" className="btn btn-primary" disabled={submittingRegistration} onClick={submitRegistration}>{submittingRegistration ? 'Saving registration…' : fee > 0 ? 'Submit and Pay Securely' : 'Submit Free Registration'}</button>
          </div>
        </>}
      </section>
    </div>}
    <Toast toast={toast} onDismiss={() => setToast(null)} />
  </section>;
}

function Availability({ state, owner, turf }) {
  const [form, setForm] = useState({ sport: turf.sports[0] || 'Cricket', date: '', fromTime: '', toTime: '', reason: '' });
  const [slots, setSlots] = useState([]);
  const [schedule, setSchedule] = useState(() => Array.from({ length: 7 }, (_, dayOfWeek) => ({
    dayOfWeek, openingTime: '09:00', closingTime: '22:00', active: false,
  })));
  const [loading, setLoading] = useState(true);
  const [scheduleLoaded, setScheduleLoaded] = useState(false);
  const [saving, setSaving] = useState(false);
  const [scheduleSaving, setScheduleSaving] = useState(false);
  const [scheduleMessage, setScheduleMessage] = useState('');
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  const days = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  useEffect(() => {
    let active = true;
    setLoading(true);
    setScheduleLoaded(false);
    setError('');
    turfApi.getManaged(turf.id).then((managed) => {
      if (active) {
        setSlots((managed.blockedSlots || []).map((slot) => ({ ...slot, id: String(slot._id || slot.id) })));
        const configured = new Map((managed.availability || []).map((entry) => [entry.dayOfWeek, entry]));
        setSchedule(Array.from({ length: 7 }, (_, dayOfWeek) => ({
          dayOfWeek,
          openingTime: configured.get(dayOfWeek)?.openingTime || '09:00',
          closingTime: configured.get(dayOfWeek)?.closingTime || '22:00',
          active: configured.get(dayOfWeek)?.active || false,
        })));
        setScheduleLoaded(true);
      }
    }).catch((loadError) => {
      if (active) setError(loadError.message || 'Unable to load turf availability.');
    }).finally(() => {
      if (active) setLoading(false);
    });
    return () => { active = false; };
  }, [turf.id, retry]);
  useEffect(() => {
    setForm((current) => ({ ...current, sport: turf.sports[0] || 'Cricket' }));
  }, [turf.id, turf.sports]);
  const save = async () => {
    if (!form.date || !form.fromTime || !form.toTime || form.toTime <= form.fromTime) {
      setError('Choose a date and a valid time range.');
      return;
    }
    setSaving(true);
    setError('');
    try {
      const slot = await turfApi.addBlockedSlot(turf.id, form);
      setSlots((current) => [...current, { ...slot, id: String(slot._id || slot.id) }]);
      setForm((current) => ({ ...current, date: '', fromTime: '', toTime: '', reason: '' }));
    } catch (saveError) {
      setError(saveError.message || 'Unable to add this unavailable slot.');
    } finally {
      setSaving(false);
    }
  };
  const remove = async (slotId) => {
    if (!window.confirm('Delete this unavailable slot?')) return;
    setError('');
    try {
      await turfApi.removeBlockedSlot(turf.id, slotId);
      setSlots((current) => current.filter((item) => item.id !== slotId));
    } catch (removeError) {
      setError(removeError.message || 'Unable to remove this unavailable slot.');
    }
  };
  const saveSchedule = async () => {
    setScheduleSaving(true);
    setScheduleMessage('');
    setError('');
    try {
      const result = await turfApi.updateAvailability(turf.id, schedule);
      if (result.turf) {
        setScheduleMessage('Weekly opening hours saved.');
      }
    } catch (saveError) {
      setError(saveError.message || 'Unable to save weekly opening hours.');
    } finally {
      setScheduleSaving(false);
    }
  };
  return <section className="dashboard-block">
    <SectionHeading kicker="AVAILABILITY" title="PROTECT THE TIME SLOTS YOU CONTROL." />
    {error && <p className="form-alert" role="alert">{error} <button type="button" className="text-button" onClick={() => setRetry((value) => value + 1)}>Retry</button></p>}
    {scheduleMessage && <p className="form-success" role="status">{scheduleMessage}</p>}
    <article className="owner-form-panel">
      <SectionHeading kicker="WEEKLY HOURS" title="SET YOUR REGULAR BOOKING HOURS." />
      <p className="form-section-note">Selected hours determine when customers can request bookings. Inactive days will be unavailable.</p>
      {loading ? <p role="status">Loading weekly hours…</p> : <div className="owner-record-list">{schedule.map((entry) => (
        <div className="owner-edit-grid" key={entry.dayOfWeek}>
          <label className="form-field"><span>{days[entry.dayOfWeek]}</span><input type="checkbox" checked={entry.active} onChange={(event) => setSchedule((current) => current.map((item) => item.dayOfWeek === entry.dayOfWeek ? { ...item, active: event.target.checked } : item))} /></label>
          <OwnerField label="Opens" type="time" value={entry.openingTime} onChange={(value) => setSchedule((current) => current.map((item) => item.dayOfWeek === entry.dayOfWeek ? { ...item, openingTime: value } : item))} />
          <OwnerField label="Closes" type="time" value={entry.closingTime} onChange={(value) => setSchedule((current) => current.map((item) => item.dayOfWeek === entry.dayOfWeek ? { ...item, closingTime: value } : item))} />
        </div>
      ))}</div>}
      <button type="button" className="btn btn-primary" onClick={saveSchedule} disabled={!scheduleLoaded || scheduleSaving}>{scheduleSaving ? 'Saving…' : 'Save Weekly Hours'}</button>
    </article>
    <article className="owner-form-panel">
      <SectionHeading kicker="BLOCKED SLOTS" title="ADD A ONE-TIME UNAVAILABLE PERIOD." />
      <div className="owner-edit-grid">
        <label className="form-field"><span>Game / Sport</span><select value={form.sport} onChange={(event) => setForm({ ...form, sport: event.target.value })}>{turf.sports.map((sport) => <option key={sport}>{sport}</option>)}</select></label>
        <OwnerField label="Date" type="date" value={form.date} onChange={(value) => setForm({ ...form, date: value })} />
        <OwnerField label="From Time" type="time" value={form.fromTime} onChange={(value) => setForm({ ...form, fromTime: value })} />
        <OwnerField label="To Time" type="time" value={form.toTime} onChange={(value) => setForm({ ...form, toTime: value })} />
        <OwnerField label="Reason" value={form.reason} onChange={(value) => setForm({ ...form, reason: value })} />
      </div>
      <button type="button" className="btn btn-primary" onClick={save} disabled={loading || saving}>{saving ? 'Saving…' : 'Add Unavailable Slot'}</button>
    </article>
    {loading ? <p role="status">Loading unavailable slots…</p> : slots.length ? <PaginatedList items={slots} pageSize={10} label="Unavailable slot pages">{(pageSlots) => <div className="owner-record-list">{pageSlots.map((slot) => <article className="owner-record" key={slot.id}><div><h3>{slot.sport} · {formatDate(slot.date)}</h3><p>{slot.fromTime} to {slot.toTime}</p><small>{slot.reason || 'Owner blocked slot'}</small></div><button type="button" className="btn btn-secondary" onClick={() => remove(slot.id)}>Delete</button></article>)}</div>}</PaginatedList> : <EmptyState title="No manual unavailable slots" text="Add sport-specific unavailable times above." />}
  </section>;
}

function OwnerDashboardMessage({ logout, message, retry }) {
  return <div className="dashboard-empty owner-dashboard-message" role="status">
    <strong>{message}</strong>
    <div className="owner-record-actions">
      {retry && <button type="button" className="btn btn-secondary" onClick={retry}>Retry</button>}
      <button type="button" className="btn btn-primary" onClick={logout}>Logout</button>
    </div>
  </div>;
}

function OwnerAccessMessage({ logout }) { return <div className="player-app"><GlobalHeader /><main className="registration-main container"><div className="registration-heading"><span className="section-kicker">ACCOUNT ACCESS</span><h1>OWNER DASHBOARD UNAVAILABLE.</h1><p>Log in with a turf owner account to manage a venue.</p><button type="button" className="btn btn-primary" onClick={() => { logout(); }}>Go to Login</button></div></main></div>; }
function SectionHeading({ kicker, title }) { return <div className="dashboard-section-heading"><span className="section-kicker">{kicker}</span><h2>{title}</h2></div>; }
function DetailGroup({ title, children }) { return <section className="detail-group"><h3>{title}</h3>{children}</section>; }
function DetailLine({ label, value }) { return <div className="detail-line"><span>{label}</span><strong>{value || 'Not provided'}</strong></div>; }
function ActivityLine({ label, value, onClick }) { return <button type="button" className="activity-line" onClick={onClick}><span>{label}</span><strong>{value}</strong></button>; }
function OwnerField({ label, type = 'text', value, onChange, placeholder, inputMode, maxLength, readOnly = false }) { const fieldPlaceholder = readOnly || ['date', 'time'].includes(type) ? '' : placeholder || `Enter ${label.toLowerCase()}`; return <label className="form-field"><span>{label}</span><input type={type} value={value} onChange={(event) => onChange?.(event.target.value)} placeholder={fieldPlaceholder} inputMode={inputMode} maxLength={maxLength} readOnly={readOnly} /></label>; }

function OwnerQrUpload({ label, value, onChange }) {
  const upload = async (file) => {
    if (!file) return;
    if (!file.type.startsWith('image/')) {
      throw new Error('Choose a valid image file.');
    }
    const dataUrl = await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        const image = new Image();
        image.onload = () => {
          const scale = Math.min(1, 900 / Math.max(image.width, image.height));
          const canvas = document.createElement('canvas');
          canvas.width = Math.max(1, Math.round(image.width * scale));
          canvas.height = Math.max(1, Math.round(image.height * scale));
          const context = canvas.getContext('2d');
          if (!context) {
            reject(new Error('Image processing is unavailable.'));
            return;
          }
          context.drawImage(image, 0, 0, canvas.width, canvas.height);
          resolve(canvas.toDataURL('image/jpeg', 0.82));
        };
        image.onerror = () => reject(new Error('This image could not be processed.'));
        image.src = String(reader.result);
      };
      reader.onerror = () => reject(new Error('This image could not be read.'));
      reader.readAsDataURL(file);
    });
    onChange(dataUrl);
  };
  const [error, setError] = useState('');
  const handleChange = async (event) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    setError('');
    try {
      await upload(file);
    } catch (uploadError) {
      setError(uploadError.message || 'Unable to process this QR image.');
    }
  };
  return <div className="form-field owner-qr-upload">
    <span>{label}</span>
    {value && <img className="registration-qr-preview" src={value} alt={`${label} preview`} />}
    <label className="btn btn-secondary upload-button">{value ? 'Change QR Code' : 'Upload QR Code'}<input type="file" accept="image/*" onChange={handleChange} /></label>
    {value && <button type="button" className="text-button danger" onClick={() => onChange('')}>Remove QR Code</button>}
    {error && <small className="inline-error">{error}</small>}
  </div>;
}
function StatusPill({ status }) { return <span className={`status-pill status-${String(status).replaceAll(' ', '-')}`}>{status}</span>; }
function EmptyState({ title, text }) { return <div className="dashboard-empty"><strong>{title}</strong><span>{text}</span></div>; }
function formatAddress(address = {}) { return [address.house, address.street, address.area, address.city, address.state, address.pincode].filter(Boolean).join(', ') || 'Not provided'; }

export default OwnerDashboard;
