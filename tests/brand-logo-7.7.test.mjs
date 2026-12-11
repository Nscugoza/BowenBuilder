import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const worker = fs.readFileSync(new URL('../sw.js', import.meta.url), 'utf8');
const manifest = fs.readFileSync(new URL('../manifest.webmanifest', import.meta.url), 'utf8');

function pngSize(relativePath) {
  const data = fs.readFileSync(new URL(relativePath, import.meta.url));
  assert.equal(data.subarray(0, 8).toString('hex'), '89504e470d0a1a0a', relativePath);
  assert.equal(data.subarray(12, 16).toString('ascii'), 'IHDR');
  return { width: data.readUInt32BE(16), height: data.readUInt32BE(20), bytes: data.length };
}

test('the sign-in tile and the header use the BowenBuilder logo', () => {
  const login = html.slice(html.indexOf('id="login"'), html.indexOf('id="portalAuthView"'));
  assert.match(login, /<img class="brand-mark brand-logo" src="\/assets\/bowenbuilder-logo-192\.png" width="58" height="58" alt="BowenBuilder">/);
  assert.doesNotMatch(login, /class="brand-mark">BB</);
  const header = html.slice(html.indexOf('class="topbar"'), html.indexOf('class="tabs"'));
  assert.match(header, /<img class="topbar-logo" src="\/assets\/bowenbuilder-logo-192\.png" width="44" height="44" alt="BowenBuilder">/);
  assert.match(header, />Sign out</);
  assert.match(html, /\.topbar-logo\{[^}]*width:44px;[^}]*height:44px/);
  assert.match(html, /\.topbar\{padding:calc\(16px \+ env\(safe-area-inset-top, 0px\)\)[^}]*flex-wrap:nowrap;align-items:center\}/);
  const logo192 = pngSize('../assets/bowenbuilder-logo-192.png');
  const logo512 = pngSize('../assets/bowenbuilder-logo-512.png');
  assert.deepEqual([logo192.width, logo192.height], [192, 192]);
  assert.deepEqual([logo512.width, logo512.height], [512, 512]);
});

test('home-screen icons are opaque PNGs and the service worker does not precache files', () => {
  const head = html.slice(0, html.indexOf('</head>'));
  assert.match(head, /<link rel="apple-touch-icon" sizes="180x180" href="\/icons\/apple-touch-icon\.png">/);
  assert.match(head, /<link rel="icon" href="\/icons\/icon-192\.png" type="image\/png">/);
  assert.equal((head.match(/rel="apple-touch-icon"/g) || []).length, 1);
  const icons = JSON.parse(manifest).icons;
  assert.deepEqual(icons.map(icon => ({ src: icon.src, sizes: icon.sizes, purpose: icon.purpose })), [
    { src: '/icons/icon-192.png', sizes: '192x192', purpose: 'any' },
    { src: '/icons/icon-512.png', sizes: '512x512', purpose: 'any' }
  ]);
  assert.deepEqual([pngSize('../icons/apple-touch-icon.png').width, pngSize('../icons/apple-touch-icon.png').height], [180, 180]);
  assert.deepEqual([pngSize('../icons/icon-192.png').width, pngSize('../icons/icon-192.png').height], [192, 192]);
  assert.deepEqual([pngSize('../icons/icon-512.png').width, pngSize('../icons/icon-512.png').height], [512, 512]);
  assert.doesNotMatch(worker, /cache\.addAll|precache/);
});
