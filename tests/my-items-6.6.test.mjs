import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');

function addApi() {
  const start = html.indexOf('function outstandingAddLotGroups(');
  const end = html.indexOf('function renderMyOutstanding(');
  assert.ok(start !== -1 && end > start);
  return new Function(
    `${html.slice(start, end)}\nreturn {outstandingAddLotGroups, filterOutstandingAddLotGroups, defaultOutstandingAddLotId, outstandingAddAssigneeSubdivision, outstandingAddLotPickerMarkup};`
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
  assert.match(markup, /class="my-outstanding-lot-group-label">Alpha Ridge</);
  assert.match(markup, /data-add-lot="a2" aria-selected="true"/);
  assert.match(markup, /data-add-lot="a10" aria-selected="false"/);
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
  assert.match(save, /lotId:currentLot/);
  assert.match(save, /lotId:myOutstandingAddLotId/);
  assert.doesNotMatch(html, /create table public\.outstanding_items/);
});
