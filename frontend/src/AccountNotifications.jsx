import { useEffect, useState } from 'react';
import { notificationApi } from './config/api';
import AdminIcon from './admin/AdminIcon';
import { timeAgo } from './data/dashboardSelectors';
import { PaginationControls } from './components/Pagination';

export default function AccountNotifications() {
  const [notifications, setNotifications] = useState([]);
  const [pagination, setPagination] = useState({ page: 1, pages: 1, total: 0, limit: 10 });
  const [page, setPage] = useState(1);
  const [refreshKey, setRefreshKey] = useState(0);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError('');
    notificationApi.list({ limit: 10, page }).then((result) => {
      if (!active) return;
      setNotifications(result.notifications || []);
      setPagination(result.pagination || { page, pages: 1, total: result.notifications?.length || 0, limit: 10 });
    }).catch((requestError) => {
      if (active) setError(requestError.message || 'Unable to load account notifications.');
    }).finally(() => {
      if (active) setLoading(false);
    });
    return () => { active = false; };
  }, [page, refreshKey]);

  const markRead = async (id) => {
    try {
      await notificationApi.markRead(id);
      setNotifications((items) => items.map((item) => item.id === id ? { ...item, read: true } : item));
    } catch (requestError) {
      setError(requestError.message || 'Unable to update notification.');
    }
  };

  return <section className="dashboard-block account-notifications" aria-label="Account notifications">
    <div className="coach-section-heading">
      <div><span className="section-kicker">ACCOUNT UPDATES</span><h2>Notifications</h2></div>
      <button type="button" className="btn btn-secondary" onClick={() => setRefreshKey((current) => current + 1)}>Refresh</button>
    </div>
    {error && <p className="form-alert" role="alert">{error}</p>}
    {loading ? <p role="status">Loading account updates…</p> : notifications.length ? <div className="request-history-list">
      {notifications.map((notification) => <article className="request-history-item" key={notification.id}>
        <div><strong>{notification.type.replace(/-/g, ' ')}</strong><span>{notification.message}</span><small>{timeAgo(notification.createdAt)}</small></div>
        {!notification.read && <button type="button" className="text-button" onClick={() => markRead(notification.id)}>Mark as read</button>}
      </article>)}
      <PaginationControls page={pagination.page} pageCount={pagination.pages} total={pagination.total} pageSize={pagination.limit} onPage={setPage} label="Account notification pages" />
    </div> : !error && <div className="coach-empty-state account-notification-empty"><div className="account-notification-empty-heading"><AdminIcon name="bell" size={18} /><strong>No account updates</strong></div><p>Profile and request decisions will appear here.</p></div>}
  </section>;
}
