import { useEffect, useState } from 'react';
import AdminIcon from './AdminIcon';
import { route } from '../config/routes';
import { authApi } from '../config/api';
import { Toast } from './AdminUI';

const navigate = (href) => { window.location.href = route(href); };

export default function SettingsPage({ admin, logout }) {
  const [profile, setProfile] = useState({ name: admin?.name || '', phone: admin?.phone || '', email: admin?.email || '' });
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [toast, setToast] = useState(null);

  useEffect(() => {
    let active = true;
    authApi.me()
      .then(({ user }) => {
        if (active) setProfile({
          name: user.fullName || '',
          phone: user.phone || '',
          email: user.email || '',
        });
      })
      .catch((loadError) => { if (active) setError(loadError.message || 'Unable to load administrator profile.'); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, []);

  const save = async (event) => {
    event.preventDefault();
    setSaving(true);
    try {
      const { user } = await authApi.updateProfile({ fullName: profile.name, phone: profile.phone });
      setProfile({ name: user.fullName || '', phone: user.phone || '', email: user.email || '' });
      setToast({ title: 'Profile saved', text: 'Your administrator profile was updated in the database.' });
    } catch (saveError) {
      setToast({ tone: 'danger', title: 'Profile not saved', text: saveError.message || 'Unable to update the profile.' });
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="admin-list-page settings-page">
      <div className="admin-dash-head"><div><span className="section-kicker">SETTINGS</span><h2>Administrator settings</h2><p>Manage the profile attached to your authenticated database account.</p></div></div>
      {error && <div className="admin-empty" role="alert"><strong>Profile unavailable</strong><p>{error}</p><button type="button" className="btn btn-secondary" onClick={() => window.location.reload()}>Retry</button></div>}
      {loading ? <p role="status">Loading profile…</p> : !error && (
        <>
          <form onSubmit={save} className="admin-panel settings-section">
            <div className="admin-panel-head"><div><span className="section-kicker">ADMIN PROFILE</span><h3>Account details</h3></div></div>
            <div className="admin-form-grid">
              <label className="form-field"><span>Full name</span><input required maxLength={120} value={profile.name} onChange={(event) => setProfile((value) => ({ ...value, name: event.target.value }))} /></label>
              <label className="form-field"><span>Email</span><input type="email" value={profile.email} readOnly /></label>
              <label className="form-field"><span>Phone</span><input maxLength={32} value={profile.phone} onChange={(event) => setProfile((value) => ({ ...value, phone: event.target.value }))} /></label>
            </div>
            <div className="settings-actions"><button type="submit" className="btn btn-primary" disabled={saving}><AdminIcon name="check" size={16} /> {saving ? 'Saving…' : 'Save profile'}</button></div>
          </form>
          <section className="admin-panel settings-section"><div className="admin-panel-head"><div><span className="section-kicker">PLATFORM CONFIGURATION</span><h3>Database settings</h3></div></div><p className="admin-detail-text">Platform-wide contact details and tournament defaults are not stored in the current database schema, so no editable defaults are shown here.</p></section>
          <section className="admin-panel settings-section"><div className="admin-panel-head"><div><span className="section-kicker">SECURITY</span><h3>Access and security</h3></div></div><p className="admin-detail-text">Password changes are handled through the account recovery flow. Sign out when you are finished with this admin session.</p><div className="settings-actions"><button type="button" className="btn admin-btn-danger" onClick={() => { logout(); navigate('/admin/login'); }}>Logout</button></div></section>
        </>
      )}
      <Toast toast={toast} onDismiss={() => setToast(null)} />
    </div>
  );
}
