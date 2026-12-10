-- BowenBuilder 7.0
-- Let an admin attach a pending unmatched RightChoice report to one Goldfinch lot.
--
-- The live rightchoice_staff_read policy already lets an admin select rows whose
-- lot_id is null, and it does not let anyone else select them. This migration
-- restates that policy and adds rightchoice_assign_lot. The policy rewrite does
-- not change who can read rows. The new function is the change against production.
-- Authenticated users still cannot update lot_id directly. The only column
-- grant remains review_status.
--
-- Do not run supabase db push. Nick applies migrations separately.

drop policy if exists rightchoice_staff_read on public.rightchoice_imports;
create policy rightchoice_staff_read
  on public.rightchoice_imports
  for select
  to authenticated
  using (
    (auth.uid() is not null)
    and (public.current_user_role() = 'admin'::public.app_role)
    and (
      (lot_id is null)
      or exists (
        select 1
        from public.lots l
        join public.subdivisions s on s.id = l.subdivision_id
        where l.id = rightchoice_imports.lot_id
          and lower(trim(both from s.name)) = 'goldfinch farms'
      )
    )
  );

create or replace function public.rightchoice_assign_lot(p_email_id text, p_lot_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $function$
begin
  if public.current_user_role() is distinct from 'admin'::public.app_role then
    raise exception 'admin required';
  end if;
  if p_email_id is null or p_lot_id is null then
    raise exception 'Report cannot be assigned';
  end if;
  update public.rightchoice_imports
    set lot_id = p_lot_id
    where email_id = p_email_id
      and review_status = 'pending'
      and exists (
        select 1
        from public.lots l
        join public.subdivisions s on s.id = l.subdivision_id
        where l.id = p_lot_id
          and lower(trim(both from s.name)) = 'goldfinch farms'
      );
  if not found then
    raise exception 'Report cannot be assigned';
  end if;
end;
$function$;

revoke all on function public.rightchoice_assign_lot(text, uuid) from public;
revoke all on function public.rightchoice_assign_lot(text, uuid) from anon;
revoke all on function public.rightchoice_assign_lot(text, uuid) from authenticated;
grant execute on function public.rightchoice_assign_lot(text, uuid) to authenticated;
