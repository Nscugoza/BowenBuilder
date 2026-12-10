-- BowenBuilder 7.1: send vendor schedule alerts from the server.
-- Do not apply this file from the agent. Do not run supabase db push.
-- Nick applies it, sets the secrets, and deploys portal-alert-mailer himself.
--
-- pg_net, pg_cron, and vault are already installed (same as outstanding push).
-- Vault secret the trigger reads: portal_mailer_secret
--   select vault.create_secret('<same value as PORTAL_MAILER_SECRET>',
--     'portal_mailer_secret', 'Bearer shared secret for portal-alert-mailer');
-- The Microsoft refresh token is a different vault secret, portal_mail_refresh_token,
-- created by portal_mail_store_refresh_token. Never select that secret from a client.

alter table portal_alerts_private.notifications
  add column if not exists attempt_count integer not null default 0,
  add column if not exists next_attempt_at timestamptz,
  add column if not exists last_error text;

alter table portal_alerts_private.notifications
  drop constraint if exists notifications_attempt_count_check;

alter table portal_alerts_private.notifications
  add constraint notifications_attempt_count_check check (attempt_count >= 0);

comment on column portal_alerts_private.notifications.attempt_count is
  'Send attempts that reached Microsoft or failed in transit. Auth failures do not increment this.';

comment on column portal_alerts_private.notifications.next_attempt_at is
  'When a failed row may be claimed again. Null on a failed row means the attempt cap was reached.';

comment on column portal_alerts_private.notifications.last_error is
  'Last mailer error. Uncertain rows are never claimed from this column.';

create table if not exists portal_alerts_private.mail_sender (
  id boolean primary key default true check (id),
  sender_email text,
  vault_secret_id uuid,
  updated_at timestamptz not null default now(),
  needs_reconnect boolean not null default false,
  last_error text,
  mailer_locked_until timestamptz
);

alter table portal_alerts_private.mail_sender
  add column if not exists mailer_locked_until timestamptz;

comment on table portal_alerts_private.mail_sender is
  'The one Microsoft mailbox that sends vendor alerts. The refresh token lives in Vault, never in this row.';

alter table portal_alerts_private.mail_sender enable row level security;
alter table portal_alerts_private.mail_sender force row level security;
revoke all on table portal_alerts_private.mail_sender from public, anon, authenticated;

create index if not exists notifications_mail_due_idx
  on portal_alerts_private.notifications (created_at, id)
  where email_state in ('pending', 'failed', 'sending');

-- 1, 5, 15, then 60 minutes. The 5th failure is terminal: this returns null.
create or replace function portal_alerts_private.mail_backoff(p_attempt_count integer)
returns interval
language sql
immutable
security definer
set search_path = ''
as $$
  select case p_attempt_count
    when 1 then interval '1 minute'
    when 2 then interval '5 minutes'
    when 3 then interval '15 minutes'
    when 4 then interval '60 minutes'
    else null
  end;
$$;

revoke all on function portal_alerts_private.mail_backoff(integer) from public, anon, authenticated, service_role;

create or replace function portal_alerts_private.assert_service()
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception 'Service access required' using errcode = '42501';
  end if;
end;
$$;

revoke all on function portal_alerts_private.assert_service() from public, anon, authenticated, service_role;

create or replace function portal_alerts_private.sweep_stale_sends()
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  -- A send that disappeared mid-flight may already be in Sent Items.
  -- Mark it uncertain and do not schedule another attempt.
  update portal_alerts_private.notifications
  set email_state = 'uncertain',
      email_error = 'Sending was interrupted. Check Sent Items before retrying.',
      last_error = 'Sending was interrupted. Check Sent Items before retrying.',
      next_attempt_at = null
  where email_state = 'sending'
    and email_claimed_at < now() - interval '5 minutes';
end;
$$;

revoke all on function portal_alerts_private.sweep_stale_sends() from public, anon, authenticated, service_role;

create or replace function portal_alerts_private.queue_mailer()
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_secret text;
begin
  perform portal_alerts_private.sweep_stale_sends();

  if not exists (
    select 1
    from portal_alerts_private.mail_sender s
    where s.id = true
      and s.needs_reconnect = false
      and s.vault_secret_id is not null
  ) then
    return;
  end if;

  select ds.decrypted_secret
    into v_secret
  from vault.decrypted_secrets ds
  where ds.name = 'portal_mailer_secret'
  limit 1;

  if coalesce(v_secret, '') = '' then
    raise warning 'portal_mailer_secret is not in vault; vendor alert mail skipped';
    return;
  end if;

  perform net.http_post(
    url := 'https://oztefiymckpyxiewgxtc.supabase.co/functions/v1/portal-alert-mailer',
    body := '{}'::jsonb,
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'apikey', 'sb_publishable__ItoYGeHKEGTBFiE7JM74w_1F-qERVe',
      'x-portal-mailer-secret', v_secret
    ),
    timeout_milliseconds := 5000
  );
exception
  when others then
    raise warning 'portal mailer queue skipped: %', sqlerrm;
end;
$$;

revoke all on function portal_alerts_private.queue_mailer() from public, anon, authenticated, service_role;

create or replace function portal_alerts_private.notify_mailer()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if exists (select 1 from inserted where email_state = 'pending') then
    perform portal_alerts_private.queue_mailer();
  end if;
  return null;
exception
  when others then
    raise warning 'portal mailer notify skipped: %', sqlerrm;
    return null;
end;
$$;

revoke all on function portal_alerts_private.notify_mailer() from public, anon, authenticated, service_role;

drop trigger if exists portal_alert_mailer_notify on portal_alerts_private.notifications;

create trigger portal_alert_mailer_notify
  after insert on portal_alerts_private.notifications
  referencing new table as inserted
  for each statement
  execute function portal_alerts_private.notify_mailer();

create or replace function public.portal_mail_store_refresh_token(token text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_email text;
  v_token text := nullif(btrim(token), '');
  v_secret_id uuid;
begin
  if v_uid is null or not coalesce(public.bowenbuilder_is_admin(), false) then
    raise exception 'Administrator access required' using errcode = '42501';
  end if;
  if v_token is null or length(v_token) < 20 or length(v_token) > 12000 then
    raise exception 'Microsoft did not return a refresh token. Use Reconnect Microsoft and approve offline access.';
  end if;

  select u.email into v_email from auth.users u where u.id = v_uid;
  if coalesce(btrim(v_email), '') = '' then
    v_email := nullif(btrim(coalesce(auth.jwt() ->> 'email', '')), '');
  end if;
  if coalesce(btrim(v_email), '') = '' then
    raise exception 'Signed-in account has no email address';
  end if;

  select s.vault_secret_id into v_secret_id
  from portal_alerts_private.mail_sender s
  where s.id = true;

  if v_secret_id is null then
    select vs.id into v_secret_id
    from vault.secrets vs
    where vs.name = 'portal_mail_refresh_token'
    order by vs.created_at desc
    limit 1;
  end if;

  if v_secret_id is not null then
    perform vault.update_secret(
      v_secret_id,
      v_token,
      'portal_mail_refresh_token',
      'Delegated Microsoft refresh token for BowenBuilder vendor alerts',
      null
    );
  else
    v_secret_id := vault.create_secret(
      v_token,
      'portal_mail_refresh_token',
      'Delegated Microsoft refresh token for BowenBuilder vendor alerts',
      null
    );
  end if;

  insert into portal_alerts_private.mail_sender (
    id, sender_email, vault_secret_id, updated_at, needs_reconnect, last_error
  )
  values (true, v_email, v_secret_id, now(), false, null)
  on conflict (id) do update
    set sender_email = excluded.sender_email,
        vault_secret_id = excluded.vault_secret_id,
        updated_at = now(),
        needs_reconnect = false,
        last_error = null;

  perform portal_alerts_private.queue_mailer();

  return jsonb_build_object(
    'ok', true,
    'sender_email', v_email,
    'needs_reconnect', false
  );
end;
$$;

revoke all on function public.portal_mail_store_refresh_token(text) from public, anon, authenticated, service_role;
grant execute on function public.portal_mail_store_refresh_token(text) to authenticated;

create or replace function public.portal_mail_sender_status()
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_row portal_alerts_private.mail_sender;
begin
  if auth.uid() is null or not coalesce(public.bowenbuilder_is_admin(), false) then
    raise exception 'Administrator access required' using errcode = '42501';
  end if;

  select * into v_row from portal_alerts_private.mail_sender where id = true;
  if not found then
    return jsonb_build_object(
      'has_sender', false,
      'needs_reconnect', true,
      'sender_email', null,
      'updated_at', null,
      'last_error', null
    );
  end if;

  return jsonb_build_object(
    'has_sender', v_row.vault_secret_id is not null and coalesce(btrim(v_row.sender_email), '') <> '',
    'needs_reconnect', v_row.needs_reconnect,
    'sender_email', v_row.sender_email,
    'updated_at', v_row.updated_at,
    'last_error', v_row.last_error
  );
end;
$$;

revoke all on function public.portal_mail_sender_status() from public, anon, authenticated, service_role;
grant execute on function public.portal_mail_sender_status() to authenticated;

create or replace function public.portal_mail_connection_state()
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_row portal_alerts_private.mail_sender;
begin
  perform portal_alerts_private.assert_service();
  select * into v_row from portal_alerts_private.mail_sender where id = true;
  if not found or v_row.vault_secret_id is null then
    return 'no_sender';
  end if;
  if v_row.needs_reconnect then
    return 'needs_reconnect';
  end if;
  return 'ready';
end;
$$;

revoke all on function public.portal_mail_connection_state() from public, anon, authenticated;
grant execute on function public.portal_mail_connection_state() to service_role;

create or replace function public.portal_mail_read_refresh_token()
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id uuid;
  v_reconnect boolean;
  v_token text;
begin
  perform portal_alerts_private.assert_service();
  select s.vault_secret_id, s.needs_reconnect
    into v_id, v_reconnect
  from portal_alerts_private.mail_sender s
  where s.id = true;

  if v_id is null or coalesce(v_reconnect, true) then
    return null;
  end if;

  select ds.decrypted_secret
    into v_token
  from vault.decrypted_secrets ds
  where ds.id = v_id;

  return nullif(v_token, '');
end;
$$;

revoke all on function public.portal_mail_read_refresh_token() from public, anon, authenticated;
grant execute on function public.portal_mail_read_refresh_token() to service_role;

create or replace function public.portal_mail_rotate_refresh_token(token text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_token text := nullif(btrim(token), '');
  v_id uuid;
begin
  perform portal_alerts_private.assert_service();
  if v_token is null or length(v_token) < 20 or length(v_token) > 12000 then
    raise exception 'Rotated Microsoft token was empty';
  end if;

  select s.vault_secret_id into v_id
  from portal_alerts_private.mail_sender s
  where s.id = true;

  if v_id is null then
    raise exception 'No Microsoft mailbox is stored';
  end if;

  perform vault.update_secret(
    v_id,
    v_token,
    'portal_mail_refresh_token',
    'Delegated Microsoft refresh token for BowenBuilder vendor alerts',
    null
  );

  update portal_alerts_private.mail_sender
  set updated_at = now()
  where id = true;
end;
$$;

revoke all on function public.portal_mail_rotate_refresh_token(text) from public, anon, authenticated;
grant execute on function public.portal_mail_rotate_refresh_token(text) to service_role;

create or replace function public.portal_mail_needs_reconnect(p_error text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform portal_alerts_private.assert_service();
  insert into portal_alerts_private.mail_sender (id, needs_reconnect, last_error, updated_at)
  values (true, true, left(coalesce(p_error, 'Microsoft authorization failed'), 300), now())
  on conflict (id) do update
    set needs_reconnect = true,
        last_error = left(coalesce(p_error, 'Microsoft authorization failed'), 300),
        updated_at = now();
end;
$$;

revoke all on function public.portal_mail_needs_reconnect(text) from public, anon, authenticated;
grant execute on function public.portal_mail_needs_reconnect(text) to service_role;

create or replace function public.portal_mail_try_lock(p_seconds integer default 150)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_seconds integer := least(greatest(coalesce(p_seconds, 150), 30), 300);
begin
  perform portal_alerts_private.assert_service();
  if not exists (select 1 from portal_alerts_private.mail_sender where id = true) then
    return true;
  end if;

  update portal_alerts_private.mail_sender
  set mailer_locked_until = now() + make_interval(secs => v_seconds)
  where id = true
    and (mailer_locked_until is null or mailer_locked_until < now());

  return found;
end;
$$;

revoke all on function public.portal_mail_try_lock(integer) from public, anon, authenticated;
grant execute on function public.portal_mail_try_lock(integer) to service_role;

create or replace function public.portal_mail_unlock()
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform portal_alerts_private.assert_service();
  update portal_alerts_private.mail_sender
  set mailer_locked_until = null
  where id = true;
end;
$$;

revoke all on function public.portal_mail_unlock() from public, anon, authenticated;
grant execute on function public.portal_mail_unlock() to service_role;

-- CLAIM_DUE_BEGIN
-- Claims pending rows that are due, and failed rows whose backoff has elapsed
-- and that still have attempts left. Uncertain rows are never claimed.
create or replace function public.portal_mail_claim_due(p_limit integer default 1)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_limit integer := least(greatest(coalesce(p_limit, 1), 1), 15);
  v_row portal_alerts_private.notifications;
  v_attempt uuid;
  v_results jsonb := '[]'::jsonb;
  v_state text;
begin
  perform portal_alerts_private.assert_service();
  perform portal_alerts_private.sweep_stale_sends();

  select public.portal_mail_connection_state() into v_state;
  if v_state is distinct from 'ready' then
    return '[]'::jsonb;
  end if;

  for v_row in
    select q.*
    from portal_alerts_private.notifications q
    where q.email_state in ('pending', 'failed')
      and q.email_state <> 'uncertain'
      and (
        (
          q.email_state = 'pending'
          and (q.next_attempt_at is null or q.next_attempt_at <= now())
        )
        or (
          q.email_state = 'failed'
          and q.attempt_count < 5
          and q.next_attempt_at is not null
          and q.next_attempt_at <= now()
        )
      )
    order by q.created_at, q.id
    for update skip locked
    limit 50
  loop
    if not portal_alerts_private.deliverable(v_row) then
      update portal_alerts_private.notifications
      set email_state = 'skipped',
          email_error = 'Rule, recipient or subdivision access is no longer enabled.',
          last_error = 'Rule, recipient or subdivision access is no longer enabled.',
          next_attempt_at = null
      where id = v_row.id
        and email_state in ('pending', 'failed');
      continue;
    end if;

    v_attempt := gen_random_uuid();
    update portal_alerts_private.notifications
    set email_state = 'sending',
        email_attempt = v_attempt,
        email_claimed_by = null,
        email_claimed_at = now()
    where id = v_row.id;

    v_results := v_results || jsonb_build_array(jsonb_build_object(
      'id', v_row.id,
      'attempt', v_attempt,
      'kind', v_row.kind,
      'details', v_row.details,
      'attempt_count', v_row.attempt_count,
      'email', (select email from public.portal_users where id = v_row.portal_user_id),
      'recipient_name', (select full_name from public.portal_users where id = v_row.portal_user_id),
      'company_name', (select name from public.vendor_companies where id = v_row.company_id),
      'email_subject_template', (select email_subject_template from portal_alerts_private.rules where id = v_row.rule_id),
      'email_body_template', (select email_body_template from portal_alerts_private.rules where id = v_row.rule_id)
    ));
    exit when jsonb_array_length(v_results) >= v_limit;
  end loop;

  return v_results;
end;
$$;
-- CLAIM_DUE_END

revoke all on function public.portal_mail_claim_due(integer) from public, anon, authenticated;
grant execute on function public.portal_mail_claim_due(integer) to service_role;

create or replace function public.portal_mail_finish(
  p_id uuid,
  p_attempt uuid,
  p_outcome text,
  p_error text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_row portal_alerts_private.notifications;
  v_next integer;
  v_wait interval;
  v_error text := left(p_error, 300);
begin
  perform portal_alerts_private.assert_service();
  if p_outcome not in ('accepted', 'failed', 'uncertain', 'auth_failure') then
    raise exception 'Invalid email result';
  end if;

  select * into v_row
  from portal_alerts_private.notifications
  where id = p_id
    and email_attempt = p_attempt
    and email_state = 'sending'
  for update;

  if not found then
    return jsonb_build_object('ok', true, 'duplicate', true);
  end if;

  -- AUTH_FAILURE_BEGIN
  -- invalid_grant and HTTP 401/403. Leave the row pending and do not burn an attempt.
  if p_outcome = 'auth_failure' then
    update portal_alerts_private.notifications
    set email_state = 'pending',
        email_error = v_error,
        last_error = v_error,
        email_attempt = null,
        email_claimed_by = null,
        email_claimed_at = null
    where id = v_row.id;

    update portal_alerts_private.mail_sender
    set needs_reconnect = true,
        last_error = coalesce(v_error, 'Microsoft authorization failed'),
        updated_at = now()
    where id = true;

    return jsonb_build_object('ok', true, 'outcome', 'auth_failure', 'attempt_count', v_row.attempt_count);
  end if;
  -- AUTH_FAILURE_END

  if p_outcome = 'uncertain' then
    update portal_alerts_private.notifications
    set email_state = 'uncertain',
        email_error = coalesce(v_error, 'Connection interrupted. Check Sent Items before retrying.'),
        last_error = coalesce(v_error, 'Connection interrupted. Check Sent Items before retrying.'),
        next_attempt_at = null
    where id = v_row.id;
    return jsonb_build_object('ok', true, 'outcome', 'uncertain');
  end if;

  if p_outcome = 'accepted' then
    update portal_alerts_private.notifications
    set email_state = 'accepted',
        email_error = null,
        last_error = null,
        email_accepted_at = now(),
        next_attempt_at = null
    where id = v_row.id;
    return jsonb_build_object('ok', true, 'outcome', 'accepted');
  end if;

  v_next := v_row.attempt_count + 1;
  v_wait := portal_alerts_private.mail_backoff(v_next);
  if v_next >= 5 or v_wait is null then
    update portal_alerts_private.notifications
    set email_state = 'failed',
        attempt_count = v_next,
        next_attempt_at = null,
        email_error = v_error,
        last_error = v_error,
        email_accepted_at = null
    where id = v_row.id;
    return jsonb_build_object('ok', true, 'outcome', 'failed', 'attempt_count', v_next, 'terminal', true);
  end if;

  update portal_alerts_private.notifications
  set email_state = 'failed',
      attempt_count = v_next,
      next_attempt_at = now() + v_wait,
      email_error = v_error,
      last_error = v_error,
      email_accepted_at = null
  where id = v_row.id;

  return jsonb_build_object(
    'ok', true,
    'outcome', 'failed',
    'attempt_count', v_next,
    'terminal', false
  );
end;
$$;

revoke all on function public.portal_mail_finish(uuid, uuid, text, text) from public, anon, authenticated;
grant execute on function public.portal_mail_finish(uuid, uuid, text, text) to service_role;

-- Browser claim_email no longer sends. Retry resets the row and queues the mailer.
create or replace function portal_alerts_private.api(p_action text, p_payload jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
    declare
      uid uuid:=auth.uid(); cid uuid; rid uuid; nid uuid; ids uuid[]; result jsonb; v_notification portal_alerts_private.notifications;
      attempt uuid; state text; cursor_date timestamptz; cursor_id uuid;
      v_subject text; v_body text;
    begin
      if uid is null then raise exception 'Sign in to continue' using errcode='42501'; end if;

      if p_action in ('admin_get','save_rule','delete_rule','retry_email','save_template') then
        if not coalesce(public.bowenbuilder_is_admin(),false) then raise exception 'Administrator access required' using errcode='42501'; end if;
        cid:=(p_payload->>'company_id')::uuid;
        if not exists(select 1 from public.vendor_companies where id=cid) then raise exception 'Company not found'; end if;

        if p_action='save_rule' then
          rid:=nullif(p_payload->>'id','')::uuid;
          select coalesce(array_agg(distinct value::uuid),'{}'::uuid[]) into ids
          from jsonb_array_elements_text(coalesce(p_payload->'recipients','[]'::jsonb));

          if cardinality(ids)=0 then raise exception 'Choose at least one recipient'; end if;

          if exists(
            select 1 from unnest(ids) x
            where not exists(
              select 1 from public.portal_users u
              where u.id=x and u.company_id=cid and u.active
            )
          ) then
            raise exception 'Recipients must be active users of this company';
          end if;

          if length(btrim(coalesce(p_payload->>'schedule_name',''))) not between 1 and 160 then
            raise exception 'Choose a schedule item';
          end if;

          if rid is null then
            insert into portal_alerts_private.rules(company_id,schedule_name,email_enabled,enabled)
            values(
              cid,
              btrim(p_payload->>'schedule_name'),
              coalesce((p_payload->>'email_enabled')::boolean,true),
              coalesce((p_payload->>'enabled')::boolean,true)
            )
            returning id into rid;
          else
            update portal_alerts_private.rules
            set schedule_name=btrim(p_payload->>'schedule_name'),
                email_enabled=coalesce((p_payload->>'email_enabled')::boolean,true),
                enabled=coalesce((p_payload->>'enabled')::boolean,true)
            where id=rid and company_id=cid;
            if not found then raise exception 'Alert rule not found'; end if;
          end if;

          delete from portal_alerts_private.recipients where rule_id=rid;
          insert into portal_alerts_private.recipients select rid,unnest(ids);

        elsif p_action='save_template' then
          rid:=nullif(p_payload->>'id','')::uuid;
          if rid is null then raise exception 'Choose a schedule alert'; end if;

          v_subject:=nullif(btrim(coalesce(p_payload->>'email_subject_template','')),'');
          v_body:=nullif(coalesce(p_payload->>'email_body_template',''),'');

          if v_subject is not null and length(v_subject)>250 then
            raise exception 'Email subject must be 250 characters or less';
          end if;
          if v_body is not null and length(v_body)>12000 then
            raise exception 'Email message is too long';
          end if;

          update portal_alerts_private.rules
          set email_subject_template=v_subject,
              email_body_template=v_body
          where id=rid and company_id=cid;

          if not found then raise exception 'Alert rule not found'; end if;

        elsif p_action='delete_rule' then
          delete from portal_alerts_private.rules
          where id=(p_payload->>'id')::uuid and company_id=cid;

        elsif p_action='retry_email' then
          update portal_alerts_private.notifications
          set email_state='pending',
              email_error=null,
              last_error=null,
              email_attempt=null,
              email_claimed_at=null,
              email_claimed_by=null,
              attempt_count=0,
              next_attempt_at=null
          where id=(p_payload->>'id')::uuid
            and company_id=cid
            and email_state in ('failed','uncertain')
            and portal_alerts_private.deliverable(notifications);

          if not found then
            raise exception 'This email cannot be retried. Check company access, rule and recipient.';
          end if;

          perform portal_alerts_private.queue_mailer();
        end if;

        update portal_alerts_private.notifications
        set email_state='uncertain',
            email_error='Sending was interrupted. Check Sent Items before retrying.',
            last_error='Sending was interrupted. Check Sent Items before retrying.',
            next_attempt_at=null
        where company_id=cid
          and email_state='sending'
          and email_claimed_at<now()-interval '5 minutes';

        select jsonb_build_object(
          'rules',
          coalesce((
            select jsonb_agg(to_jsonb(x) order by x.schedule_name)
            from (
              select r.*,
                     coalesce((
                       select jsonb_agg(rr.portal_user_id)
                       from portal_alerts_private.recipients rr
                       where rr.rule_id=r.id
                     ),'[]'::jsonb) recipients
              from portal_alerts_private.rules r
              where r.company_id=cid
            ) x
          ),'[]'::jsonb),
          'emails',
          coalesce((
            select jsonb_agg(to_jsonb(x) order by x.created_at desc)
            from (
              select n.id,n.kind,n.details,n.created_at,n.email_state,n.email_error,u.full_name,u.email
              from portal_alerts_private.notifications n
              join public.portal_users u on u.id=n.portal_user_id
              where n.company_id=cid
                and n.email_state<>'off'
              order by n.created_at desc
              limit 50
            ) x
          ),'[]'::jsonb)
        )
        into result;

        return result;

      elsif p_action='inbox' then
        cursor_date:=nullif(p_payload->>'before_date','')::timestamptz;
        cursor_id:=nullif(p_payload->>'before_id','')::uuid;

        return jsonb_build_object(
          'unread',(
            select count(*)
            from portal_alerts_private.notifications n
            where n.read_at is null
              and portal_alerts_private.visible(n)
          ),
          'notifications',
          coalesce((
            select jsonb_agg(to_jsonb(x) order by x.created_at desc,x.id desc)
            from (
              select n.id,n.kind,n.details,n.created_at,n.read_at
              from portal_alerts_private.notifications n
              where portal_alerts_private.visible(n)
                and (
                  cursor_date is null
                  or (n.created_at,n.id)<(cursor_date,cursor_id)
                )
              order by n.created_at desc,n.id desc
              limit 50
            ) x
          ),'[]'::jsonb)
        );

      elsif p_action='mark_read' then
        update portal_alerts_private.notifications n
        set read_at=coalesce(read_at,now())
        where portal_alerts_private.visible(n)
          and (
            coalesce((p_payload->>'all')::boolean,false)
            or n.id=(p_payload->>'id')::uuid
          );

        return jsonb_build_object('ok',true);

      elsif p_action in ('claim_email','finish_email') then
        if exists(
          select 1 from public.portal_users
          where user_id=uid and active
        ) then
          raise exception 'Employee access required' using errcode='42501';
        end if;

        if p_action='claim_email' then
          -- 7.1: the browser must not claim or send vendor alerts.
          return null;
        else
          state:=p_payload->>'state';

          if state not in ('accepted','failed','uncertain') or state is null then
            raise exception 'Invalid email result';
          end if;

          update portal_alerts_private.notifications n
          set email_state=state,
              email_error=left(p_payload->>'error',300),
              last_error=left(p_payload->>'error',300),
              email_accepted_at=case when state='accepted' then now() else null end,
              next_attempt_at=case when state='uncertain' then null else next_attempt_at end
          where n.id=(p_payload->>'id')::uuid
            and n.email_attempt=(p_payload->>'attempt')::uuid
            and n.email_claimed_by=uid
            and n.email_state='sending'
            and coalesce(public.bowenbuilder_can_edit_subdivision(n.subdivision_id),false);

          if not found and not exists(
            select 1
            from portal_alerts_private.notifications n
            where n.id=(p_payload->>'id')::uuid
              and n.email_attempt=(p_payload->>'attempt')::uuid
              and n.email_claimed_by=uid
              and n.email_state=state
          ) then
            raise exception 'Email claim no longer valid';
          end if;

          return jsonb_build_object('ok',true);
        end if;
      end if;

      raise exception 'Unknown schedule-alert action';
    end;
    $function$;

do $$
declare
  v_job bigint;
begin
  select jobid
    into v_job
  from cron.job
  where jobname = 'bowenbuilder-portal-alert-mailer';

  if v_job is not null then
    perform cron.unschedule(v_job);
  end if;
end $$;

select cron.schedule(
  'bowenbuilder-portal-alert-mailer',
  '*/5 * * * *',
  $cron$select portal_alerts_private.queue_mailer();$cron$
);

notify pgrst, 'reload schema';
