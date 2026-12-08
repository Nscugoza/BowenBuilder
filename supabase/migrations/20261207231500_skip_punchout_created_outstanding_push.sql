-- BowenBuilder 6.7
-- Skip the "created" push when Punchout adds the item themselves.
-- A superintendent, or an admin adding an item for Punchout, still notifies.
--
-- Apply this once in the SQL editor after review. Do not run supabase db push.
-- Do not deploy the Edge Function for this change. The function below decides
-- whether to queue the push. outstanding-notify is unchanged.
--
-- This replaces public.bowenbuilder_outstanding_notify and
-- public.bowenbuilder_outstanding_before_write. It also replaces three
-- delete policies. It does not change tables or columns.
-- created_by is already stored by bowenbuilder_add_outstanding_item as auth.uid().
--
-- Edit and delete (My Items):
--   * A direct update that changes description, trade, due date, or assignee
--     is allowed only for an admin or the subdivision superintendent.
--     The update must not also change status. Status stays on the existing
--     done, verify, and return paths.
--   * Punchout can still update status to done, and can still insert a
--     completion photo. The outstanding_items UPDATE policy stays open to
--     people who can view the row, because narrowing it would block
--     Mark Done. The before-write trigger is what rejects a Punchout edit.
--   * Deleting an outstanding item is admin or the subdivision superintendent.
--     Punchout no longer matches the item DELETE policy. Photo-row delete
--     and storage delete still allow Punchout, so a failed Mark Done can
--     remove the photo it just uploaded, and they also allow the
--     superintendent so a delete can remove the files.
--   * outstanding_photos.outstanding_item_id references the item ON DELETE
--     CASCADE, so the photo rows go away with the item. There is no
--     deleted_at column, so this is a hard delete. The app then removes
--     the storage objects in the outstanding-photos bucket.
--
-- Behavior after this is applied:
--   * Superintendent self-assigned items still do not queue "created"
--     (the assignee is a superintendent, same as 6.6).
--   * The created push is also skipped when created_by is the assignee.
--   * The created push is skipped when created_by is Punchout on that lot's
--     subdivision and is not a superintendent there. Other Punchout people
--     are not notified either. An admin who is also Punchout-only still
--     notifies, because they are acting as superintendent.
--   * A superintendent (or an admin who is not Punchout-only) adding an item
--     for Punchout still queues one created push per row.
--   * Marking an item done still queues the verify push, unchanged.
--
-- Multi-lot adds call bowenbuilder_add_outstanding_item once per lot, so this
-- trigger runs once per lot. A Punchout person adding the same item to five
-- lots sends no created pushes. A superintendent adding it to five lots
-- still sends five created pushes. Batching those is a follow-up, not this
-- change.

create or replace function public.bowenbuilder_outstanding_notify()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_subdivision uuid;
  v_self boolean;
  v_creator_is_assignee boolean;
  v_punchout_creator boolean;
  v_superintendent_creator boolean;
  v_admin_creator boolean;
begin
  if tg_op = 'INSERT' then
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

    v_creator_is_assignee := new.created_by is not null
      and new.assigned_to is not null
      and new.created_by = new.assigned_to;

    v_punchout_creator := new.created_by is not null
      and exists (
        select 1
        from public.subdivision_role_assignments a
        where a.subdivision_id = v_subdivision
          and a.role = 'punchout'
          and a.user_id = new.created_by
      );

    v_superintendent_creator := new.created_by is not null
      and exists (
        select 1
        from public.subdivision_role_assignments a
        where a.subdivision_id = v_subdivision
          and a.role = 'superintendent'
          and a.user_id = new.created_by
      );

    -- Keep the 6.6 skip for an item assigned to a superintendent.
    -- Also skip whenever the creator is the assignee, so nobody is
    -- notified about an item they just assigned to themselves.
    if coalesce(v_self, false) or v_creator_is_assignee then
      null;
    elsif v_punchout_creator and not v_superintendent_creator then
      -- Punchout adding their own item does not notify. An admin who is
      -- Punchout here, and not the superintendent, still notifies.
      v_admin_creator := false;
      if new.created_by = (select auth.uid()) then
        begin
          v_admin_creator := coalesce(public.bowenbuilder_is_admin(), false);
        exception
          when others then
            v_admin_creator := false;
        end;
      end if;
      if v_admin_creator then
        perform public.bowenbuilder_queue_outstanding_push('created', new.id);
      end if;
    else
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

comment on function public.bowenbuilder_outstanding_notify() is
  'Queues outstanding push. Skips created when the assignee is a superintendent, when the creator is the assignee, or when Punchout (not a superintendent or admin) adds the item.';

revoke all on function public.bowenbuilder_outstanding_notify() from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- Edit is superintendent or admin. Mark Done stays a status-only update.
-- ---------------------------------------------------------------------------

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
    if not (select public.bowenbuilder_is_admin())
       and not public.bowenbuilder_is_subdivision_superintendent(v_subdivision) then
      raise exception 'Only the subdivision superintendent can edit this outstanding item';
    end if;
    new.status := old.status;
    new.completed_at := old.completed_at;
    new.completed_by := old.completed_by;
    new.verified_at := old.verified_at;
    new.verified_by := old.verified_by;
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

-- Item delete: superintendent or admin. Punchout keeps photo delete so
-- Mark Done can roll back an upload, and the superintendent can remove
-- the files when the item is deleted.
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
        and public.bowenbuilder_is_subdivision_superintendent(l.subdivision_id)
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
          or public.bowenbuilder_is_subdivision_superintendent(l.subdivision_id)
        )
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
          or public.bowenbuilder_is_subdivision_superintendent(l.subdivision_id)
        )
    )
  );
