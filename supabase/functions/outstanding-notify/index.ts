// BowenBuilder 6.4 Web Push sender.
//
// Deploy with JWT verification off. The database calls this with the shared
// secret, not a user JWT:
//   supabase functions deploy outstanding-notify --no-verify-jwt
//
// Secrets (supabase secrets set). Never commit the private key.
//   OUTSTANDING_NOTIFY_SECRET   must match vault name outstanding_notify_secret
//   VAPID_PUBLIC_KEY            URL-safe base64 public key (also returned by GET)
//   VAPID_PRIVATE_KEY           URL-safe base64 private key
//   VAPID_SUBJECT               mailto: contact, for example mailto:nick@bowenhomes.com
//
// SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are provided by the platform.
// Generate a key pair with: npx web-push generate-vapid-keys

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.49.4';
import webPush from 'npm:web-push@3.6.7';

const PROJECT_URL = 'https://oztefiymckpyxiewgxtc.supabase.co';

type Kind = 'created' | 'done' | 'digest';

type PushBody = {
  kind?: Kind;
  item_id?: string | null;
  user_id?: string | null;
  local_date?: string | null;
  item_count?: number | null;
};

type SubscriptionRow = {
  id: string;
  user_id: string;
  endpoint: string;
  p256dh: string;
  auth: string;
};

const jsonHeaders = {
  'content-type': 'application/json',
  'access-control-allow-origin': '*',
  'access-control-allow-headers': 'content-type, x-outstanding-secret',
  'access-control-allow-methods': 'GET, POST, OPTIONS',
};

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: jsonHeaders });
}

function safeEqual(left: string, right: string): boolean {
  const encoder = new TextEncoder();
  const a = encoder.encode(left);
  const b = encoder.encode(right);
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

function clip(value: string, max = 140): string {
  const text = value.replace(/\s+/g, ' ').trim();
  if (text.length <= max) return text;
  return `${text.slice(0, max - 1)}…`;
}

function appUrl(path: string): string {
  return new URL(path, 'https://bowen-builder.vercel.app').href;
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: jsonHeaders });
  }

  if (req.method === 'GET') {
    const publicKey = Deno.env.get('VAPID_PUBLIC_KEY') || '';
    if (!publicKey) return json({ error: 'push_not_configured' }, 503);
    return json({ publicKey });
  }

  if (req.method !== 'POST') return json({ error: 'method_not_allowed' }, 405);

  const expected = Deno.env.get('OUTSTANDING_NOTIFY_SECRET') || '';
  const provided = req.headers.get('x-outstanding-secret') || '';
  if (!expected || !provided || !safeEqual(provided, expected)) {
    return json({ error: 'unauthorized' }, 401);
  }

  const privateKey = Deno.env.get('VAPID_PRIVATE_KEY') || '';
  const publicKey = Deno.env.get('VAPID_PUBLIC_KEY') || '';
  const subject = Deno.env.get('VAPID_SUBJECT') || 'mailto:nick@bowenhomes.com';
  if (!privateKey || !publicKey) return json({ error: 'push_not_configured' }, 503);

  let body: PushBody;
  try {
    body = await req.json();
  } catch {
    return json({ error: 'bad_json' }, 400);
  }

  const kind = body.kind;
  if (kind !== 'created' && kind !== 'done' && kind !== 'digest') {
    return json({ error: 'bad_kind' }, 400);
  }

  const supabaseUrl = Deno.env.get('SUPABASE_URL') || PROJECT_URL;
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || '';
  if (!serviceKey) return json({ error: 'service_not_configured' }, 503);

  const admin = createClient(supabaseUrl, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  webPush.setVapidDetails(subject, publicKey, privateKey);

  const message = await buildMessage(admin, kind, body);
  if (!message) return json({ sent: 0, reason: 'nothing_to_send' });
  if (message.userIds.length === 0) return json({ sent: 0, reason: 'no_recipients' });

  const { data: rows, error } = await admin
    .from('push_subscriptions')
    .select('id, user_id, endpoint, p256dh, auth')
    .in('user_id', message.userIds);

  if (error) {
    console.warn('push subscription lookup failed');
    return json({ error: 'subscription_lookup_failed' }, 500);
  }

  const subscriptions = (rows || []) as SubscriptionRow[];
  let sent = 0;
  const stale: string[] = [];

  await Promise.all(subscriptions.map(async (row) => {
    try {
      await webPush.sendNotification(
        {
          endpoint: row.endpoint,
          keys: { p256dh: row.p256dh, auth: row.auth },
        },
        JSON.stringify(message.payload),
      );
      sent += 1;
    } catch (err) {
      const statusCode = Number((err as { statusCode?: number }).statusCode || 0);
      if (statusCode === 404 || statusCode === 410) stale.push(row.id);
      else console.warn('push send failed', statusCode || 'unknown');
    }
  }));

  if (stale.length) {
    await admin.from('push_subscriptions').delete().in('id', stale);
  }

  return json({ sent, removed: stale.length });
});

async function buildMessage(
  admin: ReturnType<typeof createClient>,
  kind: Kind,
  body: PushBody,
): Promise<{ userIds: string[]; payload: Record<string, string> } | null> {
  if (kind === 'digest') {
    const userId = String(body.user_id || '');
    if (!userId) return null;
    const recipients = await staffOnly(admin, [userId]);
    if (!recipients.length) return null;

    const { data: openItems } = await admin
      .from('outstanding_items')
      .select('id, description, lot_id, assigned_to, status')
      .eq('status', 'open');

    const lotIds = [...new Set((openItems || []).map((row) => row.lot_id).filter(Boolean))];
    const { data: lots } = lotIds.length
      ? await admin.from('lots').select('id, lot_name, subdivision_id, active').in('id', lotIds)
      : { data: [] };

    const { data: roles } = await admin
      .from('subdivision_role_assignments')
      .select('subdivision_id')
      .eq('user_id', userId)
      .eq('role', 'punchout');

    const subdivisions = new Set((roles || []).map((row) => row.subdivision_id));
    const lotById = new Map((lots || []).map((lot) => [lot.id, lot]));
    const mine = (openItems || []).filter((item) => {
      const lot = lotById.get(item.lot_id);
      if (!lot?.active || !subdivisions.has(lot.subdivision_id)) return false;
      return !item.assigned_to || item.assigned_to === userId;
    });
    if (!mine.length) return null;

    const names: string[] = [];
    for (const item of mine) {
      const name = lotById.get(item.lot_id)?.lot_name;
      if (name && !names.includes(name)) names.push(name);
      if (names.length === 3) break;
    }
    const extra = mine.length > names.length ? ` and more` : '';
    const countLabel = mine.length === 1 ? '1 open item' : `${mine.length} open items`;

    return {
      userIds: recipients,
      payload: {
        title: 'Open outstanding items',
        body: clip(`${countLabel}. ${names.join(', ')}${extra}`),
        url: appUrl('/?my_items=1'),
      },
    };
  }

  const itemId = String(body.item_id || '');
  if (!itemId) return null;

  const { data: item } = await admin
    .from('outstanding_items')
    .select('id, description, trade_category, lot_id, assigned_to, status')
    .eq('id', itemId)
    .maybeSingle();
  if (!item) return null;
  if (kind === 'done' && item.status !== 'done') return null;

  const { data: lot } = await admin
    .from('lots')
    .select('id, lot_name, subdivision_id')
    .eq('id', item.lot_id)
    .maybeSingle();
  if (!lot) return null;

  let userIds: string[] = [];
  if (kind === 'created') {
    if (item.assigned_to) userIds = [item.assigned_to];
    else {
      const { data: punchout } = await admin
        .from('subdivision_role_assignments')
        .select('user_id')
        .eq('subdivision_id', lot.subdivision_id)
        .eq('role', 'punchout');
      userIds = (punchout || []).map((row) => row.user_id);
    }
  } else {
    const { data: supers } = await admin
      .from('subdivision_role_assignments')
      .select('user_id')
      .eq('subdivision_id', lot.subdivision_id)
      .eq('role', 'superintendent');
    userIds = (supers || []).map((row) => row.user_id);
  }

  const recipients = await staffOnly(admin, userIds);
  const lotName = lot.lot_name || 'Lot';
  const trade = item.trade_category ? `${item.trade_category}: ` : '';
  const description = clip(String(item.description || 'Outstanding item'), 120);
  const url = appUrl(`/?open_lot=${encodeURIComponent(lot.id)}&open_item=${encodeURIComponent(item.id)}`);

  return {
    userIds: recipients,
    payload: {
      title: kind === 'created' ? 'New outstanding item' : 'Outstanding item ready to verify',
      body: clip(`${lotName} · ${trade}${description}`),
      url,
      lotId: String(lot.id),
      itemId: String(item.id),
    },
  };
}

async function staffOnly(
  admin: ReturnType<typeof createClient>,
  userIds: string[],
): Promise<string[]> {
  const ids = [...new Set(userIds.filter(Boolean))];
  if (!ids.length) return [];

  const [{ data: profiles }, { data: portal }] = await Promise.all([
    admin.from('profiles').select('id').in('id', ids),
    admin.from('portal_users').select('user_id').in('user_id', ids).eq('active', true),
  ]);

  const staff = new Set((profiles || []).map((row) => row.id));
  const vendors = new Set((portal || []).map((row) => row.user_id));
  return ids.filter((id) => staff.has(id) && !vendors.has(id));
}
