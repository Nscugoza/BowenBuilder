-- BowenBuilder 6.8
-- Let Punchout edit an outstanding item only when they created it.
--
-- Apply this once in the SQL editor after review. Do not run supabase db push.
-- Do not deploy anything for this change. It is not applied from this repo.
--
-- This replaces public.bowenbuilder_outstanding_before_write only.
-- It does not change tables, columns, grants, or policies.
-- Delete stays admin or the subdivision superintendent (outstanding_items_delete
-- from 20261207231500 is unchanged). Photo delete policies are unchanged.
--
-- Until this is applied, a Punchout detail edit is still rejected with
-- "Only the subdivision superintendent can edit this outstanding item".
-- The app may show Edit, but the save does not stick.
--
-- After this is applied:
--   * An admin, or the subdivision superintendent, can still edit any item's
--     description, trade, due date, and assignee.
--   * Punchout on that lot's subdivision can edit those same fields only when
--     old.created_by = auth.uid(). Punchout cannot edit an item someone else
--     created, including a superintendent's item.
--   * A changed assignee must still be Punchout or the superintendent for
--     that subdivision. Null still means all Punchout people. An unchanged
--     assignee is left alone, so a description edit does not force a new route.
--   * Description, trade, due date, and assignee still cannot change in the
--     same write as status. A detail edit keeps the previous status,
--     completed_at, completed_by, verified_at, and verified_by.
--   * lot_id and created_by still cannot change.
--   * Mark Done, send back, and verify rules are unchanged. Punchout still
--     cannot delete the item.

create or replace function public.bowenbuilder_outstanding_before_write()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_subdivision uuid;
  v_self boolean;
  v_details boolean;
  v_status boolean;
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

  if new.lot_id is distinct from old.lot_id
     or new.created_by is distinct from old.created_by then
    raise exception 'This outstanding item stays on its lot';
  end if;

  v_details := new.description is distinct from old.description
    or new.trade_category is distinct from old.trade_category
    or new.due_on is distinct from old.due_on
    or new.assigned_to is distinct from old.assigned_to;
  v_status := new.status is distinct from old.status;

  if v_details and v_status then
    raise exception 'Change the item details separately from its status';
  end if;

  if v_details then
    -- Punchout may edit an item they created. Admin and the subdivision
    -- superintendent may still edit any item. Everyone else is rejected.
    -- old.created_by is the creator stored at insert; it cannot be changed.
    if not (select public.bowenbuilder_is_admin())
       and not public.bowenbuilder_is_subdivision_superintendent(v_subdivision)
       and not (
         public.bowenbuilder_is_subdivision_punchout(v_subdivision)
         and old.created_by is not null
         and old.created_by = (select auth.uid())
       ) then
      raise exception 'Only the subdivision superintendent can edit this outstanding item';
    end if;
    new.status := old.status;
    new.completed_at := old.completed_at;
    new.completed_by := old.completed_by;
    new.verified_at := old.verified_at;
    new.verified_by := old.verified_by;
  end if;

  -- A changed assignee, including one chosen by Punchout on an item they
  -- created, still has to be Punchout or the superintendent for this
  -- subdivision. Leaving the assignee unchanged is allowed.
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
