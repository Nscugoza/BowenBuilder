// Shared Barrow County mail parser. The edge function and the tests both
// import this file. It does not touch the network or the database.
//
// One permit case covers many inspections. RESBLDG0626-00949 is both the
// 11/19 Rough HVAC failure (INSP-010762-2026) and the 12/10 Rough Plumbing
// pass (INSP-011362-2026). The subject line is the same on both, so results
// are keyed by inspection number plus the raw status, never by the subject
// or the case number alone.

const NICK_ENVELOPE = /^(?:[^<>]*<)?nick@bowenhomes\.com>?$/i;
const BARROW_ENVELOPE = /^(?:[^<>]*<)?barrowcountydonotreply@eplmail\.tylerapp\.com>?$/i;

const STREET_SUFFIXES = {
  trail: 'trl', trl: 'trl',
  drive: 'dr', dr: 'dr',
  road: 'rd', rd: 'rd',
  street: 'st', st: 'st',
  lane: 'ln', ln: 'ln',
  court: 'ct', ct: 'ct',
  circle: 'cir', cir: 'cir',
  boulevard: 'blvd', blvd: 'blvd',
  avenue: 'ave', ave: 'ave',
  place: 'pl', pl: 'pl',
  way: 'way',
  terrace: 'ter', ter: 'ter',
  parkway: 'pkwy', pkwy: 'pkwy'
};

export function isNickSender(from) {
  return NICK_ENVELOPE.test(String(from || '').trim());
}

export function isBarrowSender(from) {
  return BARROW_ENVELOPE.test(String(from || '').trim());
}

export function isRightChoiceSubject(subject) {
  return /\bright\s*choice\b/i.test(String(subject || ''));
}

export function barrowSignals({ subject, text, attachmentNames }) {
  const names = Array.isArray(attachmentNames) ? attachmentNames.join('\n') : String(attachmentNames || '');
  const body = String(text || '');
  const blob = `${body}\n${names}`;
  if (/barrowcountydonotreply@eplmail\.tylerapp\.com/i.test(blob)) return true;
  if (/inspection has been completed for\s+\S+/i.test(String(subject || ''))) return true;
  if (/inspection worksheet/i.test(names) && /barrow/i.test(`${names}\n${body}`)) return true;
  if (/inspection worksheet/i.test(body) && /barrow county/i.test(body)) return true;
  if (/\bINSP-\d+-\d+\b/i.test(body) && /inspection result\s*:/i.test(body)) return true;
  return false;
}

// rightchoice | rightchoice-unverified | barrow | ignore
// A RightChoice subject always wins, so those emails keep the old path.
export function routeInboundMail(mail) {
  const subject = String(mail && mail.subject || '');
  const from = String(mail && mail.from || '');
  if (isRightChoiceSubject(subject)) {
    return isNickSender(from) ? 'rightchoice' : 'rightchoice-unverified';
  }
  if (isBarrowSender(from)) return 'barrow';
  if (isNickSender(from) && barrowSignals(mail || {})) return 'barrow';
  return 'ignore';
}

function collapse(value) {
  return String(value || '').trim().toLowerCase().replace(/[_]+/g, ' ').replace(/\s+/g, ' ');
}

// Hyphens are removed only for the mapping, so "Re-inspection required",
// "Reinspection required", and "re inspection required" are the same result.
function statusPhrase(value) {
  return collapse(value).replace(/-/g, ' ').replace(/\s+/g, ' ').trim();
}

export function mapBarrowStatus(raw) {
  const phrase = statusPhrase(raw);
  if (!phrase) {
    return { result: 'needs_review', follow_up: false, needs_reinspection: false, disposition: 'needs_review' };
  }
  if (phrase === 'partial pass' || phrase === 'partial' || phrase === 'partially passed') {
    return { result: 'passed', follow_up: true, needs_reinspection: false, disposition: 'passed' };
  }
  if (phrase === 'passed' || phrase === 'pass' || phrase === 'approved' || phrase === 'approve') {
    return { result: 'passed', follow_up: false, needs_reinspection: false, disposition: 'passed' };
  }
  if (phrase === 're inspection required' || phrase === 'reinspection required') {
    return { result: 'failed', follow_up: false, needs_reinspection: true, disposition: 'failed' };
  }
  if (
    phrase === 'failed' || phrase === 'fail' || phrase === 'not ready' ||
    phrase === 'disapproved' || phrase === 'disapprove'
  ) {
    return { result: 'failed', follow_up: false, needs_reinspection: true, disposition: 'failed' };
  }
  if (phrase === 'cancelled' || phrase === 'canceled') {
    return { result: 'cancelled', follow_up: false, needs_reinspection: false, disposition: 'neutral' };
  }
  return { result: 'needs_review', follow_up: false, needs_reinspection: false, disposition: 'needs_review' };
}

function labeled(text, label) {
  const escaped = label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = String(text || '').match(new RegExp('(?:^|\\n)\\s*' + escaped + '\\s*:?\\s*([^\\n]+)', 'i'));
  return match ? match[1].trim() : '';
}

function inspectionNumberFrom(text) {
  const match = String(text || '').match(/\b(INSP-\d+-\d+)\b/i);
  return match ? match[1].toUpperCase() : '';
}

function caseFromSubject(subject) {
  const match = String(subject || '').match(/\b(RES[A-Z]*\d{2,}-\d+)\b/i);
  return match ? match[1].toUpperCase() : '';
}

function bodyAddress(text) {
  const lines = String(text || '').split(/\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (/^\d+\s+[A-Za-z]/.test(trimmed) && !/inspection|case|result|worksheet/i.test(trimmed)) {
      return trimmed;
    }
  }
  return '';
}

function isChecklistResult(value) {
  return /^(pass|fail|failed|passed|partial(?:\s+pass)?|n\/a|na|not ready)$/i.test(String(value || '').trim());
}

export function parseChecklist(text) {
  const source = String(text || '');
  const labeledRows = [];
  const labeledRe = /Checklist Item\s*:\s*([^\n]+)\n\s*Results\s*:\s*([^\n]+)\n\s*Comments\s*:\s*([^\n]+)/gi;
  let found;
  while ((found = labeledRe.exec(source))) {
    labeledRows.push({ item: found[1].trim(), result: found[2].trim(), comments: found[3].trim() });
  }
  if (labeledRows.length) return labeledRows;

  const headerAt = source.search(/checklist item/i);
  if (headerAt < 0) return [];
  const lines = source.slice(headerAt).split(/\n/).slice(1).map(line => line.trim()).filter(Boolean);
  const items = [];
  for (const line of lines) {
    if (/^(applicant|contractor|property owner|page \d|tyler|energov)\b/i.test(line)) break;
    const columns = line.split(/\t+|\s{2,}/).map(part => part.trim()).filter(Boolean);
    if (columns.length >= 2) {
      const resultAt = columns.findIndex((column, index) => index > 0 && isChecklistResult(column));
      if (resultAt > 0) {
        items.push({
          item: columns.slice(0, resultAt).join(' '),
          result: columns[resultAt],
          comments: columns.slice(resultAt + 1).join(' ')
        });
        continue;
      }
    }
    const inline = line.match(/^(.*?)\s+(Pass|Fail|Failed|Passed|Partial(?:\s+Pass)?|N\/A|Not Ready)\s+(.+)$/i);
    if (inline && inline[1].trim()) {
      items.push({ item: inline[1].trim(), result: inline[2].trim(), comments: inline[3].trim() });
    }
  }
  if (items.length) return items;

  const rows = lines.filter(line => !/^(results|comments|checklist item(?:\s+results\s+comments)?)$/i.test(line));
  for (let index = 0; index < rows.length; index += 1) {
    if (!isChecklistResult(rows[index]) || index === 0) continue;
    const comments = rows[index + 1] && !isChecklistResult(rows[index + 1]) ? rows[index + 1] : '';
    items.push({ item: rows[index - 1], result: rows[index].trim(), comments });
  }
  return items;
}

export function parseContacts(text) {
  const contacts = [];
  const re = /(?:^|\n)\s*(Applicant|Contractor|Property Owner)\s*:?\s+([^\n]+)/gi;
  let found;
  while ((found = re.exec(String(text || '')))) {
    const name = found[2].trim();
    if (!name || /^checklist\b/i.test(name)) continue;
    contacts.push({ role: found[1].replace(/\s+/g, ' '), name });
  }
  return contacts;
}

export function parseBarrowEmail({ subject, body, worksheet }) {
  const mailBody = String(body || '');
  const sheet = String(worksheet || '');
  const bodyStatus = (mailBody.match(/Inspection Result\s*:\s*([^\n]+)/i) || [])[1] || '';
  const sheetStatus = labeled(sheet, 'Inspection Status');
  const rawStatus = (sheetStatus || bodyStatus || '').trim();
  const mapped = mapBarrowStatus(rawStatus);
  const jobAddress = labeled(sheet, 'Job Address') || bodyAddress(mailBody);
  return {
    inspection_number: inspectionNumberFrom(sheet) || inspectionNumberFrom(mailBody),
    case_number: (labeled(sheet, 'Case Number') || caseFromSubject(subject)).toUpperCase(),
    case_module: labeled(sheet, 'Case Module'),
    inspection_type: labeled(sheet, 'Inspection Type'),
    inspection_date: labeled(sheet, 'Inspection Date'),
    status: rawStatus,
    result: mapped.result,
    follow_up: mapped.follow_up,
    needs_reinspection: mapped.needs_reinspection,
    disposition: mapped.disposition,
    inspector: labeled(sheet, 'Inspector'),
    job_address: jobAddress,
    parcel_number: labeled(sheet, 'Parcel Number'),
    checklist: parseChecklist(sheet),
    contacts: parseContacts(sheet)
  };
}

export function barrowAddressKey(address) {
  let line = String(address || '').split(',')[0].toLowerCase();
  line = line.replace(/\./g, ' ').replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!line) return null;
  const parts = line.split(' ');
  if (!/^\d+[a-z]?$/.test(parts[0])) return null;
  const number = parts.shift().replace(/\D/g, '');
  if (parts.length && STREET_SUFFIXES[parts[parts.length - 1]]) parts.pop();
  const street = parts.join(' ');
  if (!number || !street) return null;
  return `${number}|${street}`;
}

export function parcelLotNumber(parcel) {
  const match = String(parcel || '').trim().match(/(\d+)\s*$/);
  if (!match) return '';
  const trimmed = match[1].replace(/^0+/, '');
  return trimmed || '0';
}

export function lotNumberFromName(name) {
  const match = String(name || '').match(/(\d+)/);
  if (!match) return '';
  const trimmed = match[1].replace(/^0+/, '');
  return trimmed || '0';
}

function normalizePermit(value) {
  return String(value || '').toLowerCase().replace(/[^a-z0-9]/g, '');
}

function goldfinchLots(lots) {
  return (Array.isArray(lots) ? lots : []).filter(lot => {
    const name = String(lot.subdivision_name || lot.subdivision || '').trim().toLowerCase();
    if (!name) return true;
    return name === 'goldfinch farms' || name === 'goldfinch';
  });
}

// Address first, then permit/case number, then the parcel's trailing number.
// Lots do not store a parcel column. "XX110A 073" is compared to the lot name
// number only when address and permit did not match, and only when exactly
// one Goldfinch lot has that number. That path is parcel_fallback.
export function matchBarrowLot(parsed, lots) {
  const rows = goldfinchLots(lots);
  const address = parsed && (parsed.job_address || parsed.address_line) || '';
  const wanted = barrowAddressKey(address);
  if (wanted) {
    const hits = rows.filter(lot => barrowAddressKey(lot.address) === wanted);
    if (hits.length === 1) return { lot: hits[0], method: 'address' };
    if (hits.length > 1) return { lot: null, method: 'address_ambiguous', choices: hits };
  }
  const permit = normalizePermit(parsed && parsed.case_number);
  if (permit) {
    const hits = rows.filter(lot => normalizePermit(lot.permit_number) === permit);
    if (hits.length === 1) return { lot: hits[0], method: 'permit' };
    if (hits.length > 1) return { lot: null, method: 'permit_ambiguous', choices: hits };
  }
  const parcel = parcelLotNumber(parsed && parsed.parcel_number);
  if (parcel) {
    const hits = rows.filter(lot => lotNumberFromName(lot.lot_name || lot.name) === parcel);
    if (hits.length === 1) {
      return {
        lot: hits[0],
        method: 'parcel_fallback',
        note: 'Matched the trailing parcel number to the lot number. Lots do not store parcel numbers, so confirm this lot.'
      };
    }
    if (hits.length > 1) return { lot: null, method: 'parcel_ambiguous', choices: hits };
  }
  return { lot: null, method: 'none' };
}

export function barrowDuplicateKey(parsed) {
  const inspection = String(parsed && parsed.inspection_number || '').trim().toUpperCase();
  const status = collapse(parsed && parsed.status);
  if (!inspection || !status) return '';
  return `${inspection}\n${status}`;
}

function stableParsed(parsed) {
  const copy = { ...(parsed || {}) };
  delete copy.match_method;
  delete copy.sender_authentication;
  const keys = Object.keys(copy).sort();
  const ordered = {};
  keys.forEach(key => { ordered[key] = copy[key]; });
  return JSON.stringify(ordered);
}

export function classifyBarrowDuplicate(row, priors) {
  const key = barrowDuplicateKey(row && row.parsed);
  if (!key) return { duplicate_status: 'review_required', duplicate_of: null };
  const prior = (Array.isArray(priors) ? priors : []).find(other =>
    other &&
    other.email_id !== row.email_id &&
    other.review_status !== 'rejected' &&
    barrowDuplicateKey(other.parsed) === key
  );
  if (!prior) return { duplicate_status: 'unique', duplicate_of: null };
  const same = stableParsed(prior.parsed) === stableParsed(row.parsed);
  return {
    duplicate_status: same ? 'possible_duplicate' : 'conflicting_report',
    duplicate_of: prior.email_id
  };
}
