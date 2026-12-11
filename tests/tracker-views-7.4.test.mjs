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

test('version labels are 7.8', () => {
  assert.match(html, /<meta name="bowenbuilder-version" content="7\.8">/);
  assert.match(html, /const BOWENBUILDER_VERSION='7\.8'/);
  assert.match(html, /id="bbBuildVersion"[^>]*>\s*BowenBuilder 7\.8\s*</);
  assert.match(worker, /const VERSION = '7\.8'/);
  assert.match(worker, /bowenbuilder-\$\{VERSION\}/);
});

test('RightChoice and Barrow render in the page, not a scrolling dialog', () => {
  assert.match(html, /<section id="rightchoiceView" class="tracker-view hidden">/);
  assert.match(html, /<section id="barrowView" class="tracker-view hidden">/);
  assert.match(html, /id="rcBack"/);
  assert.match(html, /id="bcBack"/);
  assert.match(html, /rcEl\('div'\)/);
  assert.match(html, /bcEl\('div'\)/);
  assert.match(html, /\$\('rcHost'\)/);
  assert.match(html, /\$\('bcHost'\)/);
  assert.doesNotMatch(html, /rcEl\('dialog'\)/);
  assert.doesNotMatch(html, /bcEl\('dialog'\)/);
  const panel = html.slice(html.indexOf('#rcDialog.rc-panel'), html.indexOf('#rcDialog .rc-head'));
  assert.match(panel, /overflow:visible/);
  assert.match(panel, /max-height:none/);
  assert.doesNotMatch(panel, /height:\s*100vh/);
  assert.doesNotMatch(panel, /overflow:\s*auto/);
  const mobile = html.slice(html.indexOf('@media(max-width:700px){\n  #rcDialog.rc-panel'));
  const mobileRule = mobile.slice(0, mobile.indexOf('#rcDialog .rc-report-head'));
  assert.doesNotMatch(mobileRule, /height:\s*100vh/);
  assert.match(mobileRule, /overflow:visible/);
  assert.match(html, /safe-area-inset-bottom/);
});

test('tracker navigation uses the page, the back control, and a hash', () => {
  const show = extractFunction(html, 'bbShowTracker');
  const leave = extractFunction(html, 'bbLeaveTracker');
  const restore = extractFunction(html, 'bbRestoreTracker');
  const unlock = extractFunction(html, 'bbUnlockPageScroll');
  assert.match(show, /#tracker-/);
  assert.match(show, /history\.pushState/);
  assert.match(show, /rightchoiceView/);
  assert.match(show, /barrowView/);
  assert.match(leave, /history\.back/);
  assert.match(restore, /showLot\(true\)/);
  assert.match(restore, /showLots\(\)/);
  assert.match(unlock, /document\.body\.style\.overflow=''/);
  assert.match(unlock, /rc-lightbox-open/);
  assert.match(unlock, /bc-lightbox-open/);
  assert.match(html, /addEventListener\('popstate'/);
  assert.match(html, /function bbOpenTrackerFromHash\(/);
  assert.match(html, /window\.bbOpenRightChoice=/);
  assert.match(html, /window\.bbOpenBarrow=/);
  assert.match(html, /refreshInspectionTrackers/);
  assert.match(html, /rc-sub-button/);
  assert.match(html, /bc-lot-button/);
  const light = extractFunction(html, 'rcCloseLightbox');
  assert.match(light, /bbUnlockPageScroll/);
  assert.match(extractFunction(html, 'bcCloseLightbox'), /bbUnlockPageScroll/);
  assert.match(extractFunction(html, 'rcOpenLightbox'), /showModal/);
  assert.match(html, /body\.rc-lightbox-open\{overflow:hidden\}/);
});
