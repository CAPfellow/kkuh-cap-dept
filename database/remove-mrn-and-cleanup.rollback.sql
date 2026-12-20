-- Rollback for the department identifier cleanup.
-- Restores fellow_consult.mrn3 and fellow_report.mrn and their CHECK constraints.
-- Identifier values stripped from public.records.data are intentionally
-- non-recoverable once purged. This rollback does not recreate those values.
-- The CHECK constraints are added NOT VALID so rollback still succeeds after
-- deploy and before Phase 2, when rows saved by the new client have ''.
-- Pure ASCII.

begin;

set local lock_timeout = '3s';

alter table if exists public.fellow_consult
  add column if not exists mrn3 text not null default '';

alter table if exists public.fellow_report
  add column if not exists mrn text not null default '';

alter table if exists public.fellow_consult drop constraint if exists fellow_consult_mrn3;
alter table if exists public.fellow_consult
  add constraint fellow_consult_mrn3 check (mrn3 ~ '^[0-9]{3}$') not valid;

alter table if exists public.fellow_report drop constraint if exists fellow_report_mrn;
alter table if exists public.fellow_report
  add constraint fellow_report_mrn check (char_length(btrim(mrn)) between 1 and 20) not valid;

commit;
