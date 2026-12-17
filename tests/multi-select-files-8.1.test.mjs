import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const worker = fs.readFileSync(new URL('../sw.js', import.meta.url), 'utf8');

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

function zipApi() {
  const source = ['crc32', 'uniqueFileName', 'buildStoredZip'].map(name => extractFunction(html, name)).join('\n');
  return new Function(`${source}; return {crc32, uniqueFileName, buildStoredZip};`)();
}

function readStoredZip(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const files = [];
  let p = 0;
  while (p + 30 <= bytes.length && view.getUint32(p, true) === 0x04034b50) {
    const method = view.getUint16(p + 8, true);
    const size = view.getUint32(p + 18, true);
    const nameLen = view.getUint16(p + 26, true);
    const extra = view.getUint16(p + 28, true);
    const name = new TextDecoder().decode(bytes.slice(p + 30, p + 30 + nameLen));
    const start = p + 30 + nameLen + extra;
    files.push({ name, method, data: bytes.slice(start, start + size) });
    p = start + size;
  }
  assert.equal(view.getUint32(bytes.length - 22, true), 0x06054b50);
  return files;
}

test('a stored zip keeps filenames, duplicate names, and file bytes', () => {
  const api = zipApi();
  const used = new Set();
  assert.equal(api.uniqueFileName('Plan.pdf', used), 'Plan.pdf');
  assert.equal(api.uniqueFileName('Plan.pdf', used), 'Plan (2).pdf');
  assert.equal(api.uniqueFileName('a/b:c?.png', new Set()), 'a_b_c_.png');

  const first = new TextEncoder().encode('alpha');
  const second = new TextEncoder().encode('beta');
  const zip = api.buildStoredZip([
    { name: 'Plan.pdf', data: first },
    { name: 'Plan.pdf', data: second },
    { name: 'Notes.txt', data: new Uint8Array([65]) }
  ]);
  const files = readStoredZip(zip);
  assert.deepEqual(files.map(file => file.name), ['Plan.pdf', 'Plan (2).pdf', 'Notes.txt']);
  assert.deepEqual(files.map(file => file.method), [0, 0, 0]);
  assert.equal(new TextDecoder().decode(files[0].data), 'alpha');
  assert.equal(new TextDecoder().decode(files[1].data), 'beta');
  assert.equal(api.crc32(new TextEncoder().encode('123456789')), 0xCBF43926);
});

test('selected files keep a real type and are shared one by one', () => {
  const mime = new Function(`${extractFunction(html, 'fileSelectMime')}; return fileSelectMime;`)();
  assert.equal(mime('Plan.pdf', ''), 'application/pdf');
  assert.equal(mime('photo.JPG', 'application/octet-stream'), 'image/jpeg');
  assert.equal(mime('shot.heic', ''), 'image/heic');
  assert.equal(mime('pic.webp', ''), 'image/webp');
  assert.equal(mime('sheet.xlsx', ''), 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  assert.equal(mime('notes.txt', 'text/plain'), 'text/plain');
  assert.equal(mime('scan.png', ''), 'image/png');

  const share = extractFunction(html, 'shareReadyFiles');
  assert.doesNotMatch(share, /await/);
  assert.match(share, /navigator\.share\(\{files/);
  assert.match(share, /NotAllowedError/);
  assert.match(share, /AbortError/);

  const run = extractFunction(html, 'runFileSelect');
  assert.match(run, /readyFiles=files/);
  assert.match(run, /downloadFilesSeparately\(files\)/);
  assert.doesNotMatch(run, /buildStoredZip|BowenBuilder-files\.zip/);
  assert.match(html, /id="fileSelectShareNow"/);
  assert.match(html, /Tap to Share/);
  assert.match(extractFunction(html, 'downloadFilesSeparately'), /setTimeout\(resolve,400\)/);
});

test('staff, vendor, and guest file lists can select, save, and share', () => {
  assert.match(html, /id="subdivisionFilesSelect"/);
  assert.match(html, /id="fileSelectBar"/);
  assert.match(html, /bottom:calc\(12px \+ env\(safe-area-inset-bottom, 0px\)\)/);
  assert.match(html, /background:#020C20/);
  assert.match(html, /data-portal-select/);
  assert.match(html, /data-guest-select/);
  assert.match(html, /navigator\.share\(\{files/);
  assert.match(html, /err\?\.name==='AbortError'/);
  assert.doesNotMatch(html, /BowenBuilder-files\.zip/);
  assert.match(html, /subdivision_files_saved/);
  assert.match(html, /subdivision_files_shared/);
  assert.match(html, /portal_files_downloaded/);
  assert.match(html, /portal_files_shared/);
  assert.match(html, /blobForStoredFile/);
  assert.match(html, /blobForGuestFile/);
  assert.match(html, /fileMultiSelect\.surface==='staff'/);
  assert.match(html, /fileMultiSelect\.surface==='portal'/);
  assert.match(html, /fileMultiSelect\.surface==='guest'/);
  assert.match(html, /<meta name="bowenbuilder-version" content="8\.1">/);
  assert.match(worker, /const VERSION = '8\.1'/);
  assert.match(worker, /const CACHE = `bowenbuilder-\$\{VERSION\}`;/);
});
