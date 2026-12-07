// America/New_York date language for the staff assistant.
// Schedule rows are stored as noon UTC on the chosen calendar day, which is
// the same date the schedule screen reads back. "Thursday" and "tomorrow"
// are resolved in Eastern time before that storage format is applied.

export const ASSISTANT_TIME_ZONE = 'America/New_York';

const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];

const WEEKDAY_ALIASES = {
  sun: 'sunday',
  sunday: 'sunday',
  mon: 'monday',
  monday: 'monday',
  tue: 'tuesday',
  tues: 'tuesday',
  tuesday: 'tuesday',
  wed: 'wednesday',
  wednesday: 'wednesday',
  thu: 'thursday',
  thur: 'thursday',
  thurs: 'thursday',
  thursday: 'thursday',
  fri: 'friday',
  friday: 'friday',
  sat: 'saturday',
  saturday: 'saturday'
};

const MONTHS = {
  jan: 1,
  january: 1,
  feb: 2,
  february: 2,
  mar: 3,
  march: 3,
  apr: 4,
  april: 4,
  may: 5,
  jun: 6,
  june: 6,
  jul: 7,
  july: 7,
  aug: 8,
  august: 8,
  sep: 9,
  sept: 9,
  september: 9,
  oct: 10,
  october: 10,
  nov: 11,
  november: 11,
  dec: 12,
  december: 12
};

const TIME_WORDS = {
  morning: '08:00',
  afternoon: '13:00',
  evening: '17:00',
  noon: '12:00',
  midday: '12:00'
};

export function easternParts(date) {
  const fmt = new Intl.DateTimeFormat('en-US', {
    timeZone: ASSISTANT_TIME_ZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    weekday: 'long',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23'
  });
  const bag = {};
  for (const part of fmt.formatToParts(date)) {
    if (part.type !== 'literal') bag[part.type] = part.value;
  }
  return {
    year: Number(bag.year),
    month: Number(bag.month),
    day: Number(bag.day),
    weekday: String(bag.weekday || '').toLowerCase(),
    hour: Number(bag.hour),
    minute: Number(bag.minute),
    iso: `${bag.year}-${bag.month}-${bag.day}`
  };
}

export function easternTodayLabel(now = new Date()) {
  return new Intl.DateTimeFormat('en-US', {
    timeZone: ASSISTANT_TIME_ZONE,
    weekday: 'long',
    month: 'long',
    day: 'numeric',
    year: 'numeric'
  }).format(now);
}

export function addCalendarDays(iso, days) {
  const [year, month, day] = String(iso).split('-').map(Number);
  const utc = new Date(Date.UTC(year, month - 1, day + days));
  const y = utc.getUTCFullYear();
  const m = String(utc.getUTCMonth() + 1).padStart(2, '0');
  const d = String(utc.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function daysBetween(startIso, endIso) {
  const [ay, am, ad] = String(startIso).split('-').map(Number);
  const [by, bm, bd] = String(endIso).split('-').map(Number);
  return Math.round((Date.UTC(by, bm - 1, bd) - Date.UTC(ay, am - 1, ad)) / 86400000);
}

export function shiftDateRange(oldStart, oldEnd, newStart) {
  const span = Math.max(0, daysBetween(oldStart, oldEnd || oldStart));
  return { start: newStart, end: addCalendarDays(newStart, span) };
}

export function scheduleDateKey(value) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  const year = date.getUTCFullYear();
  const month = String(date.getUTCMonth() + 1).padStart(2, '0');
  const day = String(date.getUTCDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export function normalizeClock(value) {
  const match = String(value ?? '').trim().match(/^(\d{2}):(\d{2})(?::(\d{2}))?$/);
  if (!match) return null;
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  const second = match[3] === undefined ? 0 : Number(match[3]);
  if (hour > 23 || minute > 59 || second > 59) return null;
  return `${match[1]}:${match[2]}`;
}

export function clockStorage(value) {
  const clock = normalizeClock(value);
  return clock ? `${clock}:00` : null;
}

export function formatEasternDate(iso) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(iso || ''))) return '';
  const [year, month, day] = iso.split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day, 12, 0, 0));
  return new Intl.DateTimeFormat('en-US', {
    timeZone: ASSISTANT_TIME_ZONE,
    weekday: 'long',
    month: 'long',
    day: 'numeric',
    year: 'numeric'
  }).format(date);
}

export function formatEasternTime(value) {
  const clock = normalizeClock(value);
  if (!clock) return '';
  const hour = Number(clock.slice(0, 2));
  const minute = clock.slice(3, 5);
  const suffix = hour >= 12 ? 'PM' : 'AM';
  const hour12 = hour % 12 || 12;
  return `${hour12}:${minute} ${suffix} ET`;
}

function validIso(iso) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) return false;
  const [year, month, day] = iso.split('-').map(Number);
  const utc = new Date(Date.UTC(year, month - 1, day));
  return utc.getUTCFullYear() === year && utc.getUTCMonth() === month - 1 && utc.getUTCDate() === day;
}

function pad(number) {
  return String(number).padStart(2, '0');
}

function clockFromNumbers(hour, minute) {
  if (hour > 23 || minute > 59) return null;
  return `${pad(hour)}:${pad(minute)}`;
}

function weekdayOnOrAfter(today, target) {
  const todayIndex = WEEKDAYS.indexOf(today.weekday);
  const targetIndex = WEEKDAYS.indexOf(target);
  const delta = (targetIndex - todayIndex + 7) % 7;
  return addCalendarDays(today.iso, delta);
}

function weekdayThisWeek(today, target) {
  const todayIndex = WEEKDAYS.indexOf(today.weekday);
  const weekStart = addCalendarDays(today.iso, -todayIndex);
  return addCalendarDays(weekStart, WEEKDAYS.indexOf(target));
}

function parseDatePhrase(text, today) {
  if (!text) return { ok: true, date: today.iso, assumedToday: true };
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) {
    if (!validIso(text)) return { ok: false, ask: 'That date does not look valid. Which day did you mean?' };
    return { ok: true, date: text };
  }
  if (text === 'today') return { ok: true, date: today.iso };
  if (text === 'tomorrow') return { ok: true, date: addCalendarDays(today.iso, 1) };
  if (text === 'yesterday') return { ok: true, date: addCalendarDays(today.iso, -1), explicitPast: true };

  const inDays = text.match(/^(?:in\s+)?(\d{1,3})\s+days?(?:\s+from\s+now)?$/);
  if (inDays) return { ok: true, date: addCalendarDays(today.iso, Number(inDays[1])) };

  const weekday = text.match(/^(next|this|last)?\s*([a-z]+)$/);
  if (weekday && WEEKDAY_ALIASES[weekday[2]]) {
    const name = WEEKDAY_ALIASES[weekday[2]];
    const qualifier = weekday[1] || '';
    if (qualifier === 'last') {
      const upcoming = weekdayOnOrAfter(today, name);
      const last = upcoming === today.iso ? addCalendarDays(today.iso, -7) : addCalendarDays(upcoming, -7);
      return { ok: true, date: last, explicitPast: true };
    }
    if (qualifier === 'this') {
      return { ok: true, date: weekdayThisWeek(today, name) };
    }
    if (qualifier === 'next') {
      const upcoming = weekdayOnOrAfter(today, name);
      return { ok: true, date: upcoming === today.iso ? addCalendarDays(today.iso, 7) : upcoming };
    }
    return { ok: true, date: weekdayOnOrAfter(today, name) };
  }

  const monthName = text.match(/^([a-z]+)\s+(\d{1,2})(?:\s+(\d{4}))?$/);
  if (monthName && MONTHS[monthName[1]]) {
    const month = MONTHS[monthName[1]];
    const day = Number(monthName[2]);
    let year = monthName[3] ? Number(monthName[3]) : today.year;
    let iso = `${year}-${pad(month)}-${pad(day)}`;
    if (!validIso(iso)) return { ok: false, ask: 'That date does not look valid. Which day did you mean?' };
    if (!monthName[3] && iso < today.iso) {
      year += 1;
      iso = `${year}-${pad(month)}-${pad(day)}`;
    }
    return { ok: true, date: iso };
  }

  const numeric = text.match(/^(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?$/);
  if (numeric) {
    const month = Number(numeric[1]);
    const day = Number(numeric[2]);
    let year = numeric[3] ? Number(numeric[3]) : today.year;
    if (year < 100) year += 2000;
    let iso = `${year}-${pad(month)}-${pad(day)}`;
    if (!validIso(iso)) return { ok: false, ask: 'That date does not look valid. Use month/day, since dates are Eastern time.' };
    if (!numeric[3] && iso < today.iso) {
      year += 1;
      iso = `${year}-${pad(month)}-${pad(day)}`;
    }
    return { ok: true, date: iso };
  }

  return {
    ok: false,
    ask: 'Which day should this be? A weekday, tomorrow, or a date works.'
  };
}

function extractTime(text) {
  let time = null;
  let rest = text;
  const ampm = rest.match(/\b(\d{1,2})(?::(\d{2}))?\s*(a\.?m\.?|p\.?m\.?)\b/);
  if (ampm) {
    let hour = Number(ampm[1]);
    const minute = ampm[2] ? Number(ampm[2]) : 0;
    const isPm = ampm[3].startsWith('p');
    if (hour < 1 || hour > 12 || minute > 59) {
      return { error: 'What time should this be?' };
    }
    if (isPm && hour < 12) hour += 12;
    if (!isPm && hour === 12) hour = 0;
    time = clockFromNumbers(hour, minute);
    rest = rest.replace(ampm[0], ' ');
  } else {
    const h24 = rest.match(/\b([01]?\d|2[0-3]):([0-5]\d)\b/);
    if (h24) {
      time = clockFromNumbers(Number(h24[1]), Number(h24[2]));
      rest = rest.replace(h24[0], ' ');
    }
  }
  for (const [word, value] of Object.entries(TIME_WORDS)) {
    const pattern = new RegExp(`\\b${word}\\b`);
    if (pattern.test(rest)) {
      if (!time) time = value;
      rest = rest.replace(pattern, ' ');
    }
  }
  rest = rest
    .replace(/\b(at|around|about)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return { time, rest };
}

function parseOne(phrase, today) {
  const cleaned = String(phrase || '')
    .toLowerCase()
    .replace(/[.,]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const timed = extractTime(cleaned);
  if (timed.error) return { ok: false, ask: timed.error };
  const date = parseDatePhrase(timed.rest, today);
  if (!date.ok) return date;
  return {
    ok: true,
    date: date.date,
    time: timed.time,
    explicitPast: !!date.explicitPast,
    assumedToday: !!date.assumedToday && !timed.rest
  };
}

export function parseScheduleWhen(input, now = new Date()) {
  const original = String(input ?? '').trim();
  if (!original) return { ok: false, ask: 'What day should this be on?' };
  const today = easternParts(now);
  const range = original.split(/\s+(?:through|thru|to)\s+/i);
  if (range.length > 2) {
    return { ok: false, ask: 'Use one start and one end, such as Thursday through Friday.' };
  }
  const start = parseOne(range[0], today);
  if (!start.ok) return start;
  let endDate = start.date;
  if (range[1]) {
    const end = parseOne(range[1], today);
    if (!end.ok) return end;
    endDate = end.date;
    if (end.time && !start.time) start.time = end.time;
  }
  if (endDate < start.date) {
    return { ok: false, ask: 'The end date has to be on or after the start date.' };
  }
  const past = start.date < today.iso;
  return {
    ok: true,
    date: start.date,
    endDate,
    time: start.time,
    past,
    explicitPast: !!start.explicitPast,
    label: formatEasternDate(start.date),
    timeLabel: formatEasternTime(start.time),
    today: today.iso
  };
}
