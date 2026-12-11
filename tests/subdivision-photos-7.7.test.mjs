import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const worker = fs.readFileSync(new URL('../sw.js', import.meta.url), 'utf8');
const migration = fs.readFileSync(new URL('../supabase/migrations/20261211010000_subdivision_photos_7_7.sql', import.meta.url), 'utf8');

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

function load(names) {
  const escStart = html.indexOf('const esc=');
  const escEnd = html.indexOf('\n', escStart);
  const source = `${html.slice(escStart, escEnd)}\n${names.map(name => extractFunction(html, name)).join('\n')}`;
  return new Function(`${source}\nreturn { ${names.join(', ')} };`)();
}

const api = load([
  'subdivisionPhotoStorageMissing',
  'subdivisionPhotoObjectName',
  'subdivisionPhotoCss',
  'subdivisionCardHtml',
  'subdivisionPhotoAdminRow'
]);

test('version labels are 7.8 and the service worker cache is plain', () => {
  assert.match(html, /<meta name="bowenbuilder-version" content="7\.8">/);
  assert.match(html, /const BOWENBUILDER_VERSION='7\.8'/);
  assert.match(html, /id="bbBuildVersion"[^>]*>\s*BowenBuilder 7\.8\s*</);
  assert.match(worker, /const VERSION = '7\.8'/);
  assert.match(worker, /const CACHE = `bowenbuilder-\$\{VERSION\}`;/);
  assert.match(html, /7\.8 puts frosted bubbles behind the text on photo subdivision cards/);
  assert.match(worker, /7\.8 puts frosted bubbles behind the text on photo subdivision cards/);
});

test('the migration adds photo_path and a private admin-only bucket', () => {
  assert.match(migration, /add column if not exists photo_path text/);
  assert.match(migration, /'subdivision-photos'/);
  assert.match(migration, /false,/);
  assert.match(migration, /public\.bowenbuilder_is_admin\(\)/);
  assert.match(migration, /for select\s+to authenticated/);
  assert.match(migration, /for insert\s+to authenticated/);
  assert.match(migration, /for update\s+to authenticated/);
  assert.match(migration, /for delete\s+to authenticated/);
  assert.match(migration, /Only an admin can change a subdivision photo/);
  assert.doesNotMatch(migration, /to anon/);
  assert.doesNotMatch(migration, /public = true/);
});

test('a subdivision card uses the photo as a cover and stays plain without one', () => {
  const counts = '31 outstanding items across 6 lots';
  const plain = api.subdivisionCardHtml({ id: 'sub-1', name: 'Goldfinch Farms' }, 6, counts, '');
  assert.match(plain, /class="card click-card sub-card"/);
  assert.doesNotMatch(plain, /sub-card-photo/);
  assert.doesNotMatch(plain, /sub-card-bubble/);
  assert.doesNotMatch(plain, /background-image/);
  assert.match(plain, /Goldfinch Farms/);
  assert.match(plain, /6 lots/);
  assert.match(plain, /outstanding-counts/);
  assert.match(plain, /31 outstanding items across 6 lots/);

  const photo = api.subdivisionCardHtml(
    { id: 'sub-1', name: 'Goldfinch Farms' },
    6,
    counts,
    'https://example.test/photo.jpg?token=abc&sig=1'
  );
  assert.match(photo, /sub-card-photo/);
  assert.match(photo, /linear-gradient\(180deg,rgba\(12,24,40,\.18\),rgba\(8,18,32,\.36\)\)/);
  assert.match(photo, /https:\/\/example\.test\/photo\.jpg\?token=abc&amp;sig=1/);
  assert.match(photo, /<h3><span class="sub-card-bubble">Goldfinch Farms<\/span><\/h3>/);
  assert.match(photo, /<span class="sub-card-bubble">6 lots<\/span>/);
  assert.match(photo, /outstanding-counts"><span class="sub-card-bubble">31 outstanding items across 6 lots<\/span>/);
  assert.match(html, /\.sub-card:after\{[^}]*content:""/);
  assert.doesNotMatch(html, /\.sub-card-photo:after\{[^}]*content:\s*none/);
  assert.match(html, /\.sub-card-photo h3\{margin:0;color:#fff;text-shadow:0 1px 3px rgba\(0,0,0,\.55\)\}/);
  assert.match(html, /-webkit-backdrop-filter:blur\(7px\)/);
  assert.match(html, /backdrop-filter:blur\(7px\)/);
  assert.match(html, /background:rgba\(255,255,255,\.18\)/);
  assert.match(html, /border:1px solid rgba\(255,255,255,\.35\)/);
  assert.doesNotMatch(html, /\.sub-card-bubble\{[^}]*rgba\(10,18,30/);
});

test('admin photos accept a camera or library image and explain a missing setup', () => {
  assert.equal(api.subdivisionPhotoStorageMissing(null), false);
  assert.equal(api.subdivisionPhotoStorageMissing({ message: '' }), false);
  assert.equal(
    api.subdivisionPhotoStorageMissing({ message: "Could not find the 'photo_path' column of 'subdivisions' in the schema cache" }),
    true
  );
  assert.equal(api.subdivisionPhotoStorageMissing({ message: 'Bucket not found' }), true);
  assert.match(html, /Photo storage is not set up yet\./);
  assert.match(html, /accept="image\/\*"/);
  assert.match(html, /const maxWidth=1600/);
  assert.match(html, /'image\/jpeg',0\.8/);
  assert.match(html, /storage\.from\('subdivision-photos'\)\.createSignedUrl/);
  assert.equal(api.subdivisionPhotoObjectName('sub-1', 'file-1'), 'sub-1/file-1.jpg');
  assert.match(api.subdivisionPhotoCss('https://example.test/a.jpg'), /url\("https:\/\/example\.test\/a\.jpg"\)/);

  const empty = api.subdivisionPhotoAdminRow({ id: 'sub-1', name: 'Goldfinch Farms', photo_path: null }, '');
  assert.match(empty, /Upload<input type="file" accept="image\/\*"/);
  assert.doesNotMatch(empty, />Remove</);
  const filled = api.subdivisionPhotoAdminRow(
    { id: 'sub-1', name: 'Goldfinch Farms', photo_path: 'sub-1/file-1.jpg' },
    'https://example.test/a.jpg'
  );
  assert.match(filled, /Change<input type="file" accept="image\/\*"/);
  assert.match(filled, /data-subdivision-photo-remove="sub-1">Remove</);
  assert.match(html, /id="adminPhotosTab"/);
  assert.match(html, /showAdminPanel\('photos'\)/);
});
