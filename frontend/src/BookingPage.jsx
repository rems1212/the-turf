import { useEffect, useMemo, useRef, useState } from 'react';
import { sports } from './data/homeData';
import GlobalHeader from './GlobalHeader';
import Footer from './Footer';
import { normalizePath } from './config/routes';
import { bookingApi, turfApi } from './config/api';
import { adaptTurf, normalizeTurfArea } from './config/resourceAdapters';
import { PaginationControls } from './components/Pagination';
import SearchIcon from './components/SearchIcon';

const formatDate = (value) => value ? new Date(`${value}T00:00:00`).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' }) : 'Not selected';
const fallbackTurfImage = sports.find((sport) => sport.id === 'cricket')?.image || '';
const route = (path) => `${import.meta.env.BASE_URL}${path.replace(/^\//, '')}`;

const normalizeTurf = (turf = {}) => ({
  ...turf,
  id: turf.id,
  name: turf.name || turf.turfName,
  image: turf.image || turf.images?.[0] || turf.primaryImage || fallbackTurfImage,
  area: normalizeTurfArea(turf.area || turf.turfAddress?.area || turf.location || 'Vadodara'),
  city: turf.city || turf.turfAddress?.city || 'Vadodara',
  sports: Array.isArray(turf.sports) && turf.sports.length ? turf.sports : (Array.isArray(turf.games) ? turf.games : [turf.sport || 'Cricket']),
});

const openingDays = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const openingHourRows = (turf) => {
  const schedule = turf.openingSchedule
    || (turf.openingHours && typeof turf.openingHours === 'object' ? turf.openingHours : null);
  if (schedule) {
    return openingDays.map((day) => {
      const hours = schedule[day] || schedule[day.toLowerCase()];
      return {
        day,
        hours: hours?.open && hours.from && hours.to ? `${hours.from}–${hours.to}` : 'Closed',
      };
    });
  }
  if (typeof turf.openingHours === 'string' && turf.openingHours.trim()) {
    return turf.openingHours.split(' · ').map((entry, index) => ({
      day: entry.trim().split(/\s+/)[0] || `Day ${index + 1}`,
      hours: entry.trim().split(/\s+/).slice(1).join(' ') || 'Hours unavailable',
    }));
  }
  return [];
};

const getSelectedTurfId = () => {
  const path = normalizePath();
  return path.split('/').filter(Boolean)[1] || '';
};
const readPendingBooking = (turfId) => {
  try {
    const pending = JSON.parse(sessionStorage.getItem('cliftPendingBooking') || 'null');
    if (!pending || String(pending.turfId) !== String(turfId) || Date.now() - Number(pending.createdAt) > 30 * 60 * 1000) return null;
    sessionStorage.removeItem('cliftPendingBooking');
    return pending;
  } catch {
    return null;
  }
};
const isPublicTurf = (turf) => {
  const status = String(turf.registrationStatus || '').toLowerCase();
  return !status || ['registered', 'approved', 'published', 'active'].includes(status);
};

function BookingPage() {
  const [allTurfs, setAllTurfs] = useState([]);
  const [isLoading, setIsLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [retryCount, setRetryCount] = useState(0);
  const [query, setQuery] = useState('');
  const [sportFilter, setSportFilter] = useState('All Sports');
  const [areaFilter, setAreaFilter] = useState('All Areas');
  const [listPage, setListPage] = useState(1);
  const [listPagination, setListPagination] = useState({ page: 1, pages: 1, total: 0 });
  const [previewTurf, setPreviewTurf] = useState(null);
  const previewTriggerRef = useRef(null);
  const selectedTurfId = getSelectedTurfId();
  const selectedTurf = allTurfs.find((turf) => String(turf.id) === String(selectedTurfId)) || null;

  useEffect(() => {
    if (!previewTurf) return undefined;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const closeOnEscape = (event) => {
      if (event.key === 'Escape') setPreviewTurf(null);
    };
    document.addEventListener('keydown', closeOnEscape);
    return () => {
      document.body.style.overflow = previousOverflow;
      document.removeEventListener('keydown', closeOnEscape);
      previewTriggerRef.current?.focus();
    };
  }, [previewTurf]);

  useEffect(() => {
    let active = true;
    setIsLoading(true);
    setLoadError('');
    const request = selectedTurfId
      ? turfApi.get(selectedTurfId).then((item) => {
        if (active) setAllTurfs([normalizeTurf(adaptTurf(item))]);
      })
      : (async () => {
        const filters = {
          city: 'Vadodara',
          q: query.trim(),
          sport: sportFilter === 'All Sports' ? '' : sportFilter,
          limit: areaFilter === 'All Areas' ? 12 : 100,
        };
        const firstPage = await turfApi.listPage({
          ...filters,
          page: areaFilter === 'All Areas' ? listPage : 1,
        });
        const results = [firstPage];
        if (areaFilter !== 'All Areas') {
          for (let page = 2; page <= (firstPage.pagination?.pages || 1); page += 1) {
            if (!active) return;
            results.push(await turfApi.listPage({ ...filters, page }));
          }
        }
        if (active) {
          setAllTurfs(results.flatMap((result) => result.turfs || []).map((item) => normalizeTurf(adaptTurf(item))));
          setListPagination(firstPage.pagination || { page: listPage, pages: 1, total: firstPage.turfs?.length || 0 });
        }
      })();
    request
      .catch((error) => {
        if (active) setLoadError(error.message || 'Unable to load turfs.');
      })
      .finally(() => {
        if (active) setIsLoading(false);
      });
    return () => { active = false; };
  }, [areaFilter, listPage, query, retryCount, selectedTurfId, sportFilter]);

  const vadodaraTurfs = allTurfs.filter((turf) => String(turf.city || '').trim().toLowerCase() === 'vadodara' && isPublicTurf(turf));
  const sportOptions = useMemo(() => ['All Sports', ...new Set(vadodaraTurfs.flatMap((turf) => turf.sports))], [vadodaraTurfs]);
  const areaOptions = useMemo(() => [
    'All Areas',
    ...Array.from(new Set(vadodaraTurfs.map((turf) => normalizeTurfArea(turf.area)).filter(Boolean)))
      .sort((first, second) => first.localeCompare(second)),
  ], [vadodaraTurfs]);
  const visibleTurfs = vadodaraTurfs.filter((turf) => {
    const normalizedQuery = query.trim().toLowerCase();
    const matchesQuery = !normalizedQuery || [turf.name, turf.area, turf.city, ...(turf.sports || [])].some((value) => String(value || '').toLowerCase().includes(normalizedQuery));
    const matchesSport = sportFilter === 'All Sports' || turf.sports.includes(sportFilter);
    const matchesArea = areaFilter === 'All Areas' || normalizeTurfArea(turf.area) === areaFilter;
    return matchesQuery && matchesSport && matchesArea;
  });
  const pageTurfs = areaFilter === 'All Areas'
    ? visibleTurfs
    : visibleTurfs.slice((listPage - 1) * 12, listPage * 12);
  const visiblePagination = areaFilter === 'All Areas'
    ? listPagination
    : { page: listPage, pages: Math.ceil(visibleTurfs.length / 12), total: visibleTurfs.length };
  const resetFilters = () => {
    setQuery('');
    setSportFilter('All Sports');
    setAreaFilter('All Areas');
    setListPage(1);
  };

  if (selectedTurf) return <TurfBookingFlow turf={normalizeTurf(selectedTurf)} />;

  if (isLoading) {
    return <div className="page-shell booking-page"><GlobalHeader /><main className="container section-spacing"><p role="status">Loading turfs…</p></main><Footer /></div>;
  }

  if (selectedTurfId) {
    return <div className="page-shell booking-page"><GlobalHeader /><main className="container section-spacing"><p role="alert">{loadError || 'This turf is not available for booking.'}</p>{loadError && <button type="button" className="btn btn-secondary" onClick={() => setRetryCount((count) => count + 1)}>Retry</button>} <a className="btn btn-secondary" href={route('/book-your-turf')}>Back to turfs</a></main><Footer /></div>;
  }

  return (
    <div className="page-shell booking-page">
      <GlobalHeader />
      <main>
        <section className="turf-directory-hero">
          <div className="container turf-directory-hero-content">
            <span className="eyebrow">FIND YOUR TURF</span>
            <h1>PLAY AT THE BEST TURFS IN VADODARA.</h1>
            <p>Discover sports turfs, compare venues and find the right place for your next game.</p>
          </div>
        </section>

        <section className="turf-directory container section-spacing">
          <div className="turf-directory-heading">
            <div>
              <span className="section-kicker">VADODARA SPORTS VENUES</span>
              <h2>{listPagination.total} TURFS IN VADODARA</h2>
            </div>
            <span className="turf-directory-result">{visibleTurfs.length ? `${visibleTurfs.length} TURFS FOUND` : 'NO RESULTS'}</span>
          </div>

          <div className="turf-directory-filters">
            <label className="turf-directory-search"><SearchIcon /><input value={query} onChange={(event) => { setQuery(event.target.value); setListPage(1); }} placeholder="Search turfs, areas or sports..." aria-label="Search turfs, areas or sports" /></label>
            <label><span>Sport</span><select value={sportFilter} onChange={(event) => { setSportFilter(event.target.value); setListPage(1); }}>{sportOptions.map((option) => <option key={option}>{option}</option>)}</select></label>
            <label><span>Area</span><select value={areaFilter} onChange={(event) => { setAreaFilter(event.target.value); setListPage(1); }}>{areaOptions.map((option) => <option key={option}>{option}</option>)}</select></label>
            {(query || sportFilter !== 'All Sports' || areaFilter !== 'All Areas') && <button type="button" className="turf-directory-reset filter-reset" onClick={resetFilters}>Reset</button>}
          </div>

          {loadError && <p className="form-alert" role="alert">{loadError} <button type="button" className="inline-link" onClick={() => setRetryCount((count) => count + 1)}>Retry</button></p>}
          {!loadError && pageTurfs.length ? <div className="turfs-grid turf-directory-grid">
            {pageTurfs.map((turf) => <TurfDirectoryCard key={turf.id} turf={turf} onDetails={(target, trigger) => {
              previewTriggerRef.current = trigger;
              setPreviewTurf(target);
            }} onBook={(target) => { window.location.href = route(`/book-your-turf/${target.id}`); }} />)}
          </div> : !loadError && <div className="turf-directory-empty"><span className="section-kicker">NO TURFS FOUND</span><h2>NO TURFS AVAILABLE YET.</h2><p>Try another search or area, or register your venue with CLIFT.</p><button type="button" className="btn btn-primary" onClick={() => { window.location.href = route('/turf-owner/register'); }}>Register Your Turf</button></div>}
          {!loadError && <PaginationControls page={visiblePagination.page} pageCount={visiblePagination.pages} total={visiblePagination.total} pageSize={12} onPage={setListPage} label="Turf directory pages" />}
        </section>

        <section className="turf-owner-cta">
          <div className="container turf-owner-cta-inner"><div><span className="section-kicker">FOR TURF OWNERS</span><h2>OWN A TURF?</h2><p>List your sports venue on CLIFT and connect with players.</p></div><a className="btn btn-primary" href={route('/turf-owner/register')}>Register Your Turf</a></div>
        </section>
      </main>
      <Footer />
      {previewTurf && <TurfDetailsModal
        turf={previewTurf}
        onClose={() => setPreviewTurf(null)}
        onBook={() => { window.location.href = route(`/book-your-turf/${previewTurf.id}`); }}
      />}
    </div>
  );
}

function TurfDirectoryCard({ turf, onDetails, onBook }) {
  const facilities = Array.isArray(turf.facilities) ? turf.facilities : [];
  return <article className="turf-directory-card">
    <div className="turf-image-wrap"><img src={turf.image} alt={`${turf.name} sports turf`} loading="lazy" /><span className="area-badge">{turf.area}</span></div>
    <div className="turf-card-body turf-directory-card-summary">
      <h2>{turf.name}</h2>
      <p className="turf-location">{turf.address || `${turf.area}, ${turf.city}`}</p>
      <div className="turf-directory-highlights">
        <span><strong>Sports</strong>{turf.sports?.length ? turf.sports.join(' · ') : 'Not listed'}</span>
        <span><strong>Turf type</strong>{turf.turfType || turf.surface || 'Not listed'}</span>
        <span><strong>Facilities</strong>{facilities.length ? `${facilities.slice(0, 2).join(' · ')}${facilities.length > 2 ? ` +${facilities.length - 2}` : ''}` : 'Not listed'}</span>
        <span><strong>Hours</strong>{getOpeningHoursSummary(turf.openingHours)}</span>
      </div>
      <div className="meta-line turf-card-price"><span>Price:</span><strong>{turf.pricePerHour > 0 ? `₹${turf.pricePerHour.toLocaleString('en-IN')} / hour` : 'Contact for pricing'}</strong></div>
      <div className="turf-directory-card-actions">
        <button type="button" className="btn btn-secondary" onClick={(event) => onDetails(turf, event.currentTarget)}>View Details</button>
        <button type="button" className="btn btn-primary turf-directory-book" onClick={() => onBook(turf)}>{turf.pricePerHour > 0 ? 'Book This Turf' : 'Request Booking'}</button>
      </div>
    </div>
  </article>;
}

function TurfDetailsModal({ turf, onClose, onBook }) {
  const images = Array.from(new Set([...(Array.isArray(turf.images) ? turf.images : []), turf.image].filter((image) => typeof image === 'string' && image)));
  const [selectedImage, setSelectedImage] = useState(images[0] || turf.image);
  const details = [
    { label: 'Address', value: turf.address || [turf.area, turf.city].filter(Boolean).join(', ') },
    { label: 'Area zone', value: turf.area },
    { label: 'Sports', value: turf.sports?.join(' · ') },
    { label: 'Turf type', value: turf.turfType || turf.surface },
    { label: 'Dimensions', value: turf.dimensions },
    { label: 'Facilities', value: turf.facilities?.length ? turf.facilities.join(' · ') : 'Not listed' },
    { label: 'Opening hours', value: turf.openingHours || 'Contact the venue for timings' },
    { label: 'Price per hour', value: turf.pricePerHour > 0 ? `₹${turf.pricePerHour.toLocaleString('en-IN')} / hour` : 'Contact for pricing' },
    { label: 'About this turf', value: turf.description },
    { label: 'WhatsApp', value: turf.whatsappNumber },
  ].filter((detail) => detail.value);

  return <div className="turf-details-backdrop" onMouseDown={(event) => {
    if (event.target === event.currentTarget) onClose();
  }}>
    <section className="turf-details-modal" role="dialog" aria-modal="true" aria-labelledby="turf-details-title" aria-describedby={turf.pricePerHour <= 0 ? 'turf-details-pricing-note' : undefined}>
      <button type="button" className="popup-close-button turf-details-close" onClick={onClose} aria-label="Close" title="Close" autoFocus>×</button>
      <div className="turf-details-gallery">
        <div className="turf-details-image"><img src={selectedImage} alt={`${turf.name} sports turf`} /></div>
        {images.length > 1 && <div className="turf-details-thumbnails" aria-label={`${turf.name} photos`}>
          {images.map((image, index) => <button type="button" key={image} className={selectedImage === image ? 'is-selected' : ''} onClick={() => setSelectedImage(image)} aria-label={`Show turf photo ${index + 1}`} aria-pressed={selectedImage === image}><img src={image} alt="" /></button>)}
        </div>}
      </div>
      <div className="turf-details-content">
        <span className="section-kicker">TURF DETAILS</span>
        <h2 id="turf-details-title">{turf.name}</h2>
        {turf.pricePerHour <= 0 && <p className="turf-details-pricing-note" id="turf-details-pricing-note">Pricing is not listed. Confirm the rate with the venue before completing your booking request.</p>}
        <div className="turf-details-list">
          {details.map(({ label, value }) => <div className="turf-details-row" key={label}>
            <span>{label}</span>
            <strong>{value}</strong>
          </div>)}
        </div>
      </div>
      <div className="turf-details-actions">
        <button type="button" className="btn btn-primary" onClick={onBook}>{turf.pricePerHour > 0 ? 'Continue to booking' : 'Request booking'}</button>
      </div>
    </section>
  </div>;
}

function getOpeningHoursSummary(value) {
  if (!value) return 'Not listed';
  const ranges = Array.from(new Set(String(value).match(/\b\d{1,2}:\d{2}[–-]\d{1,2}:\d{2}\b/g) || []));
  if (ranges.length === 1) return ranges[0];
  return ranges.length > 1 ? 'Varies by day' : 'See details';
}

function TurfBookingFlow({ turf }) {
  const [bookingTurf, setBookingTurf] = useState(turf);
  const [stage, setStage] = useState('form');
  const [pendingBooking] = useState(() => readPendingBooking(turf.id));
  const [paymentMethod, setPaymentMethod] = useState(pendingBooking?.paymentMethod || '');
  const [errors, setErrors] = useState({});
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [createdBooking, setCreatedBooking] = useState(null);
  const bookingSubmission = useRef(false);
  useEffect(() => {
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const closeOnEscape = (event) => {
      if (event.key === 'Escape') window.location.href = route('/book-your-turf');
    };
    document.addEventListener('keydown', closeOnEscape);
    return () => {
      document.body.style.overflow = previousOverflow;
      document.removeEventListener('keydown', closeOnEscape);
    };
  }, []);
  const sports = Array.isArray(turf.sports) ? turf.sports : [turf.sport || 'Cricket'];
  useEffect(() => setBookingTurf(turf), [turf]);
  const [booking, setBooking] = useState({
    name: pendingBooking?.booking?.name || '',
    mobile: pendingBooking?.booking?.mobile || '',
    email: pendingBooking?.booking?.email || '',
    game: pendingBooking?.booking?.game || sports[0] || '',
    date: pendingBooking?.booking?.date || '',
    fromTime: pendingBooking?.booking?.fromTime || '',
    toTime: pendingBooking?.booking?.toTime || '',
  });
  const update = (field, value) => setBooking((current) => ({ ...current, [field]: value }));
  const hours = booking.fromTime && booking.toTime
    ? Math.max(0, (Number(booking.toTime.slice(0, 2)) * 60 + Number(booking.toTime.slice(3))
      - Number(booking.fromTime.slice(0, 2)) * 60 - Number(booking.fromTime.slice(3))) / 60)
    : 0;
  const total = Math.round((Number(bookingTurf.pricePerHour) || 0) * hours * 100) / 100;
  const totalLabel = total > 0 ? `₹${total.toLocaleString('en-IN')}` : 'Contact for pricing';
  const validate = () => {
    const next = {};
    if (!booking.name.trim()) next.name = 'Full name is required.';
    if (!/^\+?[0-9\s-]{10,15}$/.test(booking.mobile.trim())) next.mobile = 'Enter a valid mobile number.';
    if (!/^\S+@\S+\.\S+$/.test(booking.email.trim())) next.email = 'Enter a valid email address.';
    if (!booking.game) next.game = 'Select a game.';
    if (!booking.date || Number.isNaN(new Date(`${booking.date}T00:00:00`).getTime())) next.date = 'Select a valid booking date.';
    if (!booking.fromTime) next.fromTime = 'Select a start time.';
    if (!booking.toTime) next.toTime = 'Select an end time.';
    if (booking.fromTime && booking.toTime && booking.toTime <= booking.fromTime) next.toTime = 'End time must be after start time.';
    if (!paymentMethod) next.paymentMethod = 'Select a payment method.';
    setErrors(next);
    return Object.keys(next).length === 0;
  };

  const confirmBooking = async () => {
    if (bookingSubmission.current) return;
    bookingSubmission.current = true;
    setIsSubmitting(true);
    setErrors((current) => ({ ...current, form: '' }));
    try {
      const created = await bookingApi.create({
        turf: turf.id,
        date: booking.date,
        sport: booking.game,
        fromTime: booking.fromTime,
        toTime: booking.toTime,
        customerName: booking.name.trim(),
        phone: booking.mobile.trim(),
        email: booking.email.trim(),
        paymentMethod,
      });
      setCreatedBooking(created);
      setStage('whatsapp');
    } catch (error) {
      setErrors((current) => ({ ...current, form: error.message || 'Unable to create the booking.' }));
    } finally {
      bookingSubmission.current = false;
      setIsSubmitting(false);
    }
  };

  const beginOnlineBooking = async (currentTurf, submissionLocked = false) => {
    if (bookingSubmission.current && !submissionLocked) return;
    bookingSubmission.current = true;
    setIsSubmitting(true);
    setErrors((current) => ({ ...current, form: '' }));
    try {
      const bookingRecord = await bookingApi.create({
        turf: currentTurf.id,
        date: booking.date,
        sport: booking.game,
        fromTime: booking.fromTime,
        toTime: booking.toTime,
        customerName: booking.name.trim(),
        phone: booking.mobile.trim(),
        email: booking.email.trim(),
        paymentMethod: 'online',
      });
      setCreatedBooking(bookingRecord);
      setStage('payment');
    } catch (error) {
      setErrors((current) => ({ ...current, form: error.message || 'Unable to create the booking.' }));
    } finally {
      bookingSubmission.current = false;
      setIsSubmitting(false);
    }
  };

  const submit = async (event) => {
    event.preventDefault();
    if (!validate()) return;
    if (paymentMethod === 'online') {
      if (bookingSubmission.current) return;
      bookingSubmission.current = true;
      setIsSubmitting(true);
      setErrors((current) => ({ ...current, form: '' }));
      try {
        const latestRecord = await turfApi.get(turf.id);
        const currentTurf = normalizeTurf(adaptTurf(latestRecord));
        setBookingTurf(currentTurf);
        if (!currentTurf.paymentQrCode) {
          setErrors((current) => ({
            ...current,
            form: `The latest profile for ${currentTurf.name} has no saved payment QR code. No booking was submitted. A QR saved for another turf (for example Turf 2000) does not apply to this booking. Select ${currentTurf.name} in the owner dashboard before saving its QR; if it is not listed, this owner account is not linked to this turf.`,
          }));
          bookingSubmission.current = false;
          setIsSubmitting(false);
          return;
        }
        await beginOnlineBooking(currentTurf, true);
      } catch (error) {
        setErrors((current) => ({
          ...current,
          form: error.message || 'Unable to refresh this turf’s payment details. No booking was submitted.',
        }));
        bookingSubmission.current = false;
        setIsSubmitting(false);
      }
    } else confirmBooking();
  };

  const close = () => { window.location.href = route('/book-your-turf'); };
  return <div className="page-shell booking-flow-page"><GlobalHeader /><main className="container section-spacing">
    <div className="booking-modal-backdrop" onMouseDown={(event) => {
      if (event.target === event.currentTarget) close();
    }}>
      <section className="booking-modal" role="dialog" aria-modal="true" aria-labelledby="booking-modal-title">
        <button type="button" className="popup-close-button turf-details-close booking-modal-close" onClick={close} aria-label="Close" title="Close">×</button>
        {stage === 'form' && <BookingForm turf={bookingTurf} sports={sports} booking={booking} errors={errors} paymentMethod={paymentMethod} update={update} setPaymentMethod={setPaymentMethod} onSubmit={submit} totalLabel={totalLabel} isSubmitting={isSubmitting} />}
        {stage === 'payment' && <PaymentScreen turf={bookingTurf} booking={booking} bookingRecord={createdBooking} totalLabel={totalLabel} />}
        {stage === 'whatsapp' && <WhatsAppHandoff turf={bookingTurf} booking={booking} paymentMethod={paymentMethod} bookingRecord={createdBooking} totalLabel={totalLabel} />}
      </section>
    </div>
  </main><Footer /></div>;
}

function BookingForm({ turf, sports, booking, errors, paymentMethod, update, setPaymentMethod, onSubmit, totalLabel, isSubmitting }) {
  const hours = openingHourRows(turf);
  return <><div className="section-heading booking-flow-heading"><span className="section-kicker">RESERVE YOUR TURF</span><h1 id="booking-modal-title">BOOK {turf.name.toUpperCase()}.</h1><p>{turf.area}, {turf.city} · {turf.price}</p></div><div className="booking-layout">
    <section className="booking-venue-card"><img src={turf.image} alt={turf.name} /><div><span className="section-kicker">SELECTED TURF</span><h2>{turf.name}</h2><p>{turf.area || turf.location || 'Vadodara'}, Vadodara</p><strong>Available: {(turf.sports || []).join(' · ')}</strong></div>{hours.length > 0 && <div className="booking-hours-list" aria-label="Opening hours by day">{hours.map(({ day, hours: dayHours }) => <div className="booking-hours-row" key={day}><span>{day}</span><span>{dayHours}</span></div>)}</div>}</section>
    <form className="booking-form" onSubmit={onSubmit}>{errors.form && <p className="form-alert" role="alert">{errors.form}</p>}<section className="form-section"><div className="form-section-title"><span>01</span><h2>Your information</h2></div><div className="form-grid two"><BookingField label="Full Name" value={booking.name} onChange={(value) => update('name', value)} error={errors.name} placeholder="Enter your full name" /><BookingField label="Mobile Number" value={booking.mobile} onChange={(value) => update('mobile', value)} error={errors.mobile} placeholder="98765 43210" /><BookingField label="Email Address" type="email" value={booking.email} onChange={(value) => update('email', value)} error={errors.email} placeholder="you@example.com" /></div></section>
    <section className="form-section"><div className="form-section-title"><span>02</span><h2>Booking details</h2></div><div className="form-grid two"><BookingSelect label="Game / Sport" value={booking.game} onChange={(value) => update('game', value)} options={sports} error={errors.game} /><BookingField label="Booking Date" type="date" value={booking.date} onChange={(value) => update('date', value)} error={errors.date} min={new Date().toISOString().slice(0, 10)} /><BookingField label="From Time" type="time" value={booking.fromTime} onChange={(value) => update('fromTime', value)} error={errors.fromTime} /><BookingField label="To Time" type="time" value={booking.toTime} onChange={(value) => update('toTime', value)} error={errors.toTime} /></div>{booking.date && <div className="availability-note"><strong>Availability is confirmed when you submit the booking.</strong><span>The API checks for overlapping confirmed or pending reservations and will report a conflict.</span></div>}</section>
    <section className="form-section"><div className="form-section-title"><span>03</span><h2>Payment method</h2></div><div className="payment-options"><button type="button" className={`payment-option ${paymentMethod === 'online' ? 'selected' : ''}`} onClick={() => setPaymentMethod('online')}><strong>Online Payment</strong><span>{turf.paymentQrCode ? 'Pay using the turf owner’s uploaded QR code.' : 'The latest saved QR code will be checked when you continue.'}</span></button><button type="button" className={`payment-option ${paymentMethod === 'cash' ? 'selected' : ''}`} onClick={() => setPaymentMethod('cash')}><strong>Cash Payment</strong><span>Coordinate with the turf owner to complete your booking.</span></button></div>{errors.paymentMethod && <span className="inline-error">{errors.paymentMethod}</span>}</section><BookingSummary turf={turf} booking={booking} paymentMethod={paymentMethod} totalLabel={totalLabel} /><button type="submit" className="btn btn-primary form-submit" disabled={isSubmitting}>{isSubmitting ? 'Checking payment details…' : 'Continue'}</button></form></div></>;
}

function BookingField({ label, value, onChange, error, ...props }) { return <label className="form-field"><span>{label} <b>*</b></span><input {...props} value={value} onChange={(event) => onChange(event.target.value)} />{error && <small className="inline-error">{error}</small>}</label>; }
function BookingSelect({ label, value, onChange, options, error }) { return <label className="form-field"><span>{label} <b>*</b></span><select value={value} onChange={(event) => onChange(event.target.value)}><option value="">Select a game</option>{options.map((option) => <option key={option} value={option}>{option}</option>)}</select>{error && <small className="inline-error">{error}</small>}</label>; }
function BookingSummary({ turf, booking, paymentMethod, totalLabel }) { return <section className="booking-summary"><div className="form-section-title"><span>SUMMARY</span><h2>Your booking</h2></div><div className="summary-list"><SummaryItem label="Turf Name" value={turf.name} /><SummaryItem label="Selected Game" value={booking.game || 'Not selected'} /><SummaryItem label="Booking Date" value={formatDate(booking.date)} /><SummaryItem label="Time" value={`${booking.fromTime || '--:--'} to ${booking.toTime || '--:--'}`} /><SummaryItem label="User Name" value={booking.name || 'Not entered'} /><SummaryItem label="Mobile" value={booking.mobile || 'Not entered'} /><SummaryItem label="Email" value={booking.email || 'Not entered'} /><SummaryItem label="Hourly rate" value={turf.price} /><SummaryItem label="Total" value={totalLabel} /><SummaryItem label="Payment" value={paymentMethod ? (paymentMethod === 'online' ? 'Online Payment' : 'Cash Payment') : 'Not selected'} /></div></section>; }
function SummaryItem({ label, value }) { return <div><span>{label}</span><strong>{value}</strong></div>; }
function PaymentScreen({ turf, booking, bookingRecord, totalLabel }) {
  const reference = bookingRecord?.bookingReference || bookingRecord?._id || bookingRecord?.id || 'Pending';
  return <div className="flow-panel payment-screen">
    <span className="section-kicker">ONLINE PAYMENT</span>
    <h1 id="booking-modal-title">PAY THE VENUE</h1>
    <p>Your booking request is saved. Scan the turf owner’s QR code to pay, then continue to WhatsApp with your booking details.</p>
    <div className="payment-screen-grid">
      <img className="booking-payment-qr" src={turf.paymentQrCode} alt={`${turf.name} payment QR code`} />
      <div className="payment-details">
        <SummaryItem label="Amount" value={totalLabel} />
        <SummaryItem label="Rate" value={turf.price} />
        <SummaryItem label="Turf" value={turf.name} />
        <SummaryItem label="Game" value={booking.game} />
        <SummaryItem label="Date & time" value={`${formatDate(booking.date)} · ${booking.fromTime} to ${booking.toTime}`} />
        <SummaryItem label="Booking reference" value={reference} />
        <p className="payment-manual-note">Payment is made directly to the turf owner. They will confirm it with you on WhatsApp.</p>
      </div>
    </div>
    <WhatsAppHandoff turf={turf} booking={booking} paymentMethod="online" bookingRecord={bookingRecord} totalLabel={totalLabel} compact />
  </div>;
}

function WhatsAppHandoff({ turf, booking, paymentMethod, bookingRecord, totalLabel, compact = false }) {
  const [screenshot, setScreenshot] = useState(null);
  const [screenshotError, setScreenshotError] = useState('');
  const [shareError, setShareError] = useState('');
  const number = String(turf.whatsappNumber || '').replace(/\D/g, '');
  const internationalNumber = number.length === 10 ? `91${number}` : number;
  const reference = bookingRecord?.bookingReference || bookingRecord?._id || bookingRecord?.id || 'Pending';
  const message = [
    `Hello, I would like to confirm my turf booking.`,
    `Booking reference: ${reference}`,
    `Turf: ${turf.name}`,
    `Name: ${booking.name}`,
    `Phone: ${booking.mobile}`,
    `Email: ${booking.email}`,
    `Sport: ${booking.game}`,
    `Date: ${formatDate(booking.date)}`,
    `Time: ${booking.fromTime} to ${booking.toTime}`,
    `Payment method: ${paymentMethod === 'online' ? 'Online payment (turf QR; owner confirmation pending)' : 'Cash payment'}`,
    `Amount: ${totalLabel}`,
  ].join('\n');
  const whatsappUrl = number.length >= 10
    ? `https://wa.me/${internationalNumber}?text=${encodeURIComponent(message)}`
    : '';
  const shareBooking = async () => {
    setShareError('');
    if (!whatsappUrl) return;
    if (screenshot && navigator.share && navigator.canShare?.({ files: [screenshot] })) {
      try {
        await navigator.share({
          files: [screenshot],
          title: `Booking ${reference}`,
          text: message,
        });
        return;
      } catch (error) {
        if (error.name === 'AbortError') return;
        setShareError('Screenshot could not be attached automatically. WhatsApp will open with the booking details; attach the screenshot in the chat.');
      }
    } else if (screenshot) {
      setShareError('This browser cannot attach files automatically. WhatsApp will open with the booking details; attach the screenshot in the chat.');
    }
    window.open(whatsappUrl, '_blank', 'noopener,noreferrer');
  };
  return <div className="flow-panel whatsapp-handoff"><span className="section-kicker">{compact ? 'PAYMENT & OWNER CONFIRMATION' : 'BOOKING REQUEST SAVED'}</span>{!compact && <h1 id="booking-modal-title">CONTACT THE TURF OWNER</h1>}<p>{paymentMethod === 'online'
    ? 'Your payment screenshot and booking details can be shared with the turf owner on WhatsApp.'
    : 'Contact the turf owner on WhatsApp to complete and confirm your cash booking.'}</p>
    {turf.whatsappQrCode && <img className="whatsapp-owner-qr" src={turf.whatsappQrCode} alt={`${turf.name} WhatsApp contact QR code`} />}
    {!whatsappUrl && <p className="form-alert" role="alert">This venue has not configured a WhatsApp number yet. Your booking is saved as pending; please contact the venue directly.</p>}
    {paymentMethod === 'online' && <label className="form-field"><span>Payment screenshot (optional)</span><input type="file" accept="image/*" onChange={(event) => {
      const file = event.target.files?.[0] || null;
      if (file && !file.type.startsWith('image/')) {
        setScreenshot(null);
        setScreenshotError('Choose an image file for the payment screenshot.');
      } else if (file && file.size > 10 * 1024 * 1024) {
        setScreenshot(null);
        setScreenshotError('The screenshot must be 10 MB or smaller.');
      } else {
        setScreenshot(file);
        setScreenshotError('');
      }
    }} />{screenshotError && <small className="inline-error" role="alert">{screenshotError}</small>}</label>}
    {paymentMethod === 'online' && <p className="payment-manual-note">If your browser supports file sharing, select WhatsApp in the share menu to attach the screenshot and booking message together. Otherwise, attach the screenshot manually in WhatsApp.</p>}
    {shareError && <p className="payment-manual-note" role="status">{shareError}</p>}
    {whatsappUrl && <button type="button" className="btn btn-primary" onClick={shareBooking}>{paymentMethod === 'online' ? 'I HAVE PAID — SEND DETAILS ON WHATSAPP' : 'Open WhatsApp with booking details'}</button>}
    {paymentMethod === 'online' && <p className="payment-manual-note">WhatsApp requires you to confirm sending the message. The turf owner will confirm the payment with you directly.</p>}
    <p className="booking-reference">Booking reference: <strong>{reference}</strong></p>
    <a className="inline-link" href={route('/book-your-turf')}>Back to turfs</a>
  </div>;
}
function BookingSuccess({ turf, booking }) { return <div className="flow-panel success-panel"><span className="success-mark">✓</span><span className="section-kicker">BOOKING REQUEST RECEIVED</span><h1>YOUR BOOKING IS PENDING.</h1><p className="success-note">{booking.paymentMethod === 'Online' ? 'Pay using the turf owner’s QR code and contact them on WhatsApp with your payment screenshot.' : 'Pay at the turf after the venue confirms your booking.'}</p><div className="confirmation-details"><SummaryItem label="Booking ID" value={booking.bookingId || '—'} /><SummaryItem label="Turf Name" value={turf.name} /><SummaryItem label="Game" value={booking.game} /><SummaryItem label="Date" value={formatDate(booking.bookingDate)} /><SummaryItem label="From Time" value={booking.fromTime} /><SummaryItem label="To Time" value={booking.toTime} /><SummaryItem label="Payment Method" value={booking.paymentMethod} /><SummaryItem label="Payment Status" value={booking.paymentStatus} /><SummaryItem label="Booking Status" value={booking.bookingStatus} /></div><button type="button" className="btn btn-primary" onClick={() => { window.location.href = route('/book-your-turf'); }}>Book another turf</button></div>; }

export default BookingPage;