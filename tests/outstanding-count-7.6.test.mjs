import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const worker = fs.readFileSync(new URL('../sw.js', import.meta.url), 'utf8');

function helpers() {
  const start = html.indexOf('function outstandingItemStatus(item){');
  const end = html.indexOf('\nconst SB_URL', start);
  assert.ok(start !== -1 && end > start);
  return new Function(`${html.slice(start, end)}\nreturn {outstandingItemStatus, outstandingCounts, outstandingOpenLots, outstandingCountText};`)();
}

const { outstandingOpenLots, outstandingCountText } = helpers();

test('version labels are 7.9 and the service worker cache is plain', () => {
  assert.match(html, /<meta name="bowenbuilder-version" content="7\.9">/);
  assert.match(html, /const BOWENBUILDER_VERSION='7\.9'/);
  assert.match(html, /id="bbBuildVersion"[^>]*>\s*BowenBuilder 7\.9\s*</);
  assert.match(worker, /const VERSION = '7\.9'/);
  assert.match(worker, /const CACHE = `bowenbuilder-\$\{VERSION\}`;/);
  assert.doesNotMatch(worker, /duplicate-keep/);
});

test('subdivision wording names items and the lots that have them', () => {
  assert.equal(outstandingCountText({ open: 31, awaiting: 0 }, 6), '31 outstanding items across 6 lots');
  assert.equal(outstandingCountText({ open: 1, awaiting: 0 }, 1), '1 outstanding item on 1 lot');
  assert.equal(outstandingCountText({ open: 5, awaiting: 0 }, 1), '5 outstanding items on 1 lot');
  assert.equal(
    outstandingCountText({ open: 31, awaiting: 3 }, 6),
    '31 outstanding items across 6 lots\n3 waiting on your sign-off'
  );
  assert.equal(outstandingCountText({ open: 0, awaiting: 1 }, 4), '1 waiting on your sign-off');
  assert.equal(outstandingCountText({ open: 0, awaiting: 0 }, 6), '');
});

test('a lot card and a missing lot count stay on the item line', () => {
  assert.equal(outstandingCountText({ open: 5, awaiting: 0 }), '5 outstanding items');
  assert.equal(outstandingCountText({ open: 1, awaiting: 1 }), '1 outstanding item\n1 waiting on your sign-off');
  assert.equal(outstandingCountText({ open: 2, awaiting: 0 }, 0), '2 outstanding items');
});

test('open lot counts ignore done items and repeat lots', () => {
  const items = [
    { lot_id: 'a', status: 'open' },
    { lot_id: 'a', status: 'open' },
    { lot_id: 'b', completed: false },
    { lot_id: 'c', status: 'done' },
    { lot_id: 'd', status: 'verified' },
    { status: 'open' }
  ];
  assert.equal(outstandingOpenLots(items), 2);
});

test('the subdivision card passes the lot count and the count wraps as its own lines', () => {
  assert.match(html, /outstandingCountText\(counts, outstandingOpenLots\(subItems\)\)/);
  assert.match(html, /\.outstanding-counts\{[^}]*white-space:pre-line/);
  assert.match(html, /\.outstanding-counts\{[^}]*overflow-wrap:break-word/);
  const lotCard = html.slice(html.indexOf('data-lot="${l.id}"'), html.indexOf('wireLotSwipeDelete'));
  assert.match(lotCard, /outstandingCountText\(outstandingCounts\(/);
  assert.doesNotMatch(lotCard, /outstandingOpenLots/);
});
