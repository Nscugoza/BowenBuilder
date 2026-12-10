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

const shared = [
  'inspectionTypeOrders',
  'inspectionTypeMatchKey',
  'inspectionTypePretty',
  'inspectionTypeTab',
  'compareInspectionTabs',
  'sortInspectionTypeGroups'
];

const rc = load([
  ...shared,
  'rcBlocked',
  'rcReportTime',
  'rcSerial',
  'rcReceived',
  'rcCounts',
  'rcCompareReports',
  'rcNormalizeInspectionType',
  'rcTypeGroups',
  'rcDefaultTypeGroup'
]);

const bc = load([
  ...shared,
  'bcBlocked',
  'bcReportTime',
  'bcSerial',
  'bcReceived',
  'bcCounts',
  'bcCompareReports',
  'bcNormalizeInspectionType',
  'bcTypeGroups',
  'bcDefaultTypeGroup'
]);

function rcReport(fields) {
  return {
    email_id: fields.email_id,
    lot_id: '73',
    review_status: fields.review_status || 'approved',
    duplicate_status: fields.duplicate_status || 'unique',
    received_at: fields.received_at || '2026-01-01T00:00:00Z',
    parsed: {
      inspection_type: fields.type,
      report_date: fields.date,
      result: fields.result,
      reinspection: fields.reinspection === true
    }
  };
}

function bcReport(fields) {
  return {
    email_id: fields.email_id,
    lot_id: '73',
    review_status: fields.review_status || 'pending',
    duplicate_status: 'unique',
    received_at: fields.received_at,
    parsed: {
      inspection_number: fields.number,
      inspection_type: fields.type,
      inspection_date: fields.date,
      result: fields.result
    }
  };
}

test('inspection type tabs normalize reinspections into the original type', () => {
  assert.equal(rc.rcNormalizeInspectionType('Pre-Insulation Inspect').key, 'pre-insulation');
  assert.equal(rc.rcNormalizeInspectionType('Pre-Insulation Reinspect').key, 'pre-insulation');
  assert.equal(rc.rcNormalizeInspectionType('Pre-Insulation Inspect').label, 'Pre-Insulation');
  assert.equal(rc.rcNormalizeInspectionType('').key, 'other');
  assert.equal(bc.bcNormalizeInspectionType('Rough HVAC Inspection').key, 'rough-hvac');
  assert.equal(bc.bcNormalizeInspectionType('Rough HVAC Reinspection').label, 'Rough HVAC');
  assert.equal(bc.bcNormalizeInspectionType('  ').label, 'Other');

  const groups = rc.rcTypeGroups([
    rcReport({ email_id: 'inspect', type: 'Pre-Insulation Inspect', date: '12/01/26', result: 'failed' }),
    rcReport({ email_id: 'again', type: 'Pre-Insulation Reinspect', date: '12/07/26', result: 'passed', reinspection: true }),
    rcReport({ email_id: 'blank', type: '', date: '12/08/26', result: 'passed' })
  ]);
  const pre = groups.find(group => group.key === 'pre-insulation');
  assert.deepEqual(pre.reports.map(report => report.email_id), ['again', 'inspect']);
  assert.equal(pre.status, 'passed');
  assert.equal(groups.find(group => group.key === 'other').label, 'Other');
});

test('a later pass clears only its own type, and the open type is the default tab', () => {
  const rows = [
    bcReport({ email_id: 'hvac-fail', number: 'INSP-010762-2026', type: 'Rough HVAC', date: '11/19/2026', result: 'failed', received_at: '2026-12-10T19:27:00Z' }),
    bcReport({ email_id: 'hvac-pass', number: 'INSP-011361-2026', type: 'Rough HVAC', date: '12/10/2026', result: 'passed', received_at: '2026-12-10T17:24:00Z' }),
    bcReport({ email_id: 'frame-fail', number: 'INSP-011500-2026', type: 'Framing', date: '12/11/2026', result: 'failed', received_at: '2026-12-09T12:00:00Z' })
  ];
  const groups = bc.bcTypeGroups(rows);
  assert.equal(groups.find(group => group.key === 'rough-hvac').status, 'passed');
  assert.equal(groups.find(group => group.key === 'framing').status, 'open');
  assert.deepEqual(groups.find(group => group.key === 'rough-hvac').reports.map(report => report.email_id), ['hvac-pass', 'hvac-fail']);
  assert.equal(bc.bcDefaultTypeGroup(groups).key, 'framing');

  const bothPassed = bc.bcTypeGroups([
    bcReport({ email_id: 'old', number: 'INSP-1', type: 'Rough HVAC', date: '11/01/2026', result: 'passed', received_at: '2026-12-01T00:00:00Z' }),
    bcReport({ email_id: 'new', number: 'INSP-2', type: 'Rough Plumbing', date: '12/10/2026', result: 'passed', received_at: '2026-11-01T00:00:00Z' })
  ]);
  assert.equal(bc.bcDefaultTypeGroup(bothPassed).key, 'rough-plumbing');
});

test('type tabs are an accessible tablist and do not lock the page scroll', () => {
  assert.match(html, /role','tablist'/);
  assert.match(html, /role','tab'/);
  assert.match(html, /role','tabpanel'/);
  assert.match(html, /ArrowRight/);
  assert.match(html, /ArrowLeft/);
  assert.match(html, /No reports yet/);
  assert.doesNotMatch(html, /groups\.length<2/);
  const css = html.slice(html.indexOf('#rcDialog .rc-type-tabs'), html.indexOf('#rcDialog .rc-lot-head'));
  assert.match(css, /overflow-x:auto/);
  assert.match(css, /overflow-y:hidden/);
  assert.match(css, /touch-action:pan-x pan-y/);
  assert.doesNotMatch(css, /100vh/);
  assert.match(html, /#rcDialog \.rc-type-panel,#bcDialog \.rc-type-panel\{overflow:visible/);
});
