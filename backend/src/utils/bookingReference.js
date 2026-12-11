export const createBookingReference = (turfName, sequence) => {
  const turfPrefix = String(turfName || 'Turf')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 24)
    .replace(/-$/g, '') || 'TURF';
  return `${turfPrefix}-${String(sequence).padStart(6, '0')}`;
};
