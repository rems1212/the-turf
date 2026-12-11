import { useCallback, useState } from 'react';
import { adminApi } from '../config/api';
import { route } from '../config/routes';
import AdminIcon from './AdminIcon';
import { Modal, Toast } from './AdminUI';

const userTypes = [
  { value: 'player', label: 'Player' },
  { value: 'turf-owner', label: 'Turf Owner' },
  { value: 'coach', label: 'Coach' },
  { value: 'scorer', label: 'Scorer' },
];

function BankDetailsLookupPage() {
  const [form, setForm] = useState({ role: '', email: '' });
  const [details, setDetails] = useState(null);
  const [showDetails, setShowDetails] = useState(false);
  const [lookupResult, setLookupResult] = useState('');
  const [toast, setToast] = useState(null);
  const [isLoading, setIsLoading] = useState(false);

  const close = useCallback(() => { window.location.href = route('/admin/dashboard'); }, []);
  const backToSearch = () => setShowDetails(false);
  const updateField = (field) => (event) => {
    setForm((current) => ({ ...current, [field]: event.target.value }));
    setDetails(null);
    setLookupResult('');
    setToast(null);
  };
  const lookup = async (event) => {
    event.preventDefault();
    setIsLoading(true);
    setDetails(null);
    setLookupResult('');
    setToast(null);
    try {
      setDetails(await adminApi.getUserBankDetails(form));
      setShowDetails(true);
    } catch (requestError) {
      if (requestError.code === 'USER_NOT_FOUND' || requestError.code === 'BANK_DETAILS_NOT_FOUND') {
        setLookupResult(requestError.code);
      } else {
        setToast({
          tone: 'danger',
          title: 'Unable to search bank details',
          text: requestError.message || 'Please try again in a moment.',
        });
      }
    } finally {
      setIsLoading(false);
    }
  };

  if (showDetails && details) {
    return (
      <Modal
        open
        title="Bank Details"
        onClose={close}
        size="lg"
        footer={(
          <>
            <button type="button" className="btn btn-secondary" onClick={backToSearch}>Search another account</button>
            <button type="button" className="btn btn-primary" onClick={close}>Done</button>
          </>
        )}
      >
        <div className="bank-details-result" aria-live="polite">
          <div className="bank-details-user">
            <strong>{details.user.fullName}</strong>
            <span>{details.user.email} · {userTypes.find(({ value }) => value === details.user.role)?.label || details.user.role}</span>
          </div>
          <p className="admin-modal-text">Registered payout details for this account.</p>
          <dl>
            <div><dt>Account holder</dt><dd>{details.bankDetails.accountHolderName || 'Not provided'}</dd></div>
            <div><dt>Bank name</dt><dd>{details.bankDetails.bankName || 'Not provided'}</dd></div>
            <div><dt>Account number</dt><dd className="bank-account-number">{details.bankDetails.accountNumber}</dd></div>
            <div><dt>IFSC code</dt><dd>{details.bankDetails.ifscCode}</dd></div>
            <div><dt>Bank mobile</dt><dd>{details.bankDetails.mobileNumber || 'Not provided'}</dd></div>
          </dl>
        </div>
      </Modal>
    );
  }

  const noResult = lookupResult === 'BANK_DETAILS_NOT_FOUND'
    ? {
      title: 'No bank details on file',
      text: 'This account was found, but payout details have not been added yet. Ask the account holder to add them before searching again.',
    }
    : lookupResult === 'USER_NOT_FOUND'
      ? {
        title: 'No matching account found',
        text: 'Check the selected user type and sign-in email, then try the search again.',
      }
      : null;

  return (
    <>
      <Modal
        open
        title="Bank Details"
        onClose={close}
        size="md"
        footer={(
          <>
            <button type="button" className="btn btn-secondary" onClick={close}>Close</button>
            <button type="submit" form="admin-bank-details-lookup" className="btn btn-primary" disabled={isLoading}>
              {isLoading ? 'Searching…' : 'Find bank details'}
            </button>
          </>
        )}
      >
        <p className="admin-modal-text">Search a registered account using its user type and email address.</p>
        <form id="admin-bank-details-lookup" className="admin-form-grid bank-details-lookup-form" onSubmit={lookup}>
          <label className="form-field">
            <span>User type</span>
            <select value={form.role} onChange={updateField('role')} required>
              <option value="">Select user type</option>
              {userTypes.map(({ value, label }) => <option key={value} value={value}>{label}</option>)}
            </select>
          </label>
          <label className="form-field">
            <span>Email address</span>
            <input type="email" autoComplete="email" value={form.email} onChange={updateField('email')} required />
          </label>
        </form>

        {noResult && <div className="bank-lookup-empty" role="status" aria-live="polite">
          <span className="bank-lookup-empty-icon"><AdminIcon name="search" size={18} /></span>
          <span><strong>{noResult.title}</strong><small>{noResult.text}</small></span>
        </div>}
      </Modal>
      <Toast toast={toast} onDismiss={() => setToast(null)} />
    </>
  );
}

export default BankDetailsLookupPage;
