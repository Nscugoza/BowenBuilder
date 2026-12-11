import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import {
  barrowAddressKey,
  classifyBarrowDuplicate,
  mapBarrowStatus,
  matchBarrowLot,
  parseBarrowEmail,
  routeInboundMail
} from '../supabase/functions/_shared/barrow-parse.mjs';

const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const worker = fs.readFileSync(new URL('../sw.js', import.meta.url), 'utf8');
const config = fs.readFileSync(new URL('../supabase/config.toml', import.meta.url), 'utf8');
const edge = fs.readFileSync(new URL('../supabase/functions/rightchoice-inspections/index.ts', import.meta.url), 'utf8');
const migration = fs.readFileSync(new URL('../supabase/migrations/20261210180000_barrow_inspections.sql', import.meta.url), 'utf8');

const SUBJECT = 'Inspection has been completed for RESBLDG0626-00949 Inspection: [none]';

const PASSED_BODY = [
  'The following inspection was completed please see the attached document for details on inspection results.',
  'INSP-011362-2026',
  '1044 GOLDFINCH',
  'Inspection Result: Passed'
].join('\n');

const PASSED_SHEET = [
  'INSPECTION WORKSHEET (INSP-011362-2026) FOR BARROW COUNTY',
  'Case Number RESBLDG0626-00949',
  'Case Module Permit',
  'Inspection Date 12/10/2026',
  'Inspection Status Passed',
  'Inspector BV Inspector1',
  'Inspection Type Rough Plumbing',
  'Job Address 1044 Goldfinch Trl, Winder, GA 30680',
  'Parcel Number XX110A 073',
  'Applicant Teresa Miller',
  'Contractor Bowen & Bowen Home Builders / Nick Scugoza',
  'Property Owner BOWEN & BOWEN CONSTRUCTION CO INC',
  'Checklist Item Results Comments',
  'General Comments Pass All prior deficiencies have been corrected / Roof boots installed'
].join('\n');

const FAILED_BODY = [
  'The following inspection was completed please see the attached document for details on inspection results.',
  'INSP-010762-2026',
  '1044 GOLDFINCH',
  'Inspection Result: Re-inspection required'
].join('\n');

const FAILED_SHEET = [
  'INSPECTION WORKSHEET (INSP-010762-2026) FOR BARROW COUNTY',
  'Case Number: RESBLDG0626-00949',
  'Case Module: Permit',
  'Inspection Date: 11/19/2026',
  'Inspection Status: Re-inspection required',
  'Inspector: BV Inspector1',
  'Inspection Type: Rough HVAC',
  'Job Address: 1044 Goldfinch Trl, Winder, GA 30680',
  'Parcel Number: XX110A 073',
  'Applicant: Teresa Miller',
  'Contractor: Bowen & Bowen Home Builders / Nick Scugoza',
  'Property Owner: BOWEN & BOWEN CONSTRUCTION CO INC',
  'Checklist Item: General Comments - Checklist item used to track general comments, not specific to any other checklist item',
  'Results: Fail',
  'Comments: Duct is not connected to the exhaust fan in the secondary full bathroom downstairs'
].join('\n');

function moduleSource() {
  const start = html.indexOf('/* BARROW_MODULE_START */');
  const end = html.indexOf('/* BARROW_MODULE_END */');
  assert.ok(start !== -1 && end > start, 'missing Barrow module');
  return html.slice(start, end);
}

function extractFunction(source, name) {
  const marker = `function ${name}(`;
  const start = source.indexOf(marker);
  assert.notEqual(start, -1, `missing ${name}`);
  const open = source.indexOf('{', start);
  let depth = 0;
  for (let i = open; i < source.length; i++) {
    if (source[i] === '{') depth += 1;
    else if (source[i] === '}') {
      depth -= 1;
      if (depth === 0) return source.slice(start, i + 1);
    }
  }
  throw new Error(`unclosed ${name}`);
}

function load(names) {
  const source = names.map(name => extractFunction(html, name)).join('\n');
  return new Function(`${source}\nreturn { ${names.join(', ')} };`)();
}

const api = load([
  'dateInputValue',
  'itemStartKey',
  'bcWindowDays',
  'bcTypeKey',
  'bcTypesMatch',
  'bcReportTime',
  'bcSerial',
  'bcReceived',
  'bcCounts',
  'bcOnOrAfter',
  'bcReportDay',
  'bcItemDay',
  'bcDayDistance',
  'bcUnfinished',
  'bcBlocked',
  'bcIsRightChoiceItem',
  'bcItemIsReinspection',
  'bcPreferredPool',
  'bcReportTimes',
  'bcSchedulePatch',
  'bcMatchSchedule',
  'bcLaterPassed',
  'bcIsBarrowItem',
  'bcCalendarKind',
  'bcLaterSchedulePassed',
  'bcCalendarBadge',
  'bcCountyLink',
  'bcIsDeficiency',
  'bcOutcome'
]);

function item(id, lot, name, day, extra = {}) {
  return {
    id,
    lot_id: lot,
    name,
    status: extra.status || 'scheduled',
    inspection_status: extra.inspection_status || 'not_linked',
    starts_at: `${day}T12:00:00Z`,
    ends_at: `${day}T12:00:00Z`,
    notes: extra.notes || ''
  };
}

function report(fields) {
  return {
    email_id: fields.email_id || 'email',
    lot_id: fields.lot_id,
    review_status: fields.review_status || 'approved',
    duplicate_status: fields.duplicate_status || 'unique',
    received_at: fields.received_at || '2026-01-01T00:00:00Z',
    parsed: {
      inspection_type: fields.type,
      inspection_date: fields.date,
      result: fields.result,
      status: fields.status || fields.result
    }
  };
}

const passed = parseBarrowEmail({ subject: SUBJECT, body: PASSED_BODY, worksheet: PASSED_SHEET });
const failed = parseBarrowEmail({ subject: SUBJECT, body: FAILED_BODY, worksheet: FAILED_SHEET });

test('version labels are 7.7', () => {
  assert.match(html, /<meta name="bowenbuilder-version" content="7\.7">/);
  assert.match(html, /const BOWENBUILDER_VERSION='7\.7'/);
  assert.match(html, /id="bbBuildVersion"[^>]*>\s*BowenBuilder 7\.7\s*</);
  assert.match(worker, /const VERSION = '7\.7'/);
  assert.match(worker, /bowenbuilder-\$\{VERSION\}/);
});

test('the passed and failed samples share a case and subject but not an inspection number', () => {
  assert.equal(passed.case_number, 'RESBLDG0626-00949');
  assert.equal(failed.case_number, 'RESBLDG0626-00949');
  assert.equal(passed.inspection_number, 'INSP-011362-2026');
  assert.equal(failed.inspection_number, 'INSP-010762-2026');
  assert.notEqual(passed.inspection_number, failed.inspection_number);
  assert.equal(passed.inspection_type, 'Rough Plumbing');
  assert.equal(failed.inspection_type, 'Rough HVAC');
  assert.equal(passed.inspection_date, '12/10/2026');
  assert.equal(failed.inspection_date, '11/19/2026');
  assert.equal(passed.inspector, 'BV Inspector1');
  assert.equal(failed.inspector, 'BV Inspector1');
  assert.equal(passed.job_address, '1044 Goldfinch Trl, Winder, GA 30680');
  assert.equal(failed.job_address, '1044 Goldfinch Trl, Winder, GA 30680');
  assert.equal(passed.parcel_number, 'XX110A 073');
  assert.equal(failed.parcel_number, 'XX110A 073');
  assert.equal(passed.status, 'Passed');
  assert.equal(failed.status, 'Re-inspection required');
  assert.equal(passed.result, 'passed');
  assert.equal(failed.result, 'failed');
  assert.equal(failed.needs_reinspection, true);
  assert.equal(passed.checklist[0].result, 'Pass');
  assert.match(passed.checklist[0].comments, /Roof boots installed/);
  assert.equal(failed.checklist[0].result, 'Fail');
  assert.equal(failed.checklist[0].item, 'General Comments - Checklist item used to track general comments, not specific to any other checklist item');
  assert.equal(failed.checklist[0].comments, 'Duct is not connected to the exhaust fan in the secondary full bathroom downstairs');
  assert.equal(failed.contacts.find(row => row.role === 'Contractor').name, 'Bowen & Bowen Home Builders / Nick Scugoza');
  assert.equal(parseBarrowEmail({ subject: SUBJECT, body: FAILED_BODY, worksheet: '' }).inspection_number, 'INSP-010762-2026');
  assert.equal(parseBarrowEmail({ subject: SUBJECT, body: FAILED_BODY, worksheet: '' }).status, 'Re-inspection required');
  assert.equal(parseBarrowEmail({ subject: SUBJECT, body: FAILED_BODY, worksheet: '' }).job_address, '1044 GOLDFINCH');
});

test('status mapping treats re-inspection required as Failed and leaves unknown statuses for review', () => {
  for (const raw of ['Re-inspection required', 'Reinspection required', 'RE-INSPECTION REQUIRED', 're inspection required', 're-inspection   required']) {
    const mapped = mapBarrowStatus(raw);
    assert.equal(mapped.result, 'failed', raw);
    assert.equal(mapped.needs_reinspection, true, raw);
  }
  assert.equal(mapBarrowStatus('Passed').result, 'passed');
  assert.equal(mapBarrowStatus('Approved').result, 'passed');
  assert.equal(mapBarrowStatus('Partial Pass').result, 'passed');
  assert.equal(mapBarrowStatus('Partial Pass').follow_up, true);
  assert.equal(mapBarrowStatus('Failed').result, 'failed');
  assert.equal(mapBarrowStatus('Not Ready').result, 'failed');
  assert.equal(mapBarrowStatus('Disapproved').result, 'failed');
  assert.equal(mapBarrowStatus('Cancelled').result, 'cancelled');
  assert.equal(mapBarrowStatus('Cancelled').disposition, 'neutral');
  assert.equal(mapBarrowStatus('Canceled').result, 'cancelled');
  assert.equal(mapBarrowStatus('Hold').result, 'needs_review');
  assert.equal(mapBarrowStatus('').result, 'needs_review');
  assert.deepEqual(api.bcSchedulePatch(report({ result: 'passed' })), { inspection_status: 'passed', status: 'complete' });
  assert.deepEqual(api.bcSchedulePatch(report({ result: 'failed' })), { inspection_status: 'failed', status: 'delayed' });
  assert.deepEqual(api.bcSchedulePatch(report({ result: 'cancelled' })), { inspection_status: 'cancelled', status: 'cancelled' });
  assert.equal(api.bcSchedulePatch(report({ result: 'needs_review' })), null);
});

test('address matching prefers the street, then the permit, then the parcel number as a fallback', () => {
  assert.equal(barrowAddressKey('1044 GOLDFINCH'), '1044|goldfinch');
  assert.equal(barrowAddressKey('1044 Goldfinch Trl, Winder, GA 30680'), '1044|goldfinch');
  assert.equal(barrowAddressKey('1044 Goldfinch Trail'), '1044|goldfinch');
  const goldfinch = [
    { id: '73', lot_name: 'Lot 73', address: '1044 Goldfinch Trl, Winder, GA 30680', permit_number: 'RESBLDG0626-00949', subdivision_name: 'Goldfinch Farms' },
    { id: '74', lot_name: 'Lot 74', address: '1048 Goldfinch Trail', permit_number: 'OTHER', subdivision_name: 'Goldfinch Farms' },
    { id: 'hall', lot_name: 'Lot 73', address: '1044 Goldfinch Trl', permit_number: 'RESBLDG0626-00949', subdivision_name: 'Windsor Forest' }
  ];
  assert.equal(matchBarrowLot(passed, goldfinch).method, 'address');
  assert.equal(matchBarrowLot(passed, goldfinch).lot.id, '73');
  assert.equal(matchBarrowLot({ job_address: '1044 GOLDFINCH', case_number: 'NOPE', parcel_number: 'XX110A 074' }, goldfinch).lot.id, '73');
  const noAddress = { job_address: '', case_number: 'RESBLDG0626-00949', parcel_number: 'XX110A 074' };
  assert.equal(matchBarrowLot(noAddress, goldfinch.map(lot => ({ ...lot, address: '' }))).method, 'permit');
  const noPermit = goldfinch.map(lot => ({ ...lot, address: '9 Other St', permit_number: '' }));
  const fallback = matchBarrowLot({ job_address: '', case_number: '', parcel_number: 'XX110A 073' }, noPermit);
  assert.equal(fallback.method, 'parcel_fallback');
  assert.equal(fallback.lot.id, '73');
  assert.match(fallback.note, /parcel/);
  const two = matchBarrowLot(
    { job_address: '', case_number: '', parcel_number: 'XX110A 073' },
    [
      { id: 'a', lot_name: 'Lot 73', address: '', permit_number: '', subdivision_name: 'Goldfinch Farms' },
      { id: 'b', lot_name: 'Lot 73B', address: '', permit_number: '', subdivision_name: 'Goldfinch Farms' }
    ]
  );
  assert.equal(two.method, 'parcel_ambiguous');
  assert.equal(two.lot, null);
});

test('dedupe keys inspection number plus status, so one case can hold a pass and a failure', () => {
  const failedRow = { email_id: 'fail', review_status: 'pending', parsed: failed };
  const passedRow = { email_id: 'pass', review_status: 'pending', parsed: passed };
  assert.equal(classifyBarrowDuplicate(failedRow, [passedRow]).duplicate_status, 'unique');
  assert.equal(classifyBarrowDuplicate(passedRow, [failedRow]).duplicate_status, 'unique');
  const again = classifyBarrowDuplicate(
    { email_id: 'copy', review_status: 'pending', parsed: failed },
    [failedRow]
  );
  assert.equal(again.duplicate_status, 'possible_duplicate');
  assert.equal(again.duplicate_of, 'fail');
  const changed = classifyBarrowDuplicate(
    { email_id: 'copy', review_status: 'pending', parsed: { ...failed, inspector: 'Someone Else' } },
    [failedRow]
  );
  assert.equal(changed.duplicate_status, 'conflicting_report');
  const otherStatus = classifyBarrowDuplicate(
    { email_id: 'later', review_status: 'pending', parsed: { ...failed, status: 'Passed', result: 'passed' } },
    [failedRow]
  );
  assert.equal(otherStatus.duplicate_status, 'unique');
  assert.equal(classifyBarrowDuplicate({ email_id: 'x', review_status: 'pending', parsed: { status: 'Passed' } }, []).duplicate_status, 'review_required');
});

test('RightChoice mail still routes to RightChoice and Barrow mail is detected from a forward or the county sender', () => {
  const rightchoice = routeInboundMail({
    subject: 'RightChoice Inspect Goldfinch Farms Lot 73',
    from: 'Nick Scugoza <nick@bowenhomes.com>',
    text: FAILED_BODY,
    attachmentNames: ['INSPECTION WORKSHEET (INSP-010762-2026) FOR BARROW COUNTY.pdf']
  });
  assert.equal(rightchoice, 'rightchoice');
  assert.equal(routeInboundMail({
    subject: 'RightChoice Inspect Goldfinch Farms Lot 73',
    from: 'other@example.com',
    text: '',
    attachmentNames: []
  }), 'rightchoice-unverified');
  assert.equal(routeInboundMail({
    subject: SUBJECT,
    from: 'Nick <nick@bowenhomes.com>',
    text: FAILED_BODY,
    attachmentNames: []
  }), 'barrow');
  assert.equal(routeInboundMail({
    subject: 'Fwd: ' + SUBJECT,
    from: 'nick@bowenhomes.com',
    text: 'From: BarrowCountydonotreply@eplmail.tylerapp.com\n' + PASSED_BODY,
    attachmentNames: []
  }), 'barrow');
  assert.equal(routeInboundMail({
    subject: SUBJECT,
    from: 'Barrow County <BarrowCountydonotreply@eplmail.tylerapp.com>',
    text: FAILED_BODY,
    attachmentNames: []
  }), 'barrow');
  assert.equal(routeInboundMail({
    subject: SUBJECT,
    from: 'stranger@example.com',
    text: FAILED_BODY,
    attachmentNames: []
  }), 'ignore');
  assert.equal(routeInboundMail({
    subject: 'Hello',
    from: 'nick@bowenhomes.com',
    text: 'Nothing about an inspection',
    attachmentNames: []
  }), 'ignore');
  assert.match(edge, /routeInboundMail/);
  assert.match(edge, /parseBarrowEmail/);
  assert.match(edge, /barrow_imports/);
  assert.match(edge, /barrow-inspections/);
  assert.match(edge, /rightchoice_imports/);
  assert.match(edge, /Ignored subject/);
  assert.match(edge, /nick@bowenhomes\\.com/);
  assert.match(edge, /svix-signature/);
  assert.match(config, /\[functions\.rightchoice-inspections\]/);
  assert.match(config, /verify_jwt = false/);
});

test('a later Passed clears only the same inspection type on the same lot', () => {
  const lot = '73';
  const hvacFail = report({ email_id: 'hvac-fail', lot_id: lot, type: 'Rough HVAC', date: '11/19/2026', result: 'failed', status: 'Re-inspection required', received_at: '2026-11-19T18:00:00Z' });
  const plumbingPass = report({ email_id: 'plumb-pass', lot_id: lot, type: 'Rough Plumbing', date: '12/10/2026', result: 'passed', status: 'Passed', received_at: '2026-12-10T18:00:00Z' });
  const hvacPass = report({ email_id: 'hvac-pass', lot_id: lot, type: 'Rough HVAC', date: '12/20/2026', result: 'passed', status: 'Passed', received_at: '2026-12-20T18:00:00Z' });
  const pendingPass = report({ email_id: 'hvac-pending', lot_id: lot, type: 'Rough HVAC', date: '12/21/2026', result: 'passed', review_status: 'pending' });
  assert.equal(api.bcLaterPassed(hvacFail, [hvacFail, plumbingPass]), false);
  assert.equal(api.bcLaterPassed(hvacFail, [hvacFail, plumbingPass, pendingPass]), true);
  assert.equal(api.bcLaterPassed(hvacFail, [hvacFail, plumbingPass, hvacPass]), true);
  assert.equal(api.bcOutcome(hvacFail, [hvacFail, plumbingPass]), 'failed');
  assert.equal(api.bcOutcome(hvacFail, [hvacFail, hvacPass]), 'cleared');
  assert.equal(api.bcTypesMatch('Rough Plumbing', 'Rough Plumbing Inspection'), true);
  assert.equal(api.bcTypesMatch('Framing', 'Framing Inspection'), true);
  assert.equal(api.bcTypesMatch('Final', 'Final Cleaning'), false);
  assert.equal(api.bcTypesMatch('Rough HVAC', 'Barrow County: Rough HVAC - Reinspection'), true);
  assert.equal(api.bcWindowDays(), 3);

  const plumbingItem = item('plumb', lot, 'Rough Plumbing', '2026-12-10');
  const hvacItem = item('hvac', lot, 'Rough HVAC', '2026-11-19');
  const far = item('far', lot, 'Rough HVAC', '2026-11-10');
  const rightchoice = item('rc', lot, 'RightChoice Pre-Insulation Inspection', '2026-11-19');
  assert.equal(api.bcMatchSchedule(hvacFail, [plumbingItem, hvacItem, far, rightchoice]).item.id, 'hvac');
  assert.equal(api.bcMatchSchedule(plumbingPass, [plumbingItem, hvacItem]).item.id, 'plumb');
  const left = item('left', lot, 'Rough HVAC', '2026-11-18');
  const right = item('right', lot, 'Rough HVAC Inspection', '2026-11-20');
  const tied = api.bcMatchSchedule(hvacFail, [left, right]);
  assert.equal(tied.status, 'ambiguous');
  assert.equal(tied.item, null);

  const off = item('off', lot, 'Barrow County: Rough HVAC', '2026-11-18');
  const moved = api.bcMatchSchedule(hvacFail, [off]);
  assert.equal(moved.item.id, 'off');
  assert.deepEqual(api.bcReportTimes(hvacFail, off), {
    starts_at: '2026-11-19T12:00:00Z',
    ends_at: '2026-11-19T12:00:00Z'
  });
  assert.equal(api.bcReportTimes(hvacFail, hvacItem), null);

  const original = item('orig', lot, 'Barrow County: Rough HVAC', '2026-12-19', { status: 'delayed', inspection_status: 'failed' });
  const follow = item('follow', lot, 'Barrow County: Rough HVAC - Reinspection', '2026-12-17');
  const hvacPassNear = report({ email_id: 'hvac-near', lot_id: lot, type: 'Rough HVAC', date: '12/20/2026', result: 'passed', status: 'Passed' });
  const reins = api.bcMatchSchedule(hvacPassNear, [original, follow]);
  assert.equal(reins.status, 'unique');
  assert.equal(reins.item.id, 'follow');
  assert.deepEqual(api.bcReportTimes(hvacPassNear, follow), {
    starts_at: '2026-12-20T12:00:00Z',
    ends_at: '2026-12-20T12:00:00Z'
  });
  const apply = extractFunction(html.slice(html.indexOf('/* BARROW_MODULE_START */'), html.indexOf('/* BARROW_MODULE_END */')), 'bcApplyMatch');
  assert.match(apply, /bcReportTimes\(report, item\)/);
  assert.match(apply, /syncCalendarMarkForMovedItem/);
  assert.match(html, /Schedule reinspection \(default: next business day\)/);
});

test('calendar badges say Passed or Failed and the reinspection button uses the lot county link', () => {
  const failedItem = item('a', '73', 'Barrow County: Rough HVAC', '2026-11-19', { inspection_status: 'failed', status: 'delayed' });
  const passedItem = item('b', '73', 'Barrow County: Rough HVAC - Reinspection', '2026-12-20', { inspection_status: 'passed', status: 'complete' });
  const plumbing = item('c', '73', 'Rough Plumbing', '2026-12-10', { inspection_status: 'passed', status: 'complete', notes: 'Barrow County inspection INSP-011362-2026' });
  const plain = item('d', '73', 'Rough Plumbing', '2026-12-10', { inspection_status: 'failed' });
  assert.equal(api.bcCalendarBadge(failedItem, [failedItem]).text, 'Failed · Needs reinspection');
  assert.equal(api.bcCalendarBadge(failedItem, [failedItem, passedItem]).text, 'Failed, reinspected and passed');
  assert.equal(api.bcCalendarBadge(passedItem, [failedItem, passedItem]).text, 'Passed');
  assert.equal(api.bcCalendarBadge(plumbing, [plumbing]).text, 'Passed');
  assert.equal(api.bcCalendarBadge(plain, [plain]), null);
  assert.equal(api.bcCalendarBadge(item('rc', '73', 'RightChoice Final Inspection', '2026-12-01', { inspection_status: 'failed' }), []), null);

  const lot = { lot_name: 'Lot 73', permit_url: 'https://barrowcountyga-energovweb.tylerhost.net/apps/selfservice' };
  assert.equal(api.bcCountyLink(lot), lot.permit_url);
  assert.equal(api.bcCountyLink({ permit_url: '' }), '');
  assert.equal(api.bcCountyLink({ permit_url: 'javascript:alert(1)' }), '');
  const source = moduleSource();
  const actions = extractFunction(source, 'bcScheduleActions');
  assert.match(actions, /bcCountyLink\(lot\)/);
  assert.match(extractFunction(source, 'bcCountyLink'), /permit_url/);
  assert.match(actions, /Request reinspection/);
  assert.match(actions, /target='_blank'/);
  assert.match(actions, /No county page is saved on this lot/);
  assert.match(actions, /Schedule reinspection/);
  assert.doesNotMatch(actions, /Edit date/);
  assert.doesNotMatch(actions, /bc-edit-date/);
  assert.doesNotMatch(source, /bc-edit-date/);
  assert.match(source, /bc-deficiency/);
  assert.match(source, /bc-comment/);
  assert.match(extractFunction(source, 'bcIsDeficiency'), /fail/);
  assert.equal(api.bcIsDeficiency({ result: 'Fail', comments: 'Duct is not connected' }), true);
  assert.equal(api.bcIsDeficiency({ result: 'Pass' }), false);
  assert.match(source, /skipVendorAlerts:bcDateIsPast/);
  assert.match(source, /document\.body\.append\(box\)/);
  assert.match(source, /barrow-inspections/);
  assert.match(source, /barrow_assign_lot/);
  assert.doesNotMatch(source, /NO GO/);
  assert.doesNotMatch(source, /\bGO\b/);
  assert.match(html, /id="bc-sub-button"/);
  assert.match(html, /id="bc-lot-button"/);
  assert.match(html, /window\.bcCalendarBadge/);
});

test('the migration is admin-only, Goldfinch-only, and does not grant the table to anon', () => {
  assert.match(migration, /Do not run supabase db push/);
  assert.match(migration, /set search_path = ''/);
  assert.match(migration, /barrow_match_import/);
  assert.match(migration, /barrow_flag_duplicate/);
  assert.match(migration, /barrow_review_stamp/);
  assert.match(migration, /zz_barrow_duplicate/);
  assert.match(migration, /barrow_match_on_insert/);
  assert.match(migration, /parcel_fallback/);
  assert.match(migration, /goldfinch farms/);
  assert.match(migration, /barrow_staff_read/);
  assert.match(migration, /barrow_staff_review/);
  assert.match(migration, /lot_id is null/);
  assert.match(migration, /grant update \(review_status\)/);
  assert.match(migration, /revoke all on table public\.barrow_imports from anon/);
  assert.match(migration, /revoke update on table public\.barrow_imports from authenticated/);
  assert.match(migration, /barrow-inspections/);
  assert.match(migration, /20971520/);
  assert.match(migration, /barrow_worksheet_read/);
  assert.match(migration, /barrow_assign_lot\(p_email_id text, p_lot_id uuid\)/);
  assert.match(migration, /security definer/);
  assert.match(migration, /admin required/);
  assert.match(migration, /revoke all on function public\.barrow_assign_lot\(text, uuid\) from public/);
  assert.match(migration, /revoke all on function public\.barrow_assign_lot\(text, uuid\) from anon/);
  assert.match(migration, /grant execute on function public\.barrow_assign_lot\(text, uuid\) to authenticated/);
  assert.doesNotMatch(migration, /grant execute on function public\.barrow_assign_lot\(text, uuid\) to anon/);
  assert.doesNotMatch(migration, /grant execute on function public\.barrow_assign_lot\(text, uuid\) to public/);
  assert.doesNotMatch(migration, /to anon/);
  const definer = migration.match(/security definer/gi) || [];
  assert.equal(definer.length, 1);
});
