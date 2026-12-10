-- BowenBuilder 7.1
-- Barrow County inspections for Goldfinch Farms.
--
-- Admin only. One case number covers many inspections (Rough HVAC on
-- 11/19 and Rough Plumbing on 12/10 share RESBLDG0626-00949), so rows are
-- deduped by inspection number plus raw status, not by the case number.
-- The importer stores the county's raw status and maps
-- "Re-inspection required" to result "failed". This migration does not
-- guess a status.
--
-- Lot matching, in order: street address (house number + street, with
-- Goldfinch / Goldfinch Trl normalized), then lots.permit_number against
-- the case number, then a fallback that compares the parcel's trailing
-- number (XX110A 073 -> 73) to the lot name. Lots do not have a parcel
-- column, so that last path is only used when the first two miss and
-- exactly one Goldfinch lot has that number. It is labeled parcel_fallback.
--
-- The county page for a lot is lots.permit_url (Schedule Inspection link).
-- This migration does not add that column.
--
-- Do not run supabase db push. Nick applies migrations separately.

create table if not exists public.barrow_imports (
  email_id text not null,
  received_at timestamptz not null default pg_catalog.now(),
  subject text not null,
  sender text not null,
  report_text text not null,
  attachments jsonb not null default '[]'::jsonb,
  parsed jsonb not null default '{}'::jsonb,
  review_status text not null default 'pending'::text,
  lot_id uuid,
  worksheet_files jsonb not null default '[]'::jsonb,
  duplicate_of text,
  duplicate_status text not null default 'unchecked'::text,
  reviewed_by uuid,
  reviewed_at timestamptz,
  constraint barrow_imports_pkey primary key (email_id),
  constraint barrow_imports_review_status_check check (
    review_status = any (array['pending'::text, 'approved'::text, 'rejected'::text])
  ),
  constraint barrow_imports_duplicate_status_check check (
    duplicate_status = any (array[
      'unchecked'::text,
      'unique'::text,
      'possible_duplicate'::text,
      'conflicting_report'::text,
      'review_required'::text
    ])
  ),
  constraint barrow_imports_lot_id_fkey foreign key (lot_id) references public.lots (id) on delete set null
);

create index if not exists barrow_imports_lot_id_idx
  on public.barrow_imports (lot_id);

create index if not exists barrow_imports_dedupe_idx
  on public.barrow_imports ((parsed->>'inspection_number'), (lower(btrim(coalesce(parsed->>'status', '')))));

-- House number plus street name. "1044 GOLDFINCH" and
-- "1044 Goldfinch Trl, Winder, GA 30680" both become 1044|goldfinch.
create or replace function public.barrow_address_key(p_address text)
returns text
language sql
immutable
set search_path = ''
as $function$
  with cleaned as (
    select regexp_split_to_array(
      btrim(
        regexp_replace(
          regexp_replace(lower(split_part(coalesce(p_address, ''), ',', 1)), '[^a-z0-9 ]', ' ', 'g'),
          '[[:space:]]+',
          ' ',
          'g'
        )
      ),
      ' '
    ) as parts
  )
  select case
    when parts is null or cardinality(parts) < 2 then null
    when parts[1] !~ '^[0-9]+[a-z]?$' then null
    else regexp_replace(parts[1], '[^0-9]', '', 'g') || '|' || nullif(
      btrim(
        array_to_string(
          parts[2:case
            when parts[cardinality(parts)] in (
              'trail', 'trl', 'drive', 'dr', 'road', 'rd', 'street', 'st',
              'lane', 'ln', 'court', 'ct', 'circle', 'cir', 'boulevard', 'blvd',
              'avenue', 'ave', 'place', 'pl', 'way', 'terrace', 'ter', 'parkway', 'pkwy'
            )
            then cardinality(parts) - 1
            else cardinality(parts)
          end],
          ' '
        )
      ),
      ''
    )
  end
  from cleaned;
$function$;

revoke all on function public.barrow_address_key(text) from public;
revoke all on function public.barrow_address_key(text) from anon;
revoke all on function public.barrow_address_key(text) from authenticated;
grant execute on function public.barrow_address_key(text) to service_role;

create or replace function public.barrow_match_import()
returns trigger
language plpgsql
set search_path = ''
as $function$
declare
  addr text;
  case_no text;
  parcel_digits text;
  parcel_lot text;
  candidate uuid;
  n integer;
begin
  if new.review_status is distinct from 'pending' then
    return new;
  end if;
  if new.lot_id is not null then
    return new;
  end if;
  new.parsed := coalesce(new.parsed, '{}'::jsonb);

  addr := public.barrow_address_key(coalesce(new.parsed->>'job_address', ''));
  if addr is not null then
    select count(*), (array_agg(l.id order by l.id))[1]
      into n, candidate
    from public.lots l
    join public.subdivisions s on s.id = l.subdivision_id
    where lower(btrim(s.name)) = 'goldfinch farms'
      and public.barrow_address_key(l.address) = addr;
    if n = 1 then
      new.lot_id := candidate;
      new.parsed := jsonb_set(new.parsed, '{match_method}', '"address"', true);
      return new;
    end if;
    if n > 1 then
      new.parsed := jsonb_set(new.parsed, '{match_method}', '"address_ambiguous"', true);
      return new;
    end if;
  end if;

  case_no := lower(regexp_replace(coalesce(new.parsed->>'case_number', ''), '[^a-zA-Z0-9]', '', 'g'));
  if case_no <> '' then
    select count(*), (array_agg(l.id order by l.id))[1]
      into n, candidate
    from public.lots l
    join public.subdivisions s on s.id = l.subdivision_id
    where lower(btrim(s.name)) = 'goldfinch farms'
      and lower(regexp_replace(coalesce(l.permit_number, ''), '[^a-zA-Z0-9]', '', 'g')) = case_no;
    if n = 1 then
      new.lot_id := candidate;
      new.parsed := jsonb_set(new.parsed, '{match_method}', '"permit"', true);
      return new;
    end if;
    if n > 1 then
      new.parsed := jsonb_set(new.parsed, '{match_method}', '"permit_ambiguous"', true);
      return new;
    end if;
  end if;

  -- Fallback only. Lots have no parcel column. The trailing parcel number
  -- is compared to the number in the lot name, and only when exactly one
  -- Goldfinch lot matches.
  parcel_digits := substring(coalesce(new.parsed->>'parcel_number', '') from '([0-9]+)[[:space:]]*$');
  if parcel_digits is not null and parcel_digits <> '' then
    parcel_lot := ltrim(parcel_digits, '0');
    if parcel_lot = '' then
      parcel_lot := '0';
    end if;
    select count(*), (array_agg(l.id order by l.id))[1]
      into n, candidate
    from public.lots l
    join public.subdivisions s on s.id = l.subdivision_id
    where lower(btrim(s.name)) = 'goldfinch farms'
      and substring(coalesce(l.lot_name, '') from '([0-9]+)') is not null
      and case
        when ltrim(substring(l.lot_name from '([0-9]+)'), '0') = '' then '0'
        else ltrim(substring(l.lot_name from '([0-9]+)'), '0')
      end = parcel_lot;
    if n = 1 then
      new.lot_id := candidate;
      new.parsed := jsonb_set(new.parsed, '{match_method}', '"parcel_fallback"', true);
    end if;
  end if;
  return new;
end;
$function$;

create or replace function public.barrow_flag_duplicate()
returns trigger
language plpgsql
set search_path = ''
as $function$
declare
  prior record;
  insp text;
  raw_status text;
begin
  insp := nullif(upper(btrim(coalesce(new.parsed->>'inspection_number', ''))), '');
  raw_status := nullif(lower(regexp_replace(btrim(coalesce(new.parsed->>'status', '')), '[[:space:]]+', ' ', 'g')), '');
  if insp is null or raw_status is null then
    new.duplicate_status := 'review_required';
    return new;
  end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(insp || ':' || raw_status, 0));
  select i.email_id, i.parsed
    into prior
  from public.barrow_imports i
  where i.email_id <> new.email_id
    and i.review_status <> 'rejected'
    and upper(btrim(coalesce(i.parsed->>'inspection_number', ''))) = insp
    and lower(regexp_replace(btrim(coalesce(i.parsed->>'status', '')), '[[:space:]]+', ' ', 'g')) = raw_status
  order by i.received_at, i.email_id
  limit 1;
  if found then
    new.duplicate_of := prior.email_id;
    new.duplicate_status := case
      when (prior.parsed - 'match_method' - 'sender_authentication')
         = (coalesce(new.parsed, '{}'::jsonb) - 'match_method' - 'sender_authentication')
      then 'possible_duplicate'
      else 'conflicting_report'
    end;
  else
    new.duplicate_status := 'unique';
  end if;
  return new;
end;
$function$;

create or replace function public.barrow_review_stamp()
returns trigger
language plpgsql
set search_path = ''
as $function$
begin
  if new.review_status is distinct from old.review_status then
    if old.review_status <> 'pending' or new.review_status not in ('approved', 'rejected') then
      raise exception 'Invalid review transition';
    end if;
    if new.review_status = 'approved' and (
      new.lot_id is null
      or coalesce(new.parsed->>'result', '') not in ('passed', 'failed', 'cancelled')
      or new.duplicate_status in ('possible_duplicate', 'conflicting_report', 'review_required')
    ) then
      raise exception 'Report requires additional review';
    end if;
    new.reviewed_by := auth.uid();
    new.reviewed_at := pg_catalog.now();
  end if;
  return new;
end;
$function$;

revoke all on function public.barrow_match_import() from public;
revoke all on function public.barrow_match_import() from anon;
revoke all on function public.barrow_match_import() from authenticated;
revoke all on function public.barrow_flag_duplicate() from public;
revoke all on function public.barrow_flag_duplicate() from anon;
revoke all on function public.barrow_flag_duplicate() from authenticated;
revoke all on function public.barrow_review_stamp() from public;
revoke all on function public.barrow_review_stamp() from anon;
revoke all on function public.barrow_review_stamp() from authenticated;

-- Insert order is alphabetical: match, then zz_ duplicate.
drop trigger if exists barrow_match_on_insert on public.barrow_imports;
create trigger barrow_match_on_insert
  before insert on public.barrow_imports
  for each row execute function public.barrow_match_import();

drop trigger if exists zz_barrow_duplicate on public.barrow_imports;
create trigger zz_barrow_duplicate
  before insert on public.barrow_imports
  for each row execute function public.barrow_flag_duplicate();

drop trigger if exists barrow_review_stamp on public.barrow_imports;
create trigger barrow_review_stamp
  before update of review_status on public.barrow_imports
  for each row execute function public.barrow_review_stamp();

alter table public.barrow_imports enable row level security;

drop policy if exists barrow_staff_read on public.barrow_imports;
create policy barrow_staff_read
  on public.barrow_imports
  for select
  to authenticated
  using (
    ((select auth.uid()) is not null)
    and ((select public.current_user_role()) = 'admin'::public.app_role)
    and (
      (lot_id is null)
      or exists (
        select 1
        from public.lots l
        join public.subdivisions s on s.id = l.subdivision_id
        where l.id = barrow_imports.lot_id
          and lower(btrim(s.name)) = 'goldfinch farms'
      )
    )
  );

drop policy if exists barrow_staff_review on public.barrow_imports;
create policy barrow_staff_review
  on public.barrow_imports
  for update
  to authenticated
  using (
    ((select auth.uid()) is not null)
    and ((select public.current_user_role()) = 'admin'::public.app_role)
    and (review_status = 'pending'::text)
    and exists (
      select 1
      from public.lots l
      join public.subdivisions s on s.id = l.subdivision_id
      where l.id = barrow_imports.lot_id
        and lower(btrim(s.name)) = 'goldfinch farms'
    )
  )
  with check (
    ((select auth.uid()) is not null)
    and ((select public.current_user_role()) = 'admin'::public.app_role)
    and (review_status = any (array['approved'::text, 'rejected'::text]))
    and exists (
      select 1
      from public.lots l
      join public.subdivisions s on s.id = l.subdivision_id
      where l.id = barrow_imports.lot_id
        and lower(btrim(s.name)) = 'goldfinch farms'
    )
  );

revoke all on table public.barrow_imports from public;
revoke all on table public.barrow_imports from anon;
revoke update on table public.barrow_imports from authenticated;
grant select on table public.barrow_imports to authenticated;
grant update (review_status) on table public.barrow_imports to authenticated;

grant select, insert, update, delete, truncate, references, trigger
  on table public.barrow_imports to service_role;
grant select, insert, update, delete, truncate, references, trigger
  on table public.barrow_imports to postgres;

create or replace function public.barrow_assign_lot(p_email_id text, p_lot_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $function$
begin
  if (select auth.uid()) is null then
    raise exception 'admin required';
  end if;
  if public.current_user_role() is distinct from 'admin'::public.app_role then
    raise exception 'admin required';
  end if;
  if p_email_id is null or p_lot_id is null then
    raise exception 'Report cannot be assigned';
  end if;
  update public.barrow_imports
    set lot_id = p_lot_id,
        parsed = jsonb_set(coalesce(parsed, '{}'::jsonb), '{match_method}', '"manual"', true)
    where email_id = p_email_id
      and review_status = 'pending'
      and exists (
        select 1
        from public.lots l
        join public.subdivisions s on s.id = l.subdivision_id
        where l.id = p_lot_id
          and lower(btrim(s.name)) = 'goldfinch farms'
      );
  if not found then
    raise exception 'Report cannot be assigned';
  end if;
end;
$function$;

revoke all on function public.barrow_assign_lot(text, uuid) from public;
revoke all on function public.barrow_assign_lot(text, uuid) from anon;
revoke all on function public.barrow_assign_lot(text, uuid) from authenticated;
grant execute on function public.barrow_assign_lot(text, uuid) to authenticated;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types, avif_autodetection)
values (
  'barrow-inspections',
  'barrow-inspections',
  false,
  20971520,
  array['application/pdf']::text[],
  false
)
on conflict (id) do nothing;

drop policy if exists barrow_worksheet_read on storage.objects;
create policy barrow_worksheet_read
  on storage.objects
  for select
  to authenticated
  using (
    (bucket_id = 'barrow-inspections'::text)
    and exists (
      select 1
      from public.barrow_imports i
      where i.email_id = split_part(objects.name, '/'::text, 1)
        and i.worksheet_files @> jsonb_build_array(jsonb_build_object('path', objects.name))
    )
  );

-- Applied live by hand with migration 20261210164028. Authenticated users
-- keep select and update(review_status) only.
revoke insert, delete, truncate, references, trigger on table public.barrow_imports from authenticated;
