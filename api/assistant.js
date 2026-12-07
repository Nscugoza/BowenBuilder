// Staff scheduling assistant. Reads use the caller's Supabase token so RLS
// applies. Proposal tools return a card; they do not write. Confirm happens
// in the browser through the same schedule functions the app already uses.
//
// Vercel deployments authenticate to AI Gateway with VERCEL_OIDC_TOKEN.
// Anywhere else, set AI_GATEWAY_API_KEY. Neither value is sent to the browser.

import { createClient } from '@supabase/supabase-js';
import { APICallError, generateText, isStepCount } from 'ai';
import { createAssistantTools } from '../lib/assistant-tools.mjs';
import {
  ASSISTANT_MAX_OUTPUT_TOKENS,
  ASSISTANT_MAX_STEPS,
  assistantModel,
  buildSystemPrompt
} from '../lib/assistant-prompt.mjs';

const SUPABASE_URL = 'https://oztefiymckpyxiewgxtc.supabase.co';
const SUPABASE_PUBLISHABLE_KEY = 'sb_publishable__ItoYGeHKEGTBFiE7JM74w_1F-qERVe';

const WINDOW_MS = 10 * 60 * 1000;
const MAX_REQUESTS = 20;
const MAX_MESSAGES = 8;
const MAX_MESSAGE_CHARS = 1500;
const hits = new Map();

const MESSAGES = {
  not_configured: 'The assistant is not configured. It needs the automatic Vercel login on this deployment, or an AI Gateway API key, before it can answer. Nothing was changed.',
  credits: 'The assistant cannot reach its model yet. The free AI Gateway credit may not cover this model, or the team may need AI Gateway credits. Nothing was changed.',
  rate_limited: 'The assistant is pausing for a few minutes because this account has sent a lot of requests. Nothing was changed.',
  unavailable: 'The assistant could not answer just now. Nothing was changed.',
  staff_only: 'The assistant is only available to BowenBuilder staff.',
  sign_in: 'Sign in to BowenBuilder before using the assistant.'
};

function send(res, status, code, message, extra = {}) {
  res.status(status).json({ code, message: message || MESSAGES[code] || MESSAGES.unavailable, ...extra });
}

function bearerToken(req) {
  const header = String(req.headers.authorization || req.headers.Authorization || '');
  const match = header.match(/^Bearer\s+(.+)$/i);
  return match ? match[1].trim() : '';
}

function gatewayConfigured() {
  return Boolean(process.env.AI_GATEWAY_API_KEY || process.env.VERCEL_OIDC_TOKEN);
}

function allowRequest(userId) {
  const now = Date.now();
  const recent = (hits.get(userId) || []).filter(time => now - time < WINDOW_MS);
  if (recent.length >= MAX_REQUESTS) {
    hits.set(userId, recent);
    return false;
  }
  recent.push(now);
  hits.set(userId, recent);
  if (hits.size > 2000) {
    for (const [key, times] of hits) {
      if (!times.some(time => now - time < WINDOW_MS)) hits.delete(key);
    }
  }
  return true;
}

function readBody(req) {
  if (req.body && typeof req.body === 'object') return req.body;
  if (typeof req.body === 'string' && req.body.trim()) return JSON.parse(req.body);
  return {};
}

function sanitizeMessages(body) {
  const source = Array.isArray(body?.messages) ? body.messages : [];
  return source.slice(-MAX_MESSAGES).map(message => {
    const role = message?.role === 'assistant' ? 'assistant' : message?.role === 'user' ? 'user' : '';
    const content = String(message?.content || '').trim().slice(0, MAX_MESSAGE_CHARS);
    return role && content ? { role, content } : null;
  }).filter(Boolean);
}

function userClient(token) {
  return createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, {
    global: { headers: { Authorization: `Bearer ${token}` } },
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false }
  });
}

function publicAiFailure(error) {
  const status = Number(error?.statusCode || error?.status || 0);
  const detail = `${error?.message || ''} ${error?.responseBody || ''}`;
  if (status === 401 || /oidc|api key|unauthorized/i.test(detail)) return ['not_configured', 503];
  if (status === 402 || status === 403) return ['credits', 503];
  if (status === 429) return ['rate_limited', 429];
  return ['unavailable', 502];
}

function dedupeProposals(proposals) {
  const seen = new Set();
  return proposals.filter(proposal => {
    const key = [
      proposal.kind,
      proposal.item_id,
      proposal.lot_id,
      proposal.name,
      proposal.start_date,
      proposal.end_date,
      proposal.appointment_time,
      proposal.notes,
      proposal.crew
    ].join('|');
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export default async function handler(req, res) {
  try {
    if (req.method !== 'POST') {
      send(res, 405, 'method', 'Use POST.');
      return;
    }

    const token = bearerToken(req);
    if (!token) {
      send(res, 401, 'sign_in', MESSAGES.sign_in);
      return;
    }

    const supabase = userClient(token);
    const { data: userData, error: userError } = await supabase.auth.getUser(token);
    const user = userData?.user;
    if (userError || !user?.id) {
      send(res, 401, 'sign_in', MESSAGES.sign_in);
      return;
    }

    const { data: staff, error: staffError } = await supabase.rpc('bowenbuilder_is_staff');
    if (staffError || staff !== true) {
      send(res, 403, 'staff_only', MESSAGES.staff_only);
      return;
    }

    if (!allowRequest(user.id)) {
      send(res, 429, 'rate_limited', MESSAGES.rate_limited);
      return;
    }

    let body;
    try {
      body = readBody(req);
    } catch {
      send(res, 400, 'bad_request', 'The assistant could not read that message.');
      return;
    }
    const messages = sanitizeMessages(body);
    if (!messages.some(message => message.role === 'user')) {
      send(res, 400, 'bad_request', 'Type a scheduling request first.');
      return;
    }

    if (!gatewayConfigured()) {
      send(res, 503, 'not_configured', MESSAGES.not_configured);
      return;
    }

    const proposals = [];
    const result = await generateText({
      model: assistantModel(),
      system: buildSystemPrompt(new Date()),
      messages,
      tools: createAssistantTools({ supabase, proposals, now: new Date() }),
      stopWhen: isStepCount(ASSISTANT_MAX_STEPS),
      maxOutputTokens: ASSISTANT_MAX_OUTPUT_TOKENS,
      maxRetries: 1,
      temperature: 0.2,
      abortSignal: AbortSignal.timeout(25000)
    });

    const ready = dedupeProposals(proposals);
    const reply = String(result.text || '').trim()
      || (ready.length
        ? 'I prepared this change. Nothing is saved until you press Confirm.'
        : 'I need a little more detail before I can prepare a schedule change.');

    send(res, 200, 'ok', reply, { reply, proposals: ready });
  } catch (error) {
    const [code, status] = error instanceof APICallError || error?.statusCode
      ? publicAiFailure(error)
      : ['unavailable', 502];
    console.error('assistant_error', code);
    if (!res.headersSent) send(res, status, code, MESSAGES[code]);
  }
}
