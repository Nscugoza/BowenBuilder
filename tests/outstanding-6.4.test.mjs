import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const worker = fs.readFileSync(new URL('../sw.js', import.meta.url), 'utf8');
const migration = fs.readFileSync(
  new URL('../supabase/migrations/20261207160000_outstanding_items_push.sql', import.meta.url),
  'utf8'
);
const separateList = fs.readFileSync(
  new URL('../supabase/migrations/20261207190000_separate_outstanding_items.sql', import.meta.url),
  'utf8'
);
const edge = fs.readFileSync(
  new URL('../supabase/functions/outstanding-notify/index.ts', import.meta.url),
  'utf8'
);

function outstandingHelpers() {
  const start = html.indexOf('function outstandingItemStatus(item){');
  const end = html.indexOf('function outstandingCountText(counts, lots){');
  assert.ok(start !== -1 && end > start);
  const textEnd = html.indexOf('\nconst SB_URL', end);
  assert.ok(textEnd > end);
  return new Function(`${html.slice(start, textEnd)}\nreturn {outstandingItemStatus, outstandingCounts, outstandingCountText};`)();
}

test('version labels and the service worker agree on 7.7', () => {
  assert.match(html, /<meta name="bowenbuilder-version" content="7\.7">/);
  assert.match(html, /const BOWENBUILDER_VERSION='7\.7'/);
  assert.match(html, /id="bbBuildVersion"[^>]*>\s*BowenBuilder 7\.7\s*</);
  assert.match(worker, /const VERSION = '7\.7'/);
  assert.match(worker, /bowenbuilder-\$\{VERSION\}/);
  assert.match(html, /rebump/);
  assert.match(worker, /rebump/);
});

test('the page keeps a versioned service worker instead of unregistering every worker', () => {
  assert.doesNotMatch(html, /forceCurrentBowenBuilderBuild/);
  assert.match(html, /registerBowenBuilderServiceWorker/);
  assert.match(html, /serviceWorker\.register\('\/sw\.js'/);
  assert.match(worker, /addEventListener\('push'/);
  assert.match(worker, /addEventListener\('notificationclick'/);
  assert.match(worker, /cache: 'no-store'/);
  assert.match(html, /rel="manifest" href="\/manifest\.webmanifest"/);
  assert.match(html, /apple-mobile-web-app-title" content="BowenBuilder"/);
});

test('outstanding status keeps older completed items closed', () => {
  const { outstandingItemStatus, outstandingCounts, outstandingCountText } = outstandingHelpers();
  assert.equal(outstandingItemStatus({ completed: false }), 'open');
  assert.equal(outstandingItemStatus({ completed: true }), 'verified');
  assert.equal(outstandingItemStatus({ completed: true, status: 'done' }), 'done');
  assert.equal(outstandingItemStatus({ completed: true, status: 'verified' }), 'verified');
  assert.equal(outstandingItemStatus({ completed: false, status: 'open' }), 'open');
  const counts = outstandingCounts([
    { completed: false },
    { completed: true },
    { completed: true, status: 'done' }
  ]);
  assert.deepEqual(counts, { open: 1, awaiting: 1, verified: 1 });
  assert.equal(outstandingCountText(counts), '1 outstanding item\n1 waiting on your sign-off');
  assert.equal(outstandingCountText({ open: 0, awaiting: 0 }), '');
});

test('portal punchout and the lot checklist are still the existing paths', () => {
  assert.match(html, /bowenbuilder_portal_punchout/);
  assert.match(html, /checklist_items/);
  assert.match(html, /function portalRenderPunchout/);
  assert.doesNotMatch(migration, /alter table public\.lots/);
  assert.match(migration, /Does not change lots\.checklist_items/);
  assert.match(migration, /bowen_subdivision_superintendents/);
  assert.doesNotMatch(migration, /create or replace function public\.bowenbuilder_portal_punchout/);
});

test('the migration wires roles, status sync, push, and the weekday digest', () => {
  assert.match(migration, /create extension if not exists pg_net/);
  assert.match(migration, /subdivision_role_assignments/);
  assert.match(migration, /'superintendent', 'punchout'/);
  assert.match(migration, /outstanding_notify_secret/);
  assert.match(migration, /America\/New_York/);
  assert.match(migration, /extract\(hour from v_local\)::integer <> 9/);
  assert.match(migration, /extract\(isodow from v_local\)::integer not between 1 and 5/);
  assert.match(migration, /bowenbuilder-outstanding-digest/);
  assert.match(migration, /status = 'verified'/);
  assert.match(migration, /set search_path = public/);
  assert.doesNotMatch(migration, /user_metadata/);
  assert.doesNotMatch(migration, /VAPID_PRIVATE_KEY/);
});

test('outstanding items are a separate staff list and punchout is restored', () => {
  assert.match(separateList, /create table if not exists public\.outstanding_items/);
  assert.match(separateList, /drop column if exists assigned_to/);
  assert.match(separateList, /drop column if exists status/);
  assert.match(separateList, /drop trigger if exists punchout_items_outstanding_notify/);
  assert.match(separateList, /bowenbuilder_can_view_outstanding/);
  assert.match(separateList, /A photo is required to mark this outstanding item done/);
  assert.match(separateList, /revoke all on function public\.bowenbuilder_outstanding_notify\(\) from public, anon, authenticated/);
  assert.match(separateList, /revoke all on function public\.bowenbuilder_outstanding_before_write\(\) from public, anon, authenticated/);
  assert.doesNotMatch(separateList, /create extension/);
  assert.match(separateList, /extensions schema/);
  assert.match(html, /from\('outstanding_items'\)/);
  assert.match(html, /bowenbuilder_add_outstanding_item/);
  assert.match(html, /data-lottab="outstanding"/);
  assert.doesNotMatch(html, /completedPatch\.status/);
  assert.doesNotMatch(html, /reopenPatch\.status/);
  assert.doesNotMatch(edge, /from\('punchout_items'\)/);
  assert.match(edge, /from\('outstanding_items'\)/);
});

function pushPromptStateFromApp() {
  const start = html.indexOf('function pushPromptState(');
  const end = html.indexOf('function urlBase64ToUint8Array');
  assert.ok(start !== -1 && end > start);
  return new Function(`${html.slice(start, end)}\nreturn pushPromptState;`)();
}

test('the notification prompt keeps the button when push works and explains iPhone setup otherwise', () => {
  const state = pushPromptStateFromApp();
  assert.equal(state({ supported: true, permission: 'default' }), 'enable');
  assert.equal(state({ ios: true, safari: true, standalone: true, supported: true }), 'enable');
  assert.equal(state({ ios: true, safari: true, standalone: false, supported: false }), 'add-home');
  assert.equal(state({ ios: true, safari: false, standalone: false }), 'open-safari');
  assert.equal(state({ permission: 'denied', supported: true }), 'denied');
  assert.match(html, /id="pushSetupEnable" class="primary"/);
  assert.match(html, /Add to Home Screen/);
  assert.match(html, /iOS 16\.4 or newer/);
  assert.match(html, /Open the Settings app/);
  assert.doesNotMatch(html, /iosNeedsHome/);
});

test('neighborhood role rows are staff-only and one checkbox wide', () => {
  assert.match(html, /function neighborhoodRolePeople\(\)/);
  assert.match(html, /staffIds=new Set\(\(profiles\|\|\[\]\)/);
  const rolePicker = html.slice(html.indexOf('function neighborhoodRolePeople()'), html.indexOf('function neighborhoodRoleMeta'));
  assert.doesNotMatch(rolePicker, /ADMIN_EMAIL/);
  assert.doesNotMatch(rolePicker, /ADMIN_USER_ID/);
  assert.match(html, /class="neighborhood-role-row"/);
  assert.match(html, /label\.neighborhood-role-row input\[type="checkbox"\]\{width:22px/);
  assert.match(html, /Neighborhood Roles/);
});

test('the edge function reads VAPID secrets and does not embed a private key', () => {
  assert.match(edge, /Deno\.env\.get\('VAPID_PRIVATE_KEY'\)/);
  assert.match(edge, /Deno\.env\.get\('VAPID_PUBLIC_KEY'\)/);
  assert.match(edge, /Deno\.env\.get\('OUTSTANDING_NOTIFY_SECRET'\)/);
  assert.match(edge, /x-outstanding-secret/);
  assert.doesNotMatch(edge, /BEGIN PRIVATE KEY/);
  assert.doesNotMatch(edge, /-----BEGIN/);
});

// Same clock rule as bowenbuilder_outstanding_digest_tick:
// 9 AM America/New_York, Monday through Friday.
function digestIsDue(utcIso) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York',
    weekday: 'short',
    hour: 'numeric',
    hourCycle: 'h23'
  }).formatToParts(new Date(utcIso));
  const weekday = parts.find((part) => part.type === 'weekday')?.value;
  const hour = Number(parts.find((part) => part.type === 'hour')?.value);
  return hour === 9 && ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'].includes(weekday);
}

test('the weekday 9 AM New York digest follows daylight saving', () => {
  assert.equal(digestIsDue('2026-12-07T14:00:00Z'), true);
  assert.equal(digestIsDue('2026-12-07T13:00:00Z'), false);
  assert.equal(digestIsDue('2026-07-06T13:00:00Z'), true);
  assert.equal(digestIsDue('2026-07-06T14:00:00Z'), false);
  assert.equal(digestIsDue('2026-12-06T14:00:00Z'), false);
  assert.equal(digestIsDue('2026-12-05T14:00:00Z'), false);
});
