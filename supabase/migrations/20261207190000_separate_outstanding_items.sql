-- BowenBuilder 6.4 follow-up.
-- Outstanding Items become their own staff-only list. Punchout returns to the
-- 6.3 completed flag: no assignee, no verify step, and no push from punchout.
--
-- Run this once on the live database after outstanding_items_push
-- (20261207154433) and outstanding_items_push_hardening (20261207154555).
-- Do not run supabase db push. pg_net stays in the extensions schema.
-- The 27 completed punchout rows currently have status verified and
-- completed true. Dropping the added columns leaves completed true, so those
-- rows stay closed punchout items. They are not copied into the new list.
--
-- Columns removed from punchout_items: assigned_to, status, verified_at,
-- verified_by, due_on, plus their check constraints and indexes.

do $$
begin
  if to_regclass('public.subdivision_role_assignments') is null
     or to_regclass('public.push_subscriptions') is null
     or to_regclass('public.outstanding_digest_log') is null then
    raise exception 'Apply outstanding_items_push before this migration';
  end if;
end $$;

-- Stop Punchout from running the outstanding workflow.
drop trigger if exists punchout_items_outstanding_before_write on public.punchout_items;
drop trigger if exists punchout_items_outstanding_notify on public.punchout_items;

do $$
begin
  if to_regclass('public.outstanding_items') is not null then
    drop trigger if exists outstanding_items_before_write on public.outstanding_items;
    drop trigger if exists outstanding_items_notify on public.outstanding_items;
  end if;
end $$;

drop function if exists public.bowenbuilder_outstanding_before_write();
drop function if exists public.bowenbuilder_outstanding_notify();
drop function if exists public.bowenbuilder_verify_outstanding_item(uuid);
drop function if exists public.bowenbuilder_return_outstanding_item(uuid);

alter table public.punchout_items drop constraint if exists punchout_items_status_check;
alter table public.punchout_items drop constraint if exists punchout_items_status_completed_sync;
drop index if exists public.punchout_items_assigned_to_idx;
drop index if exists public.punchout_items_verified_by_idx;
drop index if exists public.punchout_items_status_idx;

alter table public.punchout_items
  drop column if exists assigned_to,
  drop column if exists status,
  drop column if exists verified_at,
  drop column if exists verified_by,
  drop column if exists due_on;

-- ---------------------------------------------------------------------------
-- Who can see or add an outstanding item. Vendors, portal users, guests,
-- crew QR, and staff without the role are rejected here, not only in the app.
-- ---------------------------------------------------------------------------

create or replace function public.bowenbuilder_can_view_outstanding(target_subdivision uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select (select public.bowenbuilder_is_staff())
    and (
      (select public.bowenbuilder_is_admin())
      or public.bowenbuilder_is_subdivision_punchout(target_subdivision)
      or public.bowenbuilder_is_subdivision_superintendent(target_subdivision)
    );
$$;

create or replace function public.bowenbuilder_can_add_outstanding(target_subdivision uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select (select public.bowenbuilder_is_staff())
    and (
      (select public.bowenbuilder_is_admin())
      or exists (
        select 1
        from public.subdivision_members sm
        where sm.user_id = (select auth.uid())
          and sm.subdivision_id = target_subdivision
          and sm.can_punchout_add = true
      )
    );
$$;

revoke all on function public.bowenbuilder_can_view_outstanding(uuid) from public, anon;
revoke all on function public.bowenbuilder_can_add_outstanding(uuid) from public, anon;
grant execute on function public.bowenbuilder_can_view_outstanding(uuid) to authenticated;
grant execute on function public.bowenbuilder_can_add_outstanding(uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- Separate outstanding list
-- ---------------------------------------------------------------------------

create table if not exists public.outstanding_items (
  id uuid primary key default gen_random_uuid(),
  lot_id uuid not null references public.lots(id) on delete cascade,
  description text not null,
  trade_category text,
  assigned_to uuid references public.profiles(id) on delete set null,
  status text not null default 'open',
  due_on date,
  created_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  completed_at timestamptz,
  completed_by uuid references public.profiles(id) on delete set null,
  verified_at timestamptz,
  verified_by uuid references public.profiles(id) on delete set null,
  constraint outstanding_items_status_check check (status in ('open', 'done', 'verified'))
);

comment on table public.outstanding_items is
  'Internal outstanding list. Visible only to the subdivision Punchout people, superintendents, and admins. Not part of vendor Punchout.';

create index if not exists outstanding_items_lot_idx
  on public.outstanding_items (lot_id, created_at desc);
create index if not exists outstanding_items_assigned_to_idx
  on public.outstanding_items (assigned_to);
create index if not exists outstanding_items_status_idx
  on public.outstanding_items (status);
create index if not exists outstanding_items_created_by_idx
  on public.outstanding_items (created_by);
create index if not exists outstanding_items_completed_by_idx
  on public.outstanding_items (completed_by);
create index if not exists outstanding_items_verified_by_idx
  on public.outstanding_items (verified_by);

create table if not exists public.outstanding_photos (
  id uuid primary key default gen_random_uuid(),
  outstanding_item_id uuid not null references public.outstanding_items(id) on delete cascade,
  storage_path text not null,
  created_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now()
);

comment on table public.outstanding_photos is
  'Photos for an outstanding item. A row is required before status can become done.';

create index if not exists outstanding_photos_item_idx
  on public.outstanding_photos (outstanding_item_id, created_at);
create index if not exists outstanding_photos_created_by_idx
  on public.outstanding_photos (created_by);

alter table public.outstanding_items enable row level security;
alter table public.outstanding_items force row level security;
alter table public.outstanding_photos enable row level security;
alter table public.outstanding_photos force row level security;

revoke all on public.outstanding_items from public, anon;
revoke all on public.outstanding_photos from public, anon;
grant select, insert, update, delete on public.outstanding_items to authenticated;
grant select, insert, delete on public.outstanding_photos to authenticated;

drop policy if exists outstanding_items_select on public.outstanding_items;
create policy outstanding_items_select
  on public.outstanding_items
  for select
  to authenticated
  using (
    exists (
      select 1
      from public.lots l
      where l.id = outstanding_items.lot_id
        and (select public.bowenbuilder_can_view_outstanding(l.subdivision_id))
    )
  );

drop policy if exists outstanding_items_insert on public.outstanding_items;
create policy outstanding_items_insert
  on public.outstanding_items
  for insert
  to authenticated
  with check (
    exists (
      select 1
      from public.lots l
      where l.id = outstanding_items.lot_id
        and (select public.bowenbuilder_can_add_outstanding(l.subdivision_id))
    )
  );

drop policy if exists outstanding_items_update on public.outstanding_items;
create policy outstanding_items_update
  on public.outstanding_items
  for update
  to authenticated
  using (
    exists (
      select 1
      from public.lots l
      where l.id = outstanding_items.lot_id
        and (select public.bowenbuilder_can_view_outstanding(l.subdivision_id))
    )
  )
  with check (
    exists (
      select 1
      from public.lots l
      where l.id = outstanding_items.lot_id
        and (select public.bowenbuilder_can_view_outstanding(l.subdivision_id))
    )
  );

drop policy if exists outstanding_items_delete on public.outstanding_items;
create policy outstanding_items_delete
  on public.outstanding_items
  for delete
  to authenticated
  using (
    (select public.bowenbuilder_is_admin())
    or exists (
      select 1
      from public.lots l
      where l.id = outstanding_items.lot_id
        and public.bowenbuilder_is_subdivision_punchout(l.subdivision_id)
        and public.bowenbuilder_can_punchout_delete(l.subdivision_id)
    )
  );

drop policy if exists outstanding_photos_select on public.outstanding_photos;
create policy outstanding_photos_select
  on public.outstanding_photos
  for select
  to authenticated
  using (
    exists (
      select 1
      from public.outstanding_items i
      join public.lots l on l.id = i.lot_id
      where i.id = outstanding_photos.outstanding_item_id
        and (select public.bowenbuilder_can_view_outstanding(l.subdivision_id))
    )
  );

drop policy if exists outstanding_photos_insert on public.outstanding_photos;
create policy outstanding_photos_insert
  on public.outstanding_photos
  for insert
  to authenticated
  with check (
    exists (
      select 1
      from public.outstanding_items i
      join public.lots l on l.id = i.lot_id
      where i.id = outstanding_photos.outstanding_item_id
        and (select public.bowenbuilder_can_view_outstanding(l.subdivision_id))
    )
  );

drop policy if exists outstanding_photos_delete on public.outstanding_photos;
create policy outstanding_photos_delete
  on public.outstanding_photos
  for delete
  to authenticated
  using (
    exists (
      select 1
      from public.outstanding_items i
      join public.lots l on l.id = i.lot_id
      where i.id = outstanding_photos.outstanding_item_id
        and (
          (select public.bowenbuilder_is_admin())
          or public.bowenbuilder_is_subdivision_punchout(l.subdivision_id)
        )
    )
  );

insert into storage.buckets (id, name, public)
values ('outstanding-photos', 'outstanding-photos', false)
on conflict (id) do update set public = false;

drop policy if exists outstanding_photo_read on storage.objects;
create policy outstanding_photo_read
  on storage.objects
  for select
  to authenticated
  using (
    bucket_id = 'outstanding-photos'
    and exists (
      select 1
      from public.lots l
      where l.id::text = (storage.foldername(name))[1]
        and (select public.bowenbuilder_can_view_outstanding(l.subdivision_id))
    )
  );

drop policy if exists outstanding_photo_insert on storage.objects;
create policy outstanding_photo_insert
  on storage.objects
  for insert
  to authenticated
  with check (
    bucket_id = 'outstanding-photos'
    and exists (
      select 1
      from public.lots l
      where l.id::text = (storage.foldername(name))[1]
        and (select public.bowenbuilder_can_view_outstanding(l.subdivision_id))
    )
  );

drop policy if exists outstanding_photo_delete on storage.objects;
create policy outstanding_photo_delete
  on storage.objects
  for delete
  to authenticated
  using (
    bucket_id = 'outstanding-photos'
    and exists (
      select 1
      from public.lots l
      where l.id::text = (storage.foldername(name))[1]
        and (
          (select public.bowenbuilder_is_admin())
          or public.bowenbuilder_is_subdivision_punchout(l.subdivision_id)
        )
    )
  );

-- ---------------------------------------------------------------------------
-- Routing, photo-required done, and superintendent verify
-- ---------------------------------------------------------------------------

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

    new.status := 'open';
    new.completed_at := null;
    new.completed_by := null;
    new.verified_at := null;
    new.verified_by := null;
    new.updated_at := now();
    return new;
  end if;

  if new.assigned_to is distinct from old.assigned_to then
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

  if new.status is distinct from old.status then
    if new.status = 'open' then
      if not (select public.bowenbuilder_is_admin())
         and not public.bowenbuilder_is_subdivision_superintendent(v_subdivision) then
        raise exception 'Only the subdivision superintendent can send this item back';
      end if;
      new.completed_at := null;
      new.completed_by := null;
      new.verified_at := null;
      new.verified_by := null;
    elsif new.status = 'done' then
      if not (select public.bowenbuilder_is_admin())
         and not public.bowenbuilder_is_subdivision_punchout(v_subdivision) then
        raise exception 'Only Punchout can mark this item done';
      end if;
      if old.status is distinct from 'open' then
        raise exception 'Only an open item can be marked done';
      end if;
      if not exists (
        select 1
        from public.outstanding_photos ph
        where ph.outstanding_item_id = new.id
      ) then
        raise exception 'A photo is required to mark this outstanding item done';
      end if;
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
      if new.verified_at is null then
        new.verified_at := now();
      end if;
      if new.verified_by is null then
        new.verified_by := (select auth.uid());
      end if;
    else
      raise exception 'Unknown outstanding status';
    end if;
  end if;

  new.updated_at := now();
  return new;
end;
$$;

drop trigger if exists outstanding_items_before_write on public.outstanding_items;
create trigger outstanding_items_before_write
  before insert or update on public.outstanding_items
  for each row
  execute function public.bowenbuilder_outstanding_before_write();

revoke all on function public.bowenbuilder_outstanding_before_write() from public, anon, authenticated;

create or replace function public.bowenbuilder_add_outstanding_item(
  p_lot_id uuid,
  p_description text,
  p_trade text default null,
  p_assigned_to uuid default null,
  p_due_on date default null
)
returns public.outstanding_items
language plpgsql
security definer
set search_path = public
as $$
declare
  v_subdivision uuid;
  v_item public.outstanding_items;
begin
  if (select auth.uid()) is null or not public.bowenbuilder_is_staff() then
    raise exception 'Staff sign-in required';
  end if;

  if nullif(btrim(coalesce(p_description, '')), '') is null then
    raise exception 'Describe the outstanding item';
  end if;

  select l.subdivision_id
    into v_subdivision
  from public.lots l
  where l.id = p_lot_id
    and l.active = true;

  if v_subdivision is null then
    raise exception 'Lot not found';
  end if;

  if not public.bowenbuilder_can_add_outstanding(v_subdivision) then
    raise exception 'You do not have permission to add outstanding items in this subdivision';
  end if;

  insert into public.outstanding_items (
    lot_id,
    description,
    trade_category,
    assigned_to,
    due_on,
    created_by,
    status
  ) values (
    p_lot_id,
    btrim(p_description),
    nullif(btrim(coalesce(p_trade, '')), ''),
    p_assigned_to,
    p_due_on,
    (select auth.uid()),
    'open'
  )
  returning * into v_item;

  return v_item;
end;
$$;

create or replace function public.bowenbuilder_verify_outstanding_item(p_item_id uuid)
returns public.outstanding_items
language plpgsql
security definer
set search_path = public
as $$
declare
  v_item public.outstanding_items;
  v_subdivision uuid;
begin
  if (select auth.uid()) is null or not public.bowenbuilder_is_staff() then
    raise exception 'Staff sign-in required';
  end if;

  select * into v_item
  from public.outstanding_items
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

  update public.outstanding_items
  set status = 'verified'
  where id = p_item_id
  returning * into v_item;

  return v_item;
end;
$$;

create or replace function public.bowenbuilder_return_outstanding_item(p_item_id uuid)
returns public.outstanding_items
language plpgsql
security definer
set search_path = public
as $$
declare
  v_item public.outstanding_items;
  v_subdivision uuid;
begin
  if (select auth.uid()) is null or not public.bowenbuilder_is_staff() then
    raise exception 'Staff sign-in required';
  end if;

  select * into v_item
  from public.outstanding_items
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

  update public.outstanding_items
  set status = 'open'
  where id = p_item_id
  returning * into v_item;

  return v_item;
end;
$$;

revoke all on function public.bowenbuilder_add_outstanding_item(uuid, text, text, uuid, date) from public, anon;
revoke all on function public.bowenbuilder_verify_outstanding_item(uuid) from public, anon;
revoke all on function public.bowenbuilder_return_outstanding_item(uuid) from public, anon;
grant execute on function public.bowenbuilder_add_outstanding_item(uuid, text, text, uuid, date) to authenticated;
grant execute on function public.bowenbuilder_verify_outstanding_item(uuid) to authenticated;
grant execute on function public.bowenbuilder_return_outstanding_item(uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- Push stays on the outstanding list. pg_net remains in extensions; http_post
-- stays in the net schema. Trigger functions are not granted to API roles.
-- ---------------------------------------------------------------------------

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

drop trigger if exists outstanding_items_notify on public.outstanding_items;
create trigger outstanding_items_notify
  after insert or update on public.outstanding_items
  for each row
  execute function public.bowenbuilder_outstanding_notify();

revoke all on function public.bowenbuilder_outstanding_notify() from public, anon, authenticated;
revoke all on function public.bowenbuilder_queue_outstanding_push(text, uuid, uuid, date, integer) from public, anon, authenticated;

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
    select a.user_id, count(distinct i.id)::integer
    from public.subdivision_role_assignments a
    join public.lots l
      on l.subdivision_id = a.subdivision_id
     and l.active = true
    join public.outstanding_items i
      on i.lot_id = l.id
    where a.role = 'punchout'
      and i.status = 'open'
      and (i.assigned_to = a.user_id or i.assigned_to is null)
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
    having count(distinct i.id) > 0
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

  if v_job is null then
    perform cron.schedule(
      'bowenbuilder-outstanding-digest',
      '10 * * * *',
      $cron$select public.bowenbuilder_outstanding_digest_tick();$cron$
    );
  end if;
end $$;
