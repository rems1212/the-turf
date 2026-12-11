import { useEffect, useState } from 'react';
import AdminIcon from './AdminIcon';
import { route } from '../config/routes';
import { adminApi, tournamentApi, turfApi } from '../config/api';
import { Toast, compressImageFile } from './AdminUI';
import { EVENT_JSON_FIELDS, EVENT_NUMBER_FIELDS, getTournamentEventFields } from './tournamentEventFields';

const navigate = (href) => { window.location.href = route(href); };
const toDateInput = (value) => {
  if (!value) return '';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '' : date.toISOString().slice(0, 10);
};
const blankForm = {
  name: '',
  sport: '',
  city: '',
  format: '',
  description: '',
  venueId: '',
  registrationStart: '',
  registrationDeadline: '',
  startDate: '',
  endDate: '',
  registrationType: 'Team',
  teamCapacity: '',
  teamSize: '1',
  entryFee: '',
  prizePool: '',
  image: '',
  status: 'draft',
};

const normalizeEventSetup = (form) => ({
  sportConfigKey: form.sportConfigKey,
  selectedEventKeys: [...form.selectedEventKeys].sort(),
  eventOverrides: Object.fromEntries([...form.selectedEventKeys].sort().map((key) => [
    key,
    Object.fromEntries(Object.entries(form.eventOverrides[key] || {})
      .filter(([, value]) => value !== '' && value !== undefined)
      .map(([field, value]) => [
        field,
        EVENT_NUMBER_FIELDS.has(field)
          ? Number(value)
          : EVENT_JSON_FIELDS.has(field) && typeof value === 'string'
            ? JSON.parse(value)
            : value,
      ])),
  ])),
});

function TournamentFormPage() {
  const params = new URLSearchParams(window.location.search);
  const editId = params.get('edit');
  const [form, setForm] = useState({ ...blankForm, sportConfigKey: '', selectedEventKeys: [], eventOverrides: {} });
  const [turfs, setTurfs] = useState([]);
  const [sports, setSports] = useState([]);
  const [savedSportSetup, setSavedSportSetup] = useState(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [toast, setToast] = useState(null);
  const [saving, setSaving] = useState(false);
  const [imageError, setImageError] = useState('');

  useEffect(() => {
    let active = true;
    setLoading(true);
    setLoadError('');
    Promise.all([
      turfApi.listManaged(),
      adminApi.listSports(),
      editId ? adminApi.listTournaments() : Promise.resolve([]),
    ])
      .then(([managedTurfs, configuredSports, tournaments]) => {
        if (!active) return;
        const availableTurfs = managedTurfs.filter((turf) => turf.status === 'active');
        setTurfs(availableTurfs);
        setSports(configuredSports);
        if (editId) {
          const record = tournaments.find((item) => String(item.id || item._id) === editId);
          if (!record) {
            setLoadError('The database tournament was not found.');
            return;
          }
          const currentForm = {
            ...blankForm,
            sportConfigKey: record.sportConfigKey || '',
            selectedEventKeys: (record.events || []).map((event) => event.key),
            eventOverrides: Object.fromEntries((record.events || []).map((event) => [
              event.key,
              event.configurationSnapshot?.tournamentOverrides || {},
            ])),
            ...record,
            venueId: String(record.turf?.id || record.turf?._id || ''),
            registrationStart: toDateInput(record.registrationStart),
            registrationDeadline: toDateInput(record.registrationDeadline),
            startDate: toDateInput(record.startDate),
            endDate: toDateInput(record.endDate),
            teamCapacity: record.teamCapacity ?? '',
            teamSize: record.teamSize ?? '1',
          };
          setForm(currentForm);
          setSavedSportSetup(record.sportConfigKey ? normalizeEventSetup(currentForm) : null);
        }
      })
      .catch((error) => { if (active) setLoadError(error.message || 'Unable to load tournament form data.'); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [editId]);

  const update = (field, value) => setForm((current) => ({ ...current, [field]: value }));
  const selectedSport = sports.find((item) => item.key === form.sportConfigKey);
  const updateEventOverride = (eventKey, field, value) => setForm((current) => ({
    ...current,
    eventOverrides: {
      ...current.eventOverrides,
      [eventKey]: { ...current.eventOverrides[eventKey], [field]: value },
    },
  }));
  const toggleEvent = (eventKey) => setForm((current) => ({
    ...current,
    selectedEventKeys: current.selectedEventKeys.includes(eventKey)
      ? current.selectedEventKeys.filter((key) => key !== eventKey)
      : [...current.selectedEventKeys, eventKey],
  }));
  const validate = (status) => {
    if (!form.name.trim() || !form.sport.trim() || !form.city.trim() || !form.venueId || !form.startDate) {
      return 'Name, sport, city, venue and start date are required.';
    }
    if (form.endDate && form.endDate < form.startDate) return 'The end date must be on or after the start date.';
    if (form.registrationStart && form.registrationDeadline && form.registrationDeadline < form.registrationStart) {
      return 'Registration deadline must be after the registration start date.';
    }
    if (form.registrationDeadline && form.startDate <= form.registrationDeadline) {
      return 'Registration must close before the tournament starts.';
    }
    if (form.sportConfigKey && !form.selectedEventKeys.length) return 'Select at least one event for this sport.';
    const selectedFormats = selectedSport?.formats.filter((event) => form.selectedEventKeys.includes(event.key)) || [];
    if (status === 'open' && selectedFormats.some((event) => (
      event.registrationType === 'Team'
      && Number(
        form.eventOverrides[event.key]?.entryFee !== undefined
          && form.eventOverrides[event.key]?.entryFee !== ''
          ? form.eventOverrides[event.key].entryFee
          : form.entryFee
      ) <= 0
    ))) {
      return 'Every team event needs an entry fee greater than zero before registration can open.';
    }
    if (status === 'open' && !form.sportConfigKey && form.registrationType === 'Team' && Number(form.entryFee) <= 0) {
      return 'Team tournaments need an entry fee greater than zero before registration can open.';
    }
    return '';
  };
  const persist = async (status) => {
    const validationError = validate(status);
    if (validationError) {
      setToast({ tone: 'danger', title: 'Check tournament details', text: validationError });
      return;
    }
    setSaving(true);
    try {
      const eventSetup = form.sportConfigKey ? normalizeEventSetup(form) : null;
      const eventSetupChanged = Boolean(eventSetup && (
        !editId || JSON.stringify(eventSetup) !== JSON.stringify(savedSportSetup)
      ));
      const payload = {
        name: form.name.trim(),
        sport: form.sport.trim(),
        ...(eventSetupChanged ? eventSetup : {}),
        city: form.city.trim(),
        format: form.format.trim() || 'Knockout',
        description: form.description.trim(),
        turf: form.venueId,
        registrationStart: form.registrationStart || undefined,
        registrationDeadline: form.registrationDeadline || undefined,
        startDate: form.startDate,
        endDate: form.endDate || undefined,
        registrationType: form.registrationType,
        teamCapacity: Number(form.teamCapacity) || 0,
        teamSize: Number(form.teamSize) || 1,
        entryFee: Number(form.entryFee) || 0,
        prizePool: form.prizePool.trim(),
        image: form.image,
        status,
      };
      const saved = editId
        ? await tournamentApi.update(editId, payload)
        : await tournamentApi.create(payload);
      try {
        sessionStorage.setItem('admin-toast', JSON.stringify({
          tone: 'success',
          title: status === 'open' ? 'Tournament published' : 'Draft saved',
          text: `${saved.name} was saved to the platform database.`,
        }));
      } catch { /* ignore unavailable session storage */ }
      navigate('/admin/tournaments?view=all');
    } catch (error) {
      setToast({ tone: 'danger', title: 'Could not save tournament', text: error.message || 'Unable to save the tournament.' });
    } finally {
      setSaving(false);
    }
  };
  const handleImage = async (event) => {
    const file = event.target.files?.[0];
    if (!file) return;
    try {
      update('image', await compressImageFile(file, 1000, 0.8));
      setImageError('');
    } catch (error) {
      setImageError(error.message || 'The image could not be processed.');
    }
  };

  if (loading) return <p role="status">Loading tournament form…</p>;
  return (
    <div className="admin-list-page">
      <div className="admin-dash-head">
        <div><span className="section-kicker">TOURNAMENTS</span><h2>{editId ? 'Edit tournament' : 'Create tournament'}</h2><p>Only fields supported by the platform database are shown here.</p></div>
        <div className="admin-dash-head-actions"><button type="button" className="btn btn-secondary admin-action-btn" onClick={() => navigate('/admin/tournaments')}><AdminIcon name="chevron" size={16} className="admin-icon-back" /> Back</button></div>
      </div>
      {loadError ? <div className="admin-empty" role="alert"><strong>Tournament form unavailable</strong><p>{loadError}</p><button type="button" className="btn btn-secondary" onClick={() => window.location.reload()}>Retry</button></div> : (
        <form className="admin-panel admin-form-grid" onSubmit={(event) => { event.preventDefault(); persist(form.status); }}>
          <label className="form-field"><span>Tournament name *</span><input required maxLength={160} value={form.name} onChange={(event) => update('name', event.target.value)} /></label>
          <label className="form-field"><span>Sport *</span><select required value={form.sportConfigKey || '__custom__'} onChange={(event) => {
            const key = event.target.value === '__custom__' ? '' : event.target.value;
            const sport = sports.find((item) => item.key === key);
            setForm((current) => ({
              ...current,
              sportConfigKey: key,
              sport: sport?.name || (key ? current.sport : ''),
              selectedEventKeys: key === current.sportConfigKey ? current.selectedEventKeys : [],
              eventOverrides: key === current.sportConfigKey ? current.eventOverrides : {},
            }));
          }}><option value="__custom__" disabled={Boolean(form.sportConfigKey)}>Custom / legacy sport</option>{sports.map((item) => <option key={item.key} value={item.key}>{item.name}{item.active ? '' : ' (inactive)'}</option>)}</select>{!form.sportConfigKey && <input required maxLength={60} aria-label="Custom sport name" value={form.sport} onChange={(event) => update('sport', event.target.value)} />}</label>
          <label className="form-field"><span>City *</span><input required maxLength={100} value={form.city} onChange={(event) => update('city', event.target.value)} /></label>
          <label className="form-field"><span>Venue *</span><select required value={form.venueId} onChange={(event) => update('venueId', event.target.value)}><option value="">Select an active database turf</option>{turfs.map((turf) => <option key={turf._id || turf.id} value={turf._id || turf.id}>{turf.name} · {turf.city}</option>)}</select></label>
          {!form.sportConfigKey && <label className="form-field"><span>Format</span><input maxLength={80} value={form.format} onChange={(event) => update('format', event.target.value)} /></label>}
          {!form.sportConfigKey && <label className="form-field"><span>Registration type</span><select value={form.registrationType} onChange={(event) => update('registrationType', event.target.value)}><option value="Team">Team</option><option value="Individual">Individual</option></select></label>}
          {selectedSport && <section className="form-field admin-field-wide" aria-label="Tournament events">
            <span>Events *</span>
            <div className="admin-form-grid tournament-event-options">
              {selectedSport.formats.map((event) => {
                const checked = form.selectedEventKeys.includes(event.key);
                const override = form.eventOverrides[event.key] || {};
                const eventFields = getTournamentEventFields(event, override);
                return <div className="admin-panel tournament-event-option" key={event.key}>
                  <label className="form-checkbox"><input type="checkbox" checked={checked} onChange={() => toggleEvent(event.key)} /><span><strong>{event.name}</strong> · {event.eventType} · {event.registrationType}</span></label>
                  {checked && <>
                    <p className="admin-detail-text">
                      {event.minimumPlayers ? `${event.minimumPlayers}${event.maximumPlayers ? `–${event.maximumPlayers}` : '+'} participants` : 'Participant count set by the organizer'}
                      {event.startingPlayers ? ` · ${event.startingPlayers} starting` : ''}
                      {event.genderEligibility && event.genderEligibility !== 'open' ? ` · ${event.genderEligibility}` : ''}
                    </p>
                    <div className="admin-form-grid tournament-event-config">
                      <p className="tournament-event-editor-note admin-field-wide">Only settings available for this event are shown. Leave an optional override blank to use the sport rules.</p>
                      {eventFields.numberFields.map(({ key, label, hint }) => (
                        <label className="form-field" key={key}>
                          <span>{label}</span>
                          <input
                            type="number"
                            min={key === 'capacity' || key === 'entryFee' || ['substitutes', 'reserves', 'goalkeeperCount'].includes(key) ? '0' : '1'}
                            step={key === 'entryFee' ? '0.01' : '1'}
                            value={override[key] ?? ''}
                            onChange={(change) => updateEventOverride(event.key, key, change.target.value)}
                          />
                          {hint && <small>{hint}</small>}
                        </label>
                      ))}
                      {eventFields.showGenderEligibility && <label className="form-field"><span>Gender eligibility</span><select value={override.genderEligibility ?? event.genderEligibility ?? 'open'} onChange={(change) => updateEventOverride(event.key, 'genderEligibility', change.target.value)}>{['open', 'male', 'female', 'mixed'].map((value) => <option key={value} value={value}>{value}</option>)}</select></label>}
                      {selectedSport.ageCategories?.length > 0 && <label className="form-field"><span>Age category</span><select value={override.ageCategoryKey || ''} onChange={(change) => updateEventOverride(event.key, 'ageCategoryKey', change.target.value)}><option value="">No age restriction</option>{selectedSport.ageCategories.map(({ key, label }) => <option key={key} value={key}>{label}</option>)}</select></label>}
                      {eventFields.jsonFields.length > 0 && <div className="tournament-event-rules admin-field-wide">
                        <h4>Sport-specific rules</h4>
                        <p>Optional JSON overrides. Leave blank to keep the current sport settings.</p>
                        {eventFields.jsonFields.map(({ key, label }) => (
                          <label className="form-field admin-field-wide" key={key}>
                            <span>{label}</span>
                            <textarea
                              rows={key === 'disciplines' || key === 'formations' ? 4 : 2}
                              value={override[key] === undefined ? '' : typeof override[key] === 'string' ? override[key] : JSON.stringify(override[key], null, 2)}
                              onChange={(change) => updateEventOverride(event.key, key, change.target.value)}
                            />
                          </label>
                        ))}
                      </div>}
                      {eventFields.booleanFields.map(({ key, label }) => <label className="form-checkbox" key={key}><input type="checkbox" checked={Boolean(override[key] ?? event[key])} onChange={(change) => updateEventOverride(event.key, key, change.target.checked)} /><span>{label}</span></label>)}
                      {event.positions?.length > 0 && <p className="admin-detail-text admin-field-wide">Positions: {event.positions.join(', ')}</p>}
                      {event.specializations?.length > 0 && <p className="admin-detail-text admin-field-wide">Specializations: {event.specializations.join(', ')}</p>}
                    </div>
                  </>}
                </div>;
              })}
            </div>
          </section>}
          <label className="form-field"><span>Capacity</span><input type="number" min="0" step="1" value={form.teamCapacity} onChange={(event) => update('teamCapacity', event.target.value)} /></label>
          <label className="form-field"><span>Team size</span><input type="number" min="1" step="1" value={form.teamSize} onChange={(event) => update('teamSize', event.target.value)} /></label>
          <label className="form-field"><span>Entry fee (₹)</span><input type="number" min="0" step="0.01" value={form.entryFee} onChange={(event) => update('entryFee', event.target.value)} /></label>
          <label className="form-field"><span>Prize pool</span><input maxLength={160} value={form.prizePool} onChange={(event) => update('prizePool', event.target.value)} /></label>
          <label className="form-field"><span>Registration opens</span><input type="date" value={form.registrationStart} onChange={(event) => update('registrationStart', event.target.value)} /></label>
          <label className="form-field"><span>Registration closes</span><input type="date" value={form.registrationDeadline} onChange={(event) => update('registrationDeadline', event.target.value)} /></label>
          <label className="form-field"><span>Start date *</span><input required type="date" value={form.startDate} onChange={(event) => update('startDate', event.target.value)} /></label>
          <label className="form-field"><span>End date</span><input type="date" value={form.endDate} onChange={(event) => update('endDate', event.target.value)} /></label>
          <label className="form-field admin-field-wide"><span>Description</span><textarea rows={4} maxLength={2000} value={form.description} onChange={(event) => update('description', event.target.value)} /></label>
          <label className="form-field admin-field-wide"><span>Cover image</span><input type="file" accept="image/*" onChange={handleImage} />{imageError && <small className="admin-field-error">{imageError}</small>}{form.image && <img className="admin-avatar-img" src={form.image} alt="Tournament cover preview" />}</label>
          <div className="admin-form-foot admin-field-wide">
            <button type="button" className="btn btn-secondary" disabled={saving} onClick={() => navigate('/admin/tournaments')}>Cancel</button>
            <button type="button" className="btn btn-secondary" disabled={saving} onClick={() => persist('draft')}>{saving ? 'Saving…' : 'Save draft'}</button>
            <button type="button" className="btn btn-primary" disabled={saving} onClick={() => persist('open')}>{saving ? 'Saving…' : 'Publish'}</button>
          </div>
        </form>
      )}
      <Toast toast={toast} onDismiss={() => setToast(null)} />
    </div>
  );
}

export default TournamentFormPage;
