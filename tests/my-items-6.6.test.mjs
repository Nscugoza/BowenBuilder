import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');

function addApi() {
  const start = html.indexOf('function outstandingAddLotGroups(');
  const end = html.indexOf('function renderMyOutstanding(');
  assert.ok(start !== -1 && end > start);
  return new Function(
    `${html.slice(start, end)}\nreturn {outstandingAddLotGroups, filterOutstandingAddLotGroups, defaultOutstandingAddLotId, outstandingAddAssigneeSubdivision, outstandingAddLotPickerMarkup, outstandingAssigneeOptions};`
  )();
}

function queueApi() {
  const statusStart = html.indexOf('function outstandingItemStatus(item){');
  const statusEnd = html.indexOf('function outstandingCounts(list){');
  const start = html.indexOf('function myOutstandingQueue(');
  const end = html.indexOf('function outstandingAddLotGroups(');
  assert.ok(statusStart !== -1 && statusEnd > statusStart);
  assert.ok(start !== -1 && end > start);
  return new Function(
    `${html.slice(statusStart, statusEnd)}\n${html.slice(start, end)}\nreturn {myOutstandingGroups, myOutstandingMarkup};`
  )();
}

const subdivisions = [
  { id: 'beta', name: 'Beta Farms' },
  { id: 'alpha', name: 'Alpha Ridge' },
  { id: 'gamma', name: 'Gamma Creek' }
];
const lotRows = [
  { id: 'a10', subdivision_id: 'alpha', lot_name: 'Lot 10', address: '10 Oak', active: true },
  { id: 'a2', subdivision_id: 'alpha', lot_name: 'Lot 2', address: '2 Oak', active: true },
  { id: 'b4', subdivision_id: 'beta', lot_name: 'Lot 4', address: '4 Pine', active: true },
  { id: 'g9', subdivision_id: 'gamma', lot_name: 'Lot 9', address: '9 Hidden', active: true },
  { id: 'gone', subdivision_id: 'alpha', lot_name: 'Lot 99', active: false }
];

test('the lot picker keeps only subdivisions the user may add to, grouped and sorted by lot number', () => {
  const { outstandingAddLotGroups, defaultOutstandingAddLotId, outstandingAddAssigneeSubdivision } = addApi();
  const canAdd = (id) => id === 'alpha' || id === 'beta';
  const groups = outstandingAddLotGroups(lotRows, subdivisions, canAdd);
  assert.deepEqual(groups.map((group) => group.name), ['Alpha Ridge', 'Beta Farms']);
  assert.deepEqual(groups[0].lots.map((lot) => lot.name), ['Lot 2', 'Lot 10']);
  assert.equal(groups.some((group) => group.lots.some((lot) => lot.name === 'Lot 9')), false);
  assert.equal(groups.some((group) => group.lots.some((lot) => lot.name === 'Lot 99')), false);
  assert.equal(defaultOutstandingAddLotId(groups), '');
  assert.equal(outstandingAddAssigneeSubdivision(groups, ''), null);
  assert.equal(outstandingAddAssigneeSubdivision(groups, 'b4'), 'beta');

  const oneSubdivision = outstandingAddLotGroups(lotRows, subdivisions, (id) => id === 'alpha');
  assert.equal(oneSubdivision.length, 1);
  assert.equal(defaultOutstandingAddLotId(oneSubdivision), '');
  assert.equal(outstandingAddAssigneeSubdivision(oneSubdivision, ''), 'alpha');

  const oneLot = outstandingAddLotGroups(
    [{ id: 'only', subdivision_id: 'alpha', lot_name: 'Lot 3', active: true }],
    subdivisions,
    () => true
  );
  assert.equal(defaultOutstandingAddLotId(oneLot), 'only');
});

test('search matches a lot, its address, or the whole subdivision', () => {
  const { outstandingAddLotGroups, filterOutstandingAddLotGroups, outstandingAddLotPickerMarkup } = addApi();
  const groups = outstandingAddLotGroups(lotRows, subdivisions, (id) => id !== 'gamma');
  assert.deepEqual(filterOutstandingAddLotGroups(groups, 'lot 10').map((group) => group.lots.map((lot) => lot.id)), [['a10']]);
  assert.deepEqual(filterOutstandingAddLotGroups(groups, '4 pine').map((group) => group.name), ['Beta Farms']);
  assert.deepEqual(filterOutstandingAddLotGroups(groups, 'beta').map((group) => group.lots.map((lot) => lot.name)), [['Lot 4']]);
  assert.deepEqual(filterOutstandingAddLotGroups(groups, 'nope'), []);

  const markup = outstandingAddLotPickerMarkup(groups, { selectedId: 'a2', query: '' });
  assert.match(markup, /role="group" aria-label="Alpha Ridge"/);
  assert.match(markup, /class="my-outstanding-lot-group-label"/);
  assert.match(markup, /Select all in Alpha Ridge/);
  assert.match(markup, />Alpha Ridge</);
  assert.match(markup, /data-add-lot="a2" value="a2" checked/);
  assert.match(markup, /data-add-lot="a10" value="a10">/);
  assert.match(markup, /2 Oak/);
  assert.doesNotMatch(markup, /Gamma Creek/);
  assert.doesNotMatch(markup, /Lot 9/);

  const escaped = outstandingAddLotPickerMarkup(
    [{ id: 'x', name: '<img alt="x">', lots: [{ id: 'bad"id', name: '<b>Lot</b>', address: '' }] }],
    { selectedId: '' }
  );
  assert.doesNotMatch(escaped, /<img/);
  assert.match(escaped, /&lt;b&gt;Lot&lt;\/b&gt;/);
  assert.match(escaped, /data-add-lot="bad&quot;id"/);
});

test('My Items offers + Add only on lots the user may add to', () => {
  const { myOutstandingGroups, myOutstandingMarkup } = queueApi();
  const groups = myOutstandingGroups(
    [
      { item: { id: '1', lot_id: 'a2', description: 'Paint', status: 'open' }, mode: 'open' },
      { item: { id: '2', lot_id: 'g9', description: 'Door', status: 'open' }, mode: 'open' }
    ],
    {
      lotById: (id) => ({ a2: { id: 'a2', subdivision_id: 'alpha', lot_name: 'Lot 2' }, g9: { id: 'g9', subdivision_id: 'gamma', lot_name: 'Lot 9' } }[id]),
      subdivisionById: (id) => subdivisions.find((row) => row.id === id)
    }
  );
  const markup = myOutstandingMarkup(groups, { canAddLot: (id) => id === 'a2' });
  assert.match(markup, /data-my-add-lot="a2"/);
  assert.match(markup, />\+ Add</);
  assert.doesNotMatch(markup, /data-my-add-lot="g9"/);
  const plain = myOutstandingMarkup(groups);
  assert.doesNotMatch(plain, /data-my-add-lot/);
});

test('route to can include the superintendent without replacing Punchout', () => {
  const { outstandingAssigneeOptions } = addApi();
  const people = [
    { user_id: 'punch-1', name: 'Alex Punchout' },
    { user_id: 'super-1', name: 'Sam Superintendent' }
  ];
  const normal = outstandingAssigneeOptions(people, { selfUserId: 'super-1' });
  assert.deepEqual(normal.options.map((option) => option.label), [
    'All Punchout people for this subdivision',
    'Me (Superintendent)',
    'Alex Punchout'
  ]);
  assert.equal(normal.options.filter((option) => option.value === 'super-1').length, 1);
  assert.equal(normal.value, 'punch-1');

  const forMe = outstandingAssigneeOptions(people, { selfUserId: 'super-1', preferSelf: true });
  assert.equal(forMe.value, 'super-1');

  const punchoutOnly = outstandingAssigneeOptions([{ user_id: 'punch-1', name: 'Alex Punchout' }], {});
  assert.equal(punchoutOnly.options.some((option) => option.label === 'Me (Superintendent)'), false);
  assert.equal(punchoutOnly.value, 'punch-1');
});

test('a self-assigned item is the superintendent\'s own to-do', () => {
  const { myOutstandingGroups, myOutstandingMarkup } = queueApi();
  const statusStart = html.indexOf('function outstandingItemStatus(item){');
  const queueStart = html.indexOf('function myOutstandingQueue(');
  const queueEnd = html.indexOf('function myOutstandingGroups(');
  const { myOutstandingQueue } = new Function(
    `${html.slice(statusStart, html.indexOf('function outstandingCounts(list){'))}\n${html.slice(queueStart, queueEnd)}\nreturn {myOutstandingQueue};`
  )();
  const queue = myOutstandingQueue(
    [
      { id: 'mine', lot_id: 'a2', status: 'open', description: 'Order the mailbox', assigned_to: 'super-1' },
      { id: 'theirs', lot_id: 'a2', status: 'open', description: 'Fix the soffit', assigned_to: 'punch-1' }
    ],
    {
      userId: 'super-1',
      roles: [{ subdivision_id: 'alpha', role: 'superintendent', user_id: 'super-1' }],
      subdivisionForLotId: () => 'alpha'
    }
  );
  assert.equal(queue.find((entry) => entry.item.id === 'mine').mode, 'mine');
  assert.equal(queue.find((entry) => entry.item.id === 'theirs').mode, 'open');
  const groups = myOutstandingGroups(queue, {
    lotById: () => ({ id: 'a2', subdivision_id: 'alpha', lot_name: 'Lot 2' }),
    subdivisionById: () => ({ id: 'alpha', name: 'Alpha Ridge' })
  });
  const markup = myOutstandingMarkup(groups, {
    canAddLot: () => true,
    canAddForMe: (id) => id === 'a2'
  });
  assert.match(markup, /class="card my-outstanding-card mine"/);
  assert.match(markup, /Your item/);
  assert.match(markup, /Assigned to you \(Superintendent\)/);
  assert.match(markup, />Yours</);
  assert.match(markup, /data-my-done="mine"/);
  assert.match(markup, />Mark Done \+ Photo</);
  assert.doesNotMatch(markup, /data-my-verify="mine"/);
  assert.match(markup, /data-my-add-for-me="a2"/);
  assert.match(markup, />For me</);
});

test('self-assign needs the reviewed trigger change and stays off the vendor portal', () => {
  const migration = fs.readFileSync(
    new URL('../supabase/migrations/20261207210000_superintendent_self_outstanding.sql', import.meta.url),
    'utf8'
  );
  assert.match(migration, /Do not run supabase db push/);
  assert.match(migration, /Assignee must be Punchout or the superintendent for this subdivision/);
  assert.match(migration, /Only Punchout or the assigned superintendent can mark this item done/);
  assert.match(migration, /A photo is required to mark this outstanding item done/);
  assert.match(migration, /new\.status := 'verified'/);
  assert.match(migration, /if not coalesce\(v_self, false\) then/);
  assert.match(migration, /bowenbuilder_queue_outstanding_push\('created', new\.id\)/);
  assert.doesNotMatch(migration, /alter table/);
  assert.doesNotMatch(migration, /create table/);
  assert.match(html, /Me \(Superintendent\)/);
  assert.match(html, /id="myOutstandingAddForMe" class="secondary hidden"/);
  const portal = html.slice(html.indexOf('id="portalAppView"'), html.indexOf('<section id="app"'));
  assert.doesNotMatch(portal, /myOutstandingAddForMe|data-my-done|Me \(Superintendent\)/);
});

test('My Items adds through the lot-page save path and stays off the vendor portal', () => {
  const form = html.slice(html.indexOf('id="myOutstandingView"'), html.indexOf('id="settingsView"'));
  assert.match(form, /id="myOutstandingAddToggle" class="primary hidden"/);
  assert.match(form, />Add outstanding item</);
  assert.match(form, /id="myOutstandingLotSearch"/);
  assert.match(form, /id="myOutstandingTrade"/);
  assert.match(form, /id="myOutstandingAssignee"/);
  assert.match(form, /id="myOutstandingDue"/);
  assert.match(form, /id="myOutstandingText"/);
  const portal = html.slice(html.indexOf('id="portalAppView"'), html.indexOf('<section id="app"'));
  assert.doesNotMatch(portal, /myOutstandingAdd|data-my-add-lot|myOutstandingLotPicker/);
  const saveStart = html.indexOf('async function submitOutstandingItem(');
  const saveEnd = html.indexOf('async function markOutstandingDone(');
  const save = html.slice(saveStart, saveEnd);
  assert.match(save, /bowenbuilder_add_outstanding_item/);
  assert.match(save, /p_lot_id:lotId/);
  assert.match(save, /async function saveOutstanding/);
  assert.match(save, /async function saveMyOutstanding/);
  assert.match(save, /lotIds:myOutstandingAddLotIds/);
  assert.match(save, /outstandingDialogLotIds/);
  assert.match(save, /outstandingAddProgressText/);
  assert.doesNotMatch(html, /create table public\.outstanding_items/);
});
