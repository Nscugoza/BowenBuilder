import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const worker = fs.readFileSync(new URL('../sw.js', import.meta.url), 'utf8');
const migration = fs.readFileSync(
  new URL('../supabase/migrations/20261207231500_skip_punchout_created_outstanding_push.sql', import.meta.url),
  'utf8'
);

function slice(startText, endText) {
  const start = html.indexOf(startText);
  const end = html.indexOf(endText, start + startText.length);
  assert.ok(start !== -1 && end > start, `missing slice ${startText}`);
  return html.slice(start, end);
}

function addApi() {
  const source = slice('function outstandingAddLotGroups(', 'function renderMyOutstanding(');
  return new Function(
    `${source}\nreturn {outstandingAddLotPickerMarkup, outstandingSharedAssignees, outstandingAssigneeCovers, outstandingAssigneeKeep, outstandingAssigneeNote, outstandingAddProgressText, outstandingAddResultText, outstandingLotSelection, outstandingAddChosenText, normalizeOutstandingLotIds, subdivisionsForSelectedLots};`
  )();
}

function doneApi() {
  const status = slice('function outstandingItemStatus(item){', 'function outstandingCounts(list){');
  const source = slice('function canMarkOutstandingDone(', 'function myOutstandingMarkup(');
  return new Function(`${status}\n${source}\nreturn {canMarkOutstandingDone, myOutstandingMarkup: null};`)();
}

function markupApi() {
  const status = slice('function outstandingItemStatus(item){', 'function outstandingCounts(list){');
  const source = slice('function myOutstandingGroups(', 'function outstandingAddLotGroups(');
  return new Function(`${status}\n${source}\nreturn {myOutstandingMarkup};`)();
}

function linkApi() {
  const source = slice('function myItemsDeepLink(', 'function openOutstandingDeepLink(');
  return new Function(`${source}\nreturn {myItemsDeepLink};`)();
}

const subdivisions = [
  { id: 'alpha', name: 'Alpha Ridge' },
  { id: 'beta', name: 'Beta Farms' }
];

test('Punchout, the assigned superintendent, and an admin can mark an open item done', () => {
  const { canMarkOutstandingDone } = doneApi();
  const open = { id: 'item-1', lot_id: 'a2', status: 'open', assigned_to: 'punch-1' };
  const roles = [
    { subdivision_id: 'alpha', role: 'punchout', user_id: 'punch-1' },
    { subdivision_id: 'alpha', role: 'superintendent', user_id: 'super-1' }
  ];
  const ctx = { roles, subdivisionForLotId: () => 'alpha' };
  assert.equal(canMarkOutstandingDone(open, { ...ctx, userId: 'punch-1', admin: false }), true);
  assert.equal(canMarkOutstandingDone(open, { ...ctx, userId: 'super-1', admin: false }), false);
  assert.equal(canMarkOutstandingDone(
    { ...open, assigned_to: 'super-1' },
    { ...ctx, userId: 'super-1', admin: false }
  ), true);
  assert.equal(canMarkOutstandingDone(open, { ...ctx, userId: 'admin-1', admin: true }), true);
  assert.equal(canMarkOutstandingDone(
    { ...open, status: 'done' },
    { ...ctx, userId: 'punch-1', admin: true }
  ), false);
  assert.equal(canMarkOutstandingDone(open, { ...ctx, userId: 'stranger', admin: false }), false);
});

test('My Items shows Mark Done + Photo for whoever is allowed to complete the item', () => {
  const { myOutstandingMarkup } = markupApi();
  const groups = [{
    id: 'alpha',
    name: 'Alpha Ridge',
    lots: [{
      id: 'a2',
      name: 'Lot 2',
      items: [
        { item: { id: 'open-1', lot_id: 'a2', description: 'Paint', status: 'open' }, mode: 'open' },
        { item: { id: 'mine-1', lot_id: 'a2', description: 'Mailbox', status: 'open' }, mode: 'mine' },
        { item: { id: 'wait-1', lot_id: 'a2', description: 'Door', status: 'done' }, mode: 'verify' }
      ]
    }]
  }];
  const markup = myOutstandingMarkup(groups, {
    canComplete: (item) => item.id === 'open-1' || item.id === 'mine-1'
  });
  assert.match(markup, /data-my-done="open-1"/);
  assert.match(markup, /data-my-done="mine-1"/);
  assert.doesNotMatch(markup, /data-my-done="wait-1"/);
  assert.match(markup, /data-my-item="open-1"/);
  const portal = html.slice(html.indexOf('id="portalAppView"'), html.indexOf('<section id="app"'));
  assert.doesNotMatch(portal, /data-my-done|outstandingLotPicker|Mark Done \+ Photo/);
});

test('Mark Done uses one photo path for My Items and the lot page', () => {
  const done = slice('function outstandingDonePhotoInput(', 'function subdivisionForLot(');
  assert.match(done, /accept='image\/\*'/);
  assert.match(done, /setAttribute\('capture','environment'\)/);
  assert.match(done, /iPhone\|iPad\|iPod\|Android/);
  assert.match(done, /pointer: coarse/);
  assert.match(done, /Uploading photo…/);
  assert.match(done, /Marking done…/);
  assert.match(done, /from\('outstanding-photos'\)\.upload/);
  assert.match(done, /completion-\$\{fileId\}/);
  assert.match(done, /from\('outstanding_photos'\)\.insert/);
  assert.match(done, /update\(\{status:'done'\}\)/);
  assert.match(done, /canMarkOutstandingDone/);
  assert.match(html, /data-outstanding-done/);
  assert.match(html, /data-my-done/);
  const calls = html.split('markOutstandingDone(').length - 1;
  assert.ok(calls >= 3);
});

test('the lot checklist is a searchable multi-select with select all in each subdivision', () => {
  const api = addApi();
  const groups = [
    { id: 'alpha', name: 'Alpha Ridge', lots: [
      { id: 'a2', name: 'Lot 2', address: '2 Oak' },
      { id: 'a10', name: 'Lot 10', address: '10 Oak' }
    ] },
    { id: 'beta', name: 'Beta Farms', lots: [{ id: 'b4', name: 'Lot 4', address: '4 Pine' }] }
  ];
  const markup = api.outstandingAddLotPickerMarkup(groups, { selectedIds: ['a2', 'a10', 'b4'] });
  assert.match(markup, /data-add-subdivision="alpha"[^>]*checked/);
  assert.match(markup, /aria-label="Select all in Alpha Ridge"/);
  assert.match(markup, /data-add-subdivision="beta"[^>]*checked/);
  assert.match(markup, /data-add-lot="a2" value="a2" checked/);
  assert.match(markup, /data-add-lot="b4" value="b4" checked/);
  assert.equal(
    api.outstandingAddChosenText(groups, ['a2', 'b4']),
    '2 lots selected: Lot 2, Lot 4'
  );
  assert.deepEqual(
    api.outstandingLotSelection(['a2'], { subdivisionLotIds: ['a2', 'a10'], subdivisionChecked: true }),
    ['a2', 'a10']
  );
  assert.deepEqual(
    api.outstandingLotSelection(['a2', 'a10', 'b4'], { lotId: 'a10', checked: false }),
    ['a2', 'b4']
  );
  assert.deepEqual(api.normalizeOutstandingLotIds(groups, ['a2', 'nope', 'a2']), ['a2']);
  assert.deepEqual(api.subdivisionsForSelectedLots(groups, ['a2', 'b4']), ['alpha', 'beta']);
});

test('an assignee must cover every selected subdivision', () => {
  const api = addApi();
  const people = {
    alpha: [
      { user_id: 'punch-1', name: 'Alex Punchout' },
      { user_id: 'punch-2', name: 'Blair Punchout' }
    ],
    beta: [
      { user_id: 'punch-1', name: 'Alex Punchout' }
    ]
  };
  const both = api.outstandingSharedAssignees(['alpha', 'beta'], people, {
    selfUserId: 'super-1',
    superintendentIds: ['alpha']
  });
  assert.equal(both.selfOk, false);
  assert.deepEqual(both.people.map((person) => person.user_id), ['punch-1']);

  const one = api.outstandingSharedAssignees(['alpha'], people, {
    selfUserId: 'super-1',
    superintendentIds: ['alpha']
  });
  assert.equal(one.selfOk, true);
  assert.deepEqual(one.people.map((person) => person.name), ['Alex Punchout', 'Blair Punchout']);

  const blocked = api.outstandingAssigneeCovers('punch-2', ['alpha', 'beta'], {
    peopleBySubdivision: people,
    selfUserId: 'super-1',
    superintendentIds: ['alpha']
  });
  assert.equal(blocked.ok, false);
  assert.match(blocked.message, /every selected subdivision/);

  const allPunchout = api.outstandingAssigneeCovers('', ['alpha', 'beta'], {
    peopleBySubdivision: people,
    selfUserId: 'super-1',
    superintendentIds: ['alpha']
  });
  assert.equal(allPunchout.ok, true);

  const selfBlocked = api.outstandingAssigneeCovers('super-1', ['alpha', 'beta'], {
    peopleBySubdivision: people,
    selfUserId: 'super-1',
    superintendentIds: ['alpha']
  });
  assert.equal(selfBlocked.ok, false);
  assert.match(selfBlocked.message, /superintendent for every selected subdivision/);

  const kept = api.outstandingAssigneeKeep('punch-2', {
    options: [{ value: '' }, { value: 'punch-1' }],
    value: ''
  });
  assert.equal(kept.reset, true);
  assert.equal(kept.value, '');
  assert.match(api.outstandingAssigneeNote({ subdivisionCount: 2, reset: true, personName: 'Blair Punchout' }), /Blair Punchout/);
  assert.match(api.outstandingAssigneeNote({ subdivisionCount: 2 }), /more than one subdivision/);
  assert.equal(api.outstandingAddProgressText(3, 5), 'Adding 3 of 5');
  assert.equal(api.outstandingAddProgressText(1, 1), 'Saving...');

  const partial = api.outstandingAddResultText([
    { lotName: 'Lot 2 (Alpha Ridge)', ok: true },
    { lotName: 'Lot 4 (Beta Farms)', ok: false, message: 'Lot not found' },
    { lotName: 'Lot 10 (Alpha Ridge)', ok: true }
  ]);
  assert.equal(partial.status, 'partial');
  assert.match(partial.summary, /Added 2 of 3/);
  assert.match(partial.summary, /saved lots stay on the list/);
  assert.deepEqual(partial.failures, [{ lotName: 'Lot 4 (Beta Farms)', message: 'Lot not found' }]);
});

test('a notification tap opens My Items, including a deep link on load', () => {
  const { myItemsDeepLink } = linkApi();
  assert.deepEqual(myItemsDeepLink('?tab=my-items&item=abc', ''), { itemId: 'abc' });
  assert.deepEqual(myItemsDeepLink('', '#my-items'), { itemId: '' });
  assert.deepEqual(myItemsDeepLink('?my_items=1&open_item=row-1', ''), { itemId: 'row-1' });
  assert.equal(myItemsDeepLink('?open_lot=lot-1&open_item=row-1', ''), null);
  assert.match(html, /bowenbuilder-open-my-items/);
  assert.match(html, /focusMyOutstandingItem/);

  const clickStart = worker.indexOf('function myItemsUrl(');
  const click = worker.slice(clickStart);
  assert.match(click, /tab',\s*'my-items'/);
  assert.match(click, /bowenbuilder-open-my-items/);
  assert.match(click, /openWindow/);
  assert.match(click, /navigate/);
  assert.match(click, /myItemsUrl\(itemId\)/);
  assert.doesNotMatch(click, /open_lot/);
  assert.doesNotMatch(click, /notification\.data\?\.url/);
});

test('only a superintendent or an admin gets Edit and Delete on My Items', () => {
  const status = slice('function outstandingItemStatus(item){', 'function outstandingCounts(list){');
  const source = slice('function canDeleteOutstanding(', 'function myOutstandingMarkup(');
  const markupSource = slice('function myOutstandingGroups(', 'function outstandingAddLotGroups(');
  const { canEditOutstanding } = new Function(`${status}\n${source}\nreturn {canEditOutstanding};`)();
  const { myOutstandingMarkup } = new Function(`${status}\n${markupSource}\nreturn {myOutstandingMarkup};`)();
  const roles = [
    { subdivision_id: 'alpha', role: 'superintendent', user_id: 'super-1' },
    { subdivision_id: 'alpha', role: 'punchout', user_id: 'punch-1' }
  ];
  const item = { id: 'item-1', lot_id: 'a2', status: 'open', assigned_to: 'punch-1' };
  const ctx = { roles, subdivisionForLotId: () => 'alpha' };
  assert.equal(canEditOutstanding(item, { ...ctx, userId: 'super-1', admin: false }), true);
  assert.equal(canEditOutstanding(item, { ...ctx, userId: 'punch-1', admin: false }), false);
  assert.equal(canEditOutstanding(item, { ...ctx, userId: 'admin-1', admin: true }), true);
  assert.equal(canEditOutstanding({ ...item, status: 'done' }, { ...ctx, userId: 'super-1' }), true);

  const groups = [{
    id: 'alpha',
    name: 'Alpha Ridge',
    lots: [{ id: 'a2', name: 'Lot 2', items: [{ item, mode: 'open' }] }]
  }];
  const hidden = myOutstandingMarkup(groups, { canEdit: () => false, canDelete: () => false, canComplete: () => true });
  assert.doesNotMatch(hidden, /data-my-menu/);
  assert.doesNotMatch(hidden, /data-my-swipe/);
  assert.doesNotMatch(hidden, /data-my-edit/);
  assert.doesNotMatch(hidden, /data-my-delete/);
  assert.match(hidden, /data-my-done="item-1"/);
  const shown = myOutstandingMarkup(groups, { canEdit: () => true, canDelete: () => true });
  assert.match(shown, /data-my-menu="item-1"/);
  assert.match(shown, /aria-label="Item actions"/);
  assert.match(shown, /data-my-swipe="item-1"/);
  assert.match(shown, /data-my-swipe-delete="item-1"/);
  assert.match(shown, />Delete</);
  assert.doesNotMatch(shown, /data-my-edit=/);
  assert.doesNotMatch(shown, /data-my-delete=/);

  const edit = slice('async function saveMyOutstandingEdit(', 'function closeMyOutstandingDelete(');
  assert.match(edit, /description:text/);
  assert.match(edit, /trade_category:/);
  assert.match(edit, /assigned_to:/);
  assert.match(edit, /due_on:/);
  assert.doesNotMatch(edit, /status:/);
  const remove = slice('async function confirmMyOutstandingDelete(', 'function outstandingDonePhotoInput(');
  assert.match(remove, /outstanding_items'\)\.delete/);
  assert.match(remove, /outstanding-photos'\)\.remove/);
  assert.match(html, /id="myOutstandingEditDialog"/);
  assert.match(html, /id="myOutstandingDeleteDialog"/);
  assert.match(html, /This removes the item and its photos/);
  const portal = html.slice(html.indexOf('id="portalAppView"'), html.indexOf('<section id="app"'));
  assert.doesNotMatch(portal, /data-my-edit|data-my-delete|myOutstandingEditDialog|myOutstandingDeleteDialog/);
});

test('the created push skips Punchout authors and is not applied from this repo', () => {
  assert.match(migration, /Do not run supabase db push/);
  assert.match(migration, /create or replace function public\.bowenbuilder_outstanding_notify/);
  assert.match(migration, /revoke all on function public\.bowenbuilder_outstanding_notify\(\) from public, anon, authenticated/);
  assert.match(migration, /v_creator_is_assignee/);
  assert.match(migration, /v_punchout_creator and not v_superintendent_creator/);
  assert.match(migration, /bowenbuilder_is_admin/);
  assert.match(migration, /bowenbuilder_queue_outstanding_push\('created', new\.id\)/);
  assert.match(migration, /bowenbuilder_queue_outstanding_push\('done', new\.id\)/);
  assert.match(migration, /new\.created_by = new\.assigned_to/);
  assert.doesNotMatch(migration, /alter table/);
  assert.doesNotMatch(migration, /create table/);
  assert.match(migration, /five lots/);
  assert.match(migration, /Only the subdivision superintendent can edit this outstanding item/);
  assert.match(migration, /Change the item details separately from its status/);
  assert.match(migration, /new\.status := old\.status/);
  assert.match(migration, /Assignee must be Punchout or the superintendent for this subdivision/);
  assert.match(migration, /Only Punchout or the assigned superintendent can mark this item done/);
  assert.match(migration, /A photo is required to mark this outstanding item done/);
  assert.match(migration, /create policy outstanding_items_delete/);
  assert.match(migration, /bowenbuilder_is_subdivision_superintendent/);
  assert.match(migration, /create policy outstanding_photos_delete/);
  assert.match(migration, /create policy outstanding_photo_delete/);
  assert.match(migration, /bowenbuilder_is_subdivision_punchout/);
  assert.match(migration, /revoke all on function public\.bowenbuilder_outstanding_before_write\(\) from public, anon, authenticated/);
  assert.doesNotMatch(migration, /alter table/);
  const edge = fs.readFileSync(
    new URL('../supabase/functions/outstanding-notify/index.ts', import.meta.url),
    'utf8'
  );
  assert.match(edge, /open_lot=/);
  assert.doesNotMatch(edge, /created_by/);
});
