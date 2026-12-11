import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const worker = fs.readFileSync(new URL('../sw.js', import.meta.url), 'utf8');
const migration = fs.readFileSync(new URL('../supabase/migrations/20261210180000_barrow_inspections.sql', import.meta.url), 'utf8');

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

function functionHead(name, length = 220) {
  const at = html.indexOf(`function ${name}`);
  assert.notEqual(at, -1, `missing ${name}`);
  return html.slice(at, at + length);
}

function makeButton() {
  const names = new Set(['hidden']);
  return {
    classList: {
      toggle(name, on) {
        if (on) names.add(name);
        else names.delete(name);
      },
      contains(name) {
        return names.has(name);
      }
    },
    onclick: null
  };
}

function refreshBarrow({ admin, signedIn = true, subdivisionName, currentSubdivision, currentLot, lotSubdivisionId }) {
  const source = ['bcCanManage', 'bcAllowed', 'bcRefresh'].map(name => extractFunction(html, name)).join('\n');
  const subButton = makeButton();
  const lotButton = makeButton();
  const apply = new Function('buttons', `
    let subdivisions = [];
    let lots = [];
    let currentSubdivision = null;
    let currentLot = null;
    let currentAuthUserId = ${signedIn ? "'user-1'" : "''"};
    function isBowenBuilderAdmin(){ return ${admin ? 'true' : 'false'}; }
    function bcOpen(){}
    const document = { getElementById(id){ return buttons[id] || null; } };
    ${source}
    return function apply(state){
      subdivisions = state.subdivisions;
      lots = state.lots;
      currentSubdivision = state.currentSubdivision;
      currentLot = state.currentLot;
      bcRefresh();
    };
  `)({ 'bc-sub-button': subButton, 'bc-lot-button': lotButton });
  apply({
    subdivisions: [{ id: 'sub-1', name: subdivisionName }],
    lots: [{ id: 'lot-1', subdivision_id: lotSubdivisionId }],
    currentSubdivision,
    currentLot
  });
  return { subButton, lotButton };
}

test('version labels are 7.9', () => {
  assert.match(html, /<meta name="bowenbuilder-version" content="7\.9">/);
  assert.match(html, /const BOWENBUILDER_VERSION='7\.9'/);
  assert.match(html, /id="bbBuildVersion"[^>]*>\s*BowenBuilder 7\.9\s*</);
  assert.match(worker, /const VERSION = '7\.9'/);
  assert.match(worker, /bowenbuilder-\$\{VERSION\}/);
});

test('every navigation hook refreshes Barrow through the shared helper', () => {
  const helper = extractFunction(html, 'refreshInspectionTrackers');
  assert.match(helper, /window\.bbRightChoiceRefresh\?\.\(\)/);
  assert.match(helper, /window\.bbBarrowRefresh\?\.\(\)/);
  assert.match(functionHead('showLots(){'), /setTimeout\(refreshInspectionTrackers, 0\)/);
  assert.match(functionHead('showLot(preserveScroll=false){'), /setTimeout\(refreshInspectionTrackers, 0\)/);
  assert.doesNotMatch(functionHead('showLots(){', 500), /bbRightChoiceRefresh/);
  assert.doesNotMatch(functionHead('showLot(preserveScroll=false){', 500), /bbRightChoiceRefresh/);

  const calls = [...html.matchAll(/bbRightChoiceRefresh\?\.\(\)/g)];
  assert.equal(calls.length, 1);
  const helperAt = html.indexOf('function refreshInspectionTrackers()');
  assert.ok(calls[0].index > helperAt && calls[0].index < helperAt + helper.length);
  const barrowCalls = [...html.matchAll(/bbBarrowRefresh\?\.\(\)/g)];
  assert.equal(barrowCalls.length, 1);
  assert.ok(barrowCalls[0].index > helperAt && barrowCalls[0].index < helperAt + helper.length);

  const scheduled = html.match(/setTimeout\(refreshInspectionTrackers, 0\)/g) || [];
  assert.ok(scheduled.length >= 4, 'subdivision, lot, and both auth listeners schedule the helper');
});

test('the shared helper calls RightChoice and Barrow', () => {
  const helper = extractFunction(html, 'refreshInspectionTrackers');
  const calls = [];
  const refresh = new Function('window', `${helper}\nreturn refreshInspectionTrackers;`)({
    bbRightChoiceRefresh() { calls.push('rightchoice'); },
    bbBarrowRefresh() { calls.push('barrow'); }
  });
  refresh();
  assert.deepEqual(calls, ['rightchoice', 'barrow']);
});

test('Barrow buttons show for every signed-in user on Goldfinch and stay hidden otherwise', () => {
  const goldfinch = refreshBarrow({
    admin: true,
    subdivisionName: 'Goldfinch Farms',
    currentSubdivision: 'sub-1',
    currentLot: 'lot-1',
    lotSubdivisionId: 'sub-1'
  });
  assert.equal(goldfinch.subButton.classList.contains('hidden'), false);
  assert.equal(goldfinch.lotButton.classList.contains('hidden'), false);
  assert.equal(typeof goldfinch.subButton.onclick, 'function');
  assert.equal(typeof goldfinch.lotButton.onclick, 'function');

  const other = refreshBarrow({
    admin: true,
    subdivisionName: 'Windsor Forest',
    currentSubdivision: 'sub-1',
    currentLot: 'lot-1',
    lotSubdivisionId: 'sub-1'
  });
  assert.equal(other.subButton.classList.contains('hidden'), true);
  assert.equal(other.lotButton.classList.contains('hidden'), true);
  assert.equal(other.subButton.onclick, null);

  const member = refreshBarrow({
    admin: false,
    subdivisionName: 'Goldfinch Farms',
    currentSubdivision: 'sub-1',
    currentLot: 'lot-1',
    lotSubdivisionId: 'sub-1'
  });
  assert.equal(member.subButton.classList.contains('hidden'), false);
  assert.equal(member.lotButton.classList.contains('hidden'), false);
  assert.equal(typeof member.subButton.onclick, 'function');

  const signedOut = refreshBarrow({
    admin: false,
    signedIn: false,
    subdivisionName: 'Goldfinch Farms',
    currentSubdivision: 'sub-1',
    currentLot: 'lot-1',
    lotSubdivisionId: 'sub-1'
  });
  assert.equal(signedOut.subButton.classList.contains('hidden'), true);
  assert.equal(signedOut.lotButton.classList.contains('hidden'), true);
});

test('the applied migration file revokes broad table grants from authenticated', () => {
  assert.match(migration, /revoke insert, delete, truncate, references, trigger on table public\.barrow_imports from authenticated;/);
});
