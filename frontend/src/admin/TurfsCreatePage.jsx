import { useEffect, useState } from 'react';
import AdminIcon from './AdminIcon';
import { route } from '../config/routes';
import { adminApi, turfApi } from '../config/api';
import { Toast } from './AdminUI';
import { TurfForm } from './TurfsPage';

const navigate = (href) => { window.location.href = route(href); };
const blankTurf = {
  name: '',
  ownerId: '',
  ownerName: '',
  city: '',
  area: '',
  address: '',
  contactNumber: '',
  sports: ['Cricket'],
  facilities: [],
  images: [],
  primaryImage: '',
  description: '',
};

export function TurfsCreatePage() {
  const [owners, setOwners] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [toast, setToast] = useState(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let active = true;
    adminApi.listAllUsers({ role: 'turf-owner' })
      .then((users) => {
        if (active) setOwners(users.filter((user) => user.active).map((user) => ({ id: String(user.id), name: user.fullName })));
      })
      .catch((loadError) => { if (active) setError(loadError.message || 'Unable to load turf-owner accounts.'); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, []);

  const handleSubmit = async (form) => {
    setSaving(true);
    try {
      const images = form.primaryImage ? [form.primaryImage, ...form.images.filter((image) => image !== form.primaryImage)] : form.images;
      const turf = await turfApi.create({
        name: form.name.trim(),
        ownerId: form.ownerId,
        city: form.city.trim(),
        area: form.area.trim(),
        address: form.address.trim(),
        contactNumber: form.contactNumber.trim(),
        sport: form.sports[0],
        sports: form.sports,
        features: form.facilities,
        images,
        description: form.description.trim(),
      });
      try {
        sessionStorage.setItem('admin-toast', JSON.stringify({
          tone: 'success',
          title: 'Turf created',
          text: `${turf.name} was saved to the platform database.`,
        }));
      } catch { /* ignore unavailable session storage */ }
      navigate('/admin/turfs');
    } catch (saveError) {
      setToast({ tone: 'danger', title: 'Could not create turf', text: saveError.message || 'Unable to save the turf.' });
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="admin-list-page">
      <div className="admin-dash-head">
        <div><span className="section-kicker">TURFS</span><h2>Add a new turf</h2><p>Create a database venue record and assign it to an active turf owner.</p></div>
        <div className="admin-dash-head-actions"><button type="button" className="btn btn-secondary admin-action-btn" onClick={() => navigate('/admin/turfs')}><AdminIcon name="chevron" size={16} className="admin-icon-back" /> Back to turfs</button></div>
      </div>
      {error && <div className="admin-empty" role="alert"><strong>Turf owners unavailable</strong><p>{error}</p></div>}
      {loading ? <p role="status">Loading turf owners…</p> : !error && owners.length === 0
        ? <div className="admin-empty"><strong>No active turf owners</strong><p>Register or activate a turf-owner account before assigning a new venue.</p></div>
        : !error && (
          <div className="admin-panel">
            <TurfForm initial={blankTurf} owners={owners} onSubmit={handleSubmit} onCancel={() => navigate('/admin/turfs')} submitLabel={saving ? 'Saving…' : 'Create turf'} isSaving={saving} />
          </div>
        )}
      <Toast toast={toast} onDismiss={() => setToast(null)} />
    </div>
  );
}

export default TurfsCreatePage;
