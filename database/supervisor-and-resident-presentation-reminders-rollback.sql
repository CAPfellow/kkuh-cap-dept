-- Rolls back database/supervisor-and-resident-presentation-reminders.sql.
-- Apply only with the owner's approval. Safe to run again.
-- Does not send email and does not change config.reminders or test mode.
--
-- If the opt-in cron job was created later, this file unschedules it when
-- pg_cron is present. Reminder log rows of kind resident_30 and resident_14
-- are removed so the previous kind check can be restored.
-- Supervisor-only reminder wording, including the topic line, is restored.

begin;

do $cron$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron')
     and to_regclass('cron.job') is not null then
    perform cron.unschedule(j.jobid)
      from cron.job j
     where j.jobname = 'cap-supervisor-reminders';
  end if;
exception
  when undefined_table or undefined_function or invalid_schema_name then
    raise notice 'pg_cron is not available; no supervisor reminder job was removed';
end
$cron$;

delete from public.reminder_sent where kind in ('resident_30', 'resident_14');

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
  check (kind in ('allied_week', 'supervisor_30', 'supervisor_14', 'consultant_week', 'manual'));


create or replace function public.reminder_preview_supervisor(p_today date)
returns table (
  kind text,
  target text,
  item text,
  on_date date,
  intended_email text,
  intended_name text,
  subject text,
  body_html text,
  skip_note text
)
language plpgsql stable security definer set search_path = public as $$
declare
  v_today date := coalesce(p_today, public.riyadh_today());
begin
  return query
  select case when pr.date = v_today + 30 then 'supervisor_30' else 'supervisor_14' end,
         coalesce(m.supervisor_id, 'none'),
         pr.id,
         pr.date,
         pe.email,
         pe.name,
         ('Presentation in ' || case when pr.date = v_today + 30 then '30' else '14' end || ' days | ' || m.name)::text,
         (
           '<p style="margin:0 0 14px;font-size:15px">Hello '
           || public.h(coalesce(nullif(btrim(pe.name), ''), 'there'))
           || ',</p><p style="margin:0 0 14px"><b>' || public.h(m.name)
           || '</b> is presenting on <b>' || public.h(public.pretty_date(pr.date)) || '</b>.</p>'
           || case
                when coalesce(btrim(pr.topic), '') = '' then ''
                else '<p style="margin:0 0 14px">Topic: <b>' || public.h(pr.topic) || '</b></p>'
              end
           || '<p style="margin:0 0 14px">This is the '
           || case when pr.date = v_today + 30 then '30-day' else '14-day' end
           || ' reminder.</p>'
         )::text,
         case
           when m.supervisor_id is null then 'no supervisor'
           when coalesce(pe.email, '') = '' then 'no email address'
           else null
         end
    from public.presentations pr
    join public.members m on m.id = pr.member_id
    left join lateral public.reminder_person_email(m.supervisor_id) pe on true
   where pr.member_id is not null
     and m.grp = 'resident'
     and pr.kind in ('talk', 'course')
     and (pr.date = v_today + 30 or pr.date = v_today + 14);
end $$;


create or replace function public.send_supervisor_reminders() returns integer
language plpgsql security definer set search_path = public as $$
declare
  r record;
  n integer := 0;
  v_result text;
begin
  perform public.reminder_record_http_errors();
  for r in select * from public.reminder_preview_supervisor(public.riyadh_today()) loop
    v_result := public.reminder_deliver(
      r.kind, r.target, r.item, r.on_date, r.intended_email, r.intended_name, r.subject, r.body_html, r.skip_note
    );
    if v_result = 'sent' then
      n := n + 1;
    end if;
  end loop;
  return n;
end $$;


revoke all on function public.reminder_preview_supervisor(date) from public, anon, authenticated;

revoke all on function public.send_supervisor_reminders() from public, anon, authenticated;


do $swap$
declare
  def text;
begin
  if to_regprocedure('public.swap_monday_activities(text,text,text)') is null then
    return;
  end if;
  def := pg_get_functiondef('public.swap_monday_activities(text,text,text)'::regprocedure);
  if position('resident_30' in def) = 0 then
    return;
  end if;
  def := replace(
    def,
    'kind in (''supervisor_30'', ''supervisor_14'', ''resident_30'', ''resident_14'')',
    'kind in (''supervisor_30'', ''supervisor_14'')'
  );
  execute def;
end
$swap$;

comment on function public.reminder_preview_supervisor(date) is null;

comment on function public.send_supervisor_reminders() is null;

commit;
