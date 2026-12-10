import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const migration = fs.readFileSync(new URL('../supabase/migrations/20261210233000_grant_duplicate_status_update_7_5.sql', import.meta.url), 'utf8');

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

const rcNote = extractFunction(html, 'rcDuplicateFlagNote');
const bcNote = extractFunction(html, 'bcDuplicateFlagNote');
const rcButtons = extractFunction(html, 'rcReviewButtons');
const bcButtons = extractFunction(html, 'bcReviewButtons');
const api = new Function(`${rcNote}\n${bcNote}\nreturn { rcDuplicateFlagNote, bcDuplicateFlagNote };`)();

const prior = {
  email_id: 'e6bf6076-11-11-fail',
  parsed: { inspection_type: 'Final', reinspection: true, report_date: '11/11/26', result: 'failed' }
};
const flagged = {
  email_id: 'f50392c6-11-30-pass',
  lot_id: 'lot-79',
  duplicate_status: 'conflicting_report',
  duplicate_of: prior.email_id,
  review_status: 'pending'
};

test('a conflicting RightChoice report names the earlier Final Reinspect', () => {
  assert.equal(
    api.rcDuplicateFlagNote(flagged, [prior, flagged]),
    'Flagged: may conflict with the 11/11 Final Reinspect (failed).'
  );
  assert.equal(
    api.rcDuplicateFlagNote({ ...flagged, duplicate_status: 'possible_duplicate' }, [prior]),
    'Flagged: may be a duplicate of the 11/11 Final Reinspect (failed).'
  );
  assert.equal(
    api.bcDuplicateFlagNote({
      duplicate_status: 'conflicting_report',
      duplicate_of: 'older',
      lot_id: '73'
    }, [{
      email_id: 'older',
      parsed: { inspection_type: 'Rough HVAC', inspection_date: '11/19/2026', result: 'failed' }
    }]),
    'Flagged: may conflict with the 11/19 Rough HVAC (failed).'
  );
});

test('Keep & approve is one pending update, and Reject as duplicate stays', () => {
  assert.match(rcButtons, /Keep & approve/);
  assert.match(rcButtons, /Reject as duplicate/);
  assert.match(rcButtons, /update\(\{duplicate_status:'unique', review_status:'approved'\}\)/);
  assert.match(rcButtons, /\.eq\('review_status','pending'\)/);
  assert.match(rcButtons, /rcAfterApprove\(report, scheduleItems, parent, ctx\)/);
  assert.match(rcButtons, /rcBlocked\(report\)&&report\.lot_id/);
  assert.match(bcButtons, /Keep & approve/);
  assert.match(bcButtons, /Reject as duplicate/);
  assert.match(bcButtons, /update\(\{duplicate_status:'unique', review_status:'approved'\}\)/);
  assert.match(bcButtons, /\.eq\('review_status','pending'\)/);
  assert.match(bcButtons, /bcAfterApprove\(report, scheduleItems, parent, ctx\)/);
  assert.doesNotMatch(rcButtons, /Approve is unavailable until the duplicate flag is resolved/);
  assert.doesNotMatch(bcButtons, /Approve is unavailable until the duplicate flag is resolved/);
});

test('the repo records the duplicate_status grant Nick already applied', () => {
  assert.match(migration, /grant update \(duplicate_status\) on table public\.rightchoice_imports to authenticated;/);
  assert.match(migration, /grant update \(duplicate_status\) on table public\.barrow_imports to authenticated;/);
  assert.match(migration, /Do not run supabase db push/);
  assert.doesNotMatch(migration, /grant update \(review_status, duplicate_status\)/);
});
