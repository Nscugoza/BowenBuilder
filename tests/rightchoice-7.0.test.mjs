import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const worker = fs.readFileSync(new URL('../sw.js', import.meta.url), 'utf8');
const config = fs.readFileSync(new URL('../supabase/config.toml', import.meta.url), 'utf8');
const edge = fs.readFileSync(new URL('../supabase/functions/rightchoice-inspections/index.ts', import.meta.url), 'utf8');
const baseline = fs.readFileSync(new URL('../supabase/migrations/20261209180000_rightchoice_baseline.sql', import.meta.url), 'utf8');
const assign = fs.readFileSync(new URL('../supabase/migrations/20261209181000_rightchoice_assign_lot.sql', import.meta.url), 'utf8');

function moduleSource() {
  const start = html.indexOf('/* RIGHTCHOICE_MODULE_START */');
  const end = html.indexOf('/* RIGHTCHOICE_MODULE_END */');
  assert.ok(start !== -1 && end > start, 'missing RightChoice module');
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
  'itemEndKey',
  'itemOccursOn',
  'calendarMarkShouldFollow',
  'rcWindowDays',
  'rcIsRightChoice',
  'rcScheduleKind',
  'rcReportType',
  'rcReportIsReinspection',
  'rcReportTime',
  'rcSerial',
  'rcReceived',
  'rcCounts',
  'rcOnOrAfter',
  'rcReportDay',
  'rcItemDay',
  'rcDayDistance',
  'rcUnfinished',
  'rcBlocked',
  'rcSchedulePatch',
  'rcFollowsFailed',
  'rcLotSchedule',
  'rcItemIsReinspection',
  'rcPreferredPool',
  'rcReportTimes',
  'rcMatchSchedule',
  'rcCompareReports',
  'rcTypeStatus',
  'rcSummarize',
  'rcSummaryText',
  'rcLotVisible',
  'rcPlanResync',
  'rcInspectorFromText',
  'rcReportDateLabel',
  'rcReportKindLabel',
  'rcCalendarName',
  'rcReinspectionName',
  'rcNextBusinessDay',
  'rcLaterApprovedGo',
  'rcCalendarKind',
  'rcLaterScheduleGo',
  'rcCalendarBadge',
  'rcLotNumber',
  'rcCommunityName',
  'rcMailType',
  'rcMailDateLabel',
  'rcMailtoHref',
  'rcRescheduleMailto'
]);

function item(id, lot, name, day, extra = {}) {
  return {
    id,
    lot_id: lot,
    name,
    status: extra.status || 'scheduled',
    inspection_status: extra.inspection_status || 'not_linked',
    starts_at: `${day}T12:00:00Z`,
    ends_at: `${day}T12:00:00Z`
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
      reinspection: fields.reinspection === true,
      report_date: fields.date,
      result: fields.result,
      reference: fields.reference || '',
      inspection_number: fields.inspection_number || ''
    }
  };
}

test('release labels, the service worker, and the AI assistant note are 7.8', () => {
  assert.match(html, /<meta name="bowenbuilder-version" content="7\.8">/);
  assert.match(html, /const BOWENBUILDER_VERSION='7\.8'/);
  assert.match(html, /id="bbBuildVersion"[^>]*>\s*BowenBuilder 7\.8\s*</);
  assert.match(worker, /const VERSION = '7\.8'/);
  assert.match(worker, /bowenbuilder-\$\{VERSION\}/);
  assert.match(html, /PR #10/);
  assert.match(html, /7\.8/);
  assert.match(worker, /PR #10/);
  assert.match(worker, /7\.8/);
  assert.doesNotMatch(html, /bowenbuilder-version" content="6\.9/);
  assert.doesNotMatch(worker, /const VERSION = '6\.9/);
});

test('schedule names resolve to Pre-Insulation, Final, or a generic reinspection', () => {
  assert.equal(api.rcWindowDays(), 3);
  assert.equal(api.rcScheduleKind(item('a', '73', 'RightChoice Pre-Insulation Inspection', '2026-11-20')), 'pre-insulation');
  assert.equal(api.rcScheduleKind(item('b', '77', 'RightChoice Pre-Insulation Inspection - Reinspection', '2026-09-18')), 'pre-insulation');
  assert.equal(api.rcScheduleKind(item('c', '77', 'RightChoice Pre-Insulation Inspection - Reinspection 2', '2026-09-20')), 'pre-insulation');
  assert.equal(api.rcScheduleKind(item('d', '73', 'RightChoice Re-Inspection', '2026-12-08')), 'reinspection');
  assert.equal(api.rcScheduleKind(item('e', '73', 'RightChoice Reinspection', '2026-12-08')), 'reinspection');
  assert.equal(api.rcScheduleKind(item('f', '77', 'RightChoice Final Inspection', '2026-12-01')), 'final');
  assert.equal(api.rcScheduleKind(item('g', '77', 'RightChoice Final Inspection - Reinspection', '2026-12-03')), 'final');
  assert.equal(api.rcScheduleKind(item('h', '77', 'Framing Inspection', '2026-12-01')), '');
  assert.equal(api.rcReportType(report({ type: 'Pre-Insulation', date: '12/07/26', result: 'passed' })), 'pre-insulation');
  assert.equal(api.rcReportType(report({ type: 'Final', date: '12/01/26', result: 'failed' })), 'final');
});

test('a GO completes the item and a NO GO marks it delayed', () => {
  assert.deepEqual(api.rcSchedulePatch(report({ type: 'Pre-Insulation', date: '12/07/26', result: 'passed' })), {
    inspection_status: 'passed',
    status: 'complete'
  });
  assert.deepEqual(api.rcSchedulePatch(report({ type: 'Final', date: '12/01/26', result: 'failed' })), {
    inspection_status: 'failed',
    status: 'delayed'
  });
  assert.equal(api.rcSchedulePatch(report({ type: 'Final', date: '12/01/26', result: null })), null);
});

test('matching uses the lot, the kind, itemStartKey, and a three day window', () => {
  const lot = '77';
  const onDay = item('on', lot, 'RightChoice Pre-Insulation Inspection', '2026-12-07');
  const three = item('three', lot, 'RightChoice Pre-Insulation Inspection - Reinspection', '2026-12-10');
  const four = item('four', lot, 'RightChoice Pre-Insulation Inspection - Reinspection 2', '2026-12-11');
  const otherLot = item('other', '73', 'RightChoice Pre-Insulation Inspection', '2026-12-07');
  const finalItem = item('final', lot, 'RightChoice Final Inspection', '2026-12-07');
  const pre = report({ lot_id: lot, type: 'Pre-Insulation', date: '12/07/26', result: 'failed', reinspection: false });
  assert.equal(api.itemStartKey(onDay), '2026-12-07');
  assert.equal(api.rcMatchSchedule(pre, [onDay, three, four, otherLot, finalItem]).item.id, 'on');

  const later = report({ lot_id: lot, type: 'Pre-Insulation', date: '12/07/26', result: 'passed', reinspection: true, email_id: 'later' });
  assert.equal(api.rcMatchSchedule(later, [three]).status, 'unique');
  assert.equal(api.rcMatchSchedule(later, [three]).item.id, 'three');
  assert.equal(api.rcMatchSchedule(later, [four]).status, 'none');
  assert.equal(api.rcMatchSchedule(report({ lot_id: lot, type: 'Final', date: '12/07/26', result: 'failed', reinspection: false }), [onDay, finalItem]).item.id, 'final');
});

test('the closest unfinished item wins, and a tie goes to the picker', () => {
  const lot = '77';
  const finished = item('done', lot, 'RightChoice Pre-Insulation Inspection', '2026-09-16', { status: 'complete', inspection_status: 'passed' });
  const open = item('open', lot, 'RightChoice Pre-Insulation Inspection - Reinspection', '2026-09-18');
  const go = report({ lot_id: lot, type: 'Pre-Insulation', date: '09/16/26', result: 'passed', reinspection: true });
  assert.equal(api.rcMatchSchedule(go, [finished, open]).item.id, 'open');

  const left = item('left', lot, 'RightChoice Pre-Insulation Inspection', '2026-12-06');
  const right = item('right', lot, 'RightChoice Pre-Insulation Inspection - Reinspection', '2026-12-08');
  const tied = report({ lot_id: lot, type: 'Pre-Insulation', date: '12/07/26', result: 'failed' });
  const match = api.rcMatchSchedule(tied, [left, right]);
  assert.equal(match.status, 'unique');
  assert.equal(match.item.id, 'left');
  const also = item('also', lot, 'RightChoice Pre-Insulation Inspection', '2026-12-08');
  const sameRole = api.rcMatchSchedule(tied, [left, also]);
  assert.equal(sameRole.status, 'ambiguous');
  assert.equal(sameRole.item, null);
  const plan = api.rcPlanResync([tied], [left, also]);
  assert.equal(plan[0].chosen, null);
});

test('a match one day off moves to the report date and an exact match stays put', () => {
  const lot = '77';
  const off = item('off', lot, 'RightChoice Final Inspection', '2026-12-06');
  const exact = item('exact', lot, 'RightChoice Final Inspection', '2026-12-07');
  const failed = report({ lot_id: lot, type: 'Final', date: '12/07/26', result: 'failed' });
  const moved = api.rcMatchSchedule(failed, [off]);
  assert.equal(moved.status, 'unique');
  assert.equal(moved.item.id, 'off');
  assert.deepEqual(api.rcReportTimes(failed, off), {
    starts_at: '2026-12-07T12:00:00Z',
    ends_at: '2026-12-07T12:00:00Z'
  });
  const same = api.rcMatchSchedule(failed, [exact]);
  assert.equal(same.item.id, 'exact');
  assert.equal(api.rcReportTimes(failed, exact), null);
  const apply = extractFunction(moduleSource(), 'rcApplyMatch');
  assert.match(apply, /rcReportTimes\(report, item\)/);
  assert.match(apply, /syncCalendarMarkForMovedItem/);
  const neighbor = item('near', lot, 'RightChoice Final Inspection', '2026-12-06');
  assert.equal(api.calendarMarkShouldFollow(off, '2026-12-06', '2026-12-07', []), true);
  assert.equal(api.calendarMarkShouldFollow(off, '2026-12-07', '2026-12-07', []), false);
  assert.equal(api.calendarMarkShouldFollow(off, '2026-12-06', '2026-12-07', [neighbor]), false);
  assert.match(html, /Schedule reinspection \(default: next business day\)/);
});

test('a reinspection does not take the original calendar item', () => {
  const lot = '73';
  const original = item('orig', lot, 'RightChoice Pre-Insulation Inspection', '2026-12-07', { status: 'delayed', inspection_status: 'failed' });
  const follow = item('follow', lot, 'RightChoice Pre-Insulation Inspection - Reinspection', '2026-12-05');
  const pass = report({ lot_id: lot, type: 'Pre-Insulation', date: '12/08/26', result: 'passed', reinspection: true });
  const match = api.rcMatchSchedule(pass, [original, follow]);
  assert.equal(match.status, 'unique');
  assert.equal(match.item.id, 'follow');
  assert.deepEqual(api.rcReportTimes(pass, follow), {
    starts_at: '2026-12-08T12:00:00Z',
    ends_at: '2026-12-08T12:00:00Z'
  });
  assert.equal(api.rcMatchSchedule(pass, [original]).item.id, 'orig');
});

test('a generic reinspection follows a failed item of the same kind', () => {
  const failed = item('old', '73', 'RightChoice Pre-Insulation Inspection', '2026-11-20', { status: 'delayed', inspection_status: 'failed' });
  const generic = item('gen', '73', 'RightChoice Re-Inspection', '2026-12-08');
  const spelled = item('spell', '73', 'RightChoice Reinspection', '2026-12-08');
  const go = report({
    email_id: 'lot73',
    lot_id: '73',
    type: 'Pre-Insulation',
    date: '12/07/26',
    result: 'passed',
    reinspection: true,
    received_at: '2026-12-07T18:00:00Z'
  });
  assert.equal(api.rcMatchSchedule(go, [failed, generic]).item.id, 'gen');
  assert.equal(api.rcMatchSchedule(go, [failed, spelled]).item.id, 'spell');

  const initial = report({ lot_id: '73', type: 'Pre-Insulation', date: '12/07/26', result: 'failed', reinspection: false });
  assert.equal(api.rcMatchSchedule(initial, [failed, generic]).status, 'none');

  const finalFailed = item('ff', '77', 'RightChoice Final Inspection', '2026-11-20', { status: 'delayed', inspection_status: 'failed' });
  const finalReport = report({ lot_id: '77', type: 'Final', date: '12/01/26', result: 'failed', reinspection: true });
  assert.equal(api.rcMatchSchedule(finalReport, [finalFailed, generic]).status, 'none');
  const finalGeneric = item('fg', '77', 'RightChoice Reinspection', '2026-12-02');
  assert.equal(api.rcMatchSchedule(finalReport, [finalFailed, finalGeneric]).item.id, 'fg');
});

test('re-sync walks approved reports oldest first and repairs the known lot 73 and 77 items', () => {
  const schedule = [
    item('73-old', '73', 'RightChoice Pre-Insulation Inspection', '2026-11-20', { status: 'delayed', inspection_status: 'failed' }),
    item('73-re', '73', 'RightChoice Re-Inspection', '2026-12-08'),
    item('77-old', '77', 'RightChoice Pre-Insulation Inspection', '2026-09-16'),
    item('77-re', '77', 'RightChoice Pre-Insulation Inspection - Reinspection', '2026-09-18', { status: 'delayed', inspection_status: 'failed' }),
    item('77-final', '77', 'RightChoice Final Inspection', '2026-12-01')
  ];
  const reports = [
    report({ email_id: '77-final', lot_id: '77', type: 'Final', date: '12/01/26', result: 'failed', reinspection: true, received_at: '2026-12-01T12:00:00Z' }),
    report({ email_id: '77-go', lot_id: '77', type: 'Pre-Insulation', date: '09/18/26', result: 'passed', reinspection: true, received_at: '2026-09-18T12:00:00Z' }),
    report({ email_id: '77-nogo', lot_id: '77', type: 'Pre-Insulation', date: '09/16/26', result: 'failed', reinspection: false, received_at: '2026-09-16T12:00:00Z' }),
    report({ email_id: '73-go', lot_id: '73', type: 'Pre-Insulation', date: '12/07/26', result: 'passed', reinspection: true, received_at: '2026-12-07T12:00:00Z' }),
    report({ email_id: 'unmatched', lot_id: null, type: 'Pre-Insulation', date: '12/01/26', result: 'passed', review_status: 'pending' })
  ];
  const steps = api.rcPlanResync(reports, schedule);
  assert.deepEqual(steps.map(step => step.report.email_id), ['77-nogo', '77-go', '77-final', '73-go']);
  assert.equal(steps[0].chosen.id, '77-old');
  assert.equal(steps[0].chosen.status, 'scheduled');
  assert.equal(steps[1].chosen.id, '77-re');
  assert.deepEqual(api.rcSchedulePatch(steps[1].report), { inspection_status: 'passed', status: 'complete' });
  assert.equal(steps[2].chosen.id, '77-final');
  assert.equal(steps[3].chosen.id, '73-re');
  assert.equal(steps[3].chosen.inspection_status, 'not_linked');
  const skipped = api.rcPlanResync(reports, schedule, { '73-go': '' });
  assert.equal(skipped.find(step => step.report.email_id === '73-go').chosen, null);
});

test('each lot has a Pre-Insulation status and a Final status, and counts ignore flagged duplicates', () => {
  const olderFail = report({ email_id: 'old', lot_id: '77', type: 'Pre-Insulation', date: '09/16/26', result: 'failed', received_at: '2026-09-16T12:00:00Z' });
  const newerGo = report({ email_id: 'new', lot_id: '77', type: 'Pre-Insulation', date: '09/18/26', result: 'passed', reinspection: true, received_at: '2026-09-18T12:00:00Z' });
  const flagged = report({ email_id: 'flag', lot_id: '77', type: 'Pre-Insulation', date: '12/08/26', result: 'passed', duplicate_status: 'possible_duplicate', received_at: '2026-12-08T12:00:00Z' });
  const finalFail = report({ email_id: 'fin', lot_id: '77', type: 'Final', date: '12/01/26', result: 'failed', reinspection: true, received_at: '2026-12-01T12:00:00Z' });
  const pending = report({ email_id: 'pend', lot_id: '77', type: 'Final', date: '12/09/26', result: 'passed', review_status: 'pending', received_at: '2026-12-09T12:00:00Z' });
  const conflict = report({ email_id: 'bad', lot_id: '73', type: 'Pre-Insulation', date: '12/07/26', result: 'passed', duplicate_status: 'conflicting_report' });

  assert.equal(api.rcTypeStatus([olderFail, newerGo, flagged], 'pre-insulation'), 'Passed (GO)');
  assert.equal(api.rcTypeStatus([olderFail, flagged], 'pre-insulation'), 'Needs reinspection');
  assert.equal(api.rcTypeStatus([finalFail], 'final'), 'Needs reinspection');
  assert.equal(api.rcTypeStatus([finalFail, pending], 'final'), 'Passed (GO)');
  assert.equal(api.rcTypeStatus([conflict], 'pre-insulation'), 'No report');
  assert.equal(api.rcTypeStatus([newerGo], 'final'), 'No report');

  const summary = api.rcSummarize([[olderFail, newerGo, finalFail], [conflict]]);
  assert.equal(summary.byType['pre-insulation']['Passed (GO)'], 1);
  assert.equal(summary.byType['pre-insulation']['No report'], 1);
  assert.equal(summary.byType.final['Needs reinspection'], 1);
  assert.equal(summary.byType.final['No report'], 1);
  assert.equal(summary.totals['Passed (GO)'], 1);
  assert.equal(summary.totals['Needs reinspection'], 1);
  assert.match(api.rcSummaryText(2, summary), /Pre-Insulation: 1 passed/);
  assert.match(api.rcSummaryText(2, summary), /Final: 0 passed, 1 need reinspection/);
  assert.equal(api.rcLotVisible([olderFail, newerGo], 'Passed (GO)'), true);
  assert.equal(api.rcLotVisible([olderFail, newerGo], 'Needs reinspection'), false);
  assert.equal(api.rcLotVisible([finalFail], 'Needs reinspection'), true);
});

test('the RightChoice module builds text, asks before writing, and stays admin and Goldfinch only', () => {
  const source = moduleSource();
  assert.doesNotMatch(source, /innerHTML/);
  assert.doesNotMatch(source, /insertAdjacentHTML/);
  assert.doesNotMatch(source, /outerHTML/);
  assert.doesNotMatch(source, /\balert\s*\(/);
  assert.doesNotMatch(source, /\bconfirm\s*\(/);
  assert.doesNotMatch(source, /select\(\s*['"]\*['"]\s*\)/);
  assert.match(source, /textContent/);
  assert.match(source, /function rcAllowed\(sid\)/);
  assert.match(source, /isBowenBuilderAdmin\(\)/);
  assert.match(source, /goldfinch farms/);
  assert.match(source, /rc-sub-button/);
  assert.match(source, /rc-lot-button/);
  assert.match(source, /bbRightChoiceRefresh/);
  assert.match(source, /itemStartKey\(/);
  assert.match(source, /eq\('status', item\.status\)/);
  assert.match(source, /let rcFilter='All'/);
  assert.match(source, /rcFilter===label/);
  assert.match(source, /rcFilter=label/);
  assert.match(source, /Inspector: /);
  assert.match(source, /rc-panel/);
  assert.match(html, /#rcDialog \.rc-pill,#bcDialog \.rc-pill\{[^}]*align-self:flex-start/);
  assert.match(html, /#rcDialog \.rc-pill,#bcDialog \.rc-pill\{[^}]*white-space:nowrap/);
  assert.match(html, /#rcDialog \.rc-pill,#bcDialog \.rc-pill\{[^}]*line-height:1/);
  assert.match(source, /rc-icon-alert/);
  assert.match(source, /cleared\?'✓':'!'/);
  assert.match(source, /No corrections required/);
  assert.match(source, /Inspector correction/);
  assert.match(source, /Original inspector notes:/);
  assert.match(source, /stored inspection photo/);
  assert.match(source, /createSignedUrls\(/);
  assert.match(source, /3600/);
  assert.match(source, /img\.loading='lazy'/);
  assert.match(source, /rc-lightbox/);
  assert.match(source, /rc-photo-placeholder/);
  assert.match(source, /Photo could not be loaded/);
  assert.doesNotMatch(source, /createSignedUrl\(photo\.path, 60\)/);
  assert.doesNotMatch(source, /createSignedUrl\(photo\.path, 120\)/);
  const card = extractFunction(source, 'rcReportCard');
  const gridAt = card.indexOf('rcPhotoGrid(');
  assert.ok(gridAt !== -1, 'rendered cards load their own photos');
  assert.match(source, /Add to calendar/);
  assert.match(source, /checkbox\.checked=true/);
  assert.doesNotMatch(source, /rc-add-calendar hidden/);
  assert.match(source, /Passed \(GO\)/);
  assert.match(source, /Needs reinspection/);
  assert.match(source, /Waiting for review/);
  assert.match(source, /No report/);
  assert.match(source, /Re-sync approved reports/);
  assert.match(source, /Nothing is written until you apply/);
  assert.match(source, /Nothing has been written yet/);
  assert.match(source, /rcMountPicker\(/);
  assert.match(source, /No unique schedule match/);
  assert.match(source, /More than one schedule item matches/);
  assert.match(source, /Unmatched reports/);
  assert.match(source, /rightchoice_assign_lot/);
  assert.match(source, /Choose a Goldfinch lot/);
  assert.match(source, /select\('report_text'\)/);
  assert.doesNotMatch(source, /RC_REPORT_COLUMNS='[^']*report_text/);
  assert.match(source, /img\.rc-photo/);
  assert.match(source, /Photo could not be loaded/);
  assert.match(source, /schedule sync failed/);
  const fetchReports = extractFunction(source, 'rcFetchReports');
  const adminAt = fetchReports.indexOf('isBowenBuilderAdmin');
  const nullAt = fetchReports.indexOf("is('lot_id', null)");
  assert.ok(adminAt !== -1 && nullAt > adminAt);
  const after = extractFunction(source, 'rcAfterApprove');
  const uniqueAt = after.indexOf("match.status==='unique'");
  const pickerAt = after.indexOf('rcMountPicker(');
  assert.ok(uniqueAt !== -1 && pickerAt > uniqueAt);
});

test('the baseline migration matches production and the assign migration is the change', () => {
  assert.match(baseline, /Do not run supabase db push/);
  assert.match(baseline, /set search_path to ''/);
  assert.match(baseline, /rightchoice_extract_corrections/);
  assert.match(baseline, /rightchoice_flag_duplicate/);
  assert.match(baseline, /rightchoice_match_import/);
  assert.match(baseline, /rightchoice_review_stamp/);
  assert.match(baseline, /Invalid review transition/);
  assert.match(baseline, /Report requires additional review/);
  assert.match(baseline, /zz_rightchoice_duplicate/);
  assert.match(baseline, /rightchoice_staff_read/);
  assert.match(baseline, /rightchoice_staff_review/);
  assert.match(baseline, /lot_id is null/);
  assert.match(baseline, /goldfinch farms/);
  assert.match(baseline, /grant update \(review_status\)/);
  assert.match(baseline, /revoke update on table public\.rightchoice_imports from authenticated/);
  assert.match(baseline, /inspection_status/);
  assert.match(baseline, /'not_linked'/);
  assert.match(baseline, /rightchoice-photos/);
  assert.match(baseline, /20971520/);
  assert.match(baseline, /rightchoice_photo_read/);
  assert.match(baseline, /if not exists/);
  assert.doesNotMatch(baseline, /security definer/i);

  assert.match(assign, /rightchoice_assign_lot\(p_email_id text, p_lot_id uuid\)/);
  assert.match(assign, /security definer/);
  assert.match(assign, /set search_path = ''/);
  assert.match(assign, /public\.current_user_role\(\) is distinct from 'admin'::public\.app_role/);
  assert.match(assign, /review_status = 'pending'/);
  assert.match(assign, /goldfinch farms/);
  assert.match(assign, /lot_id is null/);
  assert.match(assign, /revoke all on function public\.rightchoice_assign_lot\(text, uuid\) from public/);
  assert.match(assign, /revoke all on function public\.rightchoice_assign_lot\(text, uuid\) from anon/);
  assert.match(assign, /grant execute on function public\.rightchoice_assign_lot\(text, uuid\) to authenticated/);
  assert.doesNotMatch(assign, /grant execute on function public\.rightchoice_assign_lot\(text, uuid\) to anon/);
  assert.doesNotMatch(assign, /grant execute on function public\.rightchoice_assign_lot\(text, uuid\) to public/);
});

test('the technician bullet is the inspector, and email From lines are ignored', () => {
  const xiong = 'Technician\n\n  *   Xiong, Kheng\nreference id #54343\n';
  const joyner = 'From: pjoyner@vallus.com\nTechnician\n\n  *   Joyner, Patrick\n';
  const andrews = 'From: Davis Andrews via RC Dog v3 <softwaredevelopers@jacksonemc.com>\nTechnician\n\n  *   Andrews, Davis\n';
  assert.equal(api.rcInspectorFromText(xiong), 'Kheng Xiong');
  assert.equal(api.rcInspectorFromText(joyner), 'Patrick Joyner');
  assert.equal(api.rcInspectorFromText(andrews), 'Davis Andrews');
  assert.equal(api.rcInspectorFromText('BET test conducted by: Vallus  Phone: 770-822-3211'), '');
  assert.equal(api.rcInspectorFromText('From: Steven Ross via RC Dog v3 <softwaredevelopers@jacksonemc.com>'), '');
  assert.equal(api.rcInspectorFromText('Technician\n\n  *   Vallus\n'), '');
  const report = {
    email_id: '73',
    lot_id: '73',
    review_status: 'approved',
    parsed: { inspection_type: 'Pre-Insulation', reinspection: true, report_date: '12/07/26', result: 'passed' }
  };
  assert.equal(api.rcReportDateLabel(report), 'December 7, 2026');
  assert.equal(api.rcReportKindLabel(report), 'Reinspection');
  assert.equal(api.rcReportKindLabel({ parsed: { inspection_type: 'Pre-Insulation', reinspection: false, report_date: '09/16/26', result: 'failed' } }), 'Pre-Insulation');
});

test('calendar names, the next business day, and a later GO clear an old NO GO', () => {
  const pre = { parsed: { inspection_type: 'Pre-Insulation', reinspection: false, result: 'failed' } };
  const preAgain = { parsed: { inspection_type: 'Pre-Insulation', reinspection: true, result: 'passed' } };
  const final = { parsed: { inspection_type: 'Final', reinspection: false, result: 'failed' } };
  const finalAgain = { parsed: { inspection_type: 'Final', reinspection: true, result: 'passed' } };
  assert.equal(api.rcCalendarName(pre), 'RightChoice Pre-Insulation Inspection');
  assert.equal(api.rcCalendarName(preAgain), 'RightChoice Pre-Insulation Inspection - Reinspection');
  assert.equal(api.rcCalendarName(final), 'RightChoice Final Inspection');
  assert.equal(api.rcReinspectionName(final), 'RightChoice Final Inspection - Reinspection');
  assert.equal(api.rcNextBusinessDay('2026-12-10'), '2026-12-11');
  assert.equal(api.rcNextBusinessDay('2026-12-11'), '2026-12-14');
  assert.equal(api.rcNextBusinessDay('2026-12-12'), '2026-12-14');
  assert.equal(api.rcNextBusinessDay('2026-12-13'), '2026-12-14');
  const older = report({ email_id: 'old', lot_id: '77', type: 'Pre-Insulation', date: '09/16/26', result: 'failed' });
  const newer = report({ email_id: 'new', lot_id: '77', type: 'Pre-Insulation', date: '09/18/26', result: 'passed', reinspection: true });
  const finalFail = report({ email_id: 'fin', lot_id: '77', type: 'Final', date: '12/01/26', result: 'failed', reinspection: true });
  assert.equal(api.rcLaterApprovedGo(older, [older, newer, finalFail]), true);
  assert.equal(api.rcLaterApprovedGo(finalFail, [older, newer, finalFail]), false);
  const failedItem = item('a', '77', 'RightChoice Pre-Insulation Inspection', '2026-09-16', { inspection_status: 'failed', status: 'delayed' });
  const passedItem = item('b', '77', 'RightChoice Pre-Insulation Inspection - Reinspection', '2026-09-18', { inspection_status: 'passed', status: 'complete' });
  assert.equal(api.rcCalendarBadge(failedItem, [failedItem]).text, 'NO GO · Needs reinspection');
  assert.equal(api.rcCalendarBadge(failedItem, [failedItem, passedItem]).text, 'NO GO, reinspected and passed');
  assert.equal(api.rcCalendarBadge(passedItem, [failedItem, passedItem]).text, 'GO');
  assert.equal(failedItem.inspection_status, 'failed');
  assert.match(html, /scheduleResultBadge\(x, arr\)/);
  assert.match(html, /bb-calendar-inspection \$\{esc\(badge\.className\)\}/);
});

test('the photo lightbox is fixed on the page body and a NO GO card can reschedule', () => {
  const source = moduleSource();
  const light = extractFunction(source, 'rcOpenLightbox');
  assert.match(light, /document\.body\.append\(box\)/);
  assert.match(light, /showModal/);
  assert.match(light, /Escape/);
  assert.match(html, /\.rc-lightbox\{[^}]*position:fixed/);
  assert.match(html, /\.rc-lightbox\{[^}]*inset:0/);
  assert.match(html, /\.rc-lightbox\{[^}]*z-index:1000007/);
  assert.match(html, /body\.rc-lightbox-open\{overflow:hidden\}/);
  assert.match(html, /pointer-events:none/);
  const actions = extractFunction(source, 'rcScheduleActions');
  assert.match(actions, /'Reschedule'/);
  assert.match(actions, /'Schedule reinspection'/);
  assert.doesNotMatch(actions, /Edit date/);
  assert.doesNotMatch(actions, /rc-edit-date/);
  assert.doesNotMatch(source, /rc-edit-date/);
  assert.match(actions, /result==='failed'/);
  assert.doesNotMatch(actions, /review_status/);
  const card = extractFunction(source, 'rcReportCard');
  assert.ok(card.indexOf('rcScheduleActions(') !== -1);
  assert.ok(card.indexOf('rcScheduleActions(') < card.indexOf("rcEl('summary', 'More')"));
  const open = extractFunction(source, 'rcOpenPhoto');
  assert.match(open, /rcSignPhotoPaths/);
  assert.match(extractFunction(source, 'rcPhotoGrid'), /button\.type='button'/);
  assert.match(extractFunction(source, 'rcPhotoGrid'), /\.onclick=/);
});

test('a reschedule draft is a mailto to RightChoice under 1800 characters', () => {
  const lot = { lot_name: 'Lot 73', address: '14 Goldfinch Drive', community: 'Goldfinch Farms' };
  const failed = report({
    email_id: 'nogo',
    lot_id: '73',
    type: 'Pre-Insulation',
    date: '09/16/26',
    result: 'failed'
  });
  failed.corrections = [
    { trade: 'Air Sealing', item: 'Attic knee walls properly sheathed' },
    { trade: 'Insulation', item: 'Baffles missing at the eaves' }
  ];
  const href = api.rcRescheduleMailto(failed, lot, '2026-12-18');
  const text = decodeURIComponent(href);
  assert.match(href, /^mailto:/);
  assert.match(text, /rightchoice@vallus\.com/);
  assert.match(text, /Reschedule Request - Goldfinch Farms Lot 73 - Pre-Insulation \(Reinspection\)/);
  assert.match(text, /Community: Goldfinch Farms/);
  assert.match(text, /Lot: 73/);
  assert.match(text, /14 Goldfinch Drive/);
  assert.match(text, /Inspection type: Pre-Insulation/);
  assert.match(text, /Lot 73 at Goldfinch Farms is ready for reinspection \(Pre-Insulation\)\. Requested date: December 18, 2026\./);
  assert.match(text, /Thanks,\r\nNick/);
  assert.doesNotMatch(text, /NO GO/);
  assert.doesNotMatch(text, /September 16, 2026/);
  assert.doesNotMatch(text, /Air Sealing/);
  assert.doesNotMatch(text, /Failed items/);
  assert.doesNotMatch(text, /Original inspection/);
  assert.ok(href.length <= 1800, `mailto length ${href.length}`);
  assert.match(extractFunction(moduleSource(), 'rcOpenMailto'), /link\.click\(\)/);
  assert.match(extractFunction(moduleSource(), 'rcScheduleActions'), /Email RightChoice/);
  assert.match(extractFunction(moduleSource(), 'rcMountDateEditor'), /rcOpenMailto\(rcRescheduleMailto/);
  const huge = report({ email_id: 'long', lot_id: '73', type: 'Final', date: '12/01/26', result: 'failed' });
  huge.corrections = Array.from({ length: 40 }, (_, index) => ({
    trade: 'Trade ' + index,
    item: 'Failed item '.repeat(12) + index
  }));
  const longText = decodeURIComponent(api.rcRescheduleMailto(huge, lot, '2026-12-18'));
  assert.match(longText, /ready for reinspection \(Final\)/);
  assert.doesNotMatch(longText, /NO GO/);
  assert.doesNotMatch(longText, /Failed item/);
  assert.doesNotMatch(longText, /Trade 0/);
  assert.ok(api.rcRescheduleMailto(huge, { ...lot, address: 'X'.repeat(4000) }, '2026-12-18').length <= 1800);
});

test('the inbound function drops the forward-test subject and still verifies Svix', () => {
  assert.doesNotMatch(edge, /Forward Test/);
  assert.match(edge, /svix-signature/);
  assert.match(edge, /Invalid signature/);
  assert.match(edge, /inspections@xiichaito\.resend\.app/);
  assert.match(edge, /nick@bowenhomes\\.com/);
  assert.match(edge, /cdn\.resend\.app/);
  assert.match(edge, /Ignored subject/);
  assert.match(config, /\[functions\.rightchoice-inspections\]/);
  assert.match(config, /verifies the Svix signature itself/);
  const section = config.slice(config.indexOf('[functions.rightchoice-inspections]'));
  assert.match(section, /verify_jwt = false/);
});
