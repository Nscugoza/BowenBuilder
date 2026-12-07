-- BowenBuilder 6.4
-- Per-subdivision Superintendent and Punchout assignments, outstanding-item
-- fields on the existing punchout_items rows, and Web Push plumbing.
--
-- Does not change lots.checklist_items.
-- Does not change bowen_subdivision_superintendents (vendor contact card).
-- Does not replace bowenbuilder_portal_punchout. Vendors still see rows
-- where completed = false, which stays in sync with status = 'open'.
--
-- Apply after review. Do not run this on production until Nick approves it.
-- pg_net is enabled here (Nick approved it). pg_cron is already installed.

create extension if not exists pg_net;

comment on table public.bowen_subdivision_superintendents is
  'Vendor-facing superintendent contact card (name, email, phone). Staff assignments live in subdivision_role_assignments.';

-- ---------------------------------------------------------------------------
-- Staff helpers
-- ---------------------------------------------------------------------------

create or replace function public.bowenbuilder_is_staff()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.profiles p
    where p.id = (select auth.uid())
  )
  and not exists (
    select 1
    from public.portal_users pu
    where pu.user_id = (select auth.uid())
      and pu.active = true
  );
$$;

comment on function public.bowenbuilder_is_staff() is
  'True for a signed-in BowenBuilder staff profile. Portal users are not staff.';

revoke all on function public.bowenbuilder_is_staff() from public, anon;
grant execute on function public.bowenbuilder_is_staff() to authenticated;

-- ---------------------------------------------------------------------------
-- Per-subdivision Superintendent and Punchout people
-- ---------------------------------------------------------------------------

do $$
begin
  create type public.subdivision_assignment_role as enum ('superintendent', 'punchout');
exception
  when duplicate_object then null;
end $$;

create table if not exists public.subdivision_role_assignments (
  id uuid primary key default gen_random_uuid(),
  subdivision_id uuid not null references public.subdivisions(id) on delete cascade,
  role public.subdivision_assignment_role not null,
  user_id uuid not null references public.profiles(id) on delete cascade,
  assigned_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint subdivision_role_assignments_unique unique (subdivision_id, role, user_id)
);

comment on table public.subdivision_role_assignments is
  'Staff assigned as Superintendent or Punchout for one subdivision. More than one person per role is allowed, and one person may cover several subdivisions.';

create index if not exists subdivision_role_assignments_user_idx
  on public.subdivision_role_assignments (user_id);

create index if not exists subdivision_role_assignments_assigned_by_idx
  on public.subdivision_role_assignments (assigned_by);

alter table public.subdivision_role_assignments enable row level security;
alter table public.subdivision_role_assignments force row level security;

revoke all on public.subdivision_role_assignments from public, anon;
grant select on public.subdivision_role_assignments to authenticated;

drop policy if exists subdivision_role_assignments_select on public.subdivision_role_assignments;
create policy subdivision_role_assignments_select
  on public.subdivision_role_assignments
  for select
  to authenticated
  using (
    (select public.bowenbuilder_is_staff())
    and (
      (select public.bowenbuilder_is_admin())
      or user_id = (select auth.uid())
      or (select public.can_access_subdivision(subdivision_id))
    )
  );

create or replace function public.bowenbuilder_is_subdivision_superintendent(target_subdivision uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.subdivision_role_assignments a
    where a.subdivision_id = target_subdivision
      and a.role = 'superintendent'
      and a.user_id = (select auth.uid())
  );
$$;

create or replace function public.bowenbuilder_is_subdivision_punchout(target_subdivision uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.subdivision_role_assignments a
    where a.subdivision_id = target_subdivision
      and a.role = 'punchout'
      and a.user_id = (select auth.uid())
  );
$$;

revoke all on function public.bowenbuilder_is_subdivision_superintendent(uuid) from public, anon;
revoke all on function public.bowenbuilder_is_subdivision_punchout(uuid) from public, anon;
grant execute on function public.bowenbuilder_is_subdivision_superintendent(uuid) to authenticated;
grant execute on function public.bowenbuilder_is_subdivision_punchout(uuid) to authenticated;

-- Assigning Punchout also grants the punch permissions needed to add an item
-- and to mark it done (punch edit, plus punch add so the completion photo
-- insert policy succeeds). Access is granted when the person has no membership
-- yet. Removing the role does not take those permissions away.
create or replace function public.bowenbuilder_set_subdivision_role(
  p_subdivision_id uuid,
  p_role text,
  p_user_id uuid,
  p_assigned boolean
)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if (select auth.uid()) is null or not public.bowenbuilder_is_admin() then
    raise exception 'Administrator access required';
  end if;

  if p_role not in ('superintendent', 'punchout') then
    raise exception 'Role must be superintendent or punchout';
  end if;

  if not exists (
    select 1 from public.subdivisions s where s.id = p_subdivision_id
  ) then
    raise exception 'Subdivision not found';
  end if;

  if not exists (
    select 1 from public.profiles p where p.id = p_user_id
  ) then
    raise exception 'That person is not a BowenBuilder staff user';
  end if;

  if coalesce(p_assigned, false) then
    insert into public.subdivision_role_assignments (
      subdivision_id, role, user_id, assigned_by
    ) values (
      p_subdivision_id,
      p_role::public.subdivision_assignment_role,
      p_user_id,
      (select auth.uid())
    )
    on conflict (subdivision_id, role, user_id) do update
      set assigned_by = excluded.assigned_by,
          updated_at = now();

    insert into public.subdivision_members (
      subdivision_id,
      user_id,
      can_edit,
      can_delete,
      can_punchout_add,
      can_punchout_edit,
      can_punchout_delete
    ) values (
      p_subdivision_id,
      p_user_id,
      false,
      false,
      p_role = 'punchout',
      p_role = 'punchout',
      false
    )
    on conflict (subdivision_id, user_id) do update
      set can_punchout_add = public.subdivision_members.can_punchout_add or (p_role = 'punchout'),
          can_punchout_edit = public.subdivision_members.can_punchout_edit or (p_role = 'punchout');
  else
    delete from public.subdivision_role_assignments
    where subdivision_id = p_subdivision_id
      and role = p_role::public.subdivision_assignment_role
      and user_id = p_user_id;
  end if;
end;
$$;

revoke all on function public.bowenbuilder_set_subdivision_role(uuid, text, uuid, boolean) from public, anon;
grant execute on function public.bowenbuilder_set_subdivision_role(uuid, text, uuid, boolean) to authenticated;

-- Names for staff who share a subdivision. No emails. Portal users get nothing.
create or replace function public.bowenbuilder_visible_staff()
returns table (id uuid, full_name text)
language sql
stable
security definer
set search_path = public
as $$
  select p.id, p.full_name
  from public.profiles p
  where (select public.bowenbuilder_is_staff())
    and (
      (select public.bowenbuilder_is_admin())
      or (select public.current_user_role()) in ('admin', 'manager')
      or p.id = (select auth.uid())
      or exists (
        select 1
        from public.subdivision_members mine
        join public.subdivision_members theirs
          on theirs.subdivision_id = mine.subdivision_id
        where mine.user_id = (select auth.uid())
          and theirs.user_id = p.id
      )
      or exists (
        select 1
        from public.subdivision_role_assignments a
        where a.user_id = p.id
          and (
            a.user_id = (select auth.uid())
            or (select public.can_access_subdivision(a.subdivision_id))
          )
      )
    )
  order by p.full_name nulls last;
$$;

revoke all on function public.bowenbuilder_visible_staff() from public, anon;
grant execute on function public.bowenbuilder_visible_staff() to authenticated;

-- ---------------------------------------------------------------------------
-- Outstanding fields on punchout_items
-- Existing completed rows are marked verified so the items already closed
-- stay closed. New completions become status = done until a superintendent
-- verifies them. completed stays the flag the vendor portal already uses.
-- ---------------------------------------------------------------------------

alter table public.punchout_items
  add column if not exists assigned_to uuid references public.profiles(id) on delete set null,
  add column if not exists status text,
  add column if not exists verified_at timestamptz,
  add column if not exists verified_by uuid references public.profiles(id) on delete set null,
  add column if not exists due_on date;

update public.punchout_items p
set status = case when p.completed then 'verified' else 'open' end,
    verified_at = case
      when p.completed then coalesce(p.completed_at, p.updated_at, now())
      else null
    end,
    verified_by = case
      when p.completed and exists (
        select 1 from public.profiles pr where pr.id = p.completed_by
      ) then p.completed_by
      else null
    end
where p.status is null;

alter table public.punchout_items
  alter column status set default 'open';

update public.punchout_items
set status = 'open'
where status is null;

alter table public.punchout_items
  alter column status set not null;

do $$
begin
  alter table public.punchout_items
    add constraint punchout_items_status_check
    check (status in ('open', 'done', 'verified'));
exception
  when duplicate_object then null;
end $$;

do $$
begin
  alter table public.punchout_items
    add constraint punchout_items_status_completed_sync
    check (
      (status = 'open' and completed = false)
      or (status in ('done', 'verified') and completed = true)
    );
exception
  when duplicate_object then null;
end $$;

comment on column public.punchout_items.assigned_to is
  'Punchout person this item is routed to. Null means every Punchout person on the subdivision.';
comment on column public.punchout_items.status is
  'open, done (awaiting superintendent verification), or verified. Kept in sync with completed.';
comment on column public.punchout_items.due_on is
  'Optional date the outstanding item is due. Not a time of day.';

create index if not exists punchout_items_assigned_to_idx
  on public.punchout_items (assigned_to);

create index if not exists punchout_items_verified_by_idx
  on public.punchout_items (verified_by);

create index if not exists punchout_items_status_idx
  on public.punchout_items (status);

create or replace function public.bowenbuilder_outstanding_before_write()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_subdivision uuid;
begin
  select l.subdivision_id
    into v_subdivision
  from public.lots l
  where l.id = new.lot_id;

  if tg_op = 'INSERT' then
    if new.assigned_to is null and v_subdivision is not null then
      if (
        select count(*)
        from public.subdivision_role_assignments a
        where a.subdivision_id = v_subdivision
          and a.role = 'punchout'
      ) = 1 then
        select a.user_id
          into new.assigned_to
        from public.subdivision_role_assignments a
        where a.subdivision_id = v_subdivision
          and a.role = 'punchout'
        limit 1;
      end if;
    end if;

    if new.assigned_to is not null and not exists (
      select 1
      from public.subdivision_role_assignments a
      where a.subdivision_id = v_subdivision
        and a.role = 'punchout'
        and a.user_id = new.assigned_to
    ) then
      raise exception 'Assignee must be a Punchout person for this subdivision';
    end if;
  elsif new.assigned_to is distinct from old.assigned_to then
    if new.assigned_to is not null and not exists (
      select 1
      from public.subdivision_role_assignments a
      where a.subdivision_id = v_subdivision
        and a.role = 'punchout'
        and a.user_id = new.assigned_to
    ) then
      raise exception 'Assignee must be a Punchout person for this subdivision';
    end if;
  end if;

  if tg_op = 'INSERT' then
    if coalesce(new.completed, false) then
      new.status := 'done';
      if new.completed_at is null then
        new.completed_at := now();
      end if;
    else
      new.status := 'open';
      new.completed := false;
      new.completed_at := null;
      new.completed_by := null;
      new.verified_at := null;
      new.verified_by := null;
    end if;
    return new;
  end if;

  if new.status is distinct from old.status then
    if new.status = 'open' then
      new.completed := false;
      new.completed_at := null;
      new.completed_by := null;
      new.verified_at := null;
      new.verified_by := null;
    elsif new.status = 'done' then
      new.completed := true;
      if new.completed_at is null then
        new.completed_at := now();
      end if;
      if new.completed_by is null then
        new.completed_by := (select auth.uid());
      end if;
      new.verified_at := null;
      new.verified_by := null;
    elsif new.status = 'verified' then
      if not (select public.bowenbuilder_is_admin())
         and not public.bowenbuilder_is_subdivision_superintendent(v_subdivision) then
        raise exception 'Only the subdivision superintendent can verify an outstanding item';
      end if;
      if old.status is distinct from 'done' then
        raise exception 'Mark the item done before it can be verified';
      end if;
      new.completed := true;
      if new.completed_at is null then
        new.completed_at := coalesce(old.completed_at, now());
      end if;
      if new.verified_at is null then
        new.verified_at := now();
      end if;
      if new.verified_by is null then
        new.verified_by := (select auth.uid());
      end if;
    else
      raise exception 'Unknown outstanding status';
    end if;
  elsif new.completed is distinct from old.completed then
    if new.completed then
      if old.status is distinct from 'verified' then
        new.status := 'done';
        new.verified_at := null;
        new.verified_by := null;
      end if;
      if new.completed_at is null then
        new.completed_at := now();
      end if;
    else
      new.status := 'open';
      new.completed_at := null;
      new.completed_by := null;
      new.verified_at := null;
      new.verified_by := null;
    end if;
  end if;

  return new;
end;
$$;

drop trigger if exists punchout_items_outstanding_before_write on public.punchout_items;
create trigger punchout_items_outstanding_before_write
  before insert or update on public.punchout_items
  for each row
  execute function public.bowenbuilder_outstanding_before_write();

revoke all on function public.bowenbuilder_outstanding_before_write() from public, anon;
grant execute on function public.bowenbuilder_outstanding_before_write() to authenticated;

create or replace function public.bowenbuilder_verify_outstanding_item(p_item_id uuid)
returns public.punchout_items
language plpgsql
security definer
set search_path = public
as $$
declare
  v_item public.punchout_items;
  v_subdivision uuid;
begin
  if (select auth.uid()) is null or not public.bowenbuilder_is_staff() then
    raise exception 'Staff sign-in required';
  end if;

  select * into v_item
  from public.punchout_items
  where id = p_item_id;

  if not found then
    raise exception 'Outstanding item not found';
  end if;

  select l.subdivision_id into v_subdivision
  from public.lots l
  where l.id = v_item.lot_id;

  if not (select public.bowenbuilder_is_admin())
     and not public.bowenbuilder_is_subdivision_superintendent(v_subdivision) then
    raise exception 'Only the subdivision superintendent can verify this item';
  end if;

  if v_item.status is distinct from 'done' then
    raise exception 'Only an item marked done can be verified';
  end if;

  update public.punchout_items
  set status = 'verified'
  where id = p_item_id
  returning * into v_item;

  return v_item;
end;
$$;

create or replace function public.bowenbuilder_return_outstanding_item(p_item_id uuid)
returns public.punchout_items
language plpgsql
security definer
set search_path = public
as $$
declare
  v_item public.punchout_items;
  v_subdivision uuid;
begin
  if (select auth.uid()) is null or not public.bowenbuilder_is_staff() then
    raise exception 'Staff sign-in required';
  end if;

  select * into v_item
  from public.punchout_items
  where id = p_item_id;

  if not found then
    raise exception 'Outstanding item not found';
  end if;

  select l.subdivision_id into v_subdivision
  from public.lots l
  where l.id = v_item.lot_id;

  if not (select public.bowenbuilder_is_admin())
     and not public.bowenbuilder_is_subdivision_superintendent(v_subdivision) then
    raise exception 'Only the subdivision superintendent can send this item back';
  end if;

  if v_item.status not in ('done', 'verified') then
    raise exception 'Only a done or verified item can be sent back';
  end if;

  update public.punchout_items
  set status = 'open'
  where id = p_item_id
  returning * into v_item;

  return v_item;
end;
$$;

revoke all on function public.bowenbuilder_verify_outstanding_item(uuid) from public, anon;
revoke all on function public.bowenbuilder_return_outstanding_item(uuid) from public, anon;
grant execute on function public.bowenbuilder_verify_outstanding_item(uuid) to authenticated;
grant execute on function public.bowenbuilder_return_outstanding_item(uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- Push subscriptions (staff, own rows only) and weekday digest log
-- ---------------------------------------------------------------------------

create table if not exists public.push_subscriptions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  endpoint text not null,
  p256dh text not null,
  auth text not null,
  user_agent text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint push_subscriptions_user_endpoint unique (user_id, endpoint)
);

comment on table public.push_subscriptions is
  'Web Push subscriptions for BowenBuilder staff. Portal users have no profile row, so they cannot store one.';

create index if not exists push_subscriptions_user_idx
  on public.push_subscriptions (user_id);

alter table public.push_subscriptions enable row level security;
alter table public.push_subscriptions force row level security;

revoke all on public.push_subscriptions from public, anon;
grant select, insert, update, delete on public.push_subscriptions to authenticated;

drop policy if exists push_subscriptions_select on public.push_subscriptions;
create policy push_subscriptions_select
  on public.push_subscriptions
  for select
  to authenticated
  using (
    user_id = (select auth.uid())
    and (select public.bowenbuilder_is_staff())
  );

drop policy if exists push_subscriptions_insert on public.push_subscriptions;
create policy push_subscriptions_insert
  on public.push_subscriptions
  for insert
  to authenticated
  with check (
    user_id = (select auth.uid())
    and (select public.bowenbuilder_is_staff())
  );

drop policy if exists push_subscriptions_update on public.push_subscriptions;
create policy push_subscriptions_update
  on public.push_subscriptions
  for update
  to authenticated
  using (
    user_id = (select auth.uid())
    and (select public.bowenbuilder_is_staff())
  )
  with check (
    user_id = (select auth.uid())
    and (select public.bowenbuilder_is_staff())
  );

drop policy if exists push_subscriptions_delete on public.push_subscriptions;
create policy push_subscriptions_delete
  on public.push_subscriptions
  for delete
  to authenticated
  using (
    user_id = (select auth.uid())
    and (select public.bowenbuilder_is_staff())
  );

create table if not exists public.outstanding_digest_log (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  local_date date not null,
  item_count integer not null check (item_count > 0),
  request_id bigint,
  created_at timestamptz not null default now(),
  constraint outstanding_digest_log_once unique (user_id, local_date)
);

comment on table public.outstanding_digest_log is
  'One weekday 9 AM America/New_York digest per Punchout person. The unique key stops a second send the same local day.';

create index if not exists outstanding_digest_log_local_date_idx
  on public.outstanding_digest_log (local_date);

alter table public.outstanding_digest_log enable row level security;
alter table public.outstanding_digest_log force row level security;

revoke all on public.outstanding_digest_log from public, anon;
grant select on public.outstanding_digest_log to authenticated;

drop policy if exists outstanding_digest_log_select on public.outstanding_digest_log;
create policy outstanding_digest_log_select
  on public.outstanding_digest_log
  for select
  to authenticated
  using (
    user_id = (select auth.uid())
    and (select public.bowenbuilder_is_staff())
  );

-- ---------------------------------------------------------------------------
-- Server-side push. The private key never goes in the database.
-- Vault secret name: outstanding_notify_secret
-- It must match the Edge Function secret OUTSTANDING_NOTIFY_SECRET.
-- Create it once in the SQL editor (not in this file):
--   select vault.create_secret('<random>', 'outstanding_notify_secret',
--     'Bearer shared secret for outstanding-notify');
-- ---------------------------------------------------------------------------

create or replace function public.bowenbuilder_queue_outstanding_push(
  p_kind text,
  p_item_id uuid default null,
  p_user_id uuid default null,
  p_local_date date default null,
  p_item_count integer default null
)
returns void
language plpgsql
security definer
set search_path = public, net, vault
as $$
declare
  v_secret text;
  v_request bigint;
begin
  if p_kind not in ('created', 'done', 'digest') then
    return;
  end if;

  select s.decrypted_secret
    into v_secret
  from vault.decrypted_secrets s
  where s.name = 'outstanding_notify_secret'
  limit 1;

  if coalesce(v_secret, '') = '' then
    raise warning 'outstanding_notify_secret is not in vault; push skipped';
    return;
  end if;

  v_request := net.http_post(
    url := 'https://oztefiymckpyxiewgxtc.supabase.co/functions/v1/outstanding-notify',
    body := jsonb_build_object(
      'kind', p_kind,
      'item_id', p_item_id,
      'user_id', p_user_id,
      'local_date', p_local_date,
      'item_count', p_item_count
    ),
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      -- Public publishable key already shipped in the app. The gateway
      -- expects it as apikey. The private notify secret is the x-outstanding-secret.
      'apikey', 'sb_publishable__ItoYGeHKEGTBFiE7JM74w_1F-qERVe',
      'x-outstanding-secret', v_secret
    ),
    timeout_milliseconds := 5000
  );

  if p_kind = 'digest' and p_user_id is not null and p_local_date is not null then
    update public.outstanding_digest_log
    set request_id = v_request
    where user_id = p_user_id
      and local_date = p_local_date;
  end if;
exception
  when others then
    raise warning 'bowenbuilder outstanding push skipped: %', sqlerrm;
end;
$$;

revoke all on function public.bowenbuilder_queue_outstanding_push(text, uuid, uuid, date, integer) from public, anon, authenticated;

create or replace function public.bowenbuilder_outstanding_notify()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if tg_op = 'INSERT' then
    perform public.bowenbuilder_queue_outstanding_push('created', new.id);
  elsif tg_op = 'UPDATE'
    and new.status = 'done'
    and old.status is distinct from 'done' then
    perform public.bowenbuilder_queue_outstanding_push('done', new.id);
  end if;
  return new;
exception
  when others then
    raise warning 'bowenbuilder outstanding notify skipped: %', sqlerrm;
    return new;
end;
$$;

drop trigger if exists punchout_items_outstanding_notify on public.punchout_items;
create trigger punchout_items_outstanding_notify
  after insert or update on public.punchout_items
  for each row
  execute function public.bowenbuilder_outstanding_notify();

revoke all on function public.bowenbuilder_outstanding_notify() from public, anon;
grant execute on function public.bowenbuilder_outstanding_notify() to authenticated;

-- Hourly tick. Sends only when it is 9 AM America/New_York on Monday-Friday.
-- timezone() uses the IANA zone, so daylight saving is handled by Postgres.
create or replace function public.bowenbuilder_outstanding_digest_tick()
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_local timestamp;
  v_date date;
  v_user uuid;
  v_count integer;
  v_inserted integer;
begin
  if (select auth.uid()) is not null then
    raise exception 'The outstanding digest is only run by the scheduler';
  end if;

  v_local := timezone('America/New_York', now());
  if extract(hour from v_local)::integer <> 9 then
    return;
  end if;
  if extract(isodow from v_local)::integer not between 1 and 5 then
    return;
  end if;

  v_date := v_local::date;

  for v_user, v_count in
    select a.user_id, count(distinct p.id)::integer
    from public.subdivision_role_assignments a
    join public.lots l
      on l.subdivision_id = a.subdivision_id
     and l.active = true
    join public.punchout_items p
      on p.lot_id = l.id
    where a.role = 'punchout'
      and p.status = 'open'
      and (p.assigned_to = a.user_id or p.assigned_to is null)
      and exists (
        select 1 from public.profiles pr where pr.id = a.user_id
      )
      and not exists (
        select 1
        from public.portal_users pu
        where pu.user_id = a.user_id
          and pu.active = true
      )
    group by a.user_id
    having count(distinct p.id) > 0
  loop
    insert into public.outstanding_digest_log (user_id, local_date, item_count)
    values (v_user, v_date, v_count)
    on conflict (user_id, local_date) do nothing;

    get diagnostics v_inserted = row_count;
    if v_inserted = 1 then
      perform public.bowenbuilder_queue_outstanding_push(
        'digest',
        null,
        v_user,
        v_date,
        v_count
      );
    end if;
  end loop;
end;
$$;

revoke all on function public.bowenbuilder_outstanding_digest_tick() from public, anon, authenticated;

do $$
declare
  v_job bigint;
begin
  select jobid
    into v_job
  from cron.job
  where jobname = 'bowenbuilder-outstanding-digest';

  if v_job is not null then
    perform cron.unschedule(v_job);
  end if;
end $$;

select cron.schedule(
  'bowenbuilder-outstanding-digest',
  '10 * * * *',
  $cron$select public.bowenbuilder_outstanding_digest_tick();$cron$
);
