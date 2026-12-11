import { useEffect, useState } from 'react';
import AdminIcon from './AdminIcon';
import { adminApi } from '../config/api';
import { Toast } from './AdminUI';

const copy = (value) => JSON.parse(JSON.stringify(value));
const listValue = (value) => value.join(', ');
const parseList = (value) => value.split(',').map((item) => item.trim()).filter(Boolean);

function SportsConfigurationPage() {
  const [sports, setSports] = useState([]);
  const [selectedKey, setSelectedKey] = useState('');
  const [draft, setDraft] = useState(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [toast, setToast] = useState(null);
  const [advancedText, setAdvancedText] = useState({});
  const [newSport, setNewSport] = useState({
    key: '', name: '', category: 'team', sportType: 'team', description: '',
    formatKey: 'team', formatName: 'Team', registrationType: 'Team', eventType: 'team',
    minimumPlayers: '1', maximumPlayers: '', roles: '', positions: '', specializations: '',
  });
  const [creating, setCreating] = useState(false);

  const load = async () => {
    setLoading(true);
    setError('');
    try {
      const records = await adminApi.listSports();
      setSports(records);
      setSelectedKey((current) => current || records[0]?.key || '');
      const current = records.find((item) => item.key === selectedKey) || records[0];
      setDraft(current ? copy(current) : null);
    } catch (loadError) {
      setError(loadError.message || 'Unable to load sport configurations.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { load(); }, []);

  const chooseSport = (key) => {
    const sport = sports.find((item) => item.key === key);
    setSelectedKey(key);
    setDraft(sport ? copy(sport) : null);
    setAdvancedText({});
  };
  const updateSport = (field, value) => setDraft((current) => ({ ...current, [field]: value }));
  const updateFormat = (index, field, value) => setDraft((current) => ({
    ...current,
    formats: current.formats.map((format, formatIndex) => (
      formatIndex === index ? { ...format, [field]: value } : format
    )),
  }));
  const updateFormatList = (index, field, value) => updateFormat(index, field, parseList(value));
  const updateFormatNumber = (index, field, value) => updateFormat(index, field, value === '' ? undefined : Number(value));

  const save = async (event) => {
    event.preventDefault();
    if (!draft) return;
    setSaving(true);
    try {
      const formats = copy(draft.formats);
      for (const [editorKey, text] of Object.entries(advancedText)) {
        const [formatIndex, field] = editorKey.split(':');
        if (Number.isInteger(Number(formatIndex)) && ['mixedComposition', 'formations', 'positionRoles', 'disciplines'].includes(field)) {
          formats[Number(formatIndex)][field] = JSON.parse(text);
        }
      }
      const officialReferences = advancedText.references === undefined
        ? draft.officialReferences
        : advancedText.references.split('\n').filter((line) => line.trim()).map((line) => {
          const separator = line.indexOf('|');
          if (separator < 1) throw new Error('Each official reference must use label | https://url format.');
          return { label: line.slice(0, separator).trim(), url: line.slice(separator + 1).trim() };
        });
      const ageCategories = advancedText.ageCategories === undefined
        ? draft.ageCategories
        : JSON.parse(advancedText.ageCategories);
      const saved = await adminApi.updateSport(draft.key, {
        name: draft.name,
        category: draft.category,
        sportType: draft.sportType || '',
        description: draft.description || '',
        active: draft.active,
        formats,
        ageCategories,
        officialReferences,
      });
      setSports((current) => current.map((item) => item.key === saved.key ? saved : item));
      setDraft(copy(saved));
      setAdvancedText({});
      setToast({ title: 'Sport configuration saved', text: `${saved.name} is now at configuration version ${saved.configVersion}.` });
    } catch (saveError) {
      setToast({ tone: 'danger', title: 'Configuration not saved', text: saveError.message || 'Unable to save the sport configuration.' });
    } finally {
      setSaving(false);
    }
  };

  const addSport = async (event) => {
    event.preventDefault();
    setCreating(true);
    try {
      const format = {
        key: newSport.formatKey,
        name: newSport.formatName,
        registrationType: newSport.registrationType,
        eventType: newSport.eventType,
        minimumPlayers: Number(newSport.minimumPlayers),
        ...(newSport.maximumPlayers ? { maximumPlayers: Number(newSport.maximumPlayers) } : {}),
        genderEligibility: 'open',
        captainRequired: newSport.registrationType === 'Team',
        partnerConfirmationRequired: false,
        specializationRequired: false,
        mixedComposition: [],
        roles: parseList(newSport.roles),
        positions: parseList(newSport.positions),
        specializations: parseList(newSport.specializations),
        positionRoles: [],
        formations: [],
      };
      const created = await adminApi.createSport({
        key: newSport.key.trim().toLowerCase(),
        name: newSport.name.trim(),
        category: newSport.category,
        sportType: newSport.sportType.trim(),
        description: newSport.description.trim(),
        active: true,
        formats: [format],
      });
      setSports((current) => [...current, created].sort((first, second) => first.name.localeCompare(second.name)));
      setSelectedKey(created.key);
      setDraft(copy(created));
      setAdvancedText({});
      setToast({ title: 'Sport created', text: `${created.name} has been added. Add any additional formats in its configuration.` });
      setNewSport({
        key: '', name: '', category: 'team', sportType: 'team', description: '',
        formatKey: 'team', formatName: 'Team', registrationType: 'Team', eventType: 'team',
        minimumPlayers: '1', maximumPlayers: '', roles: '', positions: '', specializations: '',
      });
    } catch (createError) {
      setToast({ tone: 'danger', title: 'Sport not created', text: createError.message || 'Unable to create the sport.' });
    } finally {
      setCreating(false);
    }
  };

  const addFormat = () => {
    setAdvancedText({});
    updateSport('formats', [...draft.formats, {
      key: `event-${draft.formats.length + 1}`,
      name: 'New event',
      registrationType: 'Individual',
      eventType: 'individual',
      genderEligibility: 'open',
      minimumPlayers: 1,
      maximumPlayers: 1,
      captainRequired: false,
      partnerConfirmationRequired: false,
      specializationRequired: false,
      mixedComposition: [],
      roles: [],
      positions: [],
      positionRoles: [],
      specializations: [],
      formations: [],
    }]);
  };
  const removeFormat = (index) => {
    setAdvancedText({});
    updateSport('formats', draft.formats.filter((_, itemIndex) => itemIndex !== index));
  };

  if (loading) return <p role="status">Loading sport configurations…</p>;
  return (
    <div className="admin-list-page">
      <div className="admin-dash-head">
        <div><span className="section-kicker">SPORTS & RULES</span><h2>Sport configuration</h2><p>Manage the central catalog used by new tournament events. Existing tournaments keep their saved rule snapshots.</p></div>
        <div className="admin-dash-head-actions"><button type="button" className="btn btn-secondary admin-action-btn" onClick={load}><AdminIcon name="check" size={16} /> Refresh</button></div>
      </div>
      {error ? <div className="admin-empty" role="alert"><strong>Sport configurations unavailable</strong><p>{error}</p><button type="button" className="btn btn-secondary" onClick={load}>Retry</button></div> : (
        <div className="admin-form-grid sports-config-layout">
          <section className="admin-panel">
            <div className="admin-panel-head"><div><span className="section-kicker">SPORT CATALOG</span><h3>Add a sport</h3></div></div>
            <form className="admin-form-grid" onSubmit={addSport}>
              <label className="form-field"><span>Sport name</span><input required maxLength={100} value={newSport.name} onChange={(event) => setNewSport((current) => ({ ...current, name: event.target.value }))} /></label>
              <label className="form-field"><span>Unique sport code</span><input required pattern="[a-z0-9]+(?:-[a-z0-9]+)*" value={newSport.key} onChange={(event) => setNewSport((current) => ({ ...current, key: event.target.value.toLowerCase().replace(/[^a-z0-9-]/g, '-').replace(/-{2,}/g, '-') }))} placeholder="e.g. table-tennis" /></label>
              <label className="form-field"><span>Category</span><select value={newSport.category} onChange={(event) => setNewSport((current) => ({ ...current, category: event.target.value }))}><option value="team">Team</option><option value="individual">Individual</option><option value="mixed">Mixed</option></select></label>
              <label className="form-field"><span>Sport type</span><input maxLength={80} value={newSport.sportType} onChange={(event) => setNewSport((current) => ({ ...current, sportType: event.target.value }))} /></label>
              <label className="form-field admin-field-wide"><span>Description</span><textarea rows={2} maxLength={500} value={newSport.description} onChange={(event) => setNewSport((current) => ({ ...current, description: event.target.value }))} /></label>
              <label className="form-field"><span>Initial format name</span><input required value={newSport.formatName} onChange={(event) => setNewSport((current) => ({ ...current, formatName: event.target.value }))} /></label>
              <label className="form-field"><span>Initial format code</span><input required pattern="[a-z0-9]+(?:-[a-z0-9]+)*" value={newSport.formatKey} onChange={(event) => setNewSport((current) => ({ ...current, formatKey: event.target.value.toLowerCase().replace(/[^a-z0-9-]/g, '-').replace(/-{2,}/g, '-') }))} /></label>
              <label className="form-field"><span>Registration type</span><select value={newSport.registrationType} onChange={(event) => setNewSport((current) => ({ ...current, registrationType: event.target.value, eventType: event.target.value === 'Team' ? 'team' : 'individual' }))}><option value="Team">Team</option><option value="Individual">Individual / pair</option></select></label>
              <label className="form-field"><span>Event format type</span><select value={newSport.eventType} onChange={(event) => setNewSport((current) => ({ ...current, eventType: event.target.value }))}>{['team', 'individual', 'doubles', 'relay', 'mixed-team'].map((type) => <option key={type} value={type}>{type}</option>)}</select></label>
              <label className="form-field"><span>Minimum participants</span><input required type="number" min="1" value={newSport.minimumPlayers} onChange={(event) => setNewSport((current) => ({ ...current, minimumPlayers: event.target.value }))} /></label>
              <label className="form-field"><span>Maximum participants</span><input type="number" min="1" value={newSport.maximumPlayers} onChange={(event) => setNewSport((current) => ({ ...current, maximumPlayers: event.target.value }))} /></label>
              <label className="form-field"><span>Roles (comma separated)</span><input value={newSport.roles} onChange={(event) => setNewSport((current) => ({ ...current, roles: event.target.value }))} /></label>
              <label className="form-field"><span>Positions (comma separated)</span><input value={newSport.positions} onChange={(event) => setNewSport((current) => ({ ...current, positions: event.target.value }))} /></label>
              <label className="form-field admin-field-wide"><span>Specializations (comma separated)</span><input value={newSport.specializations} onChange={(event) => setNewSport((current) => ({ ...current, specializations: event.target.value }))} /></label>
              <div className="admin-form-foot"><button type="submit" className="btn btn-primary" disabled={creating}>{creating ? 'Creating…' : 'Add Sport'}</button></div>
            </form>
            <div className="admin-panel-head"><div><span className="section-kicker">SPORT CATALOG</span><h3>Available sports</h3></div></div>
            <div className="sports-config-list">
              {sports.map((sport) => <button type="button" key={sport.key} className={`btn btn-secondary ${selectedKey === sport.key ? 'active' : ''}`} onClick={() => chooseSport(sport.key)}>{sport.name} {!sport.active && '· Inactive'}</button>)}
            </div>
          </section>
          {draft && <form className="admin-panel" onSubmit={save}>
            <div className="admin-panel-head"><div><span className="section-kicker">VERSION {draft.configVersion}</span><h3>{draft.name}</h3></div><label className="form-checkbox"><input type="checkbox" checked={draft.active} onChange={(event) => updateSport('active', event.target.checked)} /><span>Active</span></label></div>
            <div className="admin-form-grid">
              <label className="form-field"><span>Sport name</span><input required maxLength={100} value={draft.name} onChange={(event) => updateSport('name', event.target.value)} /></label>
              <label className="form-field"><span>Category</span><select value={draft.category} onChange={(event) => updateSport('category', event.target.value)}><option value="team">Team</option><option value="individual">Individual</option><option value="mixed">Mixed</option></select></label>
              <label className="form-field"><span>Sport type</span><input maxLength={80} value={draft.sportType || ''} onChange={(event) => updateSport('sportType', event.target.value)} /></label>
              <label className="form-field admin-field-wide"><span>Description</span><textarea rows={2} maxLength={500} value={draft.description || ''} onChange={(event) => updateSport('description', event.target.value)} /></label>
              <label className="form-field admin-field-wide"><span>Official references · one label | HTTPS URL per line</span><textarea rows={Math.max(3, draft.officialReferences.length)} value={advancedText.references ?? draft.officialReferences.map(({ label, url }) => `${label} | ${url}`).join('\n')} onChange={(event) => setAdvancedText((current) => ({ ...current, references: event.target.value }))} /></label>
              <label className="form-field admin-field-wide"><span>Age categories (JSON)</span><textarea rows={3} value={advancedText.ageCategories ?? JSON.stringify(draft.ageCategories || [], null, 2)} onChange={(event) => setAdvancedText((current) => ({ ...current, ageCategories: event.target.value }))} /></label>
            </div>
            <div className="admin-panel-head"><div><span className="section-kicker">EVENT FORMATS</span><h3>Rules and registration options</h3></div><button type="button" className="btn btn-secondary" onClick={addFormat}>Add event</button></div>
            <div className="admin-form-grid">
              {draft.formats.map((format, index) => <section className="admin-panel sports-format-card" key={`${format.key}-${index}`}>
                <div className="admin-panel-head"><h4>{format.name || 'Event format'}</h4><button type="button" className="btn btn-secondary" onClick={() => removeFormat(index)}>Remove</button></div>
                <div className="admin-form-grid">
                  <label className="form-field"><span>Event key</span><input required value={format.key} onChange={(event) => updateFormat(index, 'key', event.target.value.toLowerCase().replace(/[^a-z0-9-]/g, '-'))} /></label>
                  <label className="form-field"><span>Event name</span><input required maxLength={100} value={format.name} onChange={(event) => updateFormat(index, 'name', event.target.value)} /></label>
                  <label className="form-field"><span>Event type</span><select value={format.eventType} onChange={(event) => updateFormat(index, 'eventType', event.target.value)}>{['team', 'individual', 'doubles', 'relay', 'mixed-team'].map((type) => <option key={type} value={type}>{type}</option>)}</select></label>
                  <label className="form-field"><span>Registration type</span><select value={format.registrationType} onChange={(event) => updateFormat(index, 'registrationType', event.target.value)}><option value="Team">Team</option><option value="Individual">Individual / pair</option></select></label>
                  <label className="form-field"><span>Minimum participants</span><input type="number" min="1" value={format.minimumPlayers ?? ''} onChange={(event) => updateFormatNumber(index, 'minimumPlayers', event.target.value)} /></label>
                  <label className="form-field"><span>Maximum participants</span><input type="number" min="1" value={format.maximumPlayers ?? ''} onChange={(event) => updateFormatNumber(index, 'maximumPlayers', event.target.value)} /></label>
                  <label className="form-field"><span>Starting players</span><input type="number" min="1" value={format.startingPlayers ?? ''} onChange={(event) => updateFormatNumber(index, 'startingPlayers', event.target.value)} /></label>
                  <label className="form-field"><span>Squad size</span><input type="number" min="1" value={format.squadSize ?? ''} onChange={(event) => updateFormatNumber(index, 'squadSize', event.target.value)} /></label>
                  <label className="form-field"><span>Substitutes</span><input type="number" min="0" value={format.substitutes ?? ''} onChange={(event) => updateFormatNumber(index, 'substitutes', event.target.value)} /></label>
                  <label className="form-field"><span>Reserves</span><input type="number" min="0" value={format.reserves ?? ''} onChange={(event) => updateFormatNumber(index, 'reserves', event.target.value)} /></label>
                  <label className="form-field"><span>Gender eligibility</span><select value={format.genderEligibility || 'open'} onChange={(event) => updateFormat(index, 'genderEligibility', event.target.value)}>{['open', 'male', 'female', 'mixed'].map((value) => <option key={value} value={value}>{value}</option>)}</select></label>
                  {['roles', 'positions', 'specializations'].map((field) => <label className="form-field" key={field}><span>{field[0].toUpperCase() + field.slice(1)} (comma separated)</span><input value={listValue(format[field] || [])} onChange={(event) => updateFormatList(index, field, event.target.value)} /></label>)}
                  <label className="form-field"><span>Weapon categories (comma separated)</span><input value={listValue(format.weaponCategories || [])} onChange={(event) => updateFormatList(index, 'weaponCategories', event.target.value)} /></label>
                  <label className="form-checkbox"><input type="checkbox" checked={Boolean(format.captainRequired)} onChange={(event) => updateFormat(index, 'captainRequired', event.target.checked)} /><span>Captain required</span></label>
                  <label className="form-checkbox"><input type="checkbox" checked={Boolean(format.partnerConfirmationRequired)} onChange={(event) => updateFormat(index, 'partnerConfirmationRequired', event.target.checked)} /><span>Partner confirmation required</span></label>
                  <label className="form-checkbox"><input type="checkbox" checked={Boolean(format.specializationRequired)} onChange={(event) => updateFormat(index, 'specializationRequired', event.target.checked)} /><span>Specialization required</span></label>
                  {['mixedComposition', 'formations', 'positionRoles', 'disciplines'].map((field) => <label className="form-field admin-field-wide" key={field}><span>{field === 'mixedComposition' ? 'Mixed composition (JSON)' : field === 'positionRoles' ? 'Position and compatible roles (JSON)' : field === 'disciplines' ? 'Shooting disciplines (JSON: key, name, weaponCategory)' : 'Formations (JSON)'}</span><textarea rows={field === 'formations' || field === 'disciplines' ? 4 : 2} value={advancedText[`${index}:${field}`] ?? JSON.stringify(format[field] || [], null, 2)} onChange={(event) => setAdvancedText((current) => ({ ...current, [`${index}:${field}`]: event.target.value }))} /></label>)}
                </div>
              </section>)}
            </div>
            <div className="admin-form-foot"><button type="submit" className="btn btn-primary" disabled={saving}>{saving ? 'Saving…' : 'Save sport configuration'}</button></div>
          </form>}
        </div>
      )}
      <Toast toast={toast} onDismiss={() => setToast(null)} />
    </div>
  );
}

export default SportsConfigurationPage;
