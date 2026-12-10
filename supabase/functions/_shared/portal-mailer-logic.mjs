// Decisions the portal-alert-mailer edge function uses. SQL applies the
// same backoff and the same auth-failure rule. Tests cover this module and
// the migration text together.

export const BACKOFF_MINUTES = Object.freeze([1, 5, 15, 60]);
export const MAX_ATTEMPTS = 5;
export const MAILER_SECRET_HEADER = 'x-portal-mailer-secret';
// v2 token endpoint requires the Graph resource scope. "Mail.Send" alone is
// not a valid scope string.
export const GRAPH_MAIL_SCOPE = 'offline_access https://graph.microsoft.com/Mail.Send';
export const GRAPH_SEND_MAIL_URL = 'https://graph.microsoft.com/v1.0/me/sendMail';

const AUTH_TOKEN_ERRORS = new Set([
  'invalid_grant',
  'interaction_required',
  'consent_required'
]);

export function backoffMinutes(attemptCountAfterFailure) {
  const n = Number(attemptCountAfterFailure);
  if (!Number.isInteger(n) || n < 1) return null;
  if (n >= MAX_ATTEMPTS) return null;
  return BACKOFF_MINUTES[n - 1];
}

// Fail closed: a missing secret, a missing header, or any mismatch is unauthorized.
// Digests are equal length, then compared byte by byte so the loop does not
// stop on the first different character.
export async function mailerAuthorized(expected, provided) {
  try {
    if (typeof expected !== 'string' || typeof provided !== 'string') return false;
    if (expected.length === 0 || provided.length === 0) return false;
    const encoder = new TextEncoder();
    const [leftDigest, rightDigest] = await Promise.all([
      crypto.subtle.digest('SHA-256', encoder.encode(expected)),
      crypto.subtle.digest('SHA-256', encoder.encode(provided))
    ]);
    const left = new Uint8Array(leftDigest);
    const right = new Uint8Array(rightDigest);
    if (left.length !== right.length || left.length === 0) return false;
    let diff = 0;
    for (let i = 0; i < left.length; i++) diff |= left[i] ^ right[i];
    return diff === 0;
  } catch {
    return false;
  }
}

export function classifyTokenExchange({ httpStatus, errorCode, accessToken } = {}) {
  const code = String(errorCode || '').trim().toLowerCase();
  if (AUTH_TOKEN_ERRORS.has(code) || httpStatus === 401) return 'auth_failure';
  if (httpStatus >= 200 && httpStatus < 300 && accessToken) return 'ok';
  return 'retryable_exchange';
}

export function classifyGraphSend(httpStatus) {
  if (httpStatus === 202) return 'accepted';
  // 401 is the specified auth failure. 403 is included because Graph uses it
  // when delegated Mail.Send is missing or expired (the Dec 9 cabinet alert).
  if (httpStatus === 401 || httpStatus === 403) return 'auth_failure';
  if (httpStatus === 0 || httpStatus == null || Number.isNaN(Number(httpStatus))) return 'uncertain';
  if (httpStatus >= 400 && httpStatus < 600) return 'failed';
  return 'uncertain';
}

export function finishPlan({ outcome, attemptCount } = {}) {
  const count = Number.isInteger(attemptCount) ? attemptCount : Number(attemptCount) || 0;
  if (outcome === 'accepted') {
    return {
      email_state: 'accepted',
      attempt_count: count,
      backoff_minutes: null,
      burn: false,
      needs_reconnect: false,
      auto_resend: false
    };
  }
  if (outcome === 'uncertain') {
    return {
      email_state: 'uncertain',
      attempt_count: count,
      backoff_minutes: null,
      burn: false,
      needs_reconnect: false,
      auto_resend: false
    };
  }
  if (outcome === 'auth_failure') {
    return {
      email_state: 'pending',
      attempt_count: count,
      backoff_minutes: null,
      burn: false,
      needs_reconnect: true,
      auto_resend: false
    };
  }
  if (outcome === 'failed') {
    const nextCount = count + 1;
    const backoff = backoffMinutes(nextCount);
    return {
      email_state: 'failed',
      attempt_count: nextCount,
      backoff_minutes: backoff,
      burn: true,
      terminal: backoff == null,
      needs_reconnect: false,
      auto_resend: backoff != null
    };
  }
  throw new Error('unknown mail outcome');
}
