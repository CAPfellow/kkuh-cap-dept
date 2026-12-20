-- Rollback for database/remove-mrn-and-cleanup.sql.
-- Restores the two fellow-tracking columns only.
-- Identifier values stripped from public.records.data are intentionally
-- non-recoverable once purged. This rollback does not recreate those values.
-- Pure ASCII.

begin;

alter table if exists public.fellow_consult
  add column if not exists mrn3 text not null default '';

alter table if exists public.fellow_report
  add column if not exists mrn text not null default '';

commit;
