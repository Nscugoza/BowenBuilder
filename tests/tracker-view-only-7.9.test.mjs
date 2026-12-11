import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const migration = fs.readFileSync(new URL('../supabase/migrations/20261211183000_tracker_view_select_7_9.sql', import.meta.url), 'utf8');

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

function moduleSource(startMark, endMark) {
  const start = html.indexOf(startMark);
  const end = html.indexOf(endMark);
  assert.ok(start !== -1 && end > start);
  return html.slice(start, end);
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

function refreshTracker(kind, { admin, signedIn = true, subdivisionName }) {
  const prefix = kind === 'barrow' ? 'bc' : 'rc';
  const source = [`${prefix}CanManage`, `${prefix}Allowed`, `${prefix}Refresh`].map(name => extractFunction(html, name)).join('\n');
  const subButton = makeButton();
  const lotButton = makeButton();
  const apply = new Function('buttons', `
    let subdivisions = [];
    let lots = [];
    let currentSubdivision = 'sub-1';
    let currentLot = 'lot-1';
    let currentAuthUserId = ${signedIn ? "'user-1'" : "''"};
    function isBowenBuilderAdmin(){ return ${admin ? 'true' : 'false'}; }
    function ${prefix}Open(){}
    const document = { getElementById(id){ return buttons[id] || null; } };
    ${source}
    return function apply(name){
      subdivisions = [{ id: 'sub-1', name }];
      lots = [{ id: 'lot-1', subdivision_id: 'sub-1' }];
      ${prefix}Refresh();
    };
  `)({ [`${prefix}-sub-button`]: subButton, [`${prefix}-lot-button`]: lotButton });
  apply(subdivisionName);
  return { subButton, lotButton };
}

test('signed-in users see RightChoice and Barrow on Goldfinch, and only managers can write', () => {
  for (const kind of ['rightchoice', 'barrow']) {
    const viewer = refreshTracker(kind, { admin: false, subdivisionName: 'Goldfinch Farms' });
    assert.equal(viewer.subButton.classList.contains('hidden'), false, kind);
    assert.equal(viewer.lotButton.classList.contains('hidden'), false, kind);
    assert.equal(typeof viewer.subButton.onclick, 'function', kind);

    const elsewhere = refreshTracker(kind, { admin: false, subdivisionName: 'Windsor Forest' });
    assert.equal(elsewhere.subButton.classList.contains('hidden'), true, kind);

    const signedOut = refreshTracker(kind, { admin: true, signedIn: false, subdivisionName: 'Goldfinch Farms' });
    assert.equal(signedOut.subButton.classList.contains('hidden'), true, kind);
  }

  const rightchoice = moduleSource('/* RIGHTCHOICE_MODULE_START */', '/* RIGHTCHOICE_MODULE_END */');
  const barrow = moduleSource('/* BARROW_MODULE_START */', '/* BARROW_MODULE_END */');
  for (const name of ['rcReviewButtons', 'rcScheduleActions', 'rcApplyMatch', 'rcInsertCalendarItem', 'rcUpdateScheduleDate', 'rcMountResync', 'rcMountUnmatched']) {
    assert.match(extractFunction(rightchoice, name), /rcCanManage\(\)/, name);
  }
  for (const name of ['bcReviewButtons', 'bcApplyMatch', 'bcInsertCalendarItem', 'bcUpdateScheduleDate', 'bcMountResync', 'bcMountUnmatched']) {
    assert.match(extractFunction(barrow, name), /bcCanManage\(\)/, name);
  }
  assert.match(extractFunction(barrow, 'bcScheduleActions'), /bcCanManage\(\)/);
  assert.match(extractFunction(rightchoice, 'rcCanManage'), /isBowenBuilderAdmin\(\)/);
  assert.match(extractFunction(barrow, 'bcCanManage'), /isBowenBuilderAdmin\(\)/);
});

test('the view migration grants select on assigned Goldfinch reports and leaves writes alone', () => {
  assert.match(migration, /create policy rightchoice_viewer_read/);
  assert.match(migration, /create policy barrow_viewer_read/);
  assert.match(migration, /for select/);
  assert.match(migration, /to authenticated/);
  assert.match(migration, /lot_id is not null/);
  assert.match(migration, /goldfinch farms/);
  assert.doesNotMatch(migration, /for update/);
  assert.doesNotMatch(migration, /for insert/);
  assert.doesNotMatch(migration, /for delete/);
  assert.match(migration, /Do not run supabase db push/);
});
