-- BowenBuilder 7.5
-- Let an admin clear a duplicate flag and approve in one update.
-- Nick already applied this grant in production as
-- grant_duplicate_status_update_7_5. This file keeps the repo in sync.
--
-- Authenticated users could update only review_status. A pending row
-- flagged possible_duplicate, conflicting_report, or review_required
-- could not be approved, and nothing in the app could change the flag.
-- The value that clears the flag is unique. There is no resolved status.
--
-- Do not run supabase db push.

grant update (duplicate_status) on table public.rightchoice_imports to authenticated;
grant update (duplicate_status) on table public.barrow_imports to authenticated;
