-- BowenBuilder 7.0
-- Save the RightChoice technician name on parsed.inspector.
--
-- The live reports do not have an "Inspector:" or "Inspected by" line.
-- Each of the four real reports has a Technician bullet in the same shape as
-- the other report fields the import parser already reads:
--
--   Technician
--     *   Xiong, Kheng
--
-- That is stored as "Kheng Xiong". A bullet that is not Last, First is left
-- blank rather than guessed from the email From line.
-- This also backfills rows already in rightchoice_imports.
-- Do not run supabase db push. Nick applies migrations separately.

create or replace function public.rightchoice_inspector_name(p_report text)
returns text
language plpgsql
immutable
set search_path = ''
as $function$
declare
  raw text;
  name_last text;
  name_first text;
begin
  raw := btrim(substring(coalesce(p_report, '') from '(?is)Technician[[:space:]]+\*[[:space:]]+([^\r\n]+)'));
  if raw is null or raw = '' then
    return null;
  end if;
  if raw !~ '^[[:alpha:]][[:alpha:][:space:]''.-]*,[[:space:]]*[[:alpha:]][[:alpha:][:space:]''.-]*$' then
    return null;
  end if;
  name_last := btrim(split_part(raw, ',', 1));
  name_first := btrim(substring(raw from ',[[:space:]]*(.*)$'));
  if name_first is null or name_first = '' or name_last is null or name_last = '' then
    return null;
  end if;
  return regexp_replace(name_first || ' ' || name_last, '[[:space:]]+', ' ', 'g');
end;
$function$;

revoke all on function public.rightchoice_inspector_name(text) from public;
revoke all on function public.rightchoice_inspector_name(text) from anon;
revoke all on function public.rightchoice_inspector_name(text) from authenticated;
grant execute on function public.rightchoice_inspector_name(text) to service_role;

create or replace function public.rightchoice_extract_corrections()
returns trigger
language plpgsql
set search_path to ''
as $function$
declare section text; ln text; category text := 'Uncategorized'; item text; notes text := ''; output jsonb := '[]'::jsonb; pending_category text; inspector text;
begin
inspector := public.rightchoice_inspector_name(new.report_text);
if inspector is null then
  new.parsed := coalesce(new.parsed, '{}'::jsonb) - 'inspector';
else
  new.parsed := jsonb_set(coalesce(new.parsed, '{}'::jsonb), '{inspector}', to_jsonb(inspector), true);
end if;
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

update public.rightchoice_imports
set parsed = case
  when public.rightchoice_inspector_name(report_text) is null then coalesce(parsed, '{}'::jsonb) - 'inspector'
  else jsonb_set(coalesce(parsed, '{}'::jsonb), '{inspector}', to_jsonb(public.rightchoice_inspector_name(report_text)), true)
end;
