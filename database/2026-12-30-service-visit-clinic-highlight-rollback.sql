-- Rolls back database/2026-12-30-service-visit-clinic-highlight.sql.
-- Apply only with the owner's approval. Safe to run again. Pure ASCII.
-- Does not send email and does not change reminder, email, cron or
-- test-mode settings.
--
-- Drops public.service_visit_clinic_marks(date, date). Visit rows stay.

begin;

set local lock_timeout = '3s';
set local statement_timeout = '120s';

drop function if exists public.service_visit_clinic_marks(date, date);

commit;
