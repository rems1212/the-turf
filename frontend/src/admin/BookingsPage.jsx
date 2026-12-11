import { useEffect, useMemo, useState } from 'react';
import AdminIcon from './AdminIcon';
import AdminDeleteAction from './AdminDeleteAction';
import { bookingApi } from '../config/api';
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

const PAGE_SIZE = 8;
const STATUS_OPTIONS = ['pending', 'approved', 'rejected', 'cancelled', 'completed'];
const NEXT_ACTIONS = {
  pending: [
    { status: 'approved', label: 'Approve', icon: 'check' },
    { status: 'rejected', label: 'Reject', icon: 'ban', danger: true },
    { status: 'cancelled', label: 'Cancel', icon: 'close', danger: true },
  ],
  approved: [
    { status: 'completed', label: 'Complete', icon: 'check' },
    { status: 'cancelled', label: 'Cancel', icon: 'close', danger: true },
  ],
};

const formatDate = (value) => value
  ? new Date(value).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' })
  : '—';
const money = (value) => `₹${Number(value || 0).toLocaleString('en-IN')}`;

export default function BookingsPage() {
  const [rows, setRows] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [refreshKey, setRefreshKey] = useState(0);
  const [query, setQuery] = useState('');
  const [status, setStatus] = useState('All');
  const [page, setPage] = useState(1);
  const [selected, setSelected] = useState(null);
  const [confirm, setConfirm] = useState(null);
  const [toast, setToast] = useState(null);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError('');
    bookingApi.list()
      .then((bookings) => {
        if (active) setRows(bookings.map((booking) => ({
          ...booking,
          id: String(booking._id || booking.id),
          turfName: booking.turf?.name || 'Turf unavailable',
          status: booking.status || 'unknown',
        })));
      })
      .catch((requestError) => {
        if (active) {
          setRows([]);
          setError(requestError.message || 'Unable to load database bookings.');
        }
      })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [refreshKey]);

  const filtered = useMemo(() => {
    const search = query.trim().toLowerCase();
    return rows.filter((row) => {
      const searchable = [row.customerName, row.email, row.phone, row.turfName, row.sport]
        .filter(Boolean).join(' ').toLowerCase();
      return (!search || searchable.includes(search)) && (status === 'All' || row.status === status);
    });
  }, [rows, query, status]);
  const pageCount = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const currentPage = Math.min(page, pageCount);
  const pageRows = filtered.slice((currentPage - 1) * PAGE_SIZE, currentPage * PAGE_SIZE);
  const refresh = () => setRefreshKey((value) => value + 1);

  useEffect(() => { setPage(1); }, [query, status]);
  useEffect(() => { if (page > pageCount) setPage(pageCount); }, [page, pageCount]);

  const updateStatus = async () => {
    if (!confirm) return;
    try {
      await bookingApi.updateStatus(confirm.row.id, confirm.action.status);
      setConfirm(null);
      refresh();
      setToast({
        title: `Booking ${confirm.action.status}`,
        text: `${confirm.row.customerName}'s booking was updated.`,
        tone: confirm.action.danger ? 'warn' : 'success',
      });
    } catch (requestError) {
      setToast({ title: 'Booking not updated', text: requestError.message || 'Unable to update booking.', tone: 'danger' });
    }
  };

  return (
    <div className="admin-list-page">
      <div className="admin-dash-head">
        <div><span className="section-kicker">BOOKINGS</span><h2>Turf booking management</h2><p>Database bookings and current reservation statuses. {rows.length} total.</p></div>
      </div>
      <div className="admin-toolbar">
        <SearchInput value={query} onChange={setQuery} placeholder="Search customer, contact, turf or sport…" />
        <div className="admin-toolbar-filters">
          <FilterSelect label="Status" value={status} options={['All', ...STATUS_OPTIONS]} onChange={setStatus} />
        </div>
      </div>
      {error && <div className="admin-empty" role="alert"><strong>Bookings unavailable</strong><p>{error}</p><button type="button" className="btn btn-secondary admin-action-btn" onClick={refresh}>Retry</button></div>}
      {loading ? <p role="status">Loading bookings…</p> : !error && (pageRows.length ? (
        <>
          <div className="admin-table-wrap">
            <table className="admin-table">
              <thead><tr><th>Customer</th><th>Turf</th><th>Sport</th><th>Date & time</th><th>Amount</th><th>Payment</th><th>Status</th><th className="admin-col-actions">Actions</th></tr></thead>
              <tbody>{pageRows.map((row) => (
                <tr key={row.id}>
                  <td data-label="Customer"><div className="admin-cell-person"><span className="admin-cell-person-text"><strong>{row.customerName}</strong><small>{row.email}</small></span></div></td>
                  <td data-label="Turf">{row.turfName}</td>
                  <td data-label="Sport">{row.sport}</td>
                  <td data-label="Date & time">{formatDate(row.date)}<small className="admin-cell-muted">{row.fromTime}–{row.toTime}</small></td>
                  <td data-label="Amount">{money(row.amount)}</td>
                  <td data-label="Payment"><StatusPill status={row.paymentStatus} /></td>
                  <td data-label="Status"><StatusPill status={row.status} /></td>
                  <td data-label="Actions" className="admin-col-actions">
                    <div className="admin-row-actions">
                      <button type="button" className="admin-icon-action" title="View booking" aria-label={`View booking for ${row.customerName}`} onClick={() => setSelected(row)}><AdminIcon name="eye" size={15} /></button>
                      {(NEXT_ACTIONS[row.status] || []).map((action) => (
                        <button
                          type="button"
                          className={`admin-icon-action ${action.danger ? 'danger' : 'ok'}`}
                          title={action.label}
                          aria-label={`${action.label} booking for ${row.customerName}`}
                          key={action.status}
                          onClick={() => setConfirm({ row, action })}
                        ><AdminIcon name={action.icon} size={15} /></button>
                      ))}
                      <AdminDeleteAction
                        type="booking"
                        id={row.id}
                        name={`booking for ${row.customerName}`}
                        onDeleted={() => {
                          setSelected(null);
                          refresh();
                          setToast({ tone: 'success', title: 'Booking deleted', text: `${row.customerName}'s booking and linked payment records were removed.` });
                        }}
                      />
                    </div>
                  </td>
                </tr>
              ))}</tbody>
            </table>
          </div>
          <Pagination page={currentPage} pageCount={pageCount} total={filtered.length} pageSize={PAGE_SIZE} onPage={setPage} />
        </>
      ) : <TableEmpty icon="calendar" title={rows.length ? 'No matching bookings' : 'No bookings yet'} text={rows.length ? 'Adjust the search or status filter.' : 'Customer bookings will appear here when they are created.'} />)}
      {selected && <Drawer open title="Booking details" onClose={() => setSelected(null)}>
        <dl className="admin-detail-list">
          <div><dt>Customer</dt><dd>{selected.customerName}</dd></div>
          <div><dt>Email</dt><dd>{selected.email}</dd></div>
          <div><dt>Phone</dt><dd>{selected.phone}</dd></div>
          <div><dt>Turf</dt><dd>{selected.turfName}</dd></div>
          <div><dt>Date & time</dt><dd>{formatDate(selected.date)} · {selected.fromTime}–{selected.toTime}</dd></div>
          <div><dt>Sport</dt><dd>{selected.sport}</dd></div>
          <div><dt>Amount</dt><dd>{money(selected.amount)}</dd></div>
          <div><dt>Notes</dt><dd>{selected.notes || 'No notes'}</dd></div>
        </dl>
      </Drawer>}
      {confirm && <ConfirmDialog
        open
        title={`${confirm.action.label} booking?`}
        message={`This will update the booking status to ${confirm.action.status}. The change is saved to the database.`}
        confirmLabel={confirm.action.label}
        onCancel={() => setConfirm(null)}
        onConfirm={updateStatus}
      />}
      <Toast toast={toast} onDismiss={() => setToast(null)} />
    </div>
  );
}
