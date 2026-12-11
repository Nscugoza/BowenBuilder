import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');

function settingsApi() {
  const start = html.indexOf('function resolvedBowenTheme(');
  const end = html.indexOf('function pushSupported()');
  assert.ok(start !== -1 && end > start);
  return new Function(
    `${html.slice(start, end)}\nreturn {resolvedBowenTheme, bowenThemeColor, shouldShowPushBanner, shouldQuietResubscribe};`
  )();
}

test('the jobsites banner stays hidden once permission is granted or dismissed', () => {
  const { shouldShowPushBanner, shouldQuietResubscribe } = settingsApi();
  assert.equal(shouldShowPushBanner({ signedIn: true, permission: 'default', dismissed: false }), true);
  assert.equal(shouldShowPushBanner({ signedIn: true, permission: 'granted', dismissed: false }), false);
  assert.equal(shouldShowPushBanner({ signedIn: true, permission: 'denied', dismissed: true }), false);
  assert.equal(shouldShowPushBanner({ signedIn: false, permission: 'default' }), false);
  assert.equal(shouldQuietResubscribe({
    permission: 'granted',
    hasSubscription: false,
    userDisabled: false,
    supported: true
  }), true);
  assert.equal(shouldQuietResubscribe({
    permission: 'granted',
    hasSubscription: false,
    userDisabled: true,
    supported: true
  }), false);
  assert.equal(shouldQuietResubscribe({
    permission: 'granted',
    hasSubscription: true,
    userDisabled: false,
    supported: true
  }), false);
});

test('themes resolve before paint and Settings is staff-only', () => {
  const { resolvedBowenTheme, bowenThemeColor } = settingsApi();
  assert.equal(resolvedBowenTheme('classic', true), 'classic');
  assert.equal(resolvedBowenTheme('dark', false), 'dark');
  assert.equal(resolvedBowenTheme('light', true), 'light');
  assert.equal(resolvedBowenTheme('system', true), 'dark');
  assert.equal(resolvedBowenTheme('system', false), 'light');
  assert.equal(resolvedBowenTheme('nope', true), 'classic');
  assert.equal(bowenThemeColor('classic'), '#020C20');
  assert.equal(bowenThemeColor('light'), '#ffffff');
  assert.equal(bowenThemeColor('dark'), '#020C20');
  assert.match(html, /--bb-navy:#020C20/);
  assert.match(html, /--bb-navy-2:#001030/);
  assert.match(html, /--bb-gold:#F0C040/);
  assert.match(html, /--bb-gold-deep:#B07010/);
  const manifest = fs.readFileSync(new URL('../manifest.webmanifest', import.meta.url), 'utf8');
  assert.match(manifest, /"theme_color": "#020C20"/);
  assert.match(manifest, /"background_color": "#020C20"/);

  const head = html.slice(0, html.indexOf('</head>'));
  assert.match(head, /localStorage\.getItem\('bowenbuilder-theme'\)/);
  assert.match(head, /data-theme-locked/);
  assert.match(head, /portal'\)==='1'/);
  assert.match(head, /meta\[name="theme-color"\]/);
  assert.match(html, /id="settingsTab"/);
  assert.match(html, /data-theme-choice="classic"/);
  assert.match(html, /data-theme-choice="dark"/);
  assert.match(html, /data-theme-choice="light"/);
  assert.match(html, /data-theme-choice="system"/);
  assert.match(html, /id="settingsPushToggle"/);
  const portal = html.slice(html.indexOf('id="portalAppView"'), html.indexOf('<section id="app"'));
  assert.doesNotMatch(portal, /data-view="settings"|settingsPushToggle|theme-choice/);
});
