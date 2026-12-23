-- Rolls back database/consultant-weekly-schedule-email.sql.
-- Apply only with the owner's approval. Safe to run again.
-- Does not send email and does not change config.reminders or test mode.
--
-- If the opt-in cron job was created later, this file unschedules it when
-- pg_cron is present. Reminder log rows of kind consultant_week are removed
-- so the previous kind check can be restored.

begin;

do $cron$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron')
     and to_regclass('cron.job') is not null then
    perform cron.unschedule(j.jobid)
      from cron.job j
     where j.jobname = 'cap-consultant-week';
  end if;
exception
  when undefined_table or undefined_function or invalid_schema_name then
    raise notice 'pg_cron is not available; no consultant week job was removed';
end
$cron$;

drop function if exists public.send_consultant_week_summary();
drop function if exists public.admin_reminder_preview_consultant_week(date);
drop function if exists public.reminder_preview_consultant_week(date);
drop function if exists public.consultant_week_start(date);

delete from public.reminder_sent where kind = 'consultant_week';

do $kind$
declare
  r record;
begin
  for r in
    select con.conname
      from pg_constraint con
      join pg_class rel on rel.oid = con.conrelid
      join pg_namespace nsp on nsp.oid = rel.relnamespace
     where nsp.nspname = 'public'
       and rel.relname = 'reminder_sent'
       and con.contype = 'c'
       and pg_get_constraintdef(con.oid) ilike '%kind%'
       and pg_get_constraintdef(con.oid) ilike '%allied_week%'
  loop
    execute format('alter table public.reminder_sent drop constraint if exists %I', r.conname);
  end loop;
end
$kind$;

alter table public.reminder_sent
  add constraint reminder_sent_kind_check
  check (kind in ('allied_week', 'supervisor_30', 'supervisor_14', 'resident_30', 'resident_14', 'manual'));

commit;
