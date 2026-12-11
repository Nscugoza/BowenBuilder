import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const worker = fs.readFileSync(new URL('../sw.js', import.meta.url), 'utf8');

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

const rc = load([
  'rcBlocked',
  'rcReportType',
  'rcReportTime',
  'rcSerial',
  'rcReceived',
  'rcCounts',
  'rcCompareReports',
  'rcTypeStatus',
  'rcLotRank',
  'rcLatestReport',
  'rcAttentionCounts',
  'rcLotSortKey',
  'rcSortLotEntries'
]);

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
  'bcNeedsReinspection',
  'bcLatestReport',
  'bcAttentionCounts',
  'bcLotSortKey',
  'bcSortLotEntries'
]);

function rcReport(fields) {
  return {
    email_id: fields.email_id,
    lot_id: fields.lot_id,
    review_status: fields.review_status || 'approved',
    duplicate_status: fields.duplicate_status || 'unique',
    received_at: fields.received_at || '2026-01-01T00:00:00Z',
    parsed: {
      inspection_type: fields.type,
      report_date: fields.date,
      result: fields.result,
      reference: fields.reference || ''
    }
  };
}

function bcReport(fields) {
  return {
    email_id: fields.email_id,
    lot_id: fields.lot_id,
    review_status: fields.review_status || 'pending',
    duplicate_status: fields.duplicate_status || 'unique',
    received_at: fields.received_at,
    parsed: {
      inspection_number: fields.number,
      inspection_type: fields.type,
      inspection_date: fields.date,
      result: fields.result
    }
  };
}

test('version labels are 7.8', () => {
  assert.match(html, /<meta name="bowenbuilder-version" content="7\.8">/);
  assert.match(html, /const BOWENBUILDER_VERSION='7\.8'/);
  assert.match(html, /id="bbBuildVersion"[^>]*>\s*BowenBuilder 7\.8\s*</);
  assert.match(worker, /const VERSION = '7\.8'/);
  assert.match(worker, /bowenbuilder-\$\{VERSION\}/);
});

test('lot rows are buttons that expand in the page, without a nested scroll box', () => {
  assert.match(html, /rc-lot-toggle/);
  assert.match(html, /aria-expanded/);
  assert.match(html, /aria-controls/);
  assert.match(html, /rc-chevron/);
  assert.match(html, /Needs review/);
  assert.match(html, /rcRowOpen\(lot\.id, String\(ctx\.lotId\|\|''\)===String\(lot\.id\)\)/);
  assert.match(html, /bcRowOpen\(lot\.id, String\(ctx\.lotId\|\|''\)===String\(lot\.id\)\)/);
  assert.match(html, /rcSortLotEntries\(/);
  assert.match(html, /bcSortLotEntries\(/);
  const block = html.slice(html.indexOf('#rcDialog .rc-accordion'), html.indexOf('#rcDialog .rc-lot-head'));
  assert.match(block, /overflow:visible/);
  assert.match(block, /max-height:none/);
  assert.doesNotMatch(block, /overflow:\s*auto/);
  assert.doesNotMatch(block, /100vh/);
  assert.match(block, /\[hidden\]\{display:none\}/);
});

test('RightChoice summaries use the latest report, the reinspection rule, and lot number order', () => {
  const preGo = rcReport({ email_id: 'pre', lot_id: '73', type: 'Pre-Insulation', date: '12/07/26', result: 'passed', received_at: '2026-12-01T00:00:00Z' });
  const finalNo = rcReport({ email_id: 'final', lot_id: '73', type: 'Final', date: '12/01/26', result: 'failed', received_at: '2026-12-10T00:00:00Z' });
  const pending = rcReport({ email_id: 'pend', lot_id: '73', type: 'Pre-Insulation', date: '11/01/26', result: 'passed', review_status: 'pending' });
  const duplicate = rcReport({ email_id: 'dup', lot_id: '73', type: 'Final', date: '12/20/26', result: 'passed', duplicate_status: 'possible_duplicate' });
  const rows = [finalNo, preGo, pending, duplicate];
  assert.equal(rc.rcLatestReport(rows).email_id, 'pre');
  assert.equal(rc.rcLotRank(rows), 0);
  const counts = rc.rcAttentionCounts(rows);
  assert.equal(counts.pending, 1);
  assert.equal(counts.duplicate, 1);
  const sorted = rc.rcSortLotEntries([
    { lot: { id: '100', lot_name: 'Lot 100' }, list: [] },
    { lot: { id: '8', lot_name: 'Lot 8' }, list: [] },
    { lot: { id: '73', lot_name: 'Lot 73' }, list: rows }
  ]);
  assert.deepEqual(sorted.map(entry => entry.lot.lot_name), ['Lot 8', 'Lot 73', 'Lot 100']);
  assert.equal(rc.rcLotSortKey({ lot_name: 'Clubhouse' }), Number.MAX_SAFE_INTEGER);
});

test('Barrow Lot 73 summary stays clear when the later pass arrived first, and lots sort by number', () => {
  const lot = '4a1edd08-50f0-4b9d-90ce-491f20e55977';
  const hvacFail = bcReport({
    email_id: 'hvac-fail',
    lot_id: lot,
    number: 'INSP-010762-2026',
    type: 'Rough HVAC',
    date: '11/19/2026',
    result: 'failed',
    received_at: '2026-12-10T19:27:00Z'
  });
  const hvacPass = bcReport({
    email_id: 'hvac-pass',
    lot_id: lot,
    number: 'INSP-011361-2026',
    type: 'Rough HVAC',
    date: '12/10/2026',
    result: 'passed',
    received_at: '2026-12-10T17:24:00Z'
  });
  const plumbing = bcReport({
    email_id: 'plumbing',
    lot_id: lot,
    number: 'INSP-011362-2026',
    type: 'Rough Plumbing',
    date: '12/10/2026',
    result: 'passed',
    received_at: '2026-12-10T17:24:00Z'
  });
  const rows = [hvacFail, hvacPass, plumbing];
  assert.equal(bc.bcLatestReport(rows).email_id, 'plumbing');
  assert.equal(bc.bcNeedsReinspection(rows), false);
  assert.equal(bc.bcAttentionCounts(rows).pending, 3);
  const sorted = bc.bcSortLotEntries([
    { lot: { lot_name: 'Lot 73' }, list: rows },
    { lot: { lot_name: 'Lot 8' }, list: [] },
    { lot: { lot_name: 'Lot 100' }, list: [] }
  ]);
  assert.deepEqual(sorted.map(entry => entry.lot.lot_name), ['Lot 8', 'Lot 73', 'Lot 100']);
});
