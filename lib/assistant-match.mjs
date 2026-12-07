// Lot and subdivision matching for assistant lookups.
// Lot names in BowenBuilder look like "Lot 72" or "LOT 87".

export function normalizeName(value) {
  return String(value || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

export function subdivisionMatches(name, query) {
  const left = normalizeName(name);
  const right = normalizeName(query);
  if (!left || !right) return false;
  return left === right || left.includes(right) || right.includes(left);
}

export function lotMatches(lotName, query) {
  const name = String(lotName || '');
  const normalizedQuery = normalizeName(query);
  if (!name || !normalizedQuery) return false;
  const number = normalizedQuery.match(/\d+/)?.[0];
  if (number && /^(lot\s+)?\d+$/.test(normalizedQuery)) {
    return new RegExp(`(^|\\D)${number}(\\D|$)`, 'i').test(name);
  }
  const normalizedName = normalizeName(name);
  return normalizedName === normalizedQuery || normalizedName.includes(normalizedQuery);
}

export function matchLots(rows, { subdivision = '', lot = '' } = {}) {
  const list = Array.isArray(rows) ? rows : [];
  const wantedSubdivision = String(subdivision || '').trim();
  const wantedLot = String(lot || '').trim();
  let pool = list;
  if (wantedSubdivision) {
    pool = list.filter(row => subdivisionMatches(row.subdivision, wantedSubdivision));
  }
  if (wantedLot) {
    pool = pool.filter(row => lotMatches(row.lot_name, wantedLot));
  }
  return pool;
}
