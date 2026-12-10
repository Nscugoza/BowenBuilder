import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');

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

const bc = load([
  'bcTypeKey',
  'bcBlocked',
  'bcReportTime',
  'bcSerial',
  'bcReceived',
  'bcCounts',
  'bcOnOrAfter',
  'bcCompareReports',
  'bcLaterPassed',
  'bcOutcome',
  'bcNeedsReinspection'
]);

const rc = load([
  'rcBlocked',
  'rcReportType',
  'rcReportTime',
  'rcSerial',
  'rcReceived',
  'rcCounts',
  'rcOnOrAfter',
  'rcCompareReports',
  'rcLaterApprovedGo',
  'rcTypeStatus',
  'rcCardOpen'
]);

const LOT = '4a1edd08-50f0-4b9d-90ce-491f20e55977';

function barrow(fields) {
  return {
    email_id: fields.email_id,
    lot_id: fields.lot_id || LOT,
    review_status: fields.review_status || 'pending',
    duplicate_status: fields.duplicate_status || 'unique',
    received_at: fields.received_at,
    parsed: {
      inspection_number: fields.number,
      inspection_type: fields.type,
      inspection_date: fields.date,
      result: fields.result,
      status: fields.status || fields.result
    }
  };
}

const hvacFail = barrow({
  email_id: 'hvac-fail',
  number: 'INSP-010762-2026',
  type: 'Rough HVAC',
  date: '11/19/2026',
  result: 'failed',
  status: 'Re-inspection required',
  received_at: '2026-12-10T19:27:00Z'
});
const hvacPass = barrow({
  email_id: 'hvac-pass',
  number: 'INSP-011361-2026',
  type: 'Rough HVAC',
  date: '12/10/2026',
  result: 'passed',
  status: 'Passed',
  received_at: '2026-12-10T17:24:00Z'
});
const plumbingPass = barrow({
  email_id: 'plumbing-pass',
  number: 'INSP-011362-2026',
  type: 'Rough Plumbing',
  date: '12/10/2026',
  result: 'passed',
  status: 'Passed',
  received_at: '2026-12-10T17:24:00Z'
});

test('Lot 73 pending Rough HVAC pass clears the older fail even though the fail was forwarded last', () => {
  const rows = [hvacFail, hvacPass, plumbingPass];
  assert.equal(bc.bcLaterPassed(hvacFail, rows), true);
  assert.equal(bc.bcOutcome(hvacFail, rows), 'cleared');
  assert.equal(bc.bcOutcome(hvacPass, rows), 'passed');
  assert.equal(bc.bcOutcome(plumbingPass, rows), 'passed');
  assert.equal(bc.bcNeedsReinspection(rows), false);
  assert.equal(bc.bcLaterPassed(hvacFail, [hvacFail, plumbingPass]), false);
});

test('type matching ignores case and extra space, and a same-day higher inspection number wins', () => {
  const messy = barrow({
    email_id: 'messy',
    number: 'INSP-011361-2026',
    type: '  rough   hvac ',
    date: '12/10/2026',
    result: 'passed',
    received_at: '2026-12-10T17:24:00Z'
  });
  assert.equal(bc.bcLaterPassed(hvacFail, [hvacFail, messy]), true);
  const sameDayFail = barrow({
    email_id: 'same-fail',
    number: 'INSP-011400-2026',
    type: 'Rough HVAC',
    date: '12/10/2026',
    result: 'failed',
    received_at: '2026-12-10T12:00:00Z'
  });
  const sameDayPass = barrow({
    email_id: 'same-pass',
    number: 'INSP-011399-2026',
    type: 'Rough HVAC',
    date: '12/10/2026',
    result: 'passed',
    received_at: '2026-12-10T18:00:00Z'
  });
  assert.equal(bc.bcLaterPassed(sameDayFail, [sameDayFail, sameDayPass]), false);
  const laterNumber = barrow({
    email_id: 'later-number',
    number: 'INSP-011401-2026',
    type: 'Rough HVAC',
    date: '12/10/2026',
    result: 'passed',
    received_at: '2026-12-10T11:00:00Z'
  });
  assert.equal(bc.bcLaterPassed(sameDayFail, [sameDayFail, laterNumber]), true);
  const rejected = { ...hvacPass, review_status: 'rejected' };
  assert.equal(bc.bcLaterPassed(hvacFail, [hvacFail, rejected]), false);
});

test('open reinspections stay above newer cards, and the rest sort by inspection date then number', () => {
  const openElectrical = barrow({
    email_id: 'electrical',
    number: 'INSP-011200-2026',
    type: 'Rough Electrical',
    date: '12/01/2026',
    result: 'failed',
    received_at: '2026-12-10T20:00:00Z'
  });
  const rows = [hvacFail, plumbingPass, hvacPass, openElectrical];
  const sorted = rows.slice().sort((a, b) => {
    const open = (bc.bcOutcome(b, rows) === 'failed' ? 1 : 0) - (bc.bcOutcome(a, rows) === 'failed' ? 1 : 0);
    if (open) return open;
    return bc.bcCompareReports(a, b);
  });
  assert.deepEqual(sorted.map(row => row.email_id), ['electrical', 'plumbing-pass', 'hvac-pass', 'hvac-fail']);
});

test('a missing inspection date falls back to the inspection number, then received time', () => {
  const undatedFail = barrow({
    email_id: 'undated-fail',
    number: 'INSP-010000-2026',
    type: 'Rough HVAC',
    date: '',
    result: 'failed',
    received_at: '2026-12-10T19:27:00Z'
  });
  const undatedPass = barrow({
    email_id: 'undated-pass',
    number: 'INSP-011000-2026',
    type: 'Rough HVAC',
    date: '',
    result: 'passed',
    received_at: '2026-12-10T17:24:00Z'
  });
  assert.equal(bc.bcLaterPassed(undatedFail, [undatedFail, undatedPass]), true);
  const noNumberFail = barrow({
    email_id: 'no-number-fail',
    number: '',
    type: 'Rough HVAC',
    date: '',
    result: 'failed',
    received_at: '2026-12-01T00:00:00Z'
  });
  const noNumberPass = barrow({
    email_id: 'no-number-pass',
    number: '',
    type: 'Rough HVAC',
    date: '',
    result: 'passed',
    received_at: '2026-12-02T00:00:00Z'
  });
  assert.equal(bc.bcLaterPassed(noNumberFail, [noNumberFail, noNumberPass]), true);
});

test('RightChoice uses the same date order, and a pending GO clears a pending NO GO', () => {
  const noGo = {
    email_id: 'nogo',
    lot_id: '77',
    review_status: 'pending',
    duplicate_status: 'unique',
    received_at: '2026-12-10T19:27:00Z',
    parsed: { inspection_type: '  Pre-Insulation ', report_date: '09/16/26', result: 'failed', reference: '100' }
  };
  const go = {
    email_id: 'go',
    lot_id: '77',
    review_status: 'pending',
    duplicate_status: 'unique',
    received_at: '2026-09-18T12:00:00Z',
    parsed: { inspection_type: 'pre-insulation', report_date: '09/18/26', result: 'passed', reference: '200' }
  };
  assert.equal(rc.rcLaterApprovedGo(noGo, [noGo, go]), true);
  assert.equal(rc.rcTypeStatus([noGo, go], 'pre-insulation'), 'Passed (GO)');
  assert.equal(rc.rcCardOpen(noGo, [noGo, go]), false);
  const laterNoGo = {
    ...noGo,
    email_id: 'later-nogo',
    received_at: '2026-09-01T00:00:00Z',
    parsed: { ...noGo.parsed, report_date: '09/20/26', reference: '300' }
  };
  assert.equal(rc.rcLaterApprovedGo(laterNoGo, [go, laterNoGo]), false);
  assert.equal(rc.rcTypeStatus([go, laterNoGo], 'pre-insulation'), 'Needs reinspection');
  assert.equal(rc.rcCardOpen(laterNoGo, [go, laterNoGo]), true);
});
