// BowenBuilder 7.1 vendor alert mailer.
//
// Called by Postgres (pg_net trigger and the 5 minute sweeper) with a shared
// secret, not a user JWT. Do not deploy until Nick says so:
//   supabase functions deploy portal-alert-mailer --no-verify-jwt
//
// Secrets (supabase secrets set). Never commit them.
//   PORTAL_MAILER_SECRET   must match vault name portal_mailer_secret
//   AZURE_CLIENT_ID        app 5b9f742e-34cd-4f06-838c-7f575f96de93
//   AZURE_CLIENT_SECRET    client secret from that app registration
//   AZURE_TENANT_ID        1e3ed8b0-fe6e-4034-ad49-2f88a599124f
//
// SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are provided by the platform.
// The Microsoft refresh token stays in Vault. This function must not return it.

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.49.4';
import { scheduleAlertGraphBody } from '../_shared/schedule-alert-email.mjs';
import {
  GRAPH_MAIL_SCOPE,
  GRAPH_SEND_MAIL_URL,
  MAILER_SECRET_HEADER,
  classifyGraphSend,
  classifyTokenExchange,
  mailerAuthorized,
} from '../_shared/portal-mailer-logic.mjs';

const PROJECT_URL = 'https://oztefiymckpyxiewgxtc.supabase.co';
const MAX_SENDS = 8;

const jsonHeaders = {
  'content-type': 'application/json',
  'access-control-allow-origin': '*',
  'access-control-allow-headers': `content-type, ${MAILER_SECRET_HEADER}`,
  'access-control-allow-methods': 'POST, OPTIONS',
};

function json(body: Record<string, unknown>, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: jsonHeaders });
}

function clipError(value: string): string {
  return String(value || '').replace(/\s+/g, ' ').trim().slice(0, 300);
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: jsonHeaders });
  }
  if (req.method !== 'POST') return json({ error: 'method_not_allowed' }, 405);

  const expected = Deno.env.get('PORTAL_MAILER_SECRET') || '';
  const provided = req.headers.get(MAILER_SECRET_HEADER) || '';
  if (!(await mailerAuthorized(expected, provided))) {
    return json({ error: 'unauthorized' }, 401);
  }

  const clientId = Deno.env.get('AZURE_CLIENT_ID') || '';
  const clientSecret = Deno.env.get('AZURE_CLIENT_SECRET') || '';
  const tenantId = Deno.env.get('AZURE_TENANT_ID') || '';
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || '';
  const supabaseUrl = Deno.env.get('SUPABASE_URL') || PROJECT_URL;
  if (!clientId || !clientSecret || !tenantId || !serviceKey) {
    return json({ error: 'mailer_not_configured' }, 503);
  }

  const admin = createClient(supabaseUrl, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const locked = await rpc(admin, 'portal_mail_try_lock', { p_seconds: 240 });
  if (locked.error) return json({ error: 'lock_failed' }, 500);
  if (locked.data !== true) return json({ ok: true, reason: 'busy' });

  const counts = { accepted: 0, failed: 0, uncertain: 0, auth_failure: 0 };
  try {
    const state = await rpc(admin, 'portal_mail_connection_state');
    if (state.error) return json({ error: 'sender_lookup_failed' }, 500);
    if (state.data !== 'ready') return json({ ok: true, reason: state.data || 'no_sender', ...counts });

    const tokenRow = await rpc(admin, 'portal_mail_read_refresh_token');
    if (tokenRow.error) return json({ error: 'token_lookup_failed' }, 500);
    const refreshToken = typeof tokenRow.data === 'string' ? tokenRow.data : '';
    if (!refreshToken) return json({ ok: true, reason: 'no_sender', ...counts });

    const exchanged = await exchangeRefreshToken({ tenantId, clientId, clientSecret, refreshToken });
    const tokenClass = classifyTokenExchange(exchanged);
    if (tokenClass === 'auth_failure') {
      await rpc(admin, 'portal_mail_needs_reconnect', {
        p_error: 'Microsoft rejected the stored sign-in. Reconnect Microsoft.',
      });
      counts.auth_failure += 1;
      return json({ ok: false, reason: 'auth_failure', ...counts });
    }
    if (tokenClass !== 'ok' || !exchanged.accessToken) {
      return json({ ok: false, reason: 'token_unavailable', ...counts }, 503);
    }
    if (exchanged.refreshToken && exchanged.refreshToken !== refreshToken) {
      const rotated = await rpc(admin, 'portal_mail_rotate_refresh_token', { token: exchanged.refreshToken });
      if (rotated.error) console.warn('portal mailer could not store the rotated refresh token');
    }

    for (let i = 0; i < MAX_SENDS; i++) {
      const claimed = await rpc(admin, 'portal_mail_claim_due', { p_limit: 1 });
      if (claimed.error) return json({ error: 'claim_failed', ...counts }, 500);
      const rows = Array.isArray(claimed.data) ? claimed.data : [];
      if (!rows.length) break;

      const row = rows[0] as ClaimedRow;
      const outcome = await sendOne(exchanged.accessToken, row);
      const error = outcome.error;
      const finished = await rpc(admin, 'portal_mail_finish', {
        p_id: row.id,
        p_attempt: row.attempt,
        p_outcome: outcome.outcome,
        p_error: error,
      });
      if (finished.error) console.warn('portal mailer finish failed', outcome.outcome);
      counts[outcome.outcome] += 1;
      if (outcome.outcome === 'auth_failure') break;
    }

    return json({ ok: true, ...counts });
  } finally {
    const unlocked = await rpc(admin, 'portal_mail_unlock');
    if (unlocked.error) console.warn('portal mailer unlock failed');
  }
});

type ClaimedRow = {
  id: string;
  attempt: string;
  email?: string;
  kind?: string;
  details?: Record<string, unknown>;
  recipient_name?: string;
  company_name?: string;
  email_subject_template?: string;
  email_body_template?: string;
};

type RpcResult = { data: unknown; error: { message?: string } | null };

async function rpc(
  admin: ReturnType<typeof createClient>,
  fn: string,
  args?: Record<string, unknown>,
): Promise<RpcResult> {
  const { data, error } = await admin.rpc(fn, args);
  return { data, error };
}

async function exchangeRefreshToken(input: {
  tenantId: string;
  clientId: string;
  clientSecret: string;
  refreshToken: string;
}): Promise<{ httpStatus: number; errorCode: string; accessToken: string; refreshToken: string }> {
  const empty = { httpStatus: 0, errorCode: '', accessToken: '', refreshToken: '' };
  try {
    const body = new URLSearchParams({
      client_id: input.clientId,
      client_secret: input.clientSecret,
      grant_type: 'refresh_token',
      refresh_token: input.refreshToken,
      scope: GRAPH_MAIL_SCOPE,
    });
    const response = await fetch(
      `https://login.microsoftonline.com/${encodeURIComponent(input.tenantId)}/oauth2/v2.0/token`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body,
      },
    );
    let payload: { error?: string; access_token?: string; refresh_token?: string } = {};
    try {
      payload = await response.json();
    } catch {
      payload = {};
    }
    return {
      httpStatus: response.status,
      errorCode: String(payload.error || ''),
      accessToken: String(payload.access_token || ''),
      refreshToken: String(payload.refresh_token || ''),
    };
  } catch {
    return empty;
  }
}

async function sendOne(
  accessToken: string,
  row: ClaimedRow,
): Promise<{ outcome: 'accepted' | 'failed' | 'uncertain' | 'auth_failure'; error: string | null }> {
  const address = String(row.email || '').trim();
  if (!address) {
    return { outcome: 'failed', error: 'Recipient email is missing.' };
  }
  const graphBody = scheduleAlertGraphBody({ ...row, email: address });
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 20000);
  try {
    const response = await fetch(GRAPH_SEND_MAIL_URL, {
      method: 'POST',
      signal: controller.signal,
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(graphBody),
    });
    const outcome = classifyGraphSend(response.status);
    if (outcome === 'accepted') return { outcome, error: null };
    if (outcome === 'auth_failure') {
      return {
        outcome,
        error: 'Microsoft email permission expired. An admin needs to reconnect Microsoft.',
      };
    }
    if (outcome === 'uncertain') {
      return { outcome, error: 'Connection interrupted. Check Sent Items before retrying.' };
    }
    return {
      outcome: 'failed',
      error: clipError(`Microsoft rejected the email (${response.status}).`),
    };
  } catch {
    return { outcome: 'uncertain', error: 'Connection interrupted. Check Sent Items before retrying.' };
  } finally {
    clearTimeout(timeout);
  }
}
