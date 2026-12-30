-- Service visits: one excused resident per clinic per session (2026-12-30).
-- Apply only with the owner's approval, on top of the current department
-- database. Safe to run again. Pure ASCII. Does not send email and does not
-- change reminder, email, cron or test-mode settings.
--
-- Before: resident_service_visits_slot_uidx allowed only one non-cancelled
-- visit on a given visit_date and half.
-- After: resident_service_visits_slot_clinic_uidx allows two residents in the
-- same date and half when excused_clinic differs, so no clinic loses more
-- than one resident. The provider index
-- resident_service_visits_provider_slot_uidx is unchanged: one provider still
-- cannot take two visits in the same date and half.
--
-- Matches the live unique index:
--   (visit_date, half, excused_clinic) WHERE status <> 'cancelled'
--
-- Rollback: database/2026-12-30-service-visits-slot-per-clinic-rollback.sql

begin;

set local lock_timeout = '3s';
set local statement_timeout = '120s';

do $pre$
begin
  if to_regclass('public.resident_service_visits') is null then
    raise exception 'Apply database/dept/schema.sql (the department schema) first.';
  end if;
end
$pre$;

drop index if exists public.resident_service_visits_slot_uidx;

create unique index if not exists resident_service_visits_slot_clinic_uidx
  on public.resident_service_visits (visit_date, half, excused_clinic)
  where status <> 'cancelled';

commit;
