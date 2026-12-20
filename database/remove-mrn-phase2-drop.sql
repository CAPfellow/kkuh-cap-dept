-- Phase 2 drop for the department identifier cleanup.
-- Run AFTER the site change is deployed. The new client no longer reads or writes
-- fellow_consult.mrn3 or fellow_report.mrn.
-- Idempotent. Safe to run more than once.
-- Not applied to production by this change. Run only with the owner's approval.
-- Pure ASCII.

begin;

set local lock_timeout = '3s';

alter table if exists public.fellow_consult drop column if exists mrn3;
alter table if exists public.fellow_report drop column if exists mrn;

commit;
