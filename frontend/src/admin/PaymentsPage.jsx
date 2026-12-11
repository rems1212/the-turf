import { useEffect, useState } from 'react';
import AdminIcon from './AdminIcon';
import AdminDeleteAction from './AdminDeleteAction';
import { paymentApi } from '../config/api';
import {
  Drawer,
  FilterSelect,
  Pagination,
  StatusPill,
  TableEmpty,
  Toast,
} from './AdminUI';

const PAGE_SIZE = 50;
const PAYMENT_STATUSES = ['created', 'pending', 'authorized', 'paid', 'failed', 'cancelled', 'expired', 'refunded'];
const formatDate = (value) => value
  ? new Date(value).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' })
  : '—';
const money = (value, currency = 'INR') => new Intl.NumberFormat('en-IN', {
  style: 'currency',
  currency,
  maximumFractionDigits: 2,
}).format(Number(value || 0));

export default function PaymentsPage() {
  const [rows, setRows] = useState([]);
  const [page, setPage] = useState(1);
  const [pageCount, setPageCount] = useState(1);
  const [total, setTotal] = useState(0);
  const [status, setStatus] = useState('All');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [refreshKey, setRefreshKey] = useState(0);
  const [selected, setSelected] = useState(null);
  const [reconciling, setReconciling] = useState(false);
  const [toast, setToast] = useState(null);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError('');
    paymentApi.listAdmin({ page, limit: PAGE_SIZE, ...(status !== 'All' ? { status } : {}) })
      .then((result) => {
        if (!active) return;
        const payments = result.payments || [];
        setRows(payments);
        const metadata = result.pagination || {};
        const pages = Math.max(1, Number(metadata.pages) || 1);
        setPageCount(pages);
        setTotal(Number(metadata.total) || payments.length);
        if (page > pages) setPage(pages);
      })
      .catch((requestError) => {
        if (active) {
          setRows([]);
          setError(requestError.message || 'Unable to load database payments.');
        }
      })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [page, refreshKey, status]);

  const refresh = () => setRefreshKey((value) => value + 1);
  const reconcile = async () => {
    setReconciling(true);
    try {
      const result = await paymentApi.reconcilePending();
      setToast({
        title: 'Payment reconciliation complete',
        text: `${result.reconciled} pending payment${result.reconciled === 1 ? '' : 's'} checked with the payment provider.`,
      });
      refresh();
    } catch (requestError) {
      setToast({ title: 'Reconciliation failed', text: requestError.message || 'Unable to reconcile pending payments.', tone: 'danger' });
    } finally {
      setReconciling(false);
    }
  };

  return (
    <div className="admin-list-page">
      <div className="admin-dash-head">
        <div><span className="section-kicker">PAYMENTS</span><h2>Payment records</h2><p>Persisted transactions and provider-confirmed statuses. {total} total.</p></div>
        <div className="admin-dash-head-actions">
          <button type="button" className="btn btn-secondary admin-action-btn" onClick={reconcile} disabled={reconciling}>
            <AdminIcon name="pulse" size={16} /> {reconciling ? 'Reconciling…' : 'Reconcile pending'}
          </button>
        </div>
      </div>
      <div className="admin-toolbar">
        <div className="admin-toolbar-filters">
          <FilterSelect label="Status" value={status} options={['All', ...PAYMENT_STATUSES]} onChange={(value) => { setStatus(value); setPage(1); }} />
        </div>
      </div>
      {error && <div className="admin-empty" role="alert"><strong>Payments unavailable</strong><p>{error}</p><button type="button" className="btn btn-secondary admin-action-btn" onClick={refresh}>Retry</button></div>}
      {loading ? <p role="status">Loading payment records…</p> : !error && (rows.length ? (
        <>
          <div className="admin-table-wrap">
            <table className="admin-table">
              <thead><tr><th>Payer</th><th>Amount</th><th>Provider</th><th>Order</th><th>Status</th><th>Paid</th><th>Created</th><th className="admin-col-actions">Actions</th></tr></thead>
              <tbody>{rows.map((payment) => (
                <tr key={payment.id}>
                  <td data-label="Payer"><div className="admin-cell-person"><span className="admin-cell-person-text"><strong>{payment.payer?.name || 'Account unavailable'}</strong><small>{payment.payer?.email || '—'}</small></span></div></td>
                  <td data-label="Amount">{money(payment.amount, payment.currency)}</td>
                  <td data-label="Provider">{payment.provider || 'Manual'}</td>
                  <td data-label="Order"><span className="admin-cell-muted">{payment.providerOrderId || payment.id}</span></td>
                  <td data-label="Status"><StatusPill status={payment.status} /></td>
                  <td data-label="Paid">{formatDate(payment.paidAt)}</td>
                  <td data-label="Created">{formatDate(payment.createdAt)}</td>
                  <td data-label="Actions" className="admin-col-actions">
                    <div className="admin-row-actions">
                      <button type="button" className="admin-icon-action" title="View payment" aria-label={`View payment ${payment.id}`} onClick={() => setSelected(payment)}><AdminIcon name="eye" size={15} /></button>
                      <AdminDeleteAction
                        type="payment"
                        id={payment.id}
                        name={`payment ${payment.providerOrderId || payment.id}`}
                        onDeleted={() => {
                          setSelected(null);
                          refresh();
                          setToast({ title: 'Payment deleted', text: 'The payment and its provider event history were permanently removed.', tone: 'warn' });
                        }}
                      />
                    </div>
                  </td>
                </tr>
              ))}</tbody>
            </table>
          </div>
          <Pagination page={page} pageCount={pageCount} total={total} pageSize={PAGE_SIZE} onPage={setPage} />
        </>
      ) : <TableEmpty
        icon="credit-card"
        title={status !== 'All' ? 'No payments match this status' : 'No payment records yet'}
        text={status !== 'All' ? 'Choose another status to see more payment records.' : 'Payment transactions will appear here after a customer starts checkout.'}
      />)}
      {selected && <Drawer open title="Payment details" onClose={() => setSelected(null)}>
        <dl className="admin-detail-list">
          <div><dt>Payment ID</dt><dd>{selected.id}</dd></div>
          <div><dt>Payer</dt><dd>{selected.payer?.name || 'Account unavailable'} · {selected.payer?.email || '—'}</dd></div>
          <div><dt>Amount</dt><dd>{money(selected.amount, selected.currency)}</dd></div>
          <div><dt>Status</dt><dd><StatusPill status={selected.status} /></dd></div>
          <div><dt>Provider</dt><dd>{selected.provider || 'Manual'}</dd></div>
          <div><dt>Provider order ID</dt><dd>{selected.providerOrderId || '—'}</dd></div>
          <div><dt>Provider payment ID</dt><dd>{selected.providerPaymentId || '—'}</dd></div>
          <div><dt>Provider status</dt><dd>{selected.providerStatus || '—'}</dd></div>
          <div><dt>Related booking</dt><dd>{selected.booking || '—'}</dd></div>
          <div><dt>Related registration</dt><dd>{selected.registration || '—'}</dd></div>
          <div><dt>Paid at</dt><dd>{formatDate(selected.paidAt)}</dd></div>
          <div><dt>Refunded at</dt><dd>{formatDate(selected.refundedAt)}</dd></div>
        </dl>
      </Drawer>}
      <Toast toast={toast} onDismiss={() => setToast(null)} />
    </div>
  );
}
