-- Rolls back database/2026-12-30-service-visits-slot-per-clinic.sql.
-- Apply only with the owner's approval. Safe to run again. Pure ASCII.
-- Does not send email and does not change reminder, email, cron or
-- test-mode settings.
--
-- Restores resident_service_visits_slot_uidx on (visit_date, half) WHERE
-- status <> 'cancelled'. Fails if two non-cancelled visits already share a
-- date and half. Visit rows stay. The provider index is unchanged.

begin;

set local lock_timeout = '3s';
set local statement_timeout = '120s';

drop index if exists public.resident_service_visits_slot_clinic_uidx;

create unique index if not exists resident_service_visits_slot_uidx
  on public.resident_service_visits (visit_date, half)
  where status <> 'cancelled';

commit;
