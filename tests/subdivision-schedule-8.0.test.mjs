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

function scheduleApi() {
  const names = ['scheduleSubdivisionChoices', 'ensureScheduleSubdivision', 'subdivisionScheduleItems', 'scheduleLotName'];
  const source = names.map(name => extractFunction(html, name)).join('\n');
  return new Function(`
    let subdivisions = [];
    let lots = [];
    let items = [];
    let currentSubdivision = null;
    let currentLot = null;
    let scheduleScopeMode = 'lot';
    ${source}
    return {
      setState(state){
        subdivisions = state.subdivisions;
        lots = state.lots;
        items = state.items;
        currentSubdivision = state.currentSubdivision;
        currentLot = state.currentLot;
        scheduleScopeMode = state.scheduleScopeMode;
      },
      choices: scheduleSubdivisionChoices,
      ensure: ensureScheduleSubdivision,
      items: subdivisionScheduleItems,
      lotName: scheduleLotName,
      current(){ return currentSubdivision; }
    };
  `)();
}

const subdivisions = [
  { id: 'gold', name: 'Goldfinch Farms' },
  { id: 'wind', name: 'Windsor Forest' }
];
const lots = [
  { id: 'g1', subdivision_id: 'gold', lot_name: 'Lot 73' },
  { id: 'g2', subdivision_id: 'gold', lot_name: 'Lot 1' },
  { id: 'w1', subdivision_id: 'wind', lot_name: 'Lot 4' }
];
const items = [
  { id: 'a', lot_id: 'g1', name: 'Framing' },
  { id: 'b', lot_id: 'g2', name: 'Slab' },
  { id: 'c', lot_id: 'w1', name: 'Final' }
];

test('the header, portal header, and sign-in screen clear the iPhone status bar', () => {
  assert.match(html, /\.topbar\{[^}]*padding:calc\(18px \+ env\(safe-area-inset-top, 0px\)\)/);
  assert.match(html, /\.topbar\{padding:calc\(16px \+ env\(safe-area-inset-top, 0px\)\)/);
  assert.match(html, /\.portal-topbar\{[^}]*padding:calc\(12px \+ env\(safe-area-inset-top, 0px\)\)/);
  assert.match(html, /\.login\{[^}]*padding:calc\(28px \+ env\(safe-area-inset-top, 0px\)\)/);
  assert.match(html, /\.tabs\{[^}]*top:env\(safe-area-inset-top, 0px\)/);
});

test('the Schedule tab lists every lot in the subdivision and the lot calendar stays on one lot', () => {
  const api = scheduleApi();
  api.setState({
    subdivisions,
    lots,
    items,
    currentSubdivision: 'gold',
    currentLot: 'g1',
    scheduleScopeMode: 'lot'
  });
  assert.deepEqual(api.items().map(item => item.id), ['a']);

  api.setState({
    subdivisions,
    lots,
    items,
    currentSubdivision: 'gold',
    currentLot: 'g1',
    scheduleScopeMode: 'subdivision'
  });
  assert.deepEqual(api.items().map(item => item.id), ['a', 'b']);
  assert.equal(api.lotName(items[0]), 'Lot 73');
  assert.equal(api.lotName(items[1]), 'Lot 1');
  assert.deepEqual(api.choices().map(sub => sub.id), ['gold', 'wind']);

  api.setState({
    subdivisions,
    lots,
    items,
    currentSubdivision: null,
    currentLot: null,
    scheduleScopeMode: 'subdivision'
  });
  assert.equal(api.ensure(), 'gold');
  assert.equal(api.current(), 'gold');

  const tabAt = html.indexOf("b.dataset.view==='schedule'");
  const tab = html.slice(tabAt, tabAt + 280);
  assert.match(tab, /scheduleScopeMode='subdivision'/);
  assert.doesNotMatch(tab, /Open a lot first/);
  assert.match(html, /\$\('lotCalendarBtn'\)\.onclick=\(\)=>\{scheduleScopeMode='lot';showScheduleView\('calendar'\)\}/);
  assert.match(html, /data-schedule-open-lot/);
  assert.match(html, /id="scheduleSubdivision"/);
  assert.match(html, /\$\('lotSchedule'\)\.innerHTML=li\.length\?li\.map/);
});
