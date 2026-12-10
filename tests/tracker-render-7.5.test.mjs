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

class Node {
  constructor(tag) {
    this.tagName = String(tag || 'div').toUpperCase();
    this.children = [];
    this.attrs = {};
    this.className = '';
    this.id = '';
    this.textContent = '';
    this.style = {};
    this.type = '';
    this.tabIndex = 0;
    this.classList = {
      toggle() {},
      add() {},
      remove() {},
      contains() { return false; }
    };
  }
  setAttribute(name, value) {
    this.attrs[name] = String(value);
    if (name === 'id') this.id = String(value);
    if (name === 'class') this.className = String(value);
  }
  getAttribute(name) {
    return Object.prototype.hasOwnProperty.call(this.attrs, name) ? this.attrs[name] : null;
  }
  hasAttribute(name) {
    return Object.prototype.hasOwnProperty.call(this.attrs, name);
  }
  removeAttribute(name) {
    delete this.attrs[name];
  }
  append(...nodes) {
    nodes.forEach(node => {
      if (node != null) this.children.push(node);
    });
  }
  replaceChildren(...nodes) {
    this.children = [];
    this.append(...nodes);
  }
  addEventListener() {}
  querySelector() { return null; }
  querySelectorAll() { return []; }
}

function textOf(node) {
  if (!node || typeof node !== 'object') return '';
  const own = node.textContent || '';
  return own + (node.children || []).map(textOf).join('');
}

function collect(node, match, out = []) {
  if (!node || typeof node !== 'object' || !node.tagName) return out;
  if (match(node)) out.push(node);
  (node.children || []).forEach(child => collect(child, match, out));
  return out;
}

function sharedSource() {
  return [
    'inspectionTypeOrders',
    'inspectionTypeMatchKey',
    'inspectionTypePretty',
    'inspectionTypeTab',
    'compareInspectionTabs',
    'sortInspectionTypeGroups',
    'inspectionTypeTabsForLot'
  ].map(name => extractFunction(html, name)).join('\n');
}

function moduleSource(start, end) {
  const source = html.slice(html.indexOf(start), html.indexOf(end));
  const close = source.lastIndexOf('})();');
  assert.ok(close > 0, start);
  return source.slice(0, close) + 'globalThis.__trackerExports = { render: ' + (start.includes('RIGHT') ? 'rcRenderBoard' : 'bcRenderBoard') + ', root: ' + (start.includes('RIGHT') ? 'rcDialog' : 'bcDialog') + ' };\n})();\n';
}

function boot(start) {
  const body = new Node('body');
  const document = {
    body,
    createElement(tag) { return new Node(tag); },
    createTextNode(text) { return { textContent: String(text), children: [] }; },
    addEventListener() {},
    getElementById() { return null; }
  };
  global.document = document;
  global.window = global;
  global.location = { search: '', href: 'http://localhost/', pathname: '/', hash: '' };
  global.isBowenBuilderAdmin = () => false;
  global.subdivisions = [];
  global.lots = [];
  global.currentSubdivision = null;
  global.currentLot = null;
  global.items = [];
  global.$ = () => null;
  global.db = { auth: { onAuthStateChange() {} }, from() { return { select() { return this; }, in() { return Promise.resolve({ data: [] }); } }; } };
  const end = start.includes('RIGHT') ? '/* RIGHTCHOICE_MODULE_END */' : '/* BARROW_MODULE_END */';
  new Function(`${sharedSource()}\n${moduleSource(start, end)}`)();
  return global.__trackerExports;
}

function tabsIn(root, lotId) {
  const body = collect(root, node => node.id === `rc-history-${lotId}` || node.id === `bc-history-${lotId}`)[0]
    || collect(root, node => String(node.id || '').includes(lotId) && node.className.includes('rc-lot-body'))[0];
  assert.ok(body, `missing history for ${lotId}`);
  const tabs = collect(body, node => node.attrs && node.attrs.role === 'tab');
  const panels = collect(body, node => node.attrs && node.attrs.role === 'tabpanel');
  return {
    labels: tabs.map(tab => tab.attrs['aria-label'] || textOf(tab)),
    panels: panels.map(panel => textOf(panel).replace(/\s+/g, ' ').trim())
  };
}

test('RightChoice renders both tabs for an empty lot and a one-type lot', () => {
  const ui = boot('/* RIGHTCHOICE_MODULE_START */');
  const empty = { id: 'empty', lot_name: 'Lot 1', address: '1 Empty St' };
  const one = { id: 'one', lot_name: 'Lot 8', address: '1001 Goldfinch Trl' };
  const report = {
    email_id: 'only-pre',
    lot_id: 'one',
    review_status: 'pending',
    duplicate_status: 'unique',
    received_at: '2026-12-07T18:00:00Z',
    photo_files: [],
    corrections: [],
    parsed: { inspection_type: 'Right Choice Pre-Insulation Inspect', report_date: '12/07/26', result: 'passed', reinspection: false }
  };
  assert.doesNotThrow(() => ui.render({
    sid: 'sample',
    lotId: 'empty',
    viewLots: [empty, one],
    reports: [report],
    schedule: []
  }));
  const emptyTabs = tabsIn(ui.root, 'empty');
  assert.deepEqual(emptyTabs.labels, ['Pre-Insulation', 'Final']);
  assert.deepEqual(emptyTabs.panels, ['No reports yet.', 'No reports yet.']);
  const oneTabs = tabsIn(ui.root, 'one');
  assert.deepEqual(oneTabs.labels.map(label => label.split(',')[0]), ['Pre-Insulation', 'Final']);
  assert.match(oneTabs.panels[0], /GO/);
  assert.equal(oneTabs.panels[1], 'No reports yet.');
  assert.doesNotMatch(textOf(ui.root), /Unable to load reports/);
});

test('Barrow renders an empty lot and a one-type lot without seeding every construction tab', () => {
  const ui = boot('/* BARROW_MODULE_START */');
  const empty = { id: 'empty', lot_name: 'Lot 1', address: '1 Empty St', permit_url: '' };
  const one = { id: 'one', lot_name: 'Lot 79', address: '1044 Goldfinch Trl', permit_url: 'https://example.com/permit' };
  const report = {
    email_id: 'hvac',
    lot_id: 'one',
    review_status: 'pending',
    duplicate_status: 'unique',
    received_at: '2026-12-10T17:24:00Z',
    worksheet_files: [],
    parsed: {
      inspection_type: 'Rough HVAC',
      inspection_date: '12/10/2026',
      inspection_number: 'INSP-011361-2026',
      result: 'passed',
      status: 'Passed'
    }
  };
  assert.doesNotThrow(() => ui.render({
    sid: 'sample',
    lotId: 'empty',
    viewLots: [empty, one],
    reports: [report],
    schedule: []
  }));
  const emptyBody = collect(ui.root, node => node.id === 'bc-history-empty')[0];
  assert.ok(emptyBody);
  assert.equal(collect(emptyBody, node => node.attrs && node.attrs.role === 'tab').length, 0);
  assert.match(textOf(emptyBody), /No Barrow County inspections for this lot/);
  const oneTabs = tabsIn(ui.root, 'one');
  assert.deepEqual(oneTabs.labels.map(label => label.split(',')[0].trim()), ['Rough HVAC']);
  assert.equal(oneTabs.labels.length, 1);
  assert.doesNotMatch(textOf(ui.root), /Final CO/);
  assert.doesNotMatch(textOf(ui.root), /Unable to load reports/);
});
