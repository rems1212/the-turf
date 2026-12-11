import { useCallback, useEffect, useState } from 'react';
import AdminIcon from './AdminIcon';
import AdminDeleteAction from './AdminDeleteAction';
import { notificationApi } from '../config/api';
import { timeAgo } from '../data/dashboardSelectors';
import { PaginationControls } from '../components/Pagination';

const PAGE_SIZE = 10;

export default function NotificationsPage() {
  const [notifications, setNotifications] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const [totalCount, setTotalCount] = useState(0);

  const load = useCallback(async (requestedPage) => {
    setLoading(true);
    setError('');
    try {
      const result = await notificationApi.list({ page: requestedPage, limit: PAGE_SIZE });
      setNotifications(result.notifications || []);
      const metadata = result.pagination || {};
      const total = Number(metadata.total ?? metadata.totalItems ?? metadata.count ?? (result.notifications || []).length);
      const pages = Number(metadata.totalPages ?? metadata.pages ?? metadata.pageCount ?? Math.ceil(total / PAGE_SIZE));
      setTotalCount(total);
      setTotalPages(Math.max(1, pages || 1));
      if (requestedPage > pages && pages > 0) setPage(pages);
    } catch (requestError) {
      setError(requestError.message || 'Unable to load notifications.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { load(page); }, [load, page]);

  const unread = notifications.filter((item) => !item.read).length;
  const markRead = async (id) => {
    try {
      await notificationApi.markRead(id);
      setNotifications((items) => items.map((item) => item.id === id ? { ...item, read: true } : item));
    } catch (requestError) {
      setError(requestError.message || 'Unable to update notification status.');
    }
  };
  const markAll = async () => {
    try {
      await notificationApi.markAllRead();
      setNotifications((items) => items.map((item) => ({ ...item, read: true })));
    } catch (requestError) {
      setError(requestError.message || 'Unable to mark notifications as read.');
    }
  };

  return <div className="admin-list-page">
    <div className="admin-dash-head"><div><span className="section-kicker">NOTIFICATIONS</span><h2>Platform inbox</h2><p>{unread ? `${unread} unread notification${unread === 1 ? '' : 's'}` : 'You are all caught up.'}</p></div>{unread > 0 && <button type="button" className="btn btn-secondary admin-action-btn" onClick={markAll}><AdminIcon name="check" size={16} /> Mark all as read</button>}</div>
    {error && <div className="admin-empty" role="alert"><strong>Notification update failed</strong><p>{error}</p><button type="button" className="btn btn-secondary admin-action-btn" onClick={() => load(page)}>Retry loading</button></div>}
    {loading ? <div className="admin-empty" aria-live="polite">Loading notifications…</div> : notifications.length ? <><section className="admin-panel notification-list">{notifications.map((notification) => <article className={`notification-item ${notification.read ? '' : 'is-unread'}`} key={notification.id}><span className="notification-icon"><AdminIcon name="bell" size={17} /></span><div className="notification-copy"><strong>{notification.type.replace(/-/g, ' ')}</strong><p>{notification.message}</p><small>{timeAgo(notification.createdAt)}</small></div><div className="notification-actions">{!notification.read && <button type="button" className="admin-link-btn" onClick={() => markRead(notification.id)}>Mark as read</button>}<span className={`notification-dot ${notification.read ? 'read' : ''}`} aria-label={notification.read ? 'Read' : 'Unread'} /><AdminDeleteAction type="notification" id={notification.id} name="notification" onDeleted={() => load(page)} /></div></article>)}</section>{totalPages > 1 && <PaginationControls page={page} currentPage={page} pageSize={PAGE_SIZE} totalItems={totalCount} totalPages={totalPages} onPageChange={setPage} />}</> : !error && <div className="admin-empty"><span className="admin-empty-icon"><AdminIcon name="bell" size={20} /></span><strong>No notifications yet</strong><p>Notifications for this administrator will appear here when platform events occur.</p></div>}
  </div>;
}
