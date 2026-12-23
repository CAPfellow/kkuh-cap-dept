-- Presentation reminders for supervisors and residents.
-- Apply only with the owner's approval, on top of the current reminder functions.
-- Safe to run again. Does not send email, does not schedule cron, and does not
-- change config.reminders or reminder_test_mode(). Test mode stays as it is
-- (default on).
--
-- For each resident talk or course exactly 30 days or 14 days away (Riyadh
-- today + 30 or today + 14), this job emails:
--   1. the assigned supervisor (members.supervisor_id)
--   2. the resident (members.id)
-- The two attempts are logged independently:
--   supervisor_30 / supervisor_14, target = supervisor id or 'none'
--   resident_30 / resident_14, target = resident id
-- Distinct kinds keep the Settings log clear and avoid a unique-key collision
-- on (kind, target, item, on_date) when supervisor_id = resident id.
--
-- A missing supervisor, or a supervisor with no email, still sends to the
-- resident and logs the supervisor skip. A resident with no email still sends
-- to the supervisor and logs the resident skip.
--
-- The 14-day send does not read the 30-day reminder_sent row. A failed,
-- skipped, or missing 30-day attempt does not block the 14-day reminder.
--
-- Email bodies name the presenter and the date. They do not include the topic.
--
-- The cron job is not created here. After review, the owner may run:
--   select cron.schedule('cap-supervisor-reminders', '0 3 * * *', $$select public.send_supervisor_reminders();$$);
-- 0 3 * * * UTC is 06:00 Asia/Riyadh every day.

begin;

-- ---------------------------------------------------------------- kind check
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
    'consultant_week',
    'manual'
  ));


-- Internal preview. Cron and service_role call this with no admin check.
-- A null date uses today in Asia/Riyadh.
-- Returns one supervisor row and one resident row per matching presentation.
-- 14-day rows are selected only by date. They do not look at 30-day status.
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
         (case when pr.date = v_today + 30 then '30-day' else '14-day' end
          || ' reminder: ' || m.name || ' is presenting')::text,
         (
           '<p style="margin:0 0 14px;font-size:15px">Hello '
           || public.h(coalesce(nullif(btrim(pe.name), ''), 'there'))
           || ',</p><p style="margin:0 0 14px"><b>' || public.h(m.name)
           || '</b> is presenting on <b>' || public.h(public.pretty_date(pr.date))
           || '</b>.</p><p style="margin:0 0 14px">This is the '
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
     and (pr.date = v_today + 30 or pr.date = v_today + 14)
  union all
  select case when pr.date = v_today + 30 then 'resident_30' else 'resident_14' end,
         m.id,
         pr.id,
         pr.date,
         pe.email,
         pe.name,
         (case when pr.date = v_today + 30 then '30-day' else '14-day' end
          || ' reminder: you are presenting')::text,
         (
           '<p style="margin:0 0 14px;font-size:15px">Hello '
           || public.h(coalesce(nullif(btrim(pe.name), ''), nullif(btrim(m.name), ''), 'there'))
           || ',</p><p style="margin:0 0 14px">You are presenting on <b>'
           || public.h(public.pretty_date(pr.date))
           || '</b>.</p><p style="margin:0 0 14px">This is the '
           || case when pr.date = v_today + 30 then '30-day' else '14-day' end
           || ' reminder.</p>'
         )::text,
         case
           when coalesce(pe.email, '') = '' then 'no email address'
           else null
         end
    from public.presentations pr
    join public.members m on m.id = pr.member_id
    left join lateral public.reminder_person_email(m.id) pe on true
   where pr.member_id is not null
     and m.grp = 'resident'
     and pr.kind in ('talk', 'course')
     and (pr.date = v_today + 30 or pr.date = v_today + 14);
end $$;


-- Sends supervisor and resident presentation reminders for today in Riyadh.
-- The 14-day rows do not depend on whether the 30-day reminder was sent,
-- failed, skipped, or never attempted.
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


-- A presenter swap must also release resident reminder rows, or a later
-- reminder for the new presenter would stay blocked by status = sent.
do $swap$
declare
  def text;
begin
  if to_regprocedure('public.swap_monday_activities(text,text,text)') is null then
    return;
  end if;
  def := pg_get_functiondef('public.swap_monday_activities(text,text,text)'::regprocedure);
  if position('resident_30' in def) > 0 then
    return;
  end if;
  def := replace(
    def,
    'kind in (''supervisor_30'', ''supervisor_14'')',
    'kind in (''supervisor_30'', ''supervisor_14'', ''resident_30'', ''resident_14'')'
  );
  execute def;
end
$swap$;

comment on function public.reminder_preview_supervisor(date) is
  'Supervisor and resident rows for talk or course presentations 30 or 14 days away. Internal. No admin check, so cron can call it. Bodies omit the topic. 14-day rows do not read 30-day reminder_sent status.';

comment on function public.send_supervisor_reminders() is
  'Sends 30-day and 14-day presentation reminders to each resident and their supervisor. Not granted to anon or authenticated. Does not schedule cron. A 14-day send does not depend on the 30-day result.';

commit;

-- Opt-in. Do not run this as part of the migration.
-- Daily 06:00 Asia/Riyadh is 03:00 UTC.
-- select cron.schedule('cap-supervisor-reminders', '0 3 * * *', $$select public.send_supervisor_reminders();$$);
