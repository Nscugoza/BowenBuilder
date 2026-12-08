import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const worker = fs.readFileSync(new URL('../sw.js', import.meta.url), 'utf8');
const migration = fs.readFileSync(
  new URL('../supabase/migrations/20261208171000_punchout_edit_own_outstanding_items.sql', import.meta.url),
  'utf8'
);

function slice(startText, endText) {
  const start = html.indexOf(startText);
  const end = html.indexOf(endText, start + startText.length);
  assert.ok(start !== -1 && end > start, `missing slice ${startText}`);
  return html.slice(start, end);
}

function api() {
  const status = slice('function outstandingItemStatus(item){', 'function outstandingCounts(list){');
  const source = slice('function canDeleteOutstanding(', 'function myOutstandingMarkup(');
  const markupSource = slice('function myOutstandingGroups(', 'function outstandingAddLotGroups(');
  return new Function(
    `${status}\n${source}\n${markupSource}\nreturn {canDeleteOutstanding, canEditOutstanding, outstandingEditAssigneeAllowed, myItemSwipeGesture, myOutstandingMarkup};`
  )();
}

const roles = [
  { subdivision_id: 'alpha', role: 'superintendent', user_id: 'super-1' },
  { subdivision_id: 'alpha', role: 'punchout', user_id: 'punch-1' },
  { subdivision_id: 'beta', role: 'punchout', user_id: 'punch-1' }
];
const ctx = { roles, subdivisionForLotId: () => 'alpha' };

function groupsFor(items) {
  return [{
    id: 'alpha',
    name: 'Alpha Ridge',
    lots: [{ id: 'a2', name: 'Lot 2', items }]
  }];
}

test('Punchout can edit only an item they created, and still cannot delete', () => {
  const { canEditOutstanding, canDeleteOutstanding } = api();
  const own = { id: 'own', lot_id: 'a2', status: 'open', created_by: 'punch-1', assigned_to: 'punch-1' };
  const theirs = { id: 'theirs', lot_id: 'a2', status: 'open', created_by: 'super-1', assigned_to: 'punch-1' };
  const blank = { id: 'blank', lot_id: 'a2', status: 'done', created_by: null, assigned_to: 'punch-1' };
  assert.equal(canEditOutstanding(own, { ...ctx, userId: 'punch-1', admin: false }), true);
  assert.equal(canDeleteOutstanding(own, { ...ctx, userId: 'punch-1', admin: false }), false);
  assert.equal(canEditOutstanding(theirs, { ...ctx, userId: 'punch-1', admin: false }), false);
  assert.equal(canEditOutstanding(blank, { ...ctx, userId: 'punch-1', admin: false }), false);
  assert.equal(canEditOutstanding(own, { ...ctx, userId: 'punch-1', admin: false, subdivisionForLotId: () => 'other' }), false);
  assert.equal(canEditOutstanding({ ...own, status: 'verified' }, { ...ctx, userId: 'punch-1', admin: false }), true);
  assert.equal(canEditOutstanding(theirs, { ...ctx, userId: 'super-1', admin: false }), true);
  assert.equal(canDeleteOutstanding(theirs, { ...ctx, userId: 'super-1', admin: false }), true);
  assert.equal(canEditOutstanding(theirs, { ...ctx, userId: 'admin-1', admin: true }), true);
  assert.equal(canDeleteOutstanding(own, { ...ctx, userId: 'admin-1', admin: true }), true);
  assert.equal(canEditOutstanding(own, { ...ctx, userId: 'vendor-1', admin: false }), false);
  assert.equal(canDeleteOutstanding(own, { ...ctx, userId: 'vendor-1', admin: false }), false);
});

test('the menu is Edit for Punchout and Edit plus swipe-to-delete for a superintendent', () => {
  const { myOutstandingMarkup } = api();
  const own = { id: 'own', lot_id: 'a2', description: 'Paint the porch', status: 'open', created_by: 'punch-1' };
  const theirs = { id: 'theirs', lot_id: 'a2', description: 'Fix the mailbox', status: 'open', created_by: 'super-1' };
  const items = [
    { item: own, mode: 'open' },
    { item: theirs, mode: 'open' }
  ];
  const punchout = myOutstandingMarkup(groupsFor(items), {
    canEdit: (item) => item.id === 'own',
    canDelete: () => false,
    canComplete: () => true
  });
  assert.match(punchout, /data-my-menu="own"/);
  assert.match(punchout, /aria-label="Item actions"/);
  assert.doesNotMatch(punchout, /data-my-swipe/);
  assert.doesNotMatch(punchout, /data-my-swipe-delete/);
  assert.doesNotMatch(punchout, />Delete</);
  assert.doesNotMatch(punchout, /data-my-menu="theirs"/);
  assert.match(punchout, /data-my-item="theirs"/);
  assert.match(punchout, /data-my-done="own"/);
  assert.match(punchout, /data-my-open-lot="a2"/);

  const superintendent = myOutstandingMarkup(groupsFor(items), {
    canEdit: () => true,
    canDelete: () => true
  });
  assert.match(superintendent, /data-my-swipe="own"/);
  assert.match(superintendent, /data-my-swipe-delete="own"/);
  assert.match(superintendent, /data-my-menu="theirs"/);
  assert.match(superintendent, /tabindex="-1"/);
  assert.match(superintendent, /aria-hidden="true"/);
  assert.doesNotMatch(superintendent, /data-my-edit=/);
  assert.doesNotMatch(superintendent, /data-my-delete=/);

  assert.match(html, /id="myItemActionMenu"/);
  assert.match(html, /data-my-menu-action="edit"/);
  assert.match(html, /data-my-menu-action="delete"/);
  assert.match(html, /outstandingDeleteAllowed/);
  assert.match(html, /touch-action:pan-y/);
  assert.match(html, /translateX\(-88px\)/);
  const portal = html.slice(html.indexOf('id="portalAppView"'), html.indexOf('<section id="app"'));
  assert.doesNotMatch(portal, /myItemActionMenu|data-my-menu|data-my-swipe/);
  const lotOutstanding = html.slice(
    html.indexOf('return `<div class="punchout-card ${status'),
    html.indexOf('return `<div class="punchout-card ${p.completed')
  );
  assert.doesNotMatch(lotOutstanding, /data-my-menu|my-item-swipe/);
});

test('a vertical move keeps scrolling and a left swipe is what reveals Delete', () => {
  const { myItemSwipeGesture } = api();
  const start = { startX: 200, startY: 100, committed: false, revealed: false, width: 88 };
  const vertical = myItemSwipeGesture(start, { x: 206, y: 140, phase: 'move' });
  assert.equal(vertical.scrolled, true);
  assert.equal(vertical.tracking, false);
  assert.equal(vertical.offset, null);
  assert.equal(vertical.suppressClick, false);

  const wobble = myItemSwipeGesture(start, { x: 188, y: 104, phase: 'move' });
  assert.equal(wobble.committed, false);
  assert.equal(wobble.tracking, true);
  assert.equal(wobble.offset, null);

  const drag = myItemSwipeGesture(start, { x: 150, y: 108, phase: 'move' });
  assert.equal(drag.committed, true);
  assert.equal(drag.offset, -50);
  const opened = myItemSwipeGesture(
    { ...start, committed: true },
    { x: 140, y: 106, phase: 'end' }
  );
  assert.equal(opened.reveal, true);
  assert.equal(opened.suppressClick, true);

  const short = myItemSwipeGesture(
    { ...start, committed: true },
    { x: 170, y: 102, phase: 'end' }
  );
  assert.equal(short.reveal, false);
  assert.equal(short.suppressClick, true);

  const tap = myItemSwipeGesture(start, { x: 202, y: 101, phase: 'end' });
  assert.equal(tap.reveal, false);
  assert.equal(tap.suppressClick, false);

  const close = myItemSwipeGesture(
    { startX: 80, startY: 40, committed: true, revealed: true, width: 88 },
    { x: 150, y: 42, phase: 'end' }
  );
  assert.equal(close.reveal, false);
});

test('a Punchout edit cannot assign someone outside Punchout or the superintendent', () => {
  const { outstandingEditAssigneeAllowed } = api();
  const base = { subdivisionId: 'alpha', previousAssignedTo: 'punch-1', roles };
  assert.equal(outstandingEditAssigneeAllowed('punch-1', base), true);
  assert.equal(outstandingEditAssigneeAllowed('', base), true);
  assert.equal(outstandingEditAssigneeAllowed(null, base), true);
  assert.equal(outstandingEditAssigneeAllowed('super-1', base), true);
  assert.equal(outstandingEditAssigneeAllowed('vendor-1', base), false);
  assert.equal(outstandingEditAssigneeAllowed('punch-2', base), false);
  assert.equal(outstandingEditAssigneeAllowed('vendor-1', { ...base, previousAssignedTo: 'vendor-1' }), true);
  assert.equal(outstandingEditAssigneeAllowed('punch-1', { ...base, subdivisionId: 'beta' }), true);
  assert.equal(outstandingEditAssigneeAllowed('super-1', { ...base, subdivisionId: 'beta' }), false);

  const edit = slice('async function saveMyOutstandingEdit(', 'function closeMyOutstandingDelete(');
  assert.match(edit, /outstandingEditAssigneeAllowed/);
  assert.match(edit, /assigned_to:nextAssignee\|\|null/);
  assert.doesNotMatch(edit, /status:/);
  const remove = slice('async function confirmMyOutstandingDelete(', 'function outstandingDonePhotoInput(');
  assert.match(remove, /outstandingDeleteAllowed/);
  assert.match(remove, /outstanding_items'\)\.delete/);
  assert.match(remove, /outstanding-photos'\)\.remove/);
});

test('the Punchout edit migration is present and not applied from this repo', () => {
  assert.match(migration, /Do not run supabase db push/);
  assert.match(migration, /not applied from this repo/);
  assert.match(migration, /create or replace function public\.bowenbuilder_outstanding_before_write/);
  assert.match(migration, /bowenbuilder_is_subdivision_punchout\(v_subdivision\)/);
  assert.match(migration, /old\.created_by is not null/);
  assert.match(migration, /old\.created_by = \(select auth\.uid\(\)\)/);
  assert.match(migration, /Only the subdivision superintendent can edit this outstanding item/);
  assert.match(migration, /Change the item details separately from its status/);
  assert.match(migration, /new\.status := old\.status/);
  assert.match(migration, /This outstanding item stays on its lot/);
  assert.match(migration, /Assignee must be Punchout or the superintendent for this subdivision/);
  assert.match(migration, /Only the subdivision superintendent can send this item back/);
  assert.match(migration, /Only Punchout or the assigned superintendent can mark this item done/);
  assert.match(migration, /A photo is required to mark this outstanding item done/);
  assert.match(migration, /Only the subdivision superintendent can verify an outstanding item/);
  assert.match(migration, /revoke all on function public\.bowenbuilder_outstanding_before_write\(\) from public, anon, authenticated/);
  assert.doesNotMatch(migration, /create policy/);
  assert.doesNotMatch(migration, /drop policy/);
  assert.doesNotMatch(migration, /alter table/);
  assert.doesNotMatch(migration, /create table/);
  assert.match(html, /<meta name="bowenbuilder-version" content="6\.8">/);
  assert.match(html, /const BOWENBUILDER_VERSION='6\.8'/);
  assert.match(worker, /const VERSION = '6\.8'/);
});
