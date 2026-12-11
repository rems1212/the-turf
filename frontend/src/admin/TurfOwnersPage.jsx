import { useEffect, useMemo, useState } from 'react';
import AdminIcon from './AdminIcon';
import AdminDeleteAction from './AdminDeleteAction';
import { route } from '../config/routes';
import {
  ConfirmDialog,
  Drawer,
  FilterSelect,
  Pagination,
  SearchInput,
  StatusPill,
  TableEmpty,
  Toast,
} from './AdminUI';
import { getOwnerFilterOptions } from '../data/peopleSelectors';
import { ACCOUNT_STATUS } from '../data/adminAccounts';
import { adminApi, turfApi } from '../config/api';
import { AdminRegistrationDetails, AdminUserEditModal } from './AdminUserProfile';

// TurfOwnersPage — /admin/turf-owners
//
// Admin management over turf-owner accounts persisted by the backend.

const PAGE_SIZE = 8;

const navigate = (href) => { window.location.href = route(href); };

const SORTS = [
  { value: 'newest', label: 'Newest first' },
  { value: 'oldest', label: 'Oldest first' },
  { value: 'name-asc', label: 'Name (A–Z)' },
  { value: 'name-desc', label: 'Name (Z–A)' },
];

function TurfOwnersPage() {
  const [refreshKey, setRefreshKey] = useState(0);
  const [query, setQuery] = useState('');
  const [status, setStatus] = useState('All');
  const [area, setArea] = useState('All');
  const [joined, setJoined] = useState('Any time');
  const [sort, setSort] = useState('newest');
  const [page, setPage] = useState(1);
  const [selectedId, setSelectedId] = useState(null);
  const [editId, setEditId] = useState(null);
  const [confirm, setConfirm] = useState(null);
  const [toast, setToast] = useState(null);
  const [rows, setRows] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');

  const refresh = () => setRefreshKey((key) => key + 1);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setLoadError('');
    Promise.all([
      adminApi.listAllUsers({ role: 'turf-owner' }),
      turfApi.listManaged(),
    ]).then(([users, turfs]) => {
      if (!active) return;
      setRows(users.map((user) => {
        const ownerTurfs = turfs.filter((turf) => String(turf.owner?._id || turf.owner?.id || turf.owner) === user.id).map((turf) => ({
          ...turf,
          id: String(turf._id || turf.id),
          sports: turf.sports || (turf.sport ? [turf.sport] : []),
        }));
        const name = user.fullName || 'Turf owner';
        return {
          ...user,
          name,
          initials: name.split(/\s+/).slice(0, 2).map((part) => part[0]).join('').toUpperCase(),
          mobile: user.phone || '',
          turfCount: ownerTurfs.length,
          turfNames: ownerTurfs.map((turf) => turf.name),
          areas: [...new Set(ownerTurfs.map((turf) => turf.area || turf.city).filter(Boolean))],
          status: user.active ? ACCOUNT_STATUS.ACTIVE : ACCOUNT_STATUS.SUSPENDED,
          joinedAt: user.createdAt || '',
          joinedLabel: user.createdAt ? new Date(user.createdAt).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' }) : '—',
          _turfs: ownerTurfs,
          suspensionReason: '',
        };
      }));
    }).catch((error) => {
      if (active) setLoadError(error.message || 'Unable to load turf owners.');
    }).finally(() => {
      if (active) setLoading(false);
    });
    return () => { active = false; };
  }, [refreshKey]);
  const options = useMemo(() => getOwnerFilterOptions(rows), [rows]);

  const filtered = useMemo(() => {
    const normalized = query.trim().toLowerCase();
    const now = new Date();
    return rows
      .filter((row) => {
        if (normalized) {
          const haystack = [row.name, row.email, row.mobile, ...row.turfNames].join(' ').toLowerCase();
          if (!haystack.includes(normalized)) return false;
        }
        if (status !== 'All' && row.status !== status) return false;
        if (area !== 'All' && !row.areas.includes(area)) return false;
        if (joined !== 'Any time') {
          if (!row.joinedAt) return false;
          const days = (now - new Date(row.joinedAt)) / 86400000;
          if (joined === 'Last 7 days' && days > 7) return false;
          if (joined === 'Last 30 days' && days > 30) return false;
          if (joined === 'Last 90 days' && days > 90) return false;
        }
        return true;
      })
      .sort((a, b) => {
        if (sort === 'newest') return new Date(b.joinedAt || 0) - new Date(a.joinedAt || 0);
        if (sort === 'oldest') return new Date(a.joinedAt || 0) - new Date(b.joinedAt || 0);
        if (sort === 'name-asc') return a.name.localeCompare(b.name);
        if (sort === 'name-desc') return b.name.localeCompare(a.name);
        return 0;
      });
  }, [rows, query, status, area, joined, sort]);

  useEffect(() => { setPage(1); }, [query, status, area, joined, sort]);

  const pageCount = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const currentPage = Math.min(page, pageCount);
  const paged = filtered.slice((currentPage - 1) * PAGE_SIZE, currentPage * PAGE_SIZE);

  const selected = rows.find((row) => row.id === selectedId) || null;
  const editing = rows.find((row) => row.id === editId) || null;
  const hasFilters = query || status !== 'All' || area !== 'All' || joined !== 'Any time';

  const clearFilters = () => { setQuery(''); setStatus('All'); setArea('All'); setJoined('Any time'); setSort('newest'); };

  const applyStatus = async (row, nextStatus) => {
    try {
      if (nextStatus === ACCOUNT_STATUS.SUSPENDED) await adminApi.deactivateUser(row.id);
      else await adminApi.reactivateUser(row.id);
      setConfirm(null);
      refresh();
      setToast({
        tone: nextStatus === ACCOUNT_STATUS.SUSPENDED ? 'warn' : 'success',
        title: nextStatus === ACCOUNT_STATUS.SUSPENDED ? 'Owner suspended' : 'Owner activated',
        text: `${row.name} is now ${nextStatus}.`,
      });
    } catch (error) {
      setToast({ tone: 'danger', title: 'Action failed', text: error.message || 'Unable to update owner status.' });
    }
  };

  const handleEditSave = async (patch) => {
    try {
      await adminApi.updateUser(editId, { fullName: patch.fullName, phone: patch.phone, profile: patch.profile });
      setEditId(null);
      refresh();
      setToast({ tone: 'success', title: 'Owner updated', text: 'Changes saved successfully.' });
      return true;
    } catch (error) {
      setToast({ tone: 'danger', title: 'Update failed', text: error.message || 'Unable to update owner.' });
      return false;
    }
  };

  return (
    <div className="admin-list-page">
      <div className="admin-dash-head">
        <div>
          <span className="section-kicker">TURF OWNERS</span>
          <h2>Turf owner management</h2>
          <p>Verify turf owners and manage their access. {rows.length} total.</p>
        </div>
        <div className="admin-dash-head-actions">
          <button type="button" className="btn btn-secondary admin-action-btn" onClick={() => navigate('/admin/turfs')}>
            <AdminIcon name="turf" size={16} /> Turfs
          </button>
        </div>
      </div>

      <div className="admin-toolbar">
        <SearchInput value={query} onChange={setQuery} placeholder="Search name, email, phone or turf…" />
        <div className="admin-toolbar-filters">
          <FilterSelect label="Status" value={status} options={options.statuses} onChange={setStatus} />
          <FilterSelect label="Area" value={area} options={options.areas} onChange={setArea} />
          <FilterSelect label="Joined" value={joined} options={['Any time', 'Last 7 days', 'Last 30 days', 'Last 90 days']} onChange={setJoined} />
          <label className="admin-filter">
            <span>Sort</span>
            <select value={sort} onChange={(event) => setSort(event.target.value)}>
              {SORTS.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
            </select>
          </label>
        </div>
        {hasFilters && <button type="button" className="admin-link-btn" onClick={clearFilters}>Clear all</button>}
      </div>

      {loadError && <div className="admin-empty" role="alert"><strong>Turf owners unavailable</strong><p>{loadError}</p><button type="button" className="btn btn-secondary admin-action-btn" onClick={refresh}>Retry</button></div>}
      {loading ? <div className="admin-empty" aria-live="polite">Loading turf owners…</div> : filtered.length === 0 && !loadError ? (
        rows.length === 0 ? (
          <TableEmpty icon="badge" title="No turf owners yet" text="Owners appear here once a turf is registered on the platform." />
        ) : (
          <TableEmpty icon="search" title="No matching owners" text="No owner matches the current search and filters."
            action={<button type="button" className="btn btn-secondary admin-action-btn" onClick={clearFilters}>Clear filters</button>} />
        )
      ) : (
        <>
          <div className="admin-table-wrap">
            <table className="admin-table">
              <thead>
                <tr>
                  <th>Owner</th>
                  <th>Email</th>
                  <th>Phone</th>
                  <th>Turfs</th>
                  <th>Status</th>
                  <th>Joined</th>
                  <th className="admin-col-actions">Actions</th>
                </tr>
              </thead>
              <tbody>
                {paged.map((row) => (
                  <tr key={row.id}>
                    <td data-label="Owner">
                      <button type="button" className="admin-cell-person" onClick={() => setSelectedId(row.id)}>
                        {row.profileImage
                          ? <img className="admin-avatar-img" src={row.profileImage} alt="" />
                          : <span className="admin-avatar">{row.initials}</span>}
                        <span className="admin-cell-person-text">
                          <strong>{row.name}</strong>
                          <small>{row.areas.join(', ') || '—'}</small>
                        </span>
                      </button>
                    </td>
                    <td data-label="Email"><span className="admin-cell-muted">{row.email}</span></td>
                    <td data-label="Phone"><span className="admin-cell-muted">{row.mobile || '—'}</span></td>
                    <td data-label="Turfs">
                      {row.turfCount ? <span className="admin-count-badge">{row.turfCount}</span> : <span className="admin-cell-muted">0</span>}
                    </td>
                    <td data-label="Status"><StatusPill status={row.status} /></td>
                    <td data-label="Joined"><span className="admin-cell-muted">{row.joinedLabel}</span></td>
                    <td data-label="Actions" className="admin-col-actions">
                      <div className="admin-row-actions">
                        <button type="button" className="admin-icon-action" title="View" aria-label={`View ${row.name}`} onClick={() => setSelectedId(row.id)}>
                          <AdminIcon name="eye" size={15} />
                        </button>
                        <button type="button" className="admin-icon-action" title="Edit" aria-label={`Edit ${row.name}`} onClick={() => setEditId(row.id)}>
                          <AdminIcon name="edit" size={15} />
                        </button>
                        {row.status === ACCOUNT_STATUS.PENDING && (
                          <button type="button" className="admin-icon-action ok" title="Approve" aria-label={`Approve ${row.name}`}
                            onClick={() => setConfirm({ row, action: 'approve' })}>
                            <AdminIcon name="check" size={15} />
                          </button>
                        )}
                        {row.status === ACCOUNT_STATUS.SUSPENDED ? (
                          <button type="button" className="admin-icon-action ok" title="Activate" aria-label={`Activate ${row.name}`}
                            onClick={() => setConfirm({ row, action: 'activate' })}>
                            <AdminIcon name="play" size={15} />
                          </button>
                        ) : (
                          <button type="button" className="admin-icon-action danger" title="Suspend" aria-label={`Suspend ${row.name}`}
                            onClick={() => setConfirm({ row, action: 'suspend' })}>
                            <AdminIcon name="ban" size={15} />
                          </button>
                        )}
                        <AdminDeleteAction
                          type="user"
                          id={row.id}
                          name={row.name}
                          onDeleted={() => {
                            setSelectedId(null);
                            refresh();
                            setToast({ tone: 'success', title: 'Turf owner deleted', text: `${row.name} was permanently removed.` });
                          }}
                        />
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <Pagination page={currentPage} pageCount={pageCount} total={filtered.length} pageSize={PAGE_SIZE} onPage={setPage} />
        </>
      )}

      <OwnerDetailDrawer
        owner={selected}
        onClose={() => setSelectedId(null)}
        onEdit={(id) => { setSelectedId(null); setEditId(id); }}
        onStatus={(row, action) => { setSelectedId(null); setConfirm({ row, action }); }}
      />

      <AdminUserEditModal
        user={editing}
        onClose={() => setEditId(null)}
        onSave={handleEditSave}
        extraDetails={editing && <OwnerTurfRegistrationDetails turfs={editing._turfs} />}
      />

      {confirm && (
        <ConfirmDialog
          open
          title={confirm.action === 'suspend' ? 'Suspend turf owner?' : confirm.action === 'approve' ? 'Approve turf owner?' : 'Activate turf owner?'}
          tone={confirm.action === 'suspend' ? 'danger' : 'primary'}
          confirmLabel={confirm.action === 'suspend' ? 'Suspend owner' : confirm.action === 'approve' ? 'Approve owner' : 'Activate owner'}
          message={confirm.action === 'suspend'
            ? `${confirm.row.name} will no longer be able to sign in and manage their turf(s). You can reactivate them at any time.`
            : confirm.action === 'approve'
              ? `${confirm.row.name} will be approved and can sign in to manage their turf(s).`
              : `${confirm.row.name} will regain access to the platform immediately.`}
          onCancel={() => setConfirm(null)}
          onConfirm={() => applyStatus(
            confirm.row,
            confirm.action === 'suspend' ? ACCOUNT_STATUS.SUSPENDED : ACCOUNT_STATUS.ACTIVE
          )}
        />
      )}

      <Toast toast={toast} onDismiss={() => setToast(null)} />
    </div>
  );
}

function OwnerDetailDrawer({ owner, onClose, onEdit, onStatus }) {
  if (!owner) return null;

  return (
    <Drawer open title="Turf owner details" onClose={onClose}>
      <div className="admin-detail-head">
        {owner.profileImage
          ? <img className="admin-detail-avatar" src={owner.profileImage} alt="" />
          : <span className="admin-detail-avatar placeholder">{owner.initials}</span>}
        <div>
          <h3>{owner.name}</h3>
          <p>{owner.turfNames.join(' · ') || 'No turf linked'}</p>
          <StatusPill status={owner.status} />
        </div>
      </div>

      {owner.status === ACCOUNT_STATUS.SUSPENDED && owner.suspensionReason && (
        <div className="admin-detail-note danger">
          <strong>Suspension reason</strong>
          <span>{owner.suspensionReason}</span>
        </div>
      )}

      <div className="admin-detail-actions">
        <button type="button" className="btn btn-secondary admin-action-btn" onClick={() => onEdit(owner.id)}>
          <AdminIcon name="cog" size={15} /> Edit
        </button>
        {owner.status === ACCOUNT_STATUS.PENDING && (
          <button type="button" className="btn btn-primary admin-action-btn" onClick={() => onStatus(owner, 'approve')}>
            <AdminIcon name="shield" size={15} /> Approve
          </button>
        )}
        {owner.status === ACCOUNT_STATUS.SUSPENDED ? (
          <button type="button" className="btn btn-primary admin-action-btn" onClick={() => onStatus(owner, 'activate')}>
            <AdminIcon name="shield" size={15} /> Activate
          </button>
        ) : (
          <button type="button" className="btn admin-btn-danger" onClick={() => onStatus(owner, 'suspend')}>
            <AdminIcon name="close" size={15} /> Suspend
          </button>
        )}
      </div>

      <AdminRegistrationDetails user={owner} />
      <OwnerTurfRegistrationDetails turfs={owner._turfs} />

      <p className="admin-detail-empty">Administrative changes are recorded in the platform activity log.</p>
    </Drawer>
  );
}

function DetailField({ label, value }) {
  return <div className="admin-detail-field"><span>{label}</span><strong>{formatDetailValue(value)}</strong></div>;
}

const formatDetailValue = (value) => {
  if (value === undefined || value === null || value === '') return '—';
  if (Array.isArray(value)) return value.map((item) => formatDetailValue(item)).filter((item) => item !== '—').join(', ') || '—';
  if (typeof value === 'object') {
    return Object.entries(value)
      .map(([key, item]) => `${key}: ${typeof item === 'object' && item !== null ? formatDetailValue(item) : String(item)}`)
      .join(' · ');
  }
  return String(value);
};

const formatOpeningHours = (value) => {
  if (typeof value === 'string') return value;
  if (!value || typeof value !== 'object' || Array.isArray(value)) return '';
  return Object.entries(value)
    .map(([day, hours]) => {
      if (!hours || typeof hours !== 'object') return `${day}: ${String(hours || 'Not set')}`;
      if (hours.open === false) return `${day}: Closed`;
      if (hours.open === true) return `${day} ${hours.from || ''}${hours.to ? `–${hours.to}` : ''}`.trim();
      return `${day}: Not set`;
    })
    .join(' · ');
};

function OwnerTurfRegistrationDetails({ turfs = [] }) {
  return (
    <section className="admin-detail-section admin-owner-turfs-detail">
      <h4>Registered turf details ({turfs.length})</h4>
      {turfs.length ? turfs.map((turf) => {
        const dimensions = turf.dimensions || {};
        const size = [dimensions.length, dimensions.width].filter(Boolean).join(' × ');
        const turfAddress = turf.turfAddress || {};
        const sports = Array.isArray(turf.sports) ? turf.sports : [];
        const facilities = Array.isArray(turf.features) ? turf.features : Array.isArray(turf.facilities) ? turf.facilities : [];
        return (
          <div className="admin-owner-turf-detail" key={turf.id}>
            <h5>{turf.name || 'Turf'}</h5>
            <div className="admin-detail-grid">
              <DetailField label="Description" value={turf.description} />
              <DetailField label="Type / dimensions" value={[turf.turfType, size && `${size} ${dimensions.unit || ''}`.trim()].filter(Boolean).join(' · ')} />
              <DetailField label="Playing areas" value={dimensions.playingAreas} />
              <DetailField label="Sports" value={sports.join(', ')} />
              <DetailField label="Facilities" value={facilities.join(', ')} />
              <DetailField label="Opening hours" value={formatOpeningHours(turf.openingHours)} />
              <DetailField label="Address" value={[turfAddress.house, turfAddress.street, turfAddress.area, turfAddress.city || turf.city, turfAddress.state, turfAddress.pincode].filter(Boolean).join(', ')} />
              <DetailField label="Location" value={turf.locationLabel} />
              <DetailField label="Contact number" value={turf.contactNumber} />
              <DetailField label="Turf email" value={turf.turfEmail} />
              <DetailField label="WhatsApp number" value={turf.whatsappNumber} />
              <DetailField label="Price per hour" value={turf.pricePerHour !== undefined ? `₹${Number(turf.pricePerHour).toLocaleString('en-IN')}` : ''} />
              <DetailField label="Booking instructions" value={turf.bookingInstructions} />
              <DetailField label="Rules" value={turf.rules} />
              <DetailField label="Payment QR" value={turf.paymentQrCode ? 'Uploaded' : 'Not provided'} />
              <DetailField label="WhatsApp QR" value={turf.whatsappQrCode ? 'Uploaded' : 'Not provided'} />
              <DetailField label="Images" value={`${(turf.images || []).length} uploaded`} />
              <DetailField label="Status" value={turf.status} />
            </div>
          </div>
        );
      }) : <p className="admin-detail-empty">No turf linked to this owner.</p>}
    </section>
  );
}

export default TurfOwnersPage;