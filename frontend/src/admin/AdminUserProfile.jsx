import { useEffect, useState } from 'react';
import { Modal, Toast } from './AdminUI';

const profileFieldsByRole = {
  player: [
    ['firstName', 'First name'], ['surname', 'Surname'], ['dob', 'Date of birth'],
    ['age', 'Age'], ['house', 'House / building'], ['street', 'Street / area'],
    ['landmark', 'Landmark'], ['city', 'City'], ['state', 'State'], ['pincode', 'Pincode'],
    ['sports', 'Sports'], ['sportIds', 'Sport IDs'], ['sportId', 'Primary sport'],
    ['position', 'Position'], ['visibility', 'Profile visibility'],
    ['selectedTurfIds', 'Selected turf IDs'], ['selectedTurfId', 'Primary turf'],
    ['gameTurfSelections', 'Sport and turf selections'],
  ],
  'turf-owner': [
    ['alternateMobile', 'Alternate mobile'], ['ownerAddress', 'Owner address'],
  ],
  coach: [
    ['address', 'Address'], ['experience', 'Experience (years)'],
    ['sports', 'Sports'], ['sport', 'Primary sport'],
  ],
  scorer: [
    ['address', 'Address'], ['experience', 'Experience (years)'],
    ['sports', 'Sports'], ['sport', 'Primary sport'],
  ],
};

const editableFieldsByRole = {
  player: [
    { key: 'firstName', label: 'First name' },
    { key: 'surname', label: 'Surname' },
    { key: 'dob', label: 'Date of birth', type: 'date' },
    { key: 'age', label: 'Age', type: 'number' },
    { key: 'house', label: 'House / building' },
    { key: 'street', label: 'Street / area' },
    { key: 'landmark', label: 'Landmark' },
    { key: 'city', label: 'City' },
    { key: 'pincode', label: 'Pincode' },
    { key: 'sports', label: 'Sports (comma separated)', type: 'list' },
    { key: 'position', label: 'Position' },
    { key: 'visibility', label: 'Profile visibility' },
  ],
  'turf-owner': [
    { key: 'alternateMobile', label: 'Alternate mobile' },
    { key: 'ownerAddress', label: 'Owner address', type: 'textarea' },
  ],
  coach: [
    { key: 'address', label: 'Address', type: 'textarea' },
    { key: 'experience', label: 'Experience (years)', type: 'number' },
    { key: 'sports', label: 'Sports (comma separated)', type: 'list' },
    { key: 'sport', label: 'Primary sport' },
  ],
  scorer: [
    { key: 'address', label: 'Address', type: 'textarea' },
    { key: 'experience', label: 'Experience (years)', type: 'number' },
    { key: 'sports', label: 'Sports (comma separated)', type: 'list' },
    { key: 'sport', label: 'Primary sport' },
  ],
};

const displayValue = (key, value) => {
  if (key === 'profilePhoto' || key === 'profileImage') return value ? 'Photo uploaded' : 'Not provided';
  if (key === 'gameTurfSelections' && Array.isArray(value)) {
    return value.filter((selection) => selection && typeof selection === 'object')
      .map((selection) => [selection.sportName || selection.sportId, selection.turfId].filter(Boolean).join(' · '))
      .filter(Boolean)
      .join('\n');
  }
  if (Array.isArray(value)) return value.map((item) => typeof item === 'object' ? JSON.stringify(item) : String(item)).join(', ');
  if (value && typeof value === 'object') return JSON.stringify(value);
  return value === undefined || value === null || value === '' ? '—' : String(value);
};

export function AdminRegistrationDetails({ user }) {
  const fields = profileFieldsByRole[user.role] || [];
  const profile = user.profile || {};
  const details = [
    ['Full name', user.fullName || user.name],
    ['Email', user.email],
    ['Phone', user.phone],
    ['Role', user.role],
    ['Status', user.status || (user.active === false ? 'Suspended' : 'Active')],
    ['Email verified', user.emailVerified ? 'Yes' : 'No'],
    ['Joined', user.joinedLabel || (user.createdAt ? new Date(user.createdAt).toLocaleDateString('en-IN') : '—')],
    ['Profile photo', user.profileImage ? 'Photo uploaded' : 'Not provided'],
    ...fields.map(([key, label]) => [label, displayValue(key, profile[key])]),
  ];

  return (
    <section className="admin-detail-section">
      <h4>Registration details</h4>
      <div className="admin-detail-grid">
        {details.map(([label, value]) => <AdminDetailField key={label} label={label} value={value} />)}
      </div>
      <p className="admin-detail-empty admin-private-note">Passwords and private bank details are not available in admin user management.</p>
    </section>
  );
}

function AdminDetailField({ label, value }) {
  return <div className="admin-detail-field"><span>{label}</span><strong>{value || '—'}</strong></div>;
}

export function AdminUserEditModal({ user, onClose, onSave, extraDetails = null }) {
  const [form, setForm] = useState(null);
  const [saving, setSaving] = useState(false);
  const [toast, setToast] = useState(null);

  useEffect(() => {
    if (!user) {
      setForm(null);
      return;
    }
    setForm({
      fullName: user.fullName || user.name || '',
      phone: user.phone || user.mobile || '',
      profile: { ...(user.profile || {}) },
    });
    setSaving(false);
    setToast(null);
  }, [user?.id]);

  if (!user || !form) return null;

  const updateProfileField = (key, value, type) => {
    const normalized = type === 'list'
      ? value.split(',').map((item) => item.trim()).filter(Boolean)
      : type === 'number'
        ? value === '' ? '' : Number(value)
        : value;
    setForm((current) => ({ ...current, profile: { ...current.profile, [key]: normalized } }));
  };

  const save = async () => {
    if (!form.fullName.trim()) {
      setToast({ tone: 'warn', title: 'Check the profile details', text: 'Full name is required.' });
      return;
    }
    setSaving(true);
    setToast(null);
    try {
      const playerNameChanged = user.role === 'player'
        && (form.profile.firstName !== user.profile?.firstName || form.profile.surname !== user.profile?.surname);
      const fullName = playerNameChanged
        ? `${form.profile.firstName || ''} ${form.profile.surname || ''}`.trim()
        : form.fullName.trim();
      if (!fullName) {
        setToast({ tone: 'warn', title: 'Check the profile details', text: 'Full name is required.' });
        return;
      }
      const saved = await onSave({ ...form, fullName, phone: form.phone.trim() });
      if (saved === false) return;
    } catch (saveError) {
      setToast({
        tone: 'danger',
        title: 'Unable to save profile changes',
        text: saveError.message || 'Please try again in a moment.',
      });
    } finally {
      setSaving(false);
    }
  };

  const editableFields = editableFieldsByRole[user.role] || [];

  return (
    <>
      <Modal
        open
        size="lg"
        title={`Edit ${user.fullName || user.name}`}
        onClose={onClose}
        footer={(
          <div className="admin-user-modal-actions">
            <button type="button" className="btn btn-secondary admin-action-btn" onClick={onClose} disabled={saving}>Cancel</button>
            <button type="button" className="btn btn-primary admin-action-btn" onClick={save} disabled={saving}>{saving ? 'Saving…' : 'Save changes'}</button>
          </div>
        )}
      >
        <div className="admin-form-grid admin-user-edit-grid">
          <label className="form-field"><span>Full name</span><input value={form.fullName} onChange={(event) => setForm((current) => ({ ...current, fullName: event.target.value }))} maxLength={120} /></label>
          <label className="form-field"><span>Email</span><input type="email" value={user.email || ''} readOnly /></label>
          <label className="form-field"><span>Phone</span><input value={form.phone} onChange={(event) => setForm((current) => ({ ...current, phone: event.target.value }))} maxLength={32} /></label>
          {editableFields.map(({ key, label, type }) => (
            <label className={`form-field ${type === 'textarea' ? 'admin-field-wide' : ''}`} key={key}>
              <span>{label}</span>
              {type === 'textarea' ? (
                <textarea rows={3} value={form.profile[key] || ''} onChange={(event) => updateProfileField(key, event.target.value, type)} maxLength={500} />
              ) : (
                <input
                  type={type === 'number' ? 'number' : type === 'date' ? 'date' : 'text'}
                  value={type === 'list' ? (form.profile[key] || []).join(', ') : form.profile[key] ?? ''}
                  onChange={(event) => updateProfileField(key, event.target.value, type)}
                  maxLength={type === 'number' ? undefined : 500}
                  min={type === 'number' ? 0 : undefined}
                />
              )}
            </label>
          ))}
        </div>
        <AdminRegistrationDetails user={user} />
        {extraDetails}
      </Modal>
      <Toast toast={toast} onDismiss={() => setToast(null)} />
    </>
  );
}