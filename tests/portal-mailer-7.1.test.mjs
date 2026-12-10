import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

import {
  scheduleAlertDefaultBodyTemplate,
  scheduleAlertDefaultSubjectTemplate,
  scheduleAlertEmailMessage,
  scheduleAlertGraphBody,
} from '../supabase/functions/_shared/schedule-alert-email.mjs';
import {
  BACKOFF_MINUTES,
  GRAPH_MAIL_SCOPE,
  GRAPH_SEND_MAIL_URL,
  MAILER_SECRET_HEADER,
  MAX_ATTEMPTS,
  backoffMinutes,
  classifyGraphSend,
  classifyTokenExchange,
  finishPlan,
  mailerAuthorized,
} from '../supabase/functions/_shared/portal-mailer-logic.mjs';

const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const worker = fs.readFileSync(new URL('../sw.js', import.meta.url), 'utf8');
const migration = fs.readFileSync(
  new URL('../supabase/migrations/20261210143000_portal_alert_server_mail.sql', import.meta.url),
  'utf8'
);
const edge = fs.readFileSync(
  new URL('../supabase/functions/portal-alert-mailer/index.ts', import.meta.url),
  'utf8'
);
const config = fs.readFileSync(new URL('../supabase/config.toml', import.meta.url), 'utf8');

function slice(source, start, end) {
  const from = source.indexOf(start);
  const to = source.indexOf(end, from + start.length);
  assert.ok(from !== -1 && to > from, `missing slice ${start}`);
  return source.slice(from, to);
}

function browserEmailApi(lots) {
  const options = slice(html, 'const LOT_INCLUDED_OPTION_CHOICES=[', 'function includedOptionsBullets(');
  const time = slice(html, 'function scheduleAppointmentTimeValue(', 'function scheduleDateRangeLabel(');
  const mail = slice(html, 'function scheduleAlertDate(', 'function scheduleAlertsNotice(');
  return new Function('lots', `${options}\n${time}\n${mail}\nreturn {scheduleAlertEmailMessage, scheduleAlertDefaultSubjectTemplate, scheduleAlertDefaultBodyTemplate};`)(lots);
}

const cabinet = {
  kind: 'scheduled',
  email: 'office@greenesgranite.example',
  company_name: "Greene's Granite",
  recipient_name: 'Greene Office',
  email_subject_template: '',
  email_body_template: '',
  details: {
    work: 'Cabinet Install',
    lot_id: 'lot-74',
    lot: 'Lot 74',
    address: '74 Stone Ridge',
    subdivision: 'Goldfinch Farms',
    included_options: 'White Farm Sink\nBuilt-ins',
    start: '2026-12-16T12:00:00Z',
    end: '2026-12-16T12:00:00Z',
    appointment_time: '09:30:00'
  }
};

test('version labels are all 7.1', () => {
  assert.match(html, /<meta name="bowenbuilder-version" content="7\.1">/);
  assert.match(html, /const BOWENBUILDER_VERSION='7\.1'/);
  assert.match(html, /id="bbBuildVersion"[^>]*>\s*BowenBuilder 7\.1\s*</);
  assert.match(worker, /const VERSION = '7\.1'/);
  assert.match(worker, /const CACHE = `bowenbuilder-\$\{VERSION\}`/);
  assert.doesNotMatch(html, /bowenbuilder-version" content="7\.0"/);
  assert.doesNotMatch(html, /BOWENBUILDER_VERSION='7\.0'/);
  assert.doesNotMatch(worker, /const VERSION = '7\.0'/);
});

test('backoff is 1, 5, 15, then 60 minutes and the fifth failure is terminal', () => {
  assert.deepEqual(BACKOFF_MINUTES, [1, 5, 15, 60]);
  assert.equal(MAX_ATTEMPTS, 5);
  assert.equal(backoffMinutes(1), 1);
  assert.equal(backoffMinutes(2), 5);
  assert.equal(backoffMinutes(3), 15);
  assert.equal(backoffMinutes(4), 60);
  assert.equal(backoffMinutes(5), null);
  assert.equal(backoffMinutes(6), null);
  assert.equal(backoffMinutes(0), null);
  assert.equal(backoffMinutes(1.5), null);

  assert.deepEqual(finishPlan({ outcome: 'failed', attemptCount: 0 }), {
    email_state: 'failed',
    attempt_count: 1,
    backoff_minutes: 1,
    burn: true,
    terminal: false,
    needs_reconnect: false,
    auto_resend: true
  });
  assert.equal(finishPlan({ outcome: 'failed', attemptCount: 3 }).backoff_minutes, 60);
  const fifth = finishPlan({ outcome: 'failed', attemptCount: 4 });
  assert.equal(fifth.attempt_count, 5);
  assert.equal(fifth.email_state, 'failed');
  assert.equal(fifth.terminal, true);
  assert.equal(fifth.backoff_minutes, null);
  assert.equal(fifth.auto_resend, false);

  assert.match(migration, /when 1 then interval '1 minute'/);
  assert.match(migration, /when 2 then interval '5 minutes'/);
  assert.match(migration, /when 3 then interval '15 minutes'/);
  assert.match(migration, /when 4 then interval '60 minutes'/);
  assert.match(migration, /v_next := v_row\.attempt_count \+ 1/);
  assert.match(migration, /v_next >= 5 or v_wait is null/);
  assert.match(migration, /attempt_count < 5/);
});

test('auth failures reconnect and do not burn an attempt', () => {
  assert.equal(classifyTokenExchange({ httpStatus: 400, errorCode: 'invalid_grant' }), 'auth_failure');
  assert.equal(classifyTokenExchange({ httpStatus: 401, errorCode: '' }), 'auth_failure');
  assert.equal(classifyTokenExchange({ httpStatus: 400, errorCode: 'interaction_required' }), 'auth_failure');
  assert.equal(classifyTokenExchange({ httpStatus: 400, errorCode: 'consent_required' }), 'auth_failure');
  assert.equal(classifyTokenExchange({ httpStatus: 200, errorCode: '', accessToken: 'access' }), 'ok');
  assert.equal(classifyTokenExchange({ httpStatus: 200, errorCode: '', accessToken: '' }), 'retryable_exchange');
  assert.equal(classifyTokenExchange({ httpStatus: 500, errorCode: 'server_error' }), 'retryable_exchange');
  assert.equal(classifyGraphSend(401), 'auth_failure');
  assert.equal(classifyGraphSend(403), 'auth_failure');

  const plan = finishPlan({ outcome: 'auth_failure', attemptCount: 2 });
  assert.equal(plan.email_state, 'pending');
  assert.equal(plan.attempt_count, 2);
  assert.equal(plan.burn, false);
  assert.equal(plan.needs_reconnect, true);
  assert.equal(plan.auto_resend, false);

  const branch = slice(migration, '-- AUTH_FAILURE_BEGIN', '-- AUTH_FAILURE_END');
  assert.match(branch, /p_outcome = 'auth_failure'/);
  assert.match(branch, /email_state = 'pending'/);
  assert.match(branch, /needs_reconnect = true/);
  assert.doesNotMatch(branch, /attempt_count \+ 1/);
  assert.doesNotMatch(branch, /email_state = 'failed'/);
  assert.match(migration, /portal_mail_needs_reconnect/);
  assert.match(edge, /reason: 'auth_failure'/);
  assert.match(edge, /if \(outcome\.outcome === 'auth_failure'\) break/);
});

test('uncertain rows are never auto-resent', () => {
  assert.equal(classifyGraphSend(0), 'uncertain');
  assert.equal(classifyGraphSend(null), 'uncertain');
  assert.equal(classifyGraphSend(202), 'accepted');
  assert.equal(classifyGraphSend(429), 'failed');
  assert.equal(classifyGraphSend(500), 'failed');
  const plan = finishPlan({ outcome: 'uncertain', attemptCount: 1 });
  assert.equal(plan.email_state, 'uncertain');
  assert.equal(plan.burn, false);
  assert.equal(plan.auto_resend, false);
  assert.equal(plan.needs_reconnect, false);

  const claim = slice(migration, '-- CLAIM_DUE_BEGIN', '-- CLAIM_DUE_END');
  assert.match(claim, /email_state <> 'uncertain'/);
  assert.match(claim, /q\.email_state in \('pending', 'failed'\)/);
  assert.doesNotMatch(claim, /email_state = 'uncertain'/);
  assert.match(claim, /for update skip locked/);
  assert.match(migration, /email_state = 'uncertain'/);
  assert.match(migration, /next_attempt_at = null/);
  assert.match(migration, /Check Sent Items before retrying/);
  assert.match(html, /are not sent again until you retry them here/);
});

test('server email formatting matches the browser path', () => {
  const lots = [{ id: 'lot-74', included_options: 'Should not be used when details already include options' }];
  const browser = browserEmailApi(lots);
  assert.equal(browser.scheduleAlertDefaultSubjectTemplate(), scheduleAlertDefaultSubjectTemplate());
  assert.equal(browser.scheduleAlertDefaultBodyTemplate(), scheduleAlertDefaultBodyTemplate());

  const cases = [
    cabinet,
    {
      ...cabinet,
      kind: 'rescheduled',
      details: {
        ...cabinet.details,
        previous_start: '2026-12-14T12:00:00Z',
        previous_end: '2026-12-14T12:00:00Z',
        previous_appointment_time: '13:05:00'
      }
    },
    {
      ...cabinet,
      kind: 'canceled',
      details: { ...cabinet.details, end: '2026-12-18T12:00:00Z', appointment_time: null }
    },
    {
      ...cabinet,
      email_subject_template: scheduleAlertDefaultSubjectTemplate(),
      email_body_template: scheduleAlertDefaultBodyTemplate() + '\n\nOptions:\n{options}\nFarm sink: {farm_sink}'
    },
    {
      ...cabinet,
      details: { ...cabinet.details, included_options: null, lot_id: 'lot-74' }
    },
    {
      kind: 'scheduled',
      email: 'vendor@example.com',
      details: {}
    }
  ];

  for (const notification of cases) {
    assert.deepEqual(
      scheduleAlertEmailMessage(notification, { lots }),
      browser.scheduleAlertEmailMessage(notification)
    );
  }

  const graph = scheduleAlertGraphBody(cabinet, { lots });
  const browserMessage = browser.scheduleAlertEmailMessage(cabinet);
  assert.deepEqual(graph, {
    message: {
      subject: browserMessage.subject,
      body: { contentType: 'Text', content: browserMessage.body },
      toRecipients: [{ emailAddress: { address: cabinet.email } }]
    },
    saveToSentItems: true
  });
  assert.match(graph.message.subject, /Lot 74 — Cabinet Install — Scheduled/);
  assert.match(graph.message.body.content, /Goldfinch Farms/);
  assert.doesNotMatch(graph.message.body.content, /9:30 AM ET/);
  const templated = scheduleAlertEmailMessage({
    ...cabinet,
    email_subject_template: '{lot} — {work} — {status}',
    email_body_template: '{date}\n{previous_date_line}{options}'
  }, { lots });
  assert.match(templated.body, /9:30 AM ET/);
  assert.match(templated.body, /Farm Sink: Yes \(White Farm Sink\)/);
  assert.match(templated.body, /Black Hardware/);
  assert.match(edge, /scheduleAlertGraphBody/);
  assert.match(edge, /GRAPH_MAIL_SCOPE/);
  assert.equal(GRAPH_MAIL_SCOPE, 'offline_access https://graph.microsoft.com/Mail.Send');
  assert.equal(GRAPH_SEND_MAIL_URL, 'https://graph.microsoft.com/v1.0/me/sendMail');
});

test('the mailer secret check fails closed', async () => {
  assert.equal(await mailerAuthorized('', 'secret'), false);
  assert.equal(await mailerAuthorized('secret', ''), false);
  assert.equal(await mailerAuthorized('', ''), false);
  assert.equal(await mailerAuthorized(undefined, 'secret'), false);
  assert.equal(await mailerAuthorized('secret', 'secret '), false);
  assert.equal(await mailerAuthorized('secret', 'Secret'), false);
  assert.equal(await mailerAuthorized('a', 'ab'), false);
  assert.equal(await mailerAuthorized('portal-mailer-secret', 'portal-mailer-secret'), true);

  const handler = edge.slice(edge.indexOf('Deno.serve'));
  const authAt = handler.indexOf('mailerAuthorized');
  const sendAt = handler.indexOf('GRAPH_SEND_MAIL_URL');
  assert.ok(authAt !== -1 && sendAt !== -1 && authAt < sendAt);
  assert.match(handler, /error: 'unauthorized'/);
  assert.match(handler, /MAILER_SECRET_HEADER/);
  assert.equal(MAILER_SECRET_HEADER, 'x-portal-mailer-secret');
  assert.match(migration, /'x-portal-mailer-secret', v_secret/);
  assert.match(config, /\[functions\.portal-alert-mailer\]\s*verify_jwt = false/);
  assert.doesNotMatch(edge, /json\(\{[^}]*refreshToken/);
  assert.doesNotMatch(edge, /console\.log/);
});

test('the browser no longer sends vendor alerts and retry only requeues', () => {
  const dispatch = slice(html, 'async function scheduleAlertsDispatch()', 'function scheduleAlertsKick()');
  assert.doesNotMatch(dispatch, /claim_email|finish_email|graph\.microsoft\.com|sendMail/);
  assert.match(html, /scheduleAlertsDispatch\(\);\s*\},30000\);/);
  assert.match(html, /portal_mail_store_refresh_token/);
  assert.match(html, /portal_mail_sender_status/);
  assert.match(html, /offline_access/);
  assert.match(html, /Reconnect Microsoft/);
  assert.match(html, /provider_refresh_token/);
  assert.match(html, /retry_email/);
  assert.match(html, /data-alert-retry/);
  assert.doesNotMatch(
    slice(html, "root.querySelectorAll('[data-alert-retry]')", 'function scheduleAlertsEditRule'),
    /scheduleAlertsKick\(\)/
  );
  assert.match(migration, /p_action='claim_email' then/);
  assert.match(migration, /the browser must not claim or send vendor alerts/);
  assert.match(migration, /return null;/);
  assert.match(migration, /perform portal_alerts_private\.queue_mailer\(\)/);
  assert.match(migration, /attempt_count=0/);
});

test('mailer database functions are idempotent, locked down, and swept by cron', () => {
  assert.match(migration, /Do not run supabase db push/);
  assert.match(migration, /add column if not exists attempt_count integer not null default 0/);
  assert.match(migration, /add column if not exists next_attempt_at timestamptz/);
  assert.match(migration, /add column if not exists last_error text/);
  assert.match(migration, /create table if not exists portal_alerts_private\.mail_sender/);
  assert.match(migration, /needs_reconnect boolean not null default false/);
  assert.match(migration, /vault\.create_secret/);
  assert.match(migration, /vault\.update_secret/);
  assert.match(migration, /function public\.portal_mail_store_refresh_token\(token text\)/);
  assert.match(migration, /security definer/);
  assert.match(migration, /set search_path = ''/);
  assert.match(migration, /after insert on portal_alerts_private\.notifications/);
  assert.match(migration, /referencing new table as inserted/);
  assert.match(migration, /portal_mailer_secret/);
  assert.match(migration, /bowenbuilder-portal-alert-mailer/);
  assert.match(migration, /'\*\/5 \* \* \* \*'/);
  assert.match(migration, /revoke all on function public\.portal_mail_read_refresh_token\(\) from public, anon, authenticated/);
  assert.match(migration, /grant execute on function public\.portal_mail_read_refresh_token\(\) to service_role/);
  assert.match(migration, /revoke all on function public\.portal_mail_store_refresh_token\(text\) from public, anon, authenticated, service_role/);
  assert.match(migration, /grant execute on function public\.portal_mail_store_refresh_token\(text\) to authenticated/);
  assert.doesNotMatch(migration, /grant execute on function[^;]*to anon/);
  assert.doesNotMatch(migration, /grant execute on function[^;]*to public/);
  assert.match(migration, /'sender_email', v_email/);
  assert.match(migration, /'needs_reconnect', false/);
  assert.doesNotMatch(
    slice(migration, 'function public.portal_mail_store_refresh_token', 'function public.portal_mail_sender_status'),
    /'refresh_token'|return v_token/
  );

  const definers = migration.split(/security definer/i).slice(1);
  assert.ok(definers.length >= 8);
  for (const body of definers) {
    assert.match(body.slice(0, 180), /set search_path = ''/);
  }
});
