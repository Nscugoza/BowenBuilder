-- BowenBuilder 7.9
-- Let every signed-in user read Goldfinch RightChoice and Barrow reports.
-- Do not run supabase db push. Nick applies this migration.
--
-- Authenticated already has SELECT granted. Row security still requires
-- current_user_role() = admin, so crew, punchout, superintendents, and
-- other signed-in users get no rows. These policies add read access for
-- reports already assigned to a Goldfinch Farms lot.
-- Unmatched reports (no lot) stay admin-only through the existing read
-- policies. Insert, update, and delete policies are unchanged.

drop policy if exists rightchoice_viewer_read on public.rightchoice_imports;
create policy rightchoice_viewer_read
  on public.rightchoice_imports
  for select
  to authenticated
  using (
    ((select auth.uid()) is not null)
    and lot_id is not null
    and exists (
      select 1
      from public.lots l
      join public.subdivisions s on s.id = l.subdivision_id
      where l.id = rightchoice_imports.lot_id
        and lower(btrim(s.name)) = 'goldfinch farms'
    )
  );

drop policy if exists barrow_viewer_read on public.barrow_imports;
create policy barrow_viewer_read
  on public.barrow_imports
  for select
  to authenticated
  using (
    ((select auth.uid()) is not null)
    and lot_id is not null
    and exists (
      select 1
      from public.lots l
      join public.subdivisions s on s.id = l.subdivision_id
      where l.id = barrow_imports.lot_id
        and lower(btrim(s.name)) = 'goldfinch farms'
    )
  );
