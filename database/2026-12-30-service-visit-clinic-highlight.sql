-- Service visit marks for the clinic schedule (2026-12-30).
-- Apply only with the owner's approval, on top of the current department
-- database. Safe to run again. Pure ASCII. Does not send email and does not
-- change reminder, email, cron or test-mode settings.
--
-- The clinic schedule needs to show that a resident is away on a service
-- visit. Table resident_service_visits stays closed to anyone who cannot
-- open Service visits. This function returns only the columns the schedule
-- needs to highlight that resident in the excused clinic:
--   visit_date, half, member_id, excused_clinic, service_id
-- Cancelled visits are left out. Notes, provider, and names are not returned.
--
-- Who may call it: the same accounts that can read the tables the clinic
-- schedule loads.
--   periods_read and clinic_edits_read:
--     app_page_any(schedule, clinicnew, leave, cases, oncall, clcounts)
--   config clinics: those pages plus people
--   config fixed and groupTherapy: schedule
--   config rosters: rosters, schedule, clinicnew, consults, oncall, cases, leave
-- The check is the OR of those policy conditions, so anyone who can read
-- the schedule rows can read the marks. anon cannot execute it.
--
-- Rollback: database/2026-12-30-service-visit-clinic-highlight-rollback.sql

begin;

set local lock_timeout = '3s';
set local statement_timeout = '120s';

do $pre$
begin
  if to_regclass('public.resident_service_visits') is null
     or to_regprocedure('public.app_page_any(text[])') is null
     or to_regprocedure('public.config_key_open(text)') is null
     or to_regprocedure('public.app_role()') is null then
    raise exception 'Apply database/dept/schema.sql (the department schema) first.';
  end if;
end
$pre$;

create or replace function public.service_visit_clinic_marks(p_from date, p_to date)
returns table (
  visit_date date,
  half text,
  member_id text,
  excused_clinic text,
  service_id text
)
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
begin
  -- service-visit-clinic-highlight-2026-12-30
  if auth.uid() is null then
    return;
  end if;
  -- Mirror periods_read, clinic_edits_read, and the config keys the
  -- clinic schedule reads. settings and access stay open with Home and
  -- are not a schedule grant.
  if not coalesce(
       public.app_page_any(array[
         'schedule', 'clinicnew', 'leave', 'cases', 'oncall', 'clcounts'
       ])
       or public.config_key_open('clinics')
       or public.config_key_open('fixed')
       or public.config_key_open('groupTherapy')
       or public.config_key_open('rosters')
     , false) then
    return;
  end if;
  if p_from is null or p_to is null or p_to < p_from then
    return;
  end if;
  return query
    select v.visit_date,
           v.half,
           coalesce(v.member_id, v.member_key),
           v.excused_clinic,
           v.service_id
      from public.resident_service_visits v
     where v.status is distinct from 'cancelled'
       and v.visit_date >= p_from
       and v.visit_date <= p_to
       and coalesce(v.member_id, v.member_key) is not null
     order by v.visit_date, v.half, coalesce(v.member_id, v.member_key);
end;
$$;

comment on function public.service_visit_clinic_marks(date, date) is
  'Service visit marks for the clinic schedule. Returns visit_date, half, member_id, excused_clinic, service_id for non-cancelled visits. Same readers as periods, clinic_edits, and the schedule config keys. No notes.';

revoke all on function public.service_visit_clinic_marks(date, date) from public, anon, authenticated;

grant execute on function public.service_visit_clinic_marks(date, date) to authenticated;

commit;
