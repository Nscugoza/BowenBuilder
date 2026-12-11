-- BowenBuilder 7.7
-- Cover photos for subdivision cards.
-- Do not run supabase db push. Nick applies this migration.
--
-- photo_path stores the object name in the private subdivision-photos
-- bucket, for example "<subdivision uuid>/<file uuid>.jpg".
-- Authenticated users can read the column through the existing
-- subdivisions_read policy and can read the objects.
-- Only bowenbuilder_is_admin() (the same check as the Admin panel)
-- can change the column or write objects. Managers who can edit other
-- subdivision fields cannot change the photo.

alter table public.subdivisions
  add column if not exists photo_path text;

comment on column public.subdivisions.photo_path is
  'Object name in the private subdivision-photos bucket. Null when the card has no photo.';

create or replace function public.bowenbuilder_guard_subdivision_photo()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if tg_op = 'INSERT' then
    if new.photo_path is not null
       and not coalesce(public.bowenbuilder_is_admin(), false) then
      raise exception 'Only an admin can change a subdivision photo';
    end if;
  elsif new.photo_path is distinct from old.photo_path
        and not coalesce(public.bowenbuilder_is_admin(), false) then
    raise exception 'Only an admin can change a subdivision photo';
  end if;
  return new;
end;
$$;

drop trigger if exists subdivisions_photo_admin on public.subdivisions;
create trigger subdivisions_photo_admin
  before insert or update on public.subdivisions
  for each row
  execute function public.bowenbuilder_guard_subdivision_photo();

revoke all on function public.bowenbuilder_guard_subdivision_photo() from public, anon, authenticated;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types, avif_autodetection)
values (
  'subdivision-photos',
  'subdivision-photos',
  false,
  5242880,
  array['image/jpeg']::text[],
  false
)
on conflict (id) do update
set
  public = false,
  file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists subdivision_photo_read on storage.objects;
create policy subdivision_photo_read
  on storage.objects
  for select
  to authenticated
  using (bucket_id = 'subdivision-photos');

drop policy if exists subdivision_photo_insert on storage.objects;
create policy subdivision_photo_insert
  on storage.objects
  for insert
  to authenticated
  with check (
    bucket_id = 'subdivision-photos'
    and coalesce(public.bowenbuilder_is_admin(), false)
  );

drop policy if exists subdivision_photo_update on storage.objects;
create policy subdivision_photo_update
  on storage.objects
  for update
  to authenticated
  using (
    bucket_id = 'subdivision-photos'
    and coalesce(public.bowenbuilder_is_admin(), false)
  )
  with check (
    bucket_id = 'subdivision-photos'
    and coalesce(public.bowenbuilder_is_admin(), false)
  );

drop policy if exists subdivision_photo_delete on storage.objects;
create policy subdivision_photo_delete
  on storage.objects
  for delete
  to authenticated
  using (
    bucket_id = 'subdivision-photos'
    and coalesce(public.bowenbuilder_is_admin(), false)
  );
