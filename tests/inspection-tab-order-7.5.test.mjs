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

const api = load([
  'inspectionTypeOrders',
  'inspectionTypeMatchKey',
  'inspectionTypePretty',
  'inspectionTypeTab',
  'compareInspectionTabs',
  'sortInspectionTypeGroups',
  'inspectionTypeTabsForLot',
  'rcReportTime',
  'rcNormalizeInspectionType',
  'rcTypeGroups',
  'bcReportTime',
  'bcNormalizeInspectionType',
  'bcTypeGroups',
  'bcCounts',
  'bcBlocked',
  'bcCompareReports',
  'bcSerial',
  'bcReceived',
  'rcCounts',
  'rcBlocked',
  'rcCompareReports',
  'rcSerial',
  'rcReceived',
  'rcDefaultTypeGroup',
  'bcDefaultTypeGroup'
]);

const BARROW_LABELS = [
  'Plumbing Under Slab',
  'Slab',
  'Temp Pole',
  'Framing',
  'Rough Electric',
  'Rough HVAC',
  'Rough Plumbing',
  'Drywall',
  'Insulation',
  'Final Electrical',
  'Final CO'
];

test('the Barrow tab order is the 11 construction steps and is not reused for RightChoice', () => {
  const orders = api.inspectionTypeOrders();
  assert.deepEqual(orders.barrow.map(item => item.label), BARROW_LABELS);
  assert.deepEqual(orders.rightchoice.map(item => item.label), ['Pre-Insulation', 'Final']);
  assert.equal(orders.barrow.find(item => item.key === 'final-co').label, 'Final CO');
});

test('Barrow variants map onto the official names and unknown types follow them', () => {
  const mapped = [
    ['Plumbing Under Slab Inspection', 'Plumbing Under Slab'],
    ['Under Slab Plumbing', 'Plumbing Under Slab'],
    ['SLAB', 'Slab'],
    ['Temporary Pole', 'Temp Pole'],
    ['Temp Power', 'Temp Pole'],
    ['Temp Pole Inspect', 'Temp Pole'],
    ['Framing', 'Framing'],
    ['Electrical Rough', 'Rough Electric'],
    ['Rough Electrical', 'Rough Electric'],
    ['Mechanical Rough', 'Rough HVAC'],
    ['Rough Mechanical Reinspection', 'Rough HVAC'],
    ['Rough HVAC', 'Rough HVAC'],
    ['Rough Plumbing', 'Rough Plumbing'],
    ['Drywall Inspection', 'Drywall'],
    ['Insulation', 'Insulation'],
    ['Final Electric', 'Final Electrical'],
    ['Final Electrical Inspection', 'Final Electrical'],
    ['Final CO', 'Final CO'],
    ['CO', 'Final CO'],
    ['Certificate of Occupancy', 'Final CO'],
    ['Final Building', 'Final CO'],
    ['Final Certificate Occupancy Inspection', 'Final CO']
  ];
  mapped.forEach(([raw, label]) => {
    assert.equal(api.inspectionTypeTab(raw, 'barrow').label, label, raw);
  });
  assert.equal(api.inspectionTypeTab('Final', 'barrow').label, 'Final');
  assert.notEqual(api.inspectionTypeTab('Final', 'barrow').key, 'final-co');
  assert.equal(api.inspectionTypeTab('Pre-Insulation', 'barrow').label, 'Pre-Insulation');
  assert.equal(api.inspectionTypeTab('', 'barrow').key, 'other');

  const groups = api.sortInspectionTypeGroups(api.bcTypeGroups([
    report('custom', 'Energy Audit', '01/02/2026'),
    report('co', 'Final Building', '12/01/2026'),
    report('pole', 'Temp Power', '03/01/2026'),
    report('blank', '', '06/01/2026'),
    report('earlier', 'Blower Door', '01/01/2026'),
    report('hvac', 'Rough Mechanical', '04/01/2026')
  ]));
  assert.deepEqual(groups.map(group => group.label), [
    'Temp Pole',
    'Rough HVAC',
    'Final CO',
    'Blower Door',
    'Energy Audit',
    'Other'
  ]);
});

test('RightChoice always keeps Pre-Insulation and Final, including the real report names', () => {
  for (const raw of ['Right Choice Pre-Insulation Inspect', 'Pre-Insulation Reinspect', 'Pre-Insulation']) {
    assert.equal(api.inspectionTypeTab(raw, 'rightchoice').key, 'pre-insulation', raw);
  }
  for (const raw of ['Final Inspect', 'Final Reinspect', 'Right Choice Final Inspect']) {
    assert.equal(api.inspectionTypeTab(raw, 'rightchoice').key, 'final', raw);
  }
  const onlyPre = api.inspectionTypeTabsForLot(api.rcTypeGroups([
    rcReport('only', 'Right Choice Pre-Insulation Inspect', '12/07/26')
  ]), 'rightchoice');
  assert.deepEqual(onlyPre.map(group => group.label), ['Pre-Insulation', 'Final']);
  assert.equal(onlyPre[0].reports.length, 1);
  assert.equal(onlyPre[1].reports.length, 0);
  const onlyHvac = api.inspectionTypeTabsForLot(api.bcTypeGroups([
    report('hvac', 'Rough HVAC', '11/19/2026')
  ]), 'barrow');
  assert.deepEqual(onlyHvac.map(group => group.label), ['Rough HVAC']);
  assert.equal(api.inspectionTypeTabsForLot([], 'barrow').length, 0);
  assert.deepEqual(api.inspectionTypeTabsForLot([], 'rightchoice').map(group => group.label), ['Pre-Insulation', 'Final']);
  assert.equal(api.rcCompareReports(null, null), 0);
  assert.doesNotThrow(() => api.rcCompareReports(null, { email_id: 'x', parsed: {} }));
  assert.equal(api.rcDefaultTypeGroup([
    { key: 'pre-insulation', reports: [], latest: null, status: 'none' },
    { key: 'final', reports: [], latest: null, status: 'none' }
  ]).key, 'pre-insulation');
});

test('RightChoice tabs are Pre-Insulation then Final, and other types follow by earliest date', () => {
  assert.equal(api.inspectionTypeTab('Pre-Insulation Inspect', 'rightchoice').label, 'Pre-Insulation');
  assert.equal(api.inspectionTypeTab('Pre-Insulation Reinspect', 'rightchoice').key, 'pre-insulation');
  assert.equal(api.inspectionTypeTab('Final', 'rightchoice').label, 'Final');
  assert.notEqual(api.inspectionTypeTab('Final', 'rightchoice').key, 'final-co');
  assert.equal(api.inspectionTypeTab('Rough HVAC', 'rightchoice').label, 'Rough HVAC');

  const groups = api.sortInspectionTypeGroups(api.rcTypeGroups([
    rcReport('late-other', 'Duct Blaster', '12/20/26'),
    rcReport('final', 'Final', '12/01/26'),
    rcReport('early-other', 'Blower Door', '09/01/26'),
    rcReport('pre', 'Pre-Insulation Reinspect', '11/15/26'),
    rcReport('blank', '', '10/01/26')
  ]));
  assert.deepEqual(groups.map(group => group.label), [
    'Pre-Insulation',
    'Final',
    'Blower Door',
    'Duct Blaster',
    'Other'
  ]);
});

function report(id, type, date) {
  return {
    email_id: id,
    lot_id: '73',
    review_status: 'approved',
    duplicate_status: 'unique',
    received_at: '2026-01-01T00:00:00Z',
    parsed: {
      inspection_type: type,
      inspection_date: date,
      inspection_number: 'INSP-1-2026',
      result: 'passed'
    }
  };
}

function rcReport(id, type, date) {
  return {
    email_id: id,
    lot_id: '73',
    review_status: 'approved',
    duplicate_status: 'unique',
    received_at: '2026-01-01T00:00:00Z',
    parsed: {
      inspection_type: type,
      report_date: date,
      result: 'passed'
    }
  };
}
