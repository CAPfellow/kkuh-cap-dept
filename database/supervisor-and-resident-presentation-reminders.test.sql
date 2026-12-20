-- Local stub test for database/supervisor-and-resident-presentation-reminders.sql.
-- Uses fake member ids and example.invalid addresses only.
-- Does not send mail. Does not touch a live database.

\set ON_ERROR_STOP on

drop schema if exists public cascade;
create schema public;
grant all on schema public to public;

do $roles$
begin
  if not exists (select 1 from pg_roles where rolname = 'anon') then
    create role anon nologin;
  end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then
    create role authenticated nologin;
  end if;
end
$roles$;

create schema if not exists auth;
create or replace function auth.uid() returns uuid
language sql stable as $$
  select '00000000-0000-4000-8000-000000000001'::uuid
$$;

create table public.members (
  id text primary key,
  name text not null,
  short text,
  grp text not null,
  supervisor_id text,
  start_date date,
  end_date date,
  sort int default 50,
  email text
);

create table public.profiles (
  user_id uuid primary key,
  email text,
  role text,
  member_id text,
  locked boolean default false,
  created_at timestamptz default now()
);

create table public.config (
  key text primary key,
  value jsonb not null
);

create table public.presentations (
  id text primary key,
  date date not null,
  kind text not null default 'talk',
  member_id text,
  topic text,
  note text,
  start_time time default '11:00',
  end_time time default '12:00'
);

create table public.pres_swap_log (
  id bigserial primary key,
  at timestamptz not null default now(),
  actor uuid,
  mode text not null,
  left_id text not null,
  right_id text not null,
  before jsonb not null,
  after jsonb not null,
  reminders_cleared integer not null default 0
);

create table public.records (
  id text primary key,
  type text,
  status text,
  member_id text,
  data jsonb
);

create table public.reminder_sent (
  id bigserial primary key,
  kind text not null check (kind in ('allied_week', 'supervisor_30', 'supervisor_14', 'consultant_week')),
  target text not null check (char_length(target) between 1 and 80),
  item text not null check (char_length(item) between 1 and 80),
  on_date date not null,
  recipient text,
  sent_to text,
  status text not null check (status in ('sent', 'skipped', 'failed')),
  subject text,
  note text,
  request_id bigint,
  sent_at timestamptz not null default now(),
  constraint reminder_sent_once unique (kind, target, item, on_date)
);

create table public.delivered (
  kind text,
  target text,
  item text,
  on_date date,
  intended text,
  intended_name text,
  skip_note text,
  subject text,
  body_html text,
  sent_to text,
  status text
);

create or replace function public.riyadh_today() returns date
language sql stable as $$ select date '2026-12-20'; $$;

create or replace function public.h(t text) returns text
language sql immutable as $$
  select replace(replace(replace(replace(coalesce(t, ''), '&', '&amp;'), '<', '&lt;'), '>', '&gt;'), '"', '&quot;');
$$;

create or replace function public.pretty_date(d date) returns text
language sql immutable as $$ select to_char(d, 'FMDay FMDD FMMonth YYYY'); $$;

create or replace function public.reminder_person_email(p_member text)
returns table (email text, name text)
language sql stable as $$
  select nullif(btrim(m.email), ''), m.name
    from public.members m
   where m.id = p_member;
$$;

create or replace function public.app_role() returns text
language sql stable as $$ select 'admin'::text; $$;

create or replace function public.reminder_record_http_errors() returns void
language sql as $$ select; $$;

create or replace function public.reminder_test_mode() returns boolean
language sql stable as $$
  select case
    when coalesce((select value ->> 'testMode' from public.config where key = 'reminders'), 'true') = 'false'
      then false
    else true
  end;
$$;

create or replace function public.reminder_admin_email() returns text
language sql stable as $$
  select 'admin@example.invalid'::text;
$$;

create or replace function public.email_cfg() returns jsonb
language sql stable as $$
  select coalesce((select value from public.config where key = 'email'), '{"on":true}'::jsonb);
$$;

create or replace function public.reminder_log(
  p_kind text, p_target text, p_item text, p_on date,
  p_recipient text, p_sent_to text, p_status text, p_subject text, p_note text, p_request bigint
) returns void
language plpgsql as $$
begin
  insert into public.reminder_sent (
    kind, target, item, on_date, recipient, sent_to, status, subject, note, request_id
  ) values (
    p_kind, p_target, p_item, p_on, p_recipient, p_sent_to, p_status, p_subject, p_note, p_request
  )
  on conflict (kind, target, item, on_date) do update
    set recipient = excluded.recipient,
        sent_to = excluded.sent_to,
        status = excluded.status,
        subject = excluded.subject,
        note = excluded.note,
        request_id = coalesce(excluded.request_id, public.reminder_sent.request_id),
        sent_at = now()
   where public.reminder_sent.status is distinct from 'sent';
end $$;

-- Honors skip notes, already-sent rows, and test mode. Does not send mail.
create or replace function public.reminder_deliver(
  p_kind text, p_target text, p_item text, p_on date,
  p_intended text, p_intended_name text, p_subject text, p_inner text, p_skip_note text
) returns text
language plpgsql as $$
declare
  v_test boolean;
  v_to text;
  v_subject text;
  v_note text;
  v_status text;
begin
  if exists (
    select 1 from public.reminder_sent s
     where s.kind = p_kind and s.target = p_target and s.item = p_item and s.on_date = p_on
       and s.status = 'sent'
  ) then
    return 'already';
  end if;

  if coalesce(btrim(p_skip_note), '') <> '' then
    perform public.reminder_log(
      p_kind, p_target, p_item, p_on, p_intended, null, 'skipped', p_subject, p_skip_note, null
    );
    insert into public.delivered(kind, target, item, on_date, intended, intended_name, skip_note, subject, body_html, sent_to, status)
    values (p_kind, p_target, p_item, p_on, p_intended, p_intended_name, p_skip_note, p_subject, p_inner, null, 'skipped');
    return 'skipped';
  end if;

  v_test := public.reminder_test_mode();
  v_subject := p_subject;
  if v_test then
    v_to := public.reminder_admin_email();
    v_subject := '[TEST] ' || coalesce(p_subject, '');
    v_note := 'test mode';
  else
    v_to := btrim(coalesce(p_intended, ''));
    v_note := null;
  end if;

  if coalesce(v_to, '') = '' then
    perform public.reminder_log(
      p_kind, p_target, p_item, p_on, p_intended, null, 'skipped', v_subject, 'no email address', null
    );
    insert into public.delivered(kind, target, item, on_date, intended, intended_name, skip_note, subject, body_html, sent_to, status)
    values (p_kind, p_target, p_item, p_on, p_intended, p_intended_name, 'no email address', v_subject, p_inner, null, 'skipped');
    return 'skipped';
  end if;

  v_status := 'sent';
  perform public.reminder_log(
    p_kind, p_target, p_item, p_on, p_intended, v_to, v_status, v_subject, v_note, 1
  );
  insert into public.delivered(kind, target, item, on_date, intended, intended_name, skip_note, subject, body_html, sent_to, status)
  values (p_kind, p_target, p_item, p_on, p_intended, p_intended_name, p_skip_note, v_subject, p_inner, v_to, v_status);
  return v_status;
end $$;

-- Prior supervisor-only preview, so rollback has a function to restore over
-- and the stub matches a department database before this migration.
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

create or replace function public.swap_monday_activities(
  p_left text,
  p_right text,
  p_mode text default 'slot'
) returns jsonb
language plpgsql
security definer
set search_path = public
as $$
begin
  -- Stub used only so the migration can widen the reminder kind list.
  update public.reminder_sent
     set status = 'skipped'
   where kind in ('supervisor_30', 'supervisor_14')
     and item in (p_left, p_right)
     and status = 'sent';
  return '{}'::jsonb;
end $$;

insert into public.config (key, value) values
  ('reminders', '{"testMode":true}'::jsonb),
  ('email', '{"on":true}'::jsonb);

insert into public.members (id, name, grp, supervisor_id, email, sort) values
  ('c-sup', 'Supervisor One', 'consultant', null, 'supervisor.one@example.invalid', 1),
  ('c-nomail', 'Supervisor No Mail', 'consultant', null, null, 2),
  ('r-ok', 'Resident Ok', 'resident', 'c-sup', 'resident.ok@example.invalid', 10),
  ('r-nosup', 'Resident No Supervisor', 'resident', null, 'resident.nosup@example.invalid', 11),
  ('r-supnomail', 'Resident Supervisor No Mail', 'resident', 'c-nomail', 'resident.supnomail@example.invalid', 12),
  ('r-nomail', 'Resident No Mail', 'resident', 'c-sup', null, 13),
  ('r-self', 'Resident Self', 'resident', 'r-self', 'resident.self@example.invalid', 14),
  ('r-course', 'Resident Course', 'resident', 'c-sup', 'resident.course@example.invalid', 15),
  ('f-one', 'Fellow One', 'fellow', 'c-sup', 'fellow.one@example.invalid', 20),
  ('r-meet', 'Resident Meeting', 'resident', 'c-sup', 'resident.meet@example.invalid', 16),
  ('r-fail30', 'Resident Fail Thirty', 'resident', 'c-sup', 'resident.fail30@example.invalid', 17),
  ('r-skip30', 'Resident Skip Thirty', 'resident', 'c-sup', 'resident.skip30@example.invalid', 18),
  ('r-miss30', 'Resident Miss Thirty', 'resident', 'c-sup', 'resident.miss30@example.invalid', 19);

insert into public.presentations (id, date, kind, member_id, topic) values
  ('p-30', date '2027-01-19', 'talk', 'r-ok', 'Secret Topic Thirty'),
  ('p-14', date '2027-01-03', 'talk', 'r-ok', 'Secret Topic Fourteen'),
  ('p-nosup', date '2027-01-19', 'talk', 'r-nosup', 'No Supervisor Topic'),
  ('p-supnomail', date '2027-01-19', 'course', 'r-supnomail', 'Course Topic'),
  ('p-nomail', date '2027-01-03', 'talk', 'r-nomail', 'Resident No Mail Topic'),
  ('p-self', date '2027-01-19', 'talk', 'r-self', 'Self Topic'),
  ('p-course14', date '2027-01-03', 'course', 'r-course', 'Course Fourteen Topic'),
  ('p-fellow', date '2027-01-19', 'talk', 'f-one', 'Fellow Topic'),
  ('p-meet', date '2027-01-19', 'meeting', 'r-meet', 'Meeting Topic'),
  ('p-none', date '2027-01-03', 'none', 'r-ok', 'None Topic'),
  ('p-fail30', date '2027-01-03', 'talk', 'r-fail30', 'Fail Thirty Topic'),
  ('p-skip30', date '2027-01-03', 'talk', 'r-skip30', 'Skip Thirty Topic'),
  ('p-miss30', date '2027-01-03', 'talk', 'r-miss30', 'Miss Thirty Topic'),
  ('p-otherday', date '2027-01-10', 'talk', 'r-ok', 'Other Day Topic');

\i database/supervisor-and-resident-presentation-reminders.sql
\i database/supervisor-and-resident-presentation-reminders.sql

do $assert$
declare
  n integer;
  html text;
  skip text;
  kinds text;
  subj text;
  swapdef text;
  test_mode text;
begin
  select value ->> 'testMode' into test_mode from public.config where key = 'reminders';
  if test_mode is distinct from 'true' then
    raise exception 'migration changed reminders.testMode to %', test_mode;
  end if;

  select pg_get_constraintdef(oid) into kinds
    from pg_constraint
   where conname = 'reminder_sent_kind_check';
  if kinds not like '%resident_30%' or kinds not like '%resident_14%' then
    raise exception 'kind check missing resident kinds: %', kinds;
  end if;
  if kinds not like '%consultant_week%' then
    raise exception 'kind check lost consultant_week: %', kinds;
  end if;

  swapdef := pg_get_functiondef('public.swap_monday_activities(text,text,text)'::regprocedure);
  if swapdef not like '%resident_30%' or swapdef not like '%resident_14%' then
    raise exception 'swap function did not pick up resident reminder kinds';
  end if;

  -- 30-day talk: supervisor + resident, no topic in either body.
  select count(*) into n
    from public.reminder_preview_supervisor(date '2026-12-20') p
   where p.item = 'p-30';
  if n <> 2 then
    raise exception 'expected supervisor and resident rows for p-30, got %', n;
  end if;

  select p.body_html, p.skip_note, p.subject into html, skip, subj
    from public.reminder_preview_supervisor(date '2026-12-20') p
   where p.item = 'p-30' and p.kind = 'supervisor_30';
  if html is null then
    raise exception 'missing supervisor 30-day preview';
  end if;
  if html like '%Topic:%' or html like '%Secret Topic%' then
    raise exception 'supervisor body still mentions the topic: %', html;
  end if;
  if html not like '%Resident Ok%' or html not like '%Hello Supervisor One%' then
    raise exception 'supervisor 30-day wording is wrong: %', html;
  end if;
  if html not like '%30-day reminder%' then
    raise exception 'supervisor 30-day body missing reminder label: %', html;
  end if;
  if subj is distinct from '30-day reminder: Resident Ok is presenting' then
    raise exception 'supervisor 30-day subject is wrong: %', subj;
  end if;
  if skip is not null then
    raise exception 'supervisor with email should not be skipped';
  end if;

  select p.body_html, p.skip_note, p.subject into html, skip, subj
    from public.reminder_preview_supervisor(date '2026-12-20') p
   where p.item = 'p-30' and p.kind = 'resident_30';
  if html like '%Topic:%' or html like '%Secret Topic%' then
    raise exception 'resident body still mentions the topic: %', html;
  end if;
  if html not like '%Hello Resident Ok%' or html not like '%You are presenting%' then
    raise exception 'resident 30-day wording is wrong: %', html;
  end if;
  if subj is distinct from '30-day reminder: you are presenting' then
    raise exception 'resident 30-day subject is wrong: %', subj;
  end if;

  -- 14-day talk for the same resident.
  select p.body_html, p.subject into html, subj
    from public.reminder_preview_supervisor(date '2026-12-20') p
   where p.item = 'p-14' and p.kind = 'supervisor_14';
  if html not like '%14-day reminder%' or html like '%Topic:%' then
    raise exception 'supervisor 14-day body is wrong: %', html;
  end if;
  if subj is distinct from '14-day reminder: Resident Ok is presenting' then
    raise exception 'supervisor 14-day subject is wrong: %', subj;
  end if;

  select p.body_html, p.subject into html, subj
    from public.reminder_preview_supervisor(date '2026-12-20') p
   where p.item = 'p-14' and p.kind = 'resident_14';
  if html not like '%You are presenting%' or html not like '%14-day reminder%' then
    raise exception 'resident 14-day body is wrong: %', html;
  end if;
  if subj is distinct from '14-day reminder: you are presenting' then
    raise exception 'resident 14-day subject is wrong: %', subj;
  end if;

  -- Missing supervisor still previews a resident send and a supervisor skip.
  select p.skip_note into skip
    from public.reminder_preview_supervisor(date '2026-12-20') p
   where p.item = 'p-nosup' and p.kind = 'supervisor_30';
  if skip is distinct from 'no supervisor' then
    raise exception 'missing supervisor skip note, got %', skip;
  end if;
  select p.skip_note, p.target into skip, subj
    from public.reminder_preview_supervisor(date '2026-12-20') p
   where p.item = 'p-nosup' and p.kind = 'resident_30';
  if skip is not null or subj is distinct from 'r-nosup' then
    raise exception 'resident with no supervisor should still be previewed';
  end if;

  -- Supervisor with no email: skip supervisor, keep resident.
  select p.skip_note into skip
    from public.reminder_preview_supervisor(date '2026-12-20') p
   where p.item = 'p-supnomail' and p.kind = 'supervisor_30';
  if skip is distinct from 'no email address' then
    raise exception 'supervisor no-email skip note, got %', skip;
  end if;
  select p.skip_note into skip
    from public.reminder_preview_supervisor(date '2026-12-20') p
   where p.item = 'p-supnomail' and p.kind = 'resident_30';
  if skip is not null then
    raise exception 'resident should still send when supervisor has no email';
  end if;

  -- Resident with no email: skip resident, keep supervisor.
  select p.skip_note into skip
    from public.reminder_preview_supervisor(date '2026-12-20') p
   where p.item = 'p-nomail' and p.kind = 'resident_14';
  if skip is distinct from 'no email address' then
    raise exception 'resident no-email skip note, got %', skip;
  end if;
  select p.skip_note into skip
    from public.reminder_preview_supervisor(date '2026-12-20') p
   where p.item = 'p-nomail' and p.kind = 'supervisor_14';
  if skip is not null then
    raise exception 'supervisor should still send when resident has no email';
  end if;

  -- Self-supervised resident: two rows, different kinds, same target.
  select count(*) into n
    from public.reminder_preview_supervisor(date '2026-12-20') p
   where p.item = 'p-self' and p.target = 'r-self';
  if n <> 2 then
    raise exception 'self-supervised resident should produce two rows, got %', n;
  end if;
  if not exists (
    select 1 from public.reminder_preview_supervisor(date '2026-12-20') p
     where p.item = 'p-self' and p.kind = 'supervisor_30' and p.target = 'r-self'
  ) or not exists (
    select 1 from public.reminder_preview_supervisor(date '2026-12-20') p
     where p.item = 'p-self' and p.kind = 'resident_30' and p.target = 'r-self'
  ) then
    raise exception 'self-supervised rows collided or used the wrong kinds';
  end if;

  -- Non-resident, meeting, none, and other dates are ignored.
  if exists (
    select 1 from public.reminder_preview_supervisor(date '2026-12-20') p
     where p.item in ('p-fellow', 'p-meet', 'p-none', 'p-otherday')
  ) then
    raise exception 'ignored presentation kinds or dates were previewed';
  end if;

  -- Seed 30-day outcomes that must not block the 14-day send.
  insert into public.reminder_sent(kind, target, item, on_date, recipient, status, subject, note) values
    ('supervisor_30', 'c-sup', 'p-fail30', date '2026-12-04', 'supervisor.one@example.invalid', 'failed', '30-day', 'smtp failed'),
    ('resident_30', 'r-fail30', 'p-fail30', date '2026-12-04', 'resident.fail30@example.invalid', 'failed', '30-day', 'smtp failed'),
    ('supervisor_30', 'c-sup', 'p-skip30', date '2026-12-04', 'supervisor.one@example.invalid', 'skipped', '30-day', 'no email address'),
    ('resident_30', 'r-skip30', 'p-skip30', date '2026-12-04', 'resident.skip30@example.invalid', 'skipped', '30-day', 'no email address');

  n := public.send_supervisor_reminders();
  if n < 1 then
    raise exception 'send_supervisor_reminders sent nothing';
  end if;

  if not exists (
    select 1 from public.reminder_sent
     where kind = 'supervisor_30' and target = 'c-sup' and item = 'p-30' and status = 'sent'
       and note = 'test mode' and sent_to = 'admin@example.invalid'
       and recipient = 'supervisor.one@example.invalid'
  ) then
    raise exception 'supervisor 30-day was not sent in test mode';
  end if;
  if not exists (
    select 1 from public.reminder_sent
     where kind = 'resident_30' and target = 'r-ok' and item = 'p-30' and status = 'sent'
       and note = 'test mode' and sent_to = 'admin@example.invalid'
       and recipient = 'resident.ok@example.invalid'
  ) then
    raise exception 'resident 30-day was not sent in test mode';
  end if;
  if exists (
    select 1 from public.delivered
     where item = 'p-30' and (body_html like '%Topic:%' or body_html like '%Secret Topic%')
  ) then
    raise exception 'delivered 30-day body included the topic';
  end if;
  if not exists (
    select 1 from public.delivered
     where item = 'p-30' and subject like '[TEST]%'
  ) then
    raise exception 'test mode did not prefix the subject';
  end if;

  if not exists (
    select 1 from public.reminder_sent
     where kind = 'supervisor_30' and item = 'p-nosup' and target = 'none'
       and status = 'skipped' and note = 'no supervisor'
  ) then
    raise exception 'missing supervisor was not logged as skipped';
  end if;
  if not exists (
    select 1 from public.reminder_sent
     where kind = 'resident_30' and item = 'p-nosup' and target = 'r-nosup' and status = 'sent'
  ) then
    raise exception 'resident with no supervisor was not sent';
  end if;

  if not exists (
    select 1 from public.reminder_sent
     where kind = 'supervisor_30' and item = 'p-supnomail' and target = 'c-nomail'
       and status = 'skipped' and note = 'no email address'
  ) then
    raise exception 'supervisor with no email was not logged as skipped';
  end if;
  if not exists (
    select 1 from public.reminder_sent
     where kind = 'resident_30' and item = 'p-supnomail' and target = 'r-supnomail' and status = 'sent'
  ) then
    raise exception 'resident was not sent when supervisor had no email';
  end if;

  if not exists (
    select 1 from public.reminder_sent
     where kind = 'resident_14' and item = 'p-nomail' and target = 'r-nomail'
       and status = 'skipped' and note = 'no email address'
  ) then
    raise exception 'resident with no email was not logged as skipped';
  end if;
  if not exists (
    select 1 from public.reminder_sent
     where kind = 'supervisor_14' and item = 'p-nomail' and target = 'c-sup' and status = 'sent'
  ) then
    raise exception 'supervisor was not sent when resident had no email';
  end if;

  -- Requirement 3: failed, skipped, or never-run 30-day rows do not block 14-day.
  if not exists (
    select 1 from public.reminder_sent
     where kind = 'supervisor_14' and item = 'p-fail30' and target = 'c-sup' and status = 'sent'
  ) or not exists (
    select 1 from public.reminder_sent
     where kind = 'resident_14' and item = 'p-fail30' and target = 'r-fail30' and status = 'sent'
  ) then
    raise exception '14-day reminder did not send after a failed 30-day attempt';
  end if;
  if not exists (
    select 1 from public.reminder_sent
     where kind = 'supervisor_14' and item = 'p-skip30' and target = 'c-sup' and status = 'sent'
  ) or not exists (
    select 1 from public.reminder_sent
     where kind = 'resident_14' and item = 'p-skip30' and target = 'r-skip30' and status = 'sent'
  ) then
    raise exception '14-day reminder did not send after a skipped 30-day attempt';
  end if;
  if exists (
    select 1 from public.reminder_sent
     where item = 'p-miss30' and kind in ('supervisor_30', 'resident_30')
  ) then
    raise exception 'missed 30-day case unexpectedly has 30-day log rows';
  end if;
  if not exists (
    select 1 from public.reminder_sent
     where kind = 'supervisor_14' and item = 'p-miss30' and target = 'c-sup' and status = 'sent'
  ) or not exists (
    select 1 from public.reminder_sent
     where kind = 'resident_14' and item = 'p-miss30' and target = 'r-miss30' and status = 'sent'
  ) then
    raise exception '14-day reminder did not send when the 30-day reminder never ran';
  end if;

  -- Self-supervised send writes two independent sent rows.
  select count(*) into n
    from public.reminder_sent
   where item = 'p-self' and target = 'r-self' and status = 'sent'
     and kind in ('supervisor_30', 'resident_30');
  if n <> 2 then
    raise exception 'self-supervised send collided, sent rows %', n;
  end if;

  if exists (select 1 from public.reminder_sent where item in ('p-fellow', 'p-meet', 'p-none', 'p-otherday')) then
    raise exception 'ignored presentations were logged';
  end if;

  -- Second run must not duplicate sent rows.
  n := public.send_supervisor_reminders();
  select count(*) into n
    from public.reminder_sent
   where kind = 'resident_30' and target = 'r-ok' and item = 'p-30' and status = 'sent';
  if n <> 1 then
    raise exception 'dedupe unique key failed, resident sent rows %', n;
  end if;
end
$assert$;

-- Test mode off: mail is addressed to the intended person, still no live send.
update public.config set value = '{"testMode":false}'::jsonb where key = 'reminders';
delete from public.reminder_sent where item = 'p-course14';
delete from public.delivered where item = 'p-course14';

do $live$
declare
  r record;
begin
  for r in
    select * from public.reminder_preview_supervisor(date '2026-12-20') p
     where p.item = 'p-course14'
  loop
    perform public.reminder_deliver(
      r.kind, r.target, r.item, r.on_date, r.intended_email, r.intended_name,
      r.subject, r.body_html, r.skip_note
    );
  end loop;

  if not exists (
    select 1 from public.reminder_sent
     where kind = 'supervisor_14' and item = 'p-course14' and status = 'sent'
       and sent_to = 'supervisor.one@example.invalid' and note is null
  ) then
    raise exception 'test mode off did not address the supervisor';
  end if;
  if not exists (
    select 1 from public.reminder_sent
     where kind = 'resident_14' and item = 'p-course14' and status = 'sent'
       and sent_to = 'resident.course@example.invalid' and note is null
  ) then
    raise exception 'test mode off did not address the resident';
  end if;
end
$live$;

-- Restore test mode on, matching the required default, before rollback.
update public.config set value = '{"testMode":true}'::jsonb where key = 'reminders';

\i database/supervisor-and-resident-presentation-reminders-rollback.sql

do $rollback$
declare
  html text;
  kinds text;
  swapdef text;
begin
  if exists (select 1 from public.reminder_sent where kind in ('resident_30', 'resident_14')) then
    raise exception 'resident reminder log rows remain after rollback';
  end if;

  select pg_get_constraintdef(oid) into kinds
    from pg_constraint
   where conname = 'reminder_sent_kind_check';
  if kinds like '%resident_30%' or kinds like '%resident_14%' then
    raise exception 'kind check still allows resident kinds after rollback: %', kinds;
  end if;
  if kinds not like '%supervisor_30%' or kinds not like '%consultant_week%' then
    raise exception 'rollback kind check lost prior kinds: %', kinds;
  end if;

  select p.body_html into html
    from public.reminder_preview_supervisor(date '2026-12-20') p
   where p.item = 'p-30' and p.kind = 'supervisor_30';
  if html not like '%Topic:%' or html not like '%Secret Topic Thirty%' then
    raise exception 'rollback did not restore the topic line: %', html;
  end if;
  if exists (
    select 1 from public.reminder_preview_supervisor(date '2026-12-20') p
     where p.kind in ('resident_30', 'resident_14')
  ) then
    raise exception 'rollback still previews resident reminder rows';
  end if;

  swapdef := pg_get_functiondef('public.swap_monday_activities(text,text,text)'::regprocedure);
  if swapdef like '%resident_30%' then
    raise exception 'rollback left resident kinds on the swap function';
  end if;
end
$rollback$;

\i database/supervisor-and-resident-presentation-reminders.sql

do $reapply$
declare
  n integer;
  kinds text;
begin
  select pg_get_constraintdef(oid) into kinds
    from pg_constraint
   where conname = 'reminder_sent_kind_check';
  if kinds not like '%resident_30%' then
    raise exception 'reapply did not restore resident kinds: %', kinds;
  end if;
  select count(*) into n
    from public.reminder_preview_supervisor(date '2026-12-20') p
   where p.item = 'p-30';
  if n <> 2 then
    raise exception 'reapply preview count %', n;
  end if;
  if exists (
    select 1 from public.reminder_preview_supervisor(date '2026-12-20') p
     where p.item = 'p-30' and p.body_html like '%Topic:%'
  ) then
    raise exception 'reapply still includes the topic line';
  end if;
end
$reapply$;
