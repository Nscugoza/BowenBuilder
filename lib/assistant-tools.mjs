import { tool } from 'ai';
import {
  normalizeClock,
  parseScheduleWhen,
  scheduleDateKey,
  shiftDateRange
} from './assistant-dates.mjs';
import { matchLots } from './assistant-match.mjs';
import {
  TOOL_INPUT_SCHEMAS,
  validateProposal
} from './assistant-proposals.mjs';

const NOTE_PREVIEW = 240;

function newId() {
  return crypto.randomUUID();
}

function clean(value, max) {
  return String(value || '').trim().slice(0, max);
}

function lotLabel(row) {
  return [row?.subdivision, row?.lot_name].filter(Boolean).join(' · ') || 'Lot';
}

function previewNote(value) {
  const text = String(value || '').trim();
  if (text.length <= NOTE_PREVIEW) return text;
  return `${text.slice(0, NOTE_PREVIEW)}…`;
}

function publicItem(row) {
  return {
    id: row.id,
    lot_id: row.lot_id,
    lot_label: lotLabel(row),
    name: row.name,
    item_type: row.item_type,
    status: row.status,
    crew: row.crew || '',
    start_date: row.start_date,
    end_date: row.end_date,
    appointment_time: row.appointment_time,
    location: row.location || '',
    inspection_status: row.inspection_status,
    notes: previewNote(row.notes)
  };
}

function mapItem(row, lotsById, subdivisionsById) {
  const lot = lotsById.get(row.lot_id) || {};
  const subdivision = subdivisionsById.get(lot.subdivision_id) || {};
  return {
    ...row,
    lot_name: lot.lot_name || '',
    subdivision: subdivision.name || '',
    start_date: scheduleDateKey(row.starts_at),
    end_date: scheduleDateKey(row.ends_at || row.starts_at),
    appointment_time: normalizeClock(row.appointment_time)
  };
}

async function loadCatalog(supabase) {
  const [{ data: subdivisions, error: subdivisionError }, { data: lots, error: lotError }] = await Promise.all([
    supabase.from('subdivisions').select('id,name').order('name'),
    supabase.from('lots').select('id,lot_name,subdivision_id,address').eq('active', true).order('lot_name')
  ]);
  if (subdivisionError) throw new Error('Could not read subdivisions.');
  if (lotError) throw new Error('Could not read lots.');
  const subdivisionsById = new Map((subdivisions || []).map(row => [row.id, row]));
  const rows = (lots || []).map(lot => ({
    id: lot.id,
    lot_name: lot.lot_name,
    subdivision_id: lot.subdivision_id,
    subdivision: subdivisionsById.get(lot.subdivision_id)?.name || '',
    address: lot.address || ''
  }));
  return { rows, subdivisionsById };
}

function searchPattern(value) {
  return `%${String(value || '').replace(/[%_\\]/g, '').trim()}%`;
}

async function loadItems(supabase, { lotId, start, end, name, limit = 25 } = {}) {
  let query = supabase
    .from('schedule_items')
    .select('id,lot_id,item_type,name,status,crew,starts_at,ends_at,appointment_time,location,inspection_status,notes')
    .order('starts_at');
  if (lotId) query = query.eq('lot_id', lotId);
  if (name) query = query.ilike('name', searchPattern(name));
  if (start) query = query.gte('ends_at', `${start}T00:00:00Z`);
  if (end) query = query.lte('starts_at', `${end}T23:59:59Z`);
  const { data, error } = await query.limit(Math.min(limit, 40));
  if (error) throw new Error('Could not read schedule items.');
  const { rows, subdivisionsById } = await loadCatalog(supabase);
  const lotsById = new Map(rows.map(row => [row.id, row]));
  return (data || []).map(row => mapItem(row, lotsById, subdivisionsById));
}

async function loadItem(supabase, itemId) {
  const { data, error } = await supabase
    .from('schedule_items')
    .select('id,lot_id,item_type,name,status,crew,starts_at,ends_at,appointment_time,location,inspection_status,notes')
    .eq('id', itemId)
    .maybeSingle();
  if (error) throw new Error('Could not read that schedule item.');
  if (!data) return null;
  const { rows, subdivisionsById } = await loadCatalog(supabase);
  const lotsById = new Map(rows.map(row => [row.id, row]));
  return mapItem(data, lotsById, subdivisionsById);
}

function rejectPast(parsed) {
  if (!parsed.past) return null;
  return {
    ok: false,
    ask: parsed.explicitPast
      ? 'That day has already passed. Ask which upcoming day they mean.'
      : `${parsed.label || parsed.date} is before today in Eastern time. Ask which upcoming day they mean.`
  };
}

function baseProposal(item, lot, parsed) {
  return {
    id: newId(),
    lot_id: lot.id,
    lot_label: lotLabel(lot),
    item_id: item?.id || null,
    name: item?.name || '',
    item_type: item?.item_type || 'Job',
    status: item?.status || 'scheduled',
    crew: item?.crew || '',
    start_date: parsed?.date || item?.start_date,
    end_date: parsed?.endDate || parsed?.date || item?.end_date,
    appointment_time: parsed?.time || item?.appointment_time || null,
    time_included: !!parsed?.time,
    location: item?.location || '',
    inspection_status: item?.inspection_status || 'not_linked',
    notes: '',
    previous_start_date: item?.start_date || null,
    previous_end_date: item?.end_date || null,
    previous_appointment_time: item?.appointment_time || null
  };
}

function acceptProposal(proposals, proposal) {
  const checked = validateProposal(proposal);
  if (!checked.ok) return checked;
  proposals.push(checked.proposal);
  return {
    ok: true,
    saved: false,
    proposal: checked.proposal,
    tell_user: 'Nothing is saved until they press Confirm on the card.'
  };
}

export function createAssistantTools({ supabase, proposals, now }) {
  return {
    find_lot: tool({
      description: 'Find a lot by subdivision and lot number. Read only. If several lots match, ask which one.',
      inputSchema: TOOL_INPUT_SCHEMAS.find_lot,
      execute: async input => {
        const { rows } = await loadCatalog(supabase);
        const matches = matchLots(rows, input).slice(0, 8).map(row => ({
          id: row.id,
          subdivision: row.subdivision,
          lot_name: row.lot_name,
          label: lotLabel(row)
        }));
        if (!matches.length) {
          return { ok: false, ask: 'No matching lot is visible. Ask for the subdivision and lot number.' };
        }
        if (matches.length > 1) {
          return { ok: false, ambiguous: true, ask: 'More than one lot matches. Ask which one.', matches };
        }
        return { ok: true, lot: matches[0] };
      }
    }),
    list_schedule: tool({
      description: 'List schedule items in an Eastern date range, optionally for one lot. Read only.',
      inputSchema: TOOL_INPUT_SCHEMAS.list_schedule,
      execute: async input => {
        if (input.end_date < input.start_date) {
          return { ok: false, ask: 'The end date has to be on or after the start date.' };
        }
        const items = await loadItems(supabase, {
          lotId: input.lot_id,
          start: input.start_date,
          end: input.end_date,
          limit: 25
        });
        return {
          ok: true,
          count: items.length,
          items: items.map(publicItem)
        };
      }
    }),
    find_schedule_item: tool({
      description: 'Find a schedule item by name, and optionally lot or date. Read only. If several match, ask which one.',
      inputSchema: TOOL_INPUT_SCHEMAS.find_schedule_item,
      execute: async input => {
        const items = await loadItems(supabase, {
          lotId: input.lot_id,
          start: input.date,
          end: input.date,
          name: input.query,
          limit: 8
        });
        const matches = items;
        if (!matches.length) {
          return { ok: false, ask: 'No schedule item matched. Ask for the lot and the item name.' };
        }
        if (matches.length > 1) {
          return {
            ok: false,
            ambiguous: true,
            ask: 'More than one schedule item matches. Ask which one.',
            matches: matches.map(publicItem)
          };
        }
        return { ok: true, item: publicItem(matches[0]) };
      }
    }),
    propose_create: tool({
      description: 'Propose a new schedule item. Does not write. The person must press Confirm.',
      inputSchema: TOOL_INPUT_SCHEMAS.propose_create,
      execute: async input => {
        const parsed = parseScheduleWhen(
          input.end_when ? `${input.when} through ${input.end_when}` : input.when,
          now
        );
        if (!parsed.ok) return parsed;
        const past = rejectPast(parsed);
        if (past) return past;
        const { rows } = await loadCatalog(supabase);
        let lot = input.lot_id ? rows.find(row => row.id === input.lot_id) : null;
        if (!lot) {
          const matches = matchLots(rows, { subdivision: input.subdivision, lot: input.lot });
          if (matches.length !== 1) {
            return {
              ok: false,
              ambiguous: matches.length > 1,
              ask: matches.length
                ? 'More than one lot matches. Ask which one before proposing.'
                : 'No matching lot is visible. Ask for the subdivision and lot number.'
            };
          }
          lot = matches[0];
        }
        const name = clean(input.name, 160);
        const proposal = {
          ...baseProposal(null, lot, parsed),
          kind: 'create',
          summary: `Add ${name}`,
          name,
          item_type: input.item_type || (/\binspection\b/i.test(name) ? 'Inspection' : 'Job'),
          status: input.status || 'scheduled',
          crew: clean(input.crew, 160),
          location: clean(input.location, 200),
          inspection_status: input.inspection_status || (/\binspection\b/i.test(name) ? 'scheduled' : 'not_linked'),
          notes: clean(input.notes, 2000),
          appointment_time: parsed.time,
          time_included: !!parsed.time
        };
        return acceptProposal(proposals, proposal);
      }
    }),
    propose_move: tool({
      description: 'Propose moving a schedule item to another day. Keeps the Eastern time and the length of the job. Does not write.',
      inputSchema: TOOL_INPUT_SCHEMAS.propose_move,
      execute: async input => {
        const parsed = parseScheduleWhen(input.when, now);
        if (!parsed.ok) return parsed;
        if (parsed.time) {
          return { ok: false, ask: 'That includes a time. Use propose_reschedule so the new time can be confirmed.' };
        }
        const past = rejectPast(parsed);
        if (past) return past;
        const item = await loadItem(supabase, input.item_id);
        if (!item) return { ok: false, ask: 'That schedule item is not visible. Ask which item they mean.' };
        const shifted = shiftDateRange(item.start_date, item.end_date, parsed.date);
        const proposal = {
          ...baseProposal(item, item, { date: shifted.start, endDate: shifted.end, time: null }),
          kind: 'move',
          summary: `Move ${item.name}`,
          appointment_time: item.appointment_time,
          time_included: false
        };
        return acceptProposal(proposals, proposal);
      }
    }),
    propose_reschedule: tool({
      description: 'Propose a new day, Eastern time, trade, status, or inspection state for one schedule item. Does not write.',
      inputSchema: TOOL_INPUT_SCHEMAS.propose_reschedule,
      execute: async input => {
        const parsed = parseScheduleWhen(
          input.end_when ? `${input.when} through ${input.end_when}` : input.when,
          now
        );
        if (!parsed.ok) return parsed;
        const past = rejectPast(parsed);
        if (past) return past;
        const item = await loadItem(supabase, input.item_id);
        if (!item) return { ok: false, ask: 'That schedule item is not visible. Ask which item they mean.' };
        const fieldChanges = ['crew', 'status', 'inspection_status', 'location'].some(key => input[key] !== undefined);
        if (!parsed.time && !input.end_when && !fieldChanges) {
          const shifted = shiftDateRange(item.start_date, item.end_date, parsed.date);
          return acceptProposal(proposals, {
            ...baseProposal(item, item, { date: shifted.start, endDate: shifted.end, time: null }),
            kind: 'move',
            summary: `Move ${item.name}`,
            appointment_time: item.appointment_time,
            time_included: false
          });
        }
        const shifted = input.end_when
          ? { start: parsed.date, end: parsed.endDate }
          : shiftDateRange(item.start_date, item.end_date, parsed.date);
        const proposal = {
          ...baseProposal(item, item, { date: shifted.start, endDate: shifted.end, time: parsed.time }),
          kind: 'reschedule',
          summary: `Reschedule ${item.name}`,
          crew: input.crew !== undefined ? clean(input.crew, 160) : item.crew || '',
          status: input.status || item.status || 'scheduled',
          inspection_status: input.inspection_status || item.inspection_status || 'not_linked',
          location: input.location !== undefined ? clean(input.location, 200) : item.location || '',
          appointment_time: parsed.time || item.appointment_time,
          time_included: !!parsed.time
        };
        return acceptProposal(proposals, proposal);
      }
    }),
    propose_add_note: tool({
      description: 'Propose appending a note to a schedule item. Does not write.',
      inputSchema: TOOL_INPUT_SCHEMAS.propose_add_note,
      execute: async input => {
        const item = await loadItem(supabase, input.item_id);
        if (!item) return { ok: false, ask: 'That schedule item is not visible. Ask which item they mean.' };
        const note = clean(input.note, 2000);
        const proposal = {
          ...baseProposal(item, item, null),
          kind: 'add_note',
          summary: `Add a note to ${item.name}`,
          start_date: item.start_date,
          end_date: item.end_date,
          appointment_time: item.appointment_time,
          time_included: false,
          notes: note
        };
        return acceptProposal(proposals, proposal);
      }
    })
  };
}
