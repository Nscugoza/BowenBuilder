import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const separateList = fs.readFileSync(
  new URL('../supabase/migrations/20261207190000_separate_outstanding_items.sql', import.meta.url),
  'utf8'
);

function queueApi() {
  const statusStart = html.indexOf('function outstandingItemStatus(item){');
  const statusEnd = html.indexOf('function outstandingCounts(list){');
  const start = html.indexOf('function myOutstandingQueue(');
  const end = html.indexOf('function renderMyOutstanding(');
  assert.ok(statusStart !== -1 && statusEnd > statusStart);
  assert.ok(start !== -1 && end > start);
  return new Function(
    `${html.slice(statusStart, statusEnd)}\n${html.slice(start, end)}\nreturn {myOutstandingQueue, myOutstandingGroups, myOutstandingMarkup};`
  )();
}

const lots = {
  a1: { id: 'a1', subdivision_id: 'alpha', lot_name: 'Lot 2' },
  a2: { id: 'a2', subdivision_id: 'alpha', lot_name: 'Lot 1' },
  b1: { id: 'b1', subdivision_id: 'beta', lot_name: 'Lot 4' }
};
const subdivisions = {
  alpha: { id: 'alpha', name: 'Alpha Ridge' },
  beta: { id: 'beta', name: 'Beta Farms' }
};
const subdivisionForLotId = (lotId) => lots[lotId]?.subdivision_id || null;

function item(id, lotId, status, assignedTo) {
  return {
    id,
    lot_id: lotId,
    status,
    description: `Item ${id}`,
    assigned_to: assignedTo || null,
    trade_category: status === 'done' ? 'Paint' : ''
  };
}

test('a superintendent sees every open item in their subdivisions and done items once', () => {
  const { myOutstandingQueue } = queueApi();
  const items = [
    item('open-mine', 'a1', 'open', 'super-1'),
    item('open-other', 'a2', 'open', 'punch-9'),
    item('open-unassigned', 'a1', 'open', null),
    item('open-elsewhere', 'b1', 'open', null),
    item('done-alpha', 'a2', 'done', 'punch-9'),
    item('verified-alpha', 'a1', 'verified', 'punch-9')
  ];
  const roles = [
    { subdivision_id: 'alpha', role: 'superintendent', user_id: 'super-1' },
    { subdivision_id: 'alpha', role: 'punchout', user_id: 'super-1' }
  ];
  const queue = myOutstandingQueue(items, {
    userId: 'super-1',
    roles,
    subdivisionForLotId
  });
  assert.deepEqual(queue.map((entry) => entry.item.id).sort(), [
    'done-alpha',
    'open-mine',
    'open-other',
    'open-unassigned'
  ]);
  assert.equal(queue.filter((entry) => entry.item.id === 'open-mine').length, 1);
  assert.equal(queue.find((entry) => entry.item.id === 'done-alpha').mode, 'verify');
  assert.equal(queue.find((entry) => entry.item.id === 'open-mine').mode, 'mine');
  assert.equal(queue.find((entry) => entry.item.id === 'open-other').mode, 'open');
  assert.equal(queue.find((entry) => entry.item.id === 'open-unassigned').mode, 'open');
  assert.equal(queue.some((entry) => entry.item.id === 'verified-alpha'), false);
  assert.equal(queue.some((entry) => entry.item.id === 'open-elsewhere'), false);
});

test('punchout still sees only routed open items, not another subdivision or done items', () => {
  const { myOutstandingQueue } = queueApi();
  const items = [
    item('mine', 'b1', 'open', 'punch-1'),
    item('pool', 'b1', 'open', null),
    item('someone-else', 'b1', 'open', 'punch-2'),
    item('done', 'b1', 'done', 'punch-1'),
    item('other-sub', 'a1', 'open', null)
  ];
  const queue = myOutstandingQueue(items, {
    userId: 'punch-1',
    roles: [{ subdivision_id: 'beta', role: 'punchout', user_id: 'punch-1' }],
    subdivisionForLotId
  });
  assert.deepEqual(queue.map((entry) => entry.item.id).sort(), ['mine', 'pool']);
  assert.ok(queue.every((entry) => entry.mode === 'open'));
});

test('someone with no staff role, including a vendor, gets an empty My Items queue', () => {
  const { myOutstandingQueue } = queueApi();
  const items = [item('open-1', 'a1', 'open', null), item('done-1', 'a1', 'done', null)];
  const queue = myOutstandingQueue(items, {
    userId: 'vendor-1',
    roles: [],
    subdivisionForLotId
  });
  assert.deepEqual(queue, []);
});

test('My Items groups by subdivision and lot and highlights verification', () => {
  const { myOutstandingQueue, myOutstandingGroups, myOutstandingMarkup } = queueApi();
  const items = [
    item('z-open', 'a1', 'open', 'punch-9'),
    item('a-done', 'a2', 'done', 'punch-9'),
    item('b-open', 'b1', 'open', null)
  ];
  const queue = myOutstandingQueue(items, {
    userId: 'super-1',
    roles: [
      { subdivision_id: 'alpha', role: 'superintendent', user_id: 'super-1' },
      { subdivision_id: 'beta', role: 'superintendent', user_id: 'super-1' }
    ],
    subdivisionForLotId
  });
  const groups = myOutstandingGroups(queue, {
    lotById: (id) => lots[id],
    subdivisionById: (id) => subdivisions[id]
  });
  assert.deepEqual(groups.map((group) => group.name), ['Alpha Ridge', 'Beta Farms']);
  assert.deepEqual(groups[0].lots.map((lot) => lot.name), ['Lot 1', 'Lot 2']);
  assert.equal(groups[0].lots[0].items[0].mode, 'verify');
  const markup = myOutstandingMarkup(groups);
  assert.match(markup, /Alpha Ridge/);
  assert.match(markup, /Lot 1/);
  assert.match(markup, /class="card my-outstanding-card awaiting-verify"/);
  assert.match(markup, /Waiting on superintendent verification/);
  assert.match(markup, /data-my-verify="a-done"/);
  assert.match(markup, />Verify</);
  assert.match(markup, /data-my-return="a-done"/);
  assert.match(markup, />Return</);
  assert.equal(markup.match(/data-my-verify="a-done"/g).length, 1);
  assert.doesNotMatch(markup, /data-my-verify="z-open"/);
});

test('the vendor portal does not show outstanding items or Settings', () => {
  const portal = html.slice(html.indexOf('id="portalAppView"'), html.indexOf('<section id="app"'));
  assert.doesNotMatch(portal, /myOutstanding|data-my-verify|data-view="settings"|outstanding_items/);
  assert.match(separateList, /bowenbuilder_can_view_outstanding/);
  assert.match(separateList, /bowenbuilder_is_subdivision_superintendent/);
  assert.match(separateList, /bowenbuilder_is_staff/);
  assert.match(html, /from\('outstanding_items'\)/);
  assert.match(html, /bowenbuilder_verify_outstanding_item/);
  assert.match(html, /bowenbuilder_return_outstanding_item/);
  assert.doesNotMatch(html, /create table public\.outstanding_items/);
});
