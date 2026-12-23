-- Rolls back database/manual-presentation-reminder.sql.
-- Apply only with the owner's approval. Safe to run again.
-- Does not send email and does not change config.reminders or test mode.
-- Reminder log rows of kind manual are removed so the previous kind check
-- can be restored. Automatic 30-day and 14-day reminder rows stay.

begin;

drop function if exists public.admin_manual_reminder_status(text);
drop function if exists public.admin_manual_reminder_send(text, text, boolean, boolean, boolean, boolean, boolean, text, text, boolean);
drop function if exists public.admin_manual_reminder_send(text, text, boolean, boolean, boolean, boolean, boolean, text, text);
drop function if exists public.admin_manual_reminder_preview(text, boolean, boolean, boolean, boolean, boolean);
drop function if exists public.reminder_manual_counts(text);
drop function if exists public.reminder_manual_people(text, boolean, boolean, boolean, boolean, boolean);
drop function if exists public.reminder_manual_audience_ok(boolean, boolean, boolean, boolean, boolean);
drop function if exists public.reminder_manual_active(text);
drop function if exists public.reminder_message_html(text);

drop table if exists public.manual_reminder_job;

delete from public.reminder_sent where kind = 'manual';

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
  check (kind in (
    'allied_week',
    'supervisor_30',
    'supervisor_14',
    'resident_30',
    'resident_14',
    'consultant_week'
  ));

commit;
