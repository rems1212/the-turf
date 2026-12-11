import { useEffect, useMemo, useState } from 'react';
import AdminIcon from './AdminIcon';
import AdminDeleteAction from './AdminDeleteAction';
import { ConfirmDialog, Drawer, FilterSelect, SearchInput, StatusPill, Toast } from './AdminUI';
import { adminApi } from '../config/api';
import { PaginationControls } from '../components/Pagination';
import { AdminRegistrationDetails, AdminUserEditModal } from './AdminUserProfile';

const PAGE_SIZE = 10;
const formatDate = (value) => value ? new Date(value).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' }) : '—';

export default function StaffManagementPage() {
  const [refreshKey, setRefreshKey] = useState(0);
  const [query, setQuery] = useState('');
  const [roleFilter, setRoleFilter] = useState('All');
  const [statusFilter, setStatusFilter] = useState('All');
  const [selectedId, setSelectedId] = useState(null);
  const [editId, setEditId] = useState(null);
  const [confirm, setConfirm] = useState(null);
  const [toast, setToast] = useState(null);
  const [staffAccounts, setStaffAccounts] = useState([]);
  const [applications, setApplications] = useState([]);
  const [staffLoading, setStaffLoading] = useState(true);
  const [staffError, setStaffError] = useState('');
  const [applicationsLoading, setApplicationsLoading] = useState(false);
  const [applicationsError, setApplicationsError] = useState('');
  const [staffPage, setStaffPage] = useState(1);
  const [applicationsPage, setApplicationsPage] = useState(1);

  const rows = useMemo(() => staffAccounts.map((account) => ({
    ...account,
    kind: account.role,
    name: account.fullName || 'Staff member',
    initials: String(account.fullName || 'Staff member').split(/\s+/).slice(0, 2).map((part) => part[0]).join('').toUpperCase(),
    mobile: account.phone || '',
    status: account.active ? 'active' : 'suspended',
    sportsLabel: account.sports?.join(', ') || '—',
    applicationCount: applications.filter((item) => item.applicant?.id === account.id).length,
  })), [staffAccounts, applications]);
  const selected = rows.find((row) => row.id === selectedId) || null;
  const editing = rows.find((row) => row.id === editId) || null;

  const loadApplications = async () => {
    setApplicationsLoading(true);
    setApplicationsError('');
    try {
      const records = await adminApi.listStaffApplications();
      setApplications(records.map((application) => ({
        ...application,
        applicantName: application.applicant?.fullName || 'Unknown staff member',
        applicantEmail: application.applicant?.email || '',
        applicantRole: application.role === 'coach' ? 'Coach' : 'Scorer',
        tournamentName: application.tournament?.name || 'Tournament',
        sport: application.tournament?.sport || '',
        appliedAt: application.createdAt,
      })));
    } catch (error) {
      setApplicationsError(error.message || 'Unable to load staff applications.');
    } finally {
      setApplicationsLoading(false);
    }
  };

  const loadStaff = async () => {
    setStaffLoading(true);
    setStaffError('');
    try {
      const [coaches, scorers] = await Promise.all([
        adminApi.listAllUsers({ role: 'coach' }),
        adminApi.listAllUsers({ role: 'scorer' }),
      ]);
      setStaffAccounts([...coaches, ...scorers]);
    } catch (error) {
      setStaffError(error.message || 'Unable to load staff accounts.');
    } finally {
      setStaffLoading(false);
    }
  };

  useEffect(() => {
    loadStaff();
    loadApplications();
  }, [refreshKey]);
  const filtered = rows.filter((row) => {
    const haystack = [row.name, row.email, row.mobile, row.sportsLabel, row.kind].join(' ').toLowerCase();
    return (!query || haystack.includes(query.trim().toLowerCase()))
      && (roleFilter === 'All' || row.kind === roleFilter)
      && (statusFilter === 'All' || row.status === statusFilter);
  });
  const staffTotalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const applicationTotalPages = Math.max(1, Math.ceil(applications.length / PAGE_SIZE));
  const staffPageRows = filtered.slice((staffPage - 1) * PAGE_SIZE, staffPage * PAGE_SIZE);
  const applicationPageRows = applications.slice((applicationsPage - 1) * PAGE_SIZE, applicationsPage * PAGE_SIZE);
  useEffect(() => {
    if (staffPage > staffTotalPages) setStaffPage(staffTotalPages);
  }, [staffPage, staffTotalPages]);
  useEffect(() => {
    if (applicationsPage > applicationTotalPages) setApplicationsPage(applicationTotalPages);
  }, [applicationsPage, applicationTotalPages]);
  const updateQuery = (value) => { setQuery(value); setStaffPage(1); };
  const updateRoleFilter = (value) => { setRoleFilter(value); setStaffPage(1); };
  const updateStatusFilter = (value) => { setStatusFilter(value); setStaffPage(1); };

  const refresh = () => setRefreshKey((value) => value + 1);

  const updateStatus = async (row, nextStatus) => {
    try {
      if (nextStatus === 'suspended') await adminApi.deactivateUser(row.id);
      else await adminApi.reactivateUser(row.id);
      setConfirm(null);
      refresh();
      setToast({ tone: nextStatus === 'suspended' ? 'warn' : 'success', title: 'Staff updated', text: `${row.name} marked ${nextStatus}.` });
    } catch (error) {
      setToast({ tone: 'danger', title: 'Action failed', text: error.message || 'Unable to save the staff status.' });
    }
  };

  const updateApplicationStatus = async (applicationId, nextStatus) => {
    try {
      await adminApi.decideStaffApplication(applicationId, nextStatus);
      await loadApplications();
      setToast({
        tone: nextStatus === 'approved' ? 'success' : 'warn',
        title: 'Application reviewed',
        text: `Application marked ${nextStatus}.`,
      });
    } catch (error) {
      setToast({ tone: 'danger', title: 'Action failed', text: error.message || 'Unable to save the application decision.' });
    }
  };

  const saveStaffProfile = async (patch) => {
    try {
      await adminApi.updateUser(editId, { fullName: patch.fullName, phone: patch.phone, profile: patch.profile });
      setEditId(null);
      refresh();
      setToast({ tone: 'success', title: 'Staff profile updated', text: 'Changes saved successfully.' });
      return true;
    } catch (error) {
      setToast({ tone: 'danger', title: 'Update failed', text: error.message || 'Unable to update staff profile.' });
      return false;
    }
  };

  return (
    <div className="admin-list-page">
      <div className="admin-dash-head">
        <div>
          <span className="section-kicker">COACHES &amp; SCORERS</span>
          <h2>Staff management</h2>
          <p>Review role-based registrations, activity and tournament applications across every sport.</p>
        </div>
        <div className="admin-stat-mini-grid registration-summary">
          <div className="admin-stat-mini"><strong>{rows.length}</strong><span>Total</span></div>
          <div className="admin-stat-mini"><strong>{rows.filter((row) => row.status === 'pending').length}</strong><span>Pending</span></div>
        </div>
      </div>

      <div className="admin-toolbar">
        <SearchInput value={query} onChange={updateQuery} placeholder="Search name, email or sport…" />
        <div className="admin-toolbar-filters">
          <FilterSelect label="Role" value={roleFilter} options={['All', 'coach', 'scorer']} onChange={updateRoleFilter} />
          <FilterSelect label="Status" value={statusFilter} options={['All', 'active', 'suspended']} onChange={updateStatusFilter} />
        </div>
      </div>

      <div className="admin-table-wrap">
        {staffError && <div className="admin-empty" role="alert"><strong>Staff accounts could not be loaded</strong><p>{staffError}</p><button type="button" className="btn btn-secondary" onClick={refresh}>Retry</button></div>}
        {staffLoading && <div className="admin-empty" role="status"><strong>Loading staff accounts…</strong></div>}
        {applicationsError && <div className="admin-empty" role="alert"><strong>Applications could not be loaded</strong><p>{applicationsError}</p><button type="button" className="btn btn-secondary" onClick={loadApplications}>Retry</button></div>}
        <table className="admin-table">
          <thead>
            <tr>
              <th>Staff</th>
              <th>Role</th>
              <th>Sports</th>
              <th>Email</th>
              <th>Applications</th>
              <th>Status</th>
              <th>Joined</th>
              <th className="admin-col-actions">Actions</th>
            </tr>
          </thead>
          <tbody>
            {staffPageRows.map((row) => (
              <tr key={row.id}>
                <td data-label="Staff">
                  <button type="button" className="admin-cell-person" onClick={() => setSelectedId(row.id)}>
                    <span className="admin-avatar"><AdminIcon name="user" size={16} /></span>
                    <span className="admin-cell-person-text">
                      <strong>{row.name}</strong>
                      <small>{row.mobile}</small>
                    </span>
                  </button>
                </td>
                <td data-label="Role">{row.kind === 'coach' ? 'Coach' : 'Scorer'}</td>
                <td data-label="Sports">{row.sportsLabel}</td>
                <td data-label="Email">{row.email}</td>
                <td data-label="Applications"><span className="admin-count-badge">{row.applicationCount}</span></td>
                <td data-label="Status"><StatusPill status={row.status} /></td>
                <td data-label="Joined">{formatDate(row.createdAt)}</td>
                <td data-label="Actions" className="admin-col-actions">
                  <div className="admin-row-actions">
                      <button type="button" className="admin-icon-action" title="View" aria-label={`View ${row.name}`} onClick={() => setSelectedId(row.id)}><AdminIcon name="eye" size={15} /></button>
                      <button type="button" className="admin-icon-action" title="Edit" aria-label={`Edit ${row.name}`} onClick={() => setEditId(row.id)}><AdminIcon name="edit" size={15} /></button>
                    {row.status !== 'suspended' && row.status !== 'rejected' && (
                      <button type="button" className="admin-icon-action warn" title="Suspend" aria-label={`Suspend ${row.name}`} onClick={() => setConfirm({ type: 'suspend', row })}><AdminIcon name="ban" size={15} /></button>
                    )}
                    {row.status === 'suspended' && (
                      <button type="button" className="admin-icon-action ok" title="Activate" aria-label={`Activate ${row.name}`} onClick={() => setConfirm({ type: 'active', row })}><AdminIcon name="check" size={15} /></button>
                    )}
                    <AdminDeleteAction type="user" id={row.id} name={row.name} onDeleted={() => { refresh(); setToast({ tone: 'warn', title: 'Staff account deleted', text: `${row.name} was permanently removed.` }); }} />
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {!staffLoading && !staffError && !filtered.length && <div className="admin-empty"><strong>No staff found</strong><p>Coach and scorer accounts will appear here after registration.</p></div>}
        {!staffLoading && !staffError && filtered.length > PAGE_SIZE && <PaginationControls page={staffPage} currentPage={staffPage} pageSize={PAGE_SIZE} totalItems={filtered.length} totalPages={staffTotalPages} onPageChange={setStaffPage} />}
      </div>

      <section className="admin-list-page">
        <div className="admin-dash-head">
          <div>
            <span className="section-kicker">TOURNAMENT ASSIGNMENTS</span>
            <h2>Staff applications</h2>
            <p>Review Coach and Scorer requests for tournament coverage.</p>
          </div>
        </div>
        <div className="admin-table-wrap">
          <table className="admin-table">
            <thead>
              <tr>
                <th>Applicant</th>
                <th>Role</th>
                <th>Email</th>
                <th>Tournament</th>
                <th>Sport</th>
                <th>Request details</th>
                <th>Applied</th>
                <th>Status</th>
                <th className="admin-col-actions">Actions</th>
              </tr>
            </thead>
            <tbody>
              {applicationPageRows.map((application) => (
                <tr key={application.id}>
                  <td data-label="Applicant">{application.applicantName}</td>
                  <td data-label="Role">{application.applicantRole}</td>
                  <td data-label="Email">{application.applicantEmail || '—'}</td>
                  <td data-label="Tournament">{application.tournamentName}</td>
                  <td data-label="Sport">{application.sport || '—'}</td>
                  <td data-label="Request details">{application.details || 'Tournament coaching request'}</td>
                  <td data-label="Applied">{formatDate(application.appliedAt || application.createdAt)}</td>
                  <td data-label="Status"><StatusPill status={application.status} /></td>
                  <td data-label="Actions" className="admin-col-actions">
                    {application.status === 'pending' ? (
                      <div className="admin-row-actions">
                        <button type="button" className="admin-icon-action ok" title="Approve application" aria-label={`Approve ${application.applicantName}'s application for ${application.tournamentName}`} onClick={() => updateApplicationStatus(application.id, 'approved')}><AdminIcon name="check" size={15} /></button>
                        <button type="button" className="admin-icon-action danger" title="Reject application" aria-label={`Reject ${application.applicantName}'s application for ${application.tournamentName}`} onClick={() => updateApplicationStatus(application.id, 'rejected')}><AdminIcon name="close" size={15} /></button>
                        <AdminDeleteAction type="staff-application" id={application.id} name={`${application.applicantName}'s ${application.applicantRole.toLowerCase()} application`} onDeleted={() => { loadApplications(); setToast({ tone: 'warn', title: 'Application deleted', text: 'The staff application and its linked history were removed.' }); }} />
                      </div>
                    ) : <div className="admin-row-actions"><span className="admin-cell-muted">Reviewed</span><AdminDeleteAction type="staff-application" id={application.id} name={`${application.applicantName}'s ${application.applicantRole.toLowerCase()} application`} onDeleted={() => { loadApplications(); setToast({ tone: 'warn', title: 'Application deleted', text: 'The staff application and its linked history were removed.' }); }} /></div>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {!applicationsLoading && !applications.length && <div className="admin-empty"><strong>No applications yet</strong><p>Coach and Scorer tournament applications will appear here for review.</p></div>}
          {applicationsLoading && <div className="admin-empty" role="status"><strong>Loading applications…</strong></div>}
          {!applicationsLoading && applications.length > PAGE_SIZE && <PaginationControls page={applicationsPage} currentPage={applicationsPage} pageSize={PAGE_SIZE} totalItems={applications.length} totalPages={applicationTotalPages} onPageChange={setApplicationsPage} />}
        </div>
      </section>

      {confirm && (
        <ConfirmDialog
          open
          title={confirm.type === 'suspend' ? 'Suspend staff member?' : 'Reactivate staff member?'}
          message={confirm.type === 'suspend'
              ? `${confirm.row.name} will be temporarily suspended and unable to access their profile.`
              : `${confirm.row.name} will be reactivated and can continue receiving tournament assignments.`}
          onCancel={() => setConfirm(null)}
          onConfirm={() => {
            if (confirm.type === 'suspend') updateStatus(confirm.row, 'suspended');
            else updateStatus(confirm.row, 'active');
          }}
        />
      )}
      <StaffDetailDrawer
        staff={selected}
        onClose={() => setSelectedId(null)}
        onEdit={(id) => { setSelectedId(null); setEditId(id); }}
        onStatus={(row, type) => { setSelectedId(null); setConfirm({ type, row }); }}
      />
      <AdminUserEditModal user={editing} onClose={() => setEditId(null)} onSave={saveStaffProfile} />
      <Toast toast={toast} onDismiss={() => setToast(null)} />
    </div>
  );
}

function StaffDetailDrawer({ staff, onClose, onEdit, onStatus }) {
  if (!staff) return null;
  return (
    <Drawer open title={`${staff.role === 'coach' ? 'Coach' : 'Scorer'} details`} onClose={onClose}>
      <div className="admin-detail-head">
        <span className="admin-detail-avatar placeholder">{staff.initials}</span>
        <div>
          <h3>{staff.name}</h3>
          <p>{staff.role === 'coach' ? 'Coach' : 'Scorer'} · {staff.sportsLabel}</p>
          <StatusPill status={staff.status} />
        </div>
      </div>
      <div className="admin-detail-actions">
        <button type="button" className="btn btn-secondary admin-action-btn" onClick={() => onEdit(staff.id)}><AdminIcon name="edit" size={15} /> Edit profile</button>
        {staff.status === 'suspended' ? (
          <button type="button" className="btn btn-primary admin-action-btn" onClick={() => onStatus(staff, 'active')}><AdminIcon name="check" size={15} /> Reactivate</button>
        ) : (
          <button type="button" className="btn admin-btn-danger admin-action-btn" onClick={() => onStatus(staff, 'suspend')}><AdminIcon name="ban" size={15} /> Suspend</button>
        )}
      </div>
      <AdminRegistrationDetails user={staff} />
    </Drawer>
  );
}
