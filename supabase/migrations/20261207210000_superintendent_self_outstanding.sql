-- BowenBuilder 6.6 follow-up.
-- Let a subdivision superintendent be the assignee of an outstanding item
-- they add for themselves.
--
-- Apply this once in the SQL editor after review. Do not run supabase db push.
-- It replaces two trigger functions. It does not change any table, column,
-- policy, or storage object. Vendors stay out: an assignee must already
-- be Punchout or the superintendent for that subdivision.
--
-- Behavior after this is applied:
--   * assigned_to may be a Punchout person or a superintendent of the lot's
--     subdivision. Anyone else is still rejected.
--   * An item whose assignee is a superintendent does not queue the
--     "created" push, so Punchout is not notified.
--   * That same assignee (or an admin, or Punchout) may mark it done.
--     A completion photo is still required.
--   * Marking that item done also verifies it in the same write. There is
--     no second "ready to verify" step and no verify push.
--   * Items routed to Punchout keep today's push, photo, and verify rules.

create or replace function public.bowenbuilder_outstanding_before_write()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_subdivision uuid;
  v_self boolean;
begin
  select l.subdivision_id
    into v_subdivision
  from public.lots l
  where l.id = new.lot_id;

  v_self := new.assigned_to is not null
    and exists (
      select 1
      from public.subdivision_role_assignments a
      where a.subdivision_id = v_subdivision
        and a.role = 'superintendent'
        and a.user_id = new.assigned_to
    );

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

    v_self := new.assigned_to is not null
      and exists (
        select 1
        from public.subdivision_role_assignments a
        where a.subdivision_id = v_subdivision
          and a.role = 'superintendent'
          and a.user_id = new.assigned_to
      );

    if new.assigned_to is not null and not exists (
      select 1
      from public.subdivision_role_assignments a
      where a.subdivision_id = v_subdivision
        and a.user_id = new.assigned_to
        and a.role in ('punchout', 'superintendent')
    ) then
      raise exception 'Assignee must be Punchout or the superintendent for this subdivision';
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
        and a.user_id = new.assigned_to
        and a.role in ('punchout', 'superintendent')
    ) then
      raise exception 'Assignee must be Punchout or the superintendent for this subdivision';
    end if;
  end if;

  v_self := new.assigned_to is not null
    and exists (
      select 1
      from public.subdivision_role_assignments a
      where a.subdivision_id = v_subdivision
        and a.role = 'superintendent'
        and a.user_id = new.assigned_to
    );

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
         and not public.bowenbuilder_is_subdivision_punchout(v_subdivision)
         and not (
           public.bowenbuilder_is_subdivision_superintendent(v_subdivision)
           and new.assigned_to = (select auth.uid())
         ) then
        raise exception 'Only Punchout or the assigned superintendent can mark this item done';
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
      if v_self then
        -- The assignee is the superintendent, so this completion is the
        -- verification. The notify trigger then sees status verified and
        -- does not send a "ready to verify" push.
        new.status := 'verified';
        if new.verified_at is null then
          new.verified_at := now();
        end if;
        if new.verified_by is null then
          new.verified_by := (select auth.uid());
        end if;
      else
        new.verified_at := null;
        new.verified_by := null;
      end if;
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

revoke all on function public.bowenbuilder_outstanding_before_write() from public, anon, authenticated;

create or replace function public.bowenbuilder_outstanding_notify()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_self boolean;
begin
  if tg_op = 'INSERT' then
    select exists (
      select 1
      from public.lots l
      join public.subdivision_role_assignments a
        on a.subdivision_id = l.subdivision_id
       and a.role = 'superintendent'
       and a.user_id = new.assigned_to
      where l.id = new.lot_id
        and new.assigned_to is not null
    ) into v_self;

    if not coalesce(v_self, false) then
      perform public.bowenbuilder_queue_outstanding_push('created', new.id);
    end if;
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

revoke all on function public.bowenbuilder_outstanding_notify() from public, anon, authenticated;
