-- BowenBuilder 7.0
-- RightChoice inspections baseline.
--
-- Recreates the objects that are already live in production. Against that
-- database this is a no-op: the table, constraints, functions, triggers,
-- policies, grants, the inspection_status enum, schedule_items.inspection_status,
-- and the private rightchoice-photos bucket already exist with these definitions.
-- Triggers are created only when missing, so the live triggers are left in place.
-- Policies are dropped and recreated with the same predicates.
--
-- Assumes public.lots, public.subdivisions, and public.schedule_items already exist.
-- Do not run supabase db push. Nick applies migrations separately.

do $$
begin
  if not exists (
    select 1
    from pg_type
    where typname = 'inspection_status'
      and typnamespace = 'public'::regnamespace
  ) then
    create type public.inspection_status as enum (
      'not_linked',
      'check_county',
      'requested',
      'scheduled',
      'passed',
      'failed',
      'cancelled'
    );
  end if;
end $$;

alter table public.schedule_items
  add column if not exists inspection_status public.inspection_status not null default 'not_linked'::public.inspection_status;

create table if not exists public.rightchoice_imports (
  email_id text not null,
  received_at timestamptz not null default now(),
  subject text not null,
  sender text not null,
  report_text text not null,
  attachments jsonb not null default '[]'::jsonb,
  parsed jsonb not null default '{}'::jsonb,
  review_status text not null default 'pending'::text,
  lot_id uuid,
  photo_files jsonb not null default '[]'::jsonb,
  corrections jsonb not null default '[]'::jsonb,
  correction_parse_status text not null default 'pending'::text,
  duplicate_of text,
  duplicate_status text not null default 'unchecked'::text,
  reviewed_by uuid,
  reviewed_at timestamptz,
  constraint rightchoice_imports_pkey primary key (email_id),
  constraint rightchoice_imports_review_status_check check (
    review_status = any (array['pending'::text, 'approved'::text, 'rejected'::text])
  ),
  constraint rightchoice_imports_lot_id_fkey foreign key (lot_id) references public.lots (id) on delete set null
);

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'rightchoice_imports_pkey') then
    alter table public.rightchoice_imports
      add constraint rightchoice_imports_pkey primary key (email_id);
  end if;
  if not exists (select 1 from pg_constraint where conname = 'rightchoice_imports_review_status_check') then
    alter table public.rightchoice_imports
      add constraint rightchoice_imports_review_status_check
      check (review_status = any (array['pending'::text, 'approved'::text, 'rejected'::text]));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'rightchoice_imports_lot_id_fkey') then
    alter table public.rightchoice_imports
      add constraint rightchoice_imports_lot_id_fkey
      foreign key (lot_id) references public.lots (id) on delete set null;
  end if;
end $$;

create or replace function public.rightchoice_extract_corrections()
returns trigger
language plpgsql
set search_path to ''
as $function$
declare section text; ln text; category text := 'Uncategorized'; item text; notes text := ''; output jsonb := '[]'::jsonb; pending_category text; 
begin
if new.parsed->>'result' = 'passed' then new.correction_parse_status:='not_required'; return new; end if;
section := substring(new.report_text from '(?is)Inspection Issues[[:space:]]+(.*?)reference id');
if section is null then new.correction_parse_status:='review_required'; return new; end if;
foreach ln in array regexp_split_to_array(section,E'\n') loop
ln:=trim(ln); if ln='' then continue; end if;
if ln ~* '^\*?[[:space:]]*\[no\]' then
if item is not null then output:=output||jsonb_build_array(jsonb_build_object('trade',pending_category,'item',item,'notes',trim(notes))); end if;
item:=regexp_replace(ln,'^\*?[[:space:]]*\[no\][[:space:]]*','','i'); pending_category:=category; notes:='';
elsif ln ~* '^(HVAC|Air Sealing|Insulation|Framing|Electrical|Plumbing|Mechanical|Ventilation|Building Envelope)$' then
if item is not null then output:=output||jsonb_build_array(jsonb_build_object('trade',pending_category,'item',item,'notes',trim(notes))); item:=null; notes:=''; end if;
category:=ln;
elsif item is not null then notes:=notes||E'\n'||ln;
end if;
end loop;
if item is not null then output:=output||jsonb_build_array(jsonb_build_object('trade',pending_category,'item',item,'notes',trim(notes))); end if;
new.corrections:=output; new.correction_parse_status:='review_required'; return new;
end $function$;

create or replace function public.rightchoice_flag_duplicate()
returns trigger
language plpgsql
set search_path to ''
as $function$
declare prior record; ref text;
begin
ref:=new.parsed->>'reference';
if new.lot_id is null or ref is null or ref !~ '^[0-9]+$' then new.duplicate_status:='review_required'; return new; end if;
perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(new.lot_id::text||':'||ref,0));
select i.email_id,i.parsed,i.corrections into prior from public.rightchoice_imports i where i.lot_id=new.lot_id and i.parsed->>'reference'=ref and i.email_id<>new.email_id and i.review_status<>'rejected' order by i.received_at,i.email_id limit 1;
if found then
new.duplicate_of:=prior.email_id;
new.duplicate_status:=case when (prior.parsed-'sender_authentication')=(new.parsed-'sender_authentication') and prior.corrections=new.corrections then 'possible_duplicate' else 'conflicting_report' end;
else new.duplicate_status:='unique'; end if;
return new;
end $function$;

create or replace function public.rightchoice_match_import()
returns trigger
language plpgsql
set search_path to ''
as $function$
declare addr text; candidate uuid; n integer;
begin
if new.review_status <> 'pending' then return new; end if;
addr := substring(new.report_text from 'Street address[[:space:]]+\*[[:space:]]+([^\r\n(]+)');
if addr is null or new.parsed->>'lot' is null then return new; end if;
select count(*), (array_agg(l.id))[1] into n,candidate from public.lots l join public.subdivisions s on s.id=l.subdivision_id
where lower(trim(s.name))=lower(trim(new.parsed->>'subdivision'))
and lower(trim(l.lot_name))='lot '||(new.parsed->>'lot')
and regexp_replace(lower(trim(split_part(l.address,',',1))),'[[:space:]]+(trail|trl)$',' trl')=regexp_replace(lower(trim(addr)),'[[:space:]]+(trail|trl)$',' trl');
if n=1 and new.lot_id is null then new.lot_id:=candidate; end if;
return new;
end $function$;

create or replace function public.rightchoice_review_stamp()
returns trigger
language plpgsql
set search_path to ''
as $function$
begin
if new.review_status is distinct from old.review_status then
if old.review_status<>'pending' or new.review_status not in ('approved','rejected') then raise exception 'Invalid review transition'; end if;
if new.review_status='approved' and (new.lot_id is null or coalesce(new.parsed->>'result','') not in ('passed','failed') or new.duplicate_status in ('possible_duplicate','conflicting_report','review_required')) then raise exception 'Report requires additional review'; end if;
new.reviewed_by:=auth.uid(); new.reviewed_at:=now();
end if;
return new;
end $function$;

-- Insert order is alphabetical: extract, match, then zz_ duplicate.
do $$
begin
  if not exists (
    select 1 from pg_trigger
    where tgname = 'rightchoice_extract_on_import'
      and tgrelid = 'public.rightchoice_imports'::regclass
      and not tgisinternal
  ) then
    create trigger rightchoice_extract_on_import
      before insert or update of report_text on public.rightchoice_imports
      for each row execute function public.rightchoice_extract_corrections();
  end if;
  if not exists (
    select 1 from pg_trigger
    where tgname = 'rightchoice_match_on_insert'
      and tgrelid = 'public.rightchoice_imports'::regclass
      and not tgisinternal
  ) then
    create trigger rightchoice_match_on_insert
      before insert on public.rightchoice_imports
      for each row execute function public.rightchoice_match_import();
  end if;
  if not exists (
    select 1 from pg_trigger
    where tgname = 'rightchoice_review_stamp'
      and tgrelid = 'public.rightchoice_imports'::regclass
      and not tgisinternal
  ) then
    create trigger rightchoice_review_stamp
      before update of review_status on public.rightchoice_imports
      for each row execute function public.rightchoice_review_stamp();
  end if;
  if not exists (
    select 1 from pg_trigger
    where tgname = 'zz_rightchoice_duplicate'
      and tgrelid = 'public.rightchoice_imports'::regclass
      and not tgisinternal
  ) then
    create trigger zz_rightchoice_duplicate
      before insert on public.rightchoice_imports
      for each row execute function public.rightchoice_flag_duplicate();
  end if;
end $$;

alter table public.rightchoice_imports enable row level security;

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

drop policy if exists rightchoice_staff_review on public.rightchoice_imports;
create policy rightchoice_staff_review
  on public.rightchoice_imports
  for update
  to authenticated
  using (
    (auth.uid() is not null)
    and (public.current_user_role() = 'admin'::public.app_role)
    and (review_status = 'pending'::text)
    and exists (
      select 1
      from public.lots l
      join public.subdivisions s on s.id = l.subdivision_id
      where l.id = rightchoice_imports.lot_id
        and lower(trim(both from s.name)) = 'goldfinch farms'
    )
  )
  with check (
    (auth.uid() is not null)
    and (public.current_user_role() = 'admin'::public.app_role)
    and (review_status = any (array['approved'::text, 'rejected'::text]))
    and exists (
      select 1
      from public.lots l
      join public.subdivisions s on s.id = l.subdivision_id
      where l.id = rightchoice_imports.lot_id
        and lower(trim(both from s.name)) = 'goldfinch farms'
    )
  );

revoke update on table public.rightchoice_imports from authenticated;
grant select on table public.rightchoice_imports to authenticated;
grant update (review_status) on table public.rightchoice_imports to authenticated;

grant select, insert, update, delete, truncate, references, trigger
  on table public.rightchoice_imports to service_role;
grant select, insert, update, delete, truncate, references, trigger
  on table public.rightchoice_imports to postgres;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types, avif_autodetection)
values (
  'rightchoice-photos',
  'rightchoice-photos',
  false,
  20971520,
  array['image/jpeg', 'image/png', 'image/webp']::text[],
  false
)
on conflict (id) do nothing;

drop policy if exists rightchoice_photo_read on storage.objects;
create policy rightchoice_photo_read
  on storage.objects
  for select
  to authenticated
  using (
    (bucket_id = 'rightchoice-photos'::text)
    and exists (
      select 1
      from public.rightchoice_imports i
      where i.email_id = split_part(objects.name, '/'::text, 1)
        and i.photo_files @> jsonb_build_array(jsonb_build_object('path', objects.name))
    )
  );
