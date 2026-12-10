// Pure vendor-alert email formatting. This matches the browser helpers in
// index.html (scheduleAlertEmailMessage and the template values it uses).
// The edge function imports this file. Tests compare it with those helpers.

const LOT_INCLUDED_OPTION_CHOICES = [
  '3rd Car Garage',
  'Large Shower w/rain shower head & bench',
  'Standard Tile Shower & Garden Tub w/Skirt',
  'White Farm Sink',
  'Built-ins',
  'Mud bench',
  'Laundry Cabinets',
  'EVP Steps',
  'Carpet Steps',
  'Outdoor Fireplace'
];

const LOT_ALWAYS_INCLUDED_OPTIONS = [
  'Black Hardware',
  'Black Fixtures',
  'White Decor Switches & Receptacles'
];

function parseStoredIncludedOptions(value) {
  return String(value || '')
    .split(/\r?\n|;|,/)
    .map(x => x.replace(/^[\s•\-*]+/, '').trim())
    .filter(Boolean);
}

function uniqueIncludedOptions(values) {
  const seen = new Set();
  const result = [];
  (values || []).forEach(value => {
    const clean = String(value || '').trim();
    const key = clean.toLowerCase();
    if (!clean || seen.has(key)) return;
    seen.add(key);
    result.push(clean);
  });
  return result;
}

function includedOptionsList(value, { includeAlways = true } = {}) {
  const stored = parseStoredIncludedOptions(value);
  return uniqueIncludedOptions([
    ...stored,
    ...(includeAlways ? LOT_ALWAYS_INCLUDED_OPTIONS : [])
  ]);
}

function scheduleAppointmentTimeValue(value) {
  const match = String(value ?? '').trim().match(/^(\d{2}):(\d{2})(?::(\d{2}))?$/);
  if (!match) return '';
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  const second = match[3] === undefined ? 0 : Number(match[3]);
  if (hour > 23 || minute > 59 || second > 59) return '';
  return `${match[1]}:${match[2]}`;
}

function scheduleAppointmentTimeLabel(value) {
  const hm = scheduleAppointmentTimeValue(value);
  if (!hm) return '';
  const hour = Number(hm.slice(0, 2));
  const minute = hm.slice(3, 5);
  const suffix = hour >= 12 ? 'PM' : 'AM';
  const hour12 = hour % 12 || 12;
  return `${hour12}:${minute} ${suffix} ET`;
}

function scheduleAlertDate(value) {
  if (!value) return 'Not scheduled';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return 'Not scheduled';
  // Calendar dates are stored at noon UTC; preserve the selected calendar day.
  return date.toLocaleDateString(undefined, { timeZone: 'UTC', month: 'short', day: 'numeric', year: 'numeric' });
}

function scheduleAlertRange(start, end) {
  const a = scheduleAlertDate(start);
  const b = scheduleAlertDate(end);
  return !end || a === b ? a : `${a} – ${b}`;
}

function scheduleAlertDateWithTime(range, timeValue) {
  const time = scheduleAppointmentTimeLabel(timeValue);
  return time ? `${range} at ${time}` : String(range || '');
}

function scheduleAlertLabel(kind) {
  return ({ scheduled: 'Scheduled', rescheduled: 'Rescheduled', canceled: 'Canceled' })[kind] || 'Updated';
}

function scheduleAlertDefaultSubjectTemplate() {
  return '{lot} — {work} — {status}';
}

function scheduleAlertDefaultBodyTemplate() {
  return `{status}: {work}

Subdivision: {subdivision}
Lot: {lot}
Address: {address}
{previous_date_line}{date_label}: {date}

View schedule updates in Bowen Builder Portal:
{portal_link}`;
}

function scheduleAlertTemplateValues(notification, lots) {
  const d = notification?.details || {};
  const label = scheduleAlertLabel(notification?.kind);
  const previousDate = scheduleAlertRange(d.previous_start, d.previous_end);
  const hasPrevious = notification?.kind === 'rescheduled' && d.previous_start;
  const dateLabel = notification?.kind === 'canceled' ? 'Canceled schedule date' : 'Requested schedule date';

  const lotRecord = (lots || []).find(l => String(l.id) === String(d.lot_id));
  const rawIncludedOptions = (d.included_options !== undefined && d.included_options !== null)
    ? d.included_options
    : (lotRecord?.included_options || '');

  const included = includedOptionsList(rawIncludedOptions);
  const farmOption = included.find(option => /farm\s*sink/i.test(String(option || '')));
  const farmSink = farmOption ? `Yes (${farmOption})` : 'No';
  const optionLines = [
    `- Farm Sink: ${farmSink}`,
    ...included
      .filter(option => !/farm\s*sink/i.test(String(option || '')))
      .map(option => `- ${option}`)
  ];

  return {
    status: label,
    work: d.work || 'Scheduled work',
    company: notification?.company_name || 'Vendor Company',
    recipient_name: notification?.recipient_name || 'Vendor Contact',
    subdivision: d.subdivision || '',
    lot: d.lot || 'Lot',
    address: d.address || 'Not added',
    date: scheduleAlertDateWithTime(scheduleAlertRange(d.start, d.end), d.appointment_time),
    options: optionLines.join('\n'),
    farm_sink: farmSink,
    previous_date: hasPrevious ? scheduleAlertDateWithTime(previousDate, d.previous_appointment_time) : '',
    date_label: dateLabel,
    previous_date_line: hasPrevious ? `Previous schedule date: ${scheduleAlertDateWithTime(previousDate, d.previous_appointment_time)}\n` : '',
    portal_link: 'https://bowen-builder.vercel.app/?portal=1'
  };
}

function scheduleAlertApplyTemplate(template, notification, lots) {
  const values = scheduleAlertTemplateValues(notification, lots);
  return String(template || '').replace(/\{([a-z_]+)\}/gi, (match, key) => {
    const normalized = String(key || '').toLowerCase();
    return Object.prototype.hasOwnProperty.call(values, normalized)
      ? String(values[normalized] ?? '')
      : match;
  });
}

export function scheduleAlertEmailMessage(notification, context = {}) {
  const lots = Array.isArray(context.lots) ? context.lots : [];
  const d = notification.details || {};
  const label = scheduleAlertLabel(notification.kind);

  const defaultLines = [
    `${label}: ${d.work || 'Scheduled work'}`,
    '',
    `Subdivision: ${d.subdivision || ''}`,
    `Lot: ${d.lot || ''}`,
    `Address: ${d.address || 'Not added'}`
  ];
  if (notification.kind === 'rescheduled') {
    defaultLines.push(`Previous schedule date: ${scheduleAlertRange(d.previous_start, d.previous_end)}`);
  }
  defaultLines.push(
    `${notification.kind === 'canceled' ? 'Canceled schedule date' : 'Requested schedule date'}: ${scheduleAlertRange(d.start, d.end)}`
  );
  defaultLines.push(
    '',
    'View schedule updates in Bowen Builder Portal:',
    'https://bowen-builder.vercel.app/?portal=1'
  );

  const defaultSubject = `${d.lot || 'Lot'} — ${d.work || 'Scheduled work'} — ${label}`;
  const defaultBody = defaultLines.join('\n');

  const subjectTemplate = String(notification.email_subject_template || '').trim();
  const bodyTemplate = String(notification.email_body_template || '');

  return {
    subject: subjectTemplate
      ? scheduleAlertApplyTemplate(subjectTemplate, notification, lots)
      : defaultSubject,
    body: bodyTemplate
      ? scheduleAlertApplyTemplate(bodyTemplate, notification, lots)
      : defaultBody
  };
}

// Exact Microsoft Graph /me/sendMail body the 7.0 browser posted.
export function scheduleAlertGraphBody(notification, context = {}) {
  const message = scheduleAlertEmailMessage(notification, context);
  return {
    message: {
      subject: message.subject,
      body: { contentType: 'Text', content: message.body },
      toRecipients: [{ emailAddress: { address: notification.email } }]
    },
    saveToSentItems: true
  };
}

export {
  LOT_INCLUDED_OPTION_CHOICES,
  LOT_ALWAYS_INCLUDED_OPTIONS,
  scheduleAlertDefaultSubjectTemplate,
  scheduleAlertDefaultBodyTemplate,
  scheduleAppointmentTimeLabel
};
