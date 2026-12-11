import { useState } from 'react';
import { createPortal } from 'react-dom';
import AdminIcon from './AdminIcon';
import { adminApi } from '../config/api';
import { ConfirmDialog, Toast } from './AdminUI';

export default function AdminDeleteAction({ type, id, name, onDeleted }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [toast, setToast] = useState(null);

  const remove = async () => {
    if (busy) return;
    setBusy(true);
    setToast(null);
    try {
      const result = await adminApi.permanentlyDelete(type, id);
      setOpen(false);
      onDeleted?.(result);
    } catch (requestError) {
      const references = requestError.references
        ? Object.entries(requestError.references).map(([label, count]) => `${label}: ${count}`).join(', ')
        : '';
      setToast({
        tone: 'danger',
        title: 'Unable to delete record',
        text: `${requestError.message || 'Unable to permanently delete this record.'}${references ? ` (${references})` : ''}`,
      });
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <button
        type="button"
        className="admin-icon-action danger"
        title="Permanently delete"
        aria-label={`Permanently delete ${name}`}
        onClick={() => { setToast(null); setOpen(true); }}
      >
        <AdminIcon name="trash" size={15} />
      </button>
      {open && typeof document !== 'undefined' && createPortal(
        <ConfirmDialog
          open
          title="Permanently delete this record?"
          message={`This permanently deletes ${name} and any dependent records explicitly linked to it. This action cannot be undone. Records with unsafe remaining references will be kept and the API will explain what must be removed first.`}
          confirmLabel={busy ? 'Deleting…' : 'Permanently delete'}
          tone="danger"
          confirmDisabled={busy}
          onCancel={() => { if (!busy) setOpen(false); }}
          onConfirm={remove}
        />,
        document.body,
      )}
      <Toast toast={toast} onDismiss={() => setToast(null)} />
    </>
  );
}
