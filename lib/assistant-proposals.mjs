import { z } from 'zod';

export const ITEM_TYPES = ['Job', 'Crew', 'Equipment', 'Inspection'];
export const SCHEDULE_STATUSES = ['scheduled', 'in_progress', 'delayed', 'complete'];
export const INSPECTION_STATUSES = [
  'not_linked',
  'check_county',
  'requested',
  'scheduled',
  'passed',
  'failed',
  'cancelled'
];

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const clock = z.string().regex(/^\d{2}:\d{2}$/).nullable();
const uuid = z.uuid();

export const findLotInput = z.object({
  subdivision: z.string().max(80).optional().describe('Subdivision name, such as Windsor Forest'),
  lot: z.string().max(40).optional().describe('Lot number, such as 87 or Lot 87')
}).refine(value => String(value.subdivision || '').trim() || String(value.lot || '').trim(), {
  message: 'Provide a subdivision, a lot number, or both.'
});

export const listScheduleInput = z.object({
  start_date: isoDate.describe('First day, YYYY-MM-DD, Eastern calendar date'),
  end_date: isoDate.describe('Last day, YYYY-MM-DD, inclusive'),
  lot_id: uuid.optional().describe('Limit to one lot id returned by find_lot')
});

export const findScheduleItemInput = z.object({
  query: z.string().min(1).max(160).describe('Schedule item name, such as Drywall or Framing Inspection'),
  lot_id: uuid.optional(),
  date: isoDate.optional().describe('Limit to items that occur on this Eastern calendar date')
});

export const proposeCreateInput = z.object({
  lot_id: uuid.optional().describe('Lot id from find_lot. Preferred when a lookup already happened.'),
  subdivision: z.string().max(80).optional(),
  lot: z.string().max(40).optional(),
  name: z.string().min(1).max(160).describe('Schedule item name'),
  when: z.string().min(1).max(80).describe('Day and optional time. Use YYYY-MM-DD, or Thursday, or tomorrow morning.'),
  end_when: z.string().max(80).optional().describe('End day if the work spans more than one day'),
  item_type: z.enum(ITEM_TYPES).optional(),
  status: z.enum(SCHEDULE_STATUSES).optional(),
  crew: z.string().max(160).optional().describe('Trade or vendor name'),
  inspection_status: z.enum(INSPECTION_STATUSES).optional(),
  location: z.string().max(200).optional(),
  notes: z.string().max(2000).optional()
});

export const proposeMoveInput = z.object({
  item_id: uuid,
  when: z.string().min(1).max(80).describe('New start day. Time is kept. If the time should change, use propose_reschedule.')
});

export const proposeRescheduleInput = z.object({
  item_id: uuid,
  when: z.string().min(1).max(80).describe('New day and, when it should change, the new Eastern time'),
  end_when: z.string().max(80).optional(),
  crew: z.string().max(160).optional(),
  status: z.enum(SCHEDULE_STATUSES).optional(),
  inspection_status: z.enum(INSPECTION_STATUSES).optional(),
  location: z.string().max(200).optional()
});

export const proposeAddNoteInput = z.object({
  item_id: uuid,
  note: z.string().min(1).max(2000).describe('Note text to append. Do not repeat notes that are already saved.')
});

export const TOOL_INPUT_SCHEMAS = {
  find_lot: findLotInput,
  list_schedule: listScheduleInput,
  find_schedule_item: findScheduleItemInput,
  propose_create: proposeCreateInput,
  propose_move: proposeMoveInput,
  propose_reschedule: proposeRescheduleInput,
  propose_add_note: proposeAddNoteInput
};

const proposalBase = z.object({
  id: uuid,
  kind: z.enum(['create', 'move', 'reschedule', 'add_note']),
  summary: z.string().min(1).max(180),
  lot_id: uuid,
  lot_label: z.string().min(1).max(180),
  item_id: uuid.nullable(),
  name: z.string().min(1).max(160),
  item_type: z.enum(ITEM_TYPES),
  status: z.enum(SCHEDULE_STATUSES),
  crew: z.string().max(160),
  start_date: isoDate,
  end_date: isoDate,
  appointment_time: clock,
  time_included: z.boolean(),
  location: z.string().max(200),
  inspection_status: z.enum(INSPECTION_STATUSES),
  notes: z.string().max(2000),
  previous_start_date: isoDate.nullable(),
  previous_end_date: isoDate.nullable(),
  previous_appointment_time: clock
});

export function validateProposal(proposal) {
  const parsed = proposalBase.safeParse(proposal);
  if (!parsed.success) {
    return { ok: false, ask: 'The proposed change was incomplete. Ask a follow-up question instead of guessing.' };
  }
  const value = parsed.data;
  if (value.end_date < value.start_date) {
    return { ok: false, ask: 'The end date has to be on or after the start date.' };
  }
  if (value.kind !== 'create' && !value.item_id) {
    return { ok: false, ask: 'Which schedule item should change? Ask if more than one matches.' };
  }
  if (value.kind === 'add_note' && !value.notes.trim()) {
    return { ok: false, ask: 'What should the note say?' };
  }
  if (value.kind === 'move' && value.time_included) {
    return { ok: false, ask: 'A time change needs a reschedule confirmation, not a date-only move.' };
  }
  return { ok: true, proposal: value };
}

export function toolInputJsonSchemas() {
  return Object.fromEntries(
    Object.entries(TOOL_INPUT_SCHEMAS).map(([name, schema]) => [name, z.toJSONSchema(schema)])
  );
}
