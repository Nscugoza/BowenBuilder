import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import {
  easternParts,
  parseScheduleWhen,
  shiftDateRange
} from '../lib/assistant-dates.mjs';
import { lotMatches, matchLots, subdivisionMatches } from '../lib/assistant-match.mjs';
import {
  TOOL_INPUT_SCHEMAS,
  validateProposal
} from '../lib/assistant-proposals.mjs';

const mondayMorning = new Date('2026-12-07T15:00:00Z');
const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const tools = fs.readFileSync(new URL('../lib/assistant-tools.mjs', import.meta.url), 'utf8');
const api = fs.readFileSync(new URL('../api/assistant.js', import.meta.url), 'utf8');

test('Eastern today stays on the Eastern calendar date', () => {
  assert.equal(easternParts(mondayMorning).iso, '2026-12-07');
  assert.equal(easternParts(mondayMorning).weekday, 'monday');
  assert.equal(easternParts(new Date('2026-12-08T03:30:00Z')).iso, '2026-12-07');
});

test('Thursday and tomorrow morning resolve in America/New_York', () => {
  const thursday = parseScheduleWhen('Thursday', mondayMorning);
  assert.equal(thursday.ok, true);
  assert.equal(thursday.date, '2026-12-10');
  assert.equal(thursday.time, null);

  const morning = parseScheduleWhen('tomorrow morning', mondayMorning);
  assert.equal(morning.ok, true);
  assert.equal(morning.date, '2026-12-08');
  assert.equal(morning.endDate, '2026-12-08');
  assert.equal(morning.time, '08:00');
  assert.equal(morning.timeLabel, '8:00 AM ET');

  const named = parseScheduleWhen('Thursday morning', mondayMorning);
  assert.equal(named.date, '2026-12-10');
  assert.equal(named.time, '08:00');

  const clock = parseScheduleWhen('tomorrow at 9:30 am', mondayMorning);
  assert.equal(clock.date, '2026-12-08');
  assert.equal(clock.time, '09:30');
});

test('next, this, and last weekdays stay unambiguous', () => {
  assert.equal(parseScheduleWhen('next Thursday', mondayMorning).date, '2026-12-10');
  const onThursday = new Date('2026-12-10T15:00:00Z');
  assert.equal(parseScheduleWhen('Thursday', onThursday).date, '2026-12-10');
  assert.equal(parseScheduleWhen('next Thursday', onThursday).date, '2026-12-17');
  const lastSunday = parseScheduleWhen('this Sunday', mondayMorning);
  assert.equal(lastSunday.date, '2026-12-06');
  assert.equal(lastSunday.past, true);
  assert.equal(parseScheduleWhen('last Thursday', mondayMorning).date, '2026-12-03');
});

test('ranges and explicit dates use month/day', () => {
  const range = parseScheduleWhen('Thursday through Friday', mondayMorning);
  assert.equal(range.date, '2026-12-10');
  assert.equal(range.endDate, '2026-12-11');
  assert.equal(parseScheduleWhen('2026-12-15', mondayMorning).date, '2026-12-15');
  assert.equal(parseScheduleWhen('12/15/2026', mondayMorning).date, '2026-12-15');
  assert.equal(parseScheduleWhen('January 2', mondayMorning).date, '2027-01-02');
  assert.equal(parseScheduleWhen('whenever', mondayMorning).ok, false);
});

test('moving a multi-day item keeps its length', () => {
  assert.deepEqual(shiftDateRange('2026-12-10', '2026-12-12', '2026-12-17'), {
    start: '2026-12-17',
    end: '2026-12-19'
  });
});

test('tool inputs accept a lookup and reject an incomplete proposal', () => {
  assert.equal(TOOL_INPUT_SCHEMAS.find_lot.safeParse({ subdivision: 'Windsor Forest', lot: '87' }).success, true);
  assert.equal(TOOL_INPUT_SCHEMAS.find_lot.safeParse({}).success, false);
  assert.equal(TOOL_INPUT_SCHEMAS.propose_create.safeParse({
    name: 'Drywall',
    when: 'Thursday morning',
    lot: '87',
    subdivision: 'Windsor Forest',
    crew: 'ABC Drywall'
  }).success, true);
  assert.equal(TOOL_INPUT_SCHEMAS.propose_move.safeParse({ item_id: 'not-a-uuid', when: 'Friday' }).success, false);
  assert.equal(TOOL_INPUT_SCHEMAS.propose_add_note.safeParse({
    item_id: '20896c7c-cb4b-4c0b-823d-684ceb53a4f1',
    note: ''
  }).success, false);
});

test('proposal validation requires a lot, a forward date order, and a real item for edits', () => {
  const created = validateProposal({
    id: '20896c7c-cb4b-4c0b-823d-684ceb53a4f1',
    kind: 'create',
    summary: 'Add Drywall',
    lot_id: '20896c7c-cb4b-4c0b-823d-684ceb53a4f1',
    lot_label: 'Windsor Forest · Lot 87',
    item_id: null,
    name: 'Drywall',
    item_type: 'Job',
    status: 'scheduled',
    crew: 'ABC Drywall',
    start_date: '2026-12-10',
    end_date: '2026-12-10',
    appointment_time: '08:00',
    time_included: true,
    location: '',
    inspection_status: 'not_linked',
    notes: '',
    previous_start_date: null,
    previous_end_date: null,
    previous_appointment_time: null
  });
  assert.equal(created.ok, true);
  assert.equal(validateProposal({ ...created.proposal, end_date: '2026-12-09' }).ok, false);
  assert.equal(validateProposal({ ...created.proposal, kind: 'move', item_id: null, time_included: false }).ok, false);
  assert.equal(validateProposal({ ...created.proposal, kind: 'add_note', item_id: created.proposal.lot_id, notes: 'Gate code is at the trailer' }).ok, true);
});

test('lot matching uses the subdivision and the lot number token', () => {
  const rows = [
    { id: '1', subdivision: 'Windsor Forest', lot_name: 'LOT 87' },
    { id: '2', subdivision: 'GoldFinch Farms', lot_name: 'Lot 1 (Model Home)' },
    { id: '3', subdivision: 'GoldFinch Farms', lot_name: 'Lot 72' }
  ];
  assert.equal(subdivisionMatches('GoldFinch Farms', 'goldfinch'), true);
  assert.equal(lotMatches('Lot 72', '7'), false);
  assert.equal(lotMatches('LOT 87', 'lot 87'), true);
  assert.deepEqual(matchLots(rows, { subdivision: 'windsor', lot: '87' }).map(row => row.id), ['1']);
  assert.equal(matchLots(rows, { lot: '1' }).length, 1);
});

test('the assistant is a staff control and proposal tools do not write', () => {
  const portal = html.slice(html.indexOf('id="portalAppView"'), html.indexOf('id="app"'));
  const app = html.slice(html.indexOf('id="app"'), html.indexOf('id="bbBuildVersion"'));
  assert.doesNotMatch(portal, /openAssistant|assistantPanel|assistant-client/);
  assert.match(app, /id="openAssistant"/);
  assert.match(app, /id="assistantPanel"/);
  assert.match(html, /persistScheduleMove\(item,proposal\.start_date\)/);
  assert.match(html, /commitScheduleWrite\(\{id:'',payload\}\)/);
  assert.match(html, /src="\/assistant-client\.js"/);
  for (const source of [tools, api]) {
    assert.doesNotMatch(source, /\.insert\(|\.update\(|service_role|bowenbuilder_update_schedule_item|bowenbuilder_move_schedule_item|bowenbuilder_portal_bootstrap/);
    assert.doesNotMatch(source, /\.from\([\s\S]{0,160}\.delete\(/);
  }
  assert.match(api, /bowenbuilder_is_staff/);
  assert.match(api, /spacexai\/grok-4\.20-non-reasoning|assistantModel\(/);
});
