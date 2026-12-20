-- Rollback for the department identifier cleanup.
-- Restores fellow_consult.mrn3 and fellow_report.mrn and their CHECK constraints.
-- Identifier values stripped from public.records.data are intentionally
-- non-recoverable once purged. This rollback does not recreate those values.
-- Restored columns use placeholder defaults that satisfy the original checks,
-- because the purged values are gone.
-- Pure ASCII.

begin;

set local lock_timeout = '3s';

alter table if exists public.fellow_consult
  add column if not exists mrn3 text not null default '000';

alter table if exists public.fellow_report
  add column if not exists mrn text not null default 'unknown';

alter table if exists public.fellow_consult drop constraint if exists fellow_consult_mrn3;
alter table if exists public.fellow_consult
  add constraint fellow_consult_mrn3 check (mrn3 ~ '^[0-9]{3}$');

alter table if exists public.fellow_report drop constraint if exists fellow_report_mrn;
alter table if exists public.fellow_report
  add constraint fellow_report_mrn check (char_length(btrim(mrn)) between 1 and 20);

commit;
