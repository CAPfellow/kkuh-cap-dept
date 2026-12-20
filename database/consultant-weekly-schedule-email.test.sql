-- Local stub test for database/consultant-weekly-schedule-email.sql.
-- Uses fake member ids and example.invalid addresses only.
-- Does not send mail.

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

create table public.members (
  id text primary key,
  name text not null,
  short text,
  grp text not null,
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

create table public.periods (
  id text primary key,
  label text,
  date_from date not null,
  date_to date,
  assign jsonb not null default '{}'::jsonb,
  closed jsonb not null default '[]'::jsonb,
  note text
);

create table public.records (
  id text primary key,
  type text,
  status text,
  member_id text,
  data jsonb
);

create table public.fellow_leave (
  member_id text,
  date_from date,
  date_to date
);

create table public.clinic_edits (
  id uuid primary key default gen_random_uuid(),
  clinic_key text not null,
  date_from date not null,
  date_to date,
  state text not null,
  reason text,
  created_at timestamptz not null default now()
);

create table public.reminder_sent (
  id bigserial primary key,
  kind text not null check (kind in ('allied_week', 'supervisor_30', 'supervisor_14')),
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
  skip_note text,
  subject text,
  body_html text
);

create or replace function public.riyadh_today() returns date
language sql stable as $$ select date '2026-12-20'; $$;

create or replace function public.h(t text) returns text
language sql immutable as $$
  select replace(replace(replace(replace(coalesce(t, ''), '&', '&amp;'), '<', '&lt;'), '>', '&gt;'), '"', '&quot;');
$$;

create or replace function public.dow_short(d date) returns text
language sql immutable as $$
  select (array['Sun','Mon','Tue','Wed','Thu','Fri','Sat'])[extract(dow from d)::int + 1];
$$;

create or replace function public.pretty_date(d date) returns text
language sql immutable as $$ select to_char(d, 'FMDay FMDD FMMonth YYYY'); $$;

create or replace function public.member_active_on(p_id text, d date) returns boolean
language sql stable as $$
  select (m.start_date is null or d >= m.start_date) and (m.end_date is null or d <= m.end_date)
    from public.members m where m.id = p_id;
$$;

create or replace function public.clinic_edit_on(p_key text, d date)
returns table (state text, reason text, date_from date, date_to date)
language sql stable as $$
  select s.state, coalesce(s.reason, ''), s.date_from, s.date_to
    from public.clinic_edits s
   where s.clinic_key = p_key
     and s.date_from <= d
     and (s.date_to is null or d <= s.date_to)
   order by s.date_from desc, s.created_at desc
   limit 1;
$$;

create or replace function public.clinic_is_closed(p_key text, d date, p_closed jsonb)
returns boolean
language sql stable as $$
  select coalesce(
    (select s.state = 'closed' from public.clinic_edit_on(p_key, d) s),
    coalesce(p_closed, '[]'::jsonb) ? coalesce(p_key, '')
  );
$$;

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

create or replace function public.reminder_deliver(
  p_kind text, p_target text, p_item text, p_on date,
  p_intended text, p_intended_name text, p_subject text, p_inner text, p_skip_note text
) returns text
language plpgsql as $$
begin
  insert into public.delivered(kind, target, item, on_date, intended, skip_note, subject, body_html)
  values (p_kind, p_target, p_item, p_on, p_intended, p_skip_note, p_subject, p_inner);
  if coalesce(btrim(p_skip_note), '') <> '' then
    insert into public.reminder_sent(kind, target, item, on_date, recipient, status, subject, note)
    values (p_kind, p_target, p_item, p_on, p_intended, 'skipped', p_subject, p_skip_note)
    on conflict (kind, target, item, on_date) do nothing;
    return 'skipped';
  end if;
  insert into public.reminder_sent(kind, target, item, on_date, recipient, status, subject, note)
  values (p_kind, p_target, p_item, p_on, p_intended, 'sent', p_subject, 'test')
  on conflict (kind, target, item, on_date) do nothing;
  return 'sent';
end $$;

insert into public.members (id, name, short, grp, email, sort) values
  ('c-with', 'Consultant With Clinics', 'Dr. With', 'consultant', 'with.clinics@example.invalid', 1),
  ('c-none', 'Consultant No Clinics', 'Dr. None', 'consultant', 'no.clinics@example.invalid', 2),
  ('c-nomail', 'Consultant No Mail', 'Dr. Nomail', 'consultant', null, 3),
  ('c-ended', 'Consultant Ended', 'Dr. Ended', 'consultant', 'ended@example.invalid', 4),
  ('r-one', 'Trainee One', null, 'resident', null, 10),
  ('r-leave', 'Trainee Leave', null, 'resident', null, 11);

update public.members set end_date = date '2026-12-01' where id = 'c-ended';

insert into public.config (key, value) values
  ('settings', '{"holidays":[{"date":"2026-12-22","label":"Sample holiday"}]}'::jsonb),
  ('clinics', '[
     {"key":"sun-am","day":"Sun","half":"AM","consultant":"c-with","label":"Follow-up"},
     {"key":"mon-pm","day":"Mon","half":"PM","consultant":"c-with","label":"New"},
     {"key":"tue-am","day":"Tue","half":"AM","consultant":"c-with","label":"Follow-up"},
     {"key":"wed-am","day":"Wed","half":"AM","consultant":"c-nomail","label":"Follow-up"},
     {"key":"thu-am","day":"Thu","half":"AM","consultant":"c-ended","label":"Follow-up"},
     {"key":"other","day":"Sun","half":"PM","consultant":"c-none","label":"Other"}
   ]'::jsonb),
  ('reminders', '{"testMode":true}'::jsonb);

-- c-none has a clinic key whose consultant is c-none, so give that clinic to nobody
-- by moving it off c-none after insert: keep c-none with zero clinics.
update public.config
   set value = (
     select jsonb_agg(
       case when e ->> 'key' = 'other'
            then jsonb_set(e, '{consultant}', '"c-with"')
            else e end)
       from jsonb_array_elements(value) e)
 where key = 'clinics';

insert into public.periods (id, date_from, assign, closed) values
  ('p1', date '2026-01-01',
   '{"sun-am":["r-one","r-leave"],"mon-pm":["r-one"],"wed-am":["r-one"],"other":["r-one"]}'::jsonb,
   '[]'::jsonb);

insert into public.records (id, type, status, member_id, data) values
  ('lv1', 'leave', 'approved', 'r-leave', '{"from":"2026-12-20","to":"2026-12-20"}'::jsonb);

insert into public.clinic_edits (clinic_key, date_from, date_to, state, reason) values
  ('mon-pm', date '2026-12-21', date '2026-12-21', 'closed', 'Room closed');

\i database/consultant-weekly-schedule-email.sql
\i database/consultant-weekly-schedule-email.sql

do $assert$
declare
  n integer;
  html text;
  skip text;
  kinds text;
begin
  if public.consultant_week_start(date '2026-12-20') <> date '2026-12-20' then
    raise exception 'Sunday week start should be that Sunday';
  end if;
  if public.consultant_week_start(date '2026-12-23') <> date '2026-12-20' then
    raise exception 'Wednesday should snap back to Sunday';
  end if;
  -- allied_week looks one week ahead; this helper must not.
  if public.consultant_week_start(date '2026-12-20') = date '2026-12-27' then
    raise exception 'consultant week must not jump to next Sunday';
  end if;

  select count(*) into n from public.reminder_preview_consultant_week(date '2026-12-20');
  if n <> 2 then
    raise exception 'expected 2 consultants with clinics, got %', n;
  end if;

  if exists (select 1 from public.reminder_preview_consultant_week(date '2026-12-20') p where p.target = 'c-none') then
    raise exception 'consultant with no clinics should be omitted';
  end if;
  if exists (select 1 from public.reminder_preview_consultant_week(date '2026-12-20') p where p.target = 'c-ended') then
    raise exception 'inactive consultant should be omitted';
  end if;

  select p.body_html, p.skip_note into html, skip
    from public.reminder_preview_consultant_week(date '2026-12-20') p
   where p.target = 'c-with';
  if html is null then
    raise exception 'missing preview for consultant with clinics';
  end if;
  if html not like '%Trainee One%' then
    raise exception 'assigned trainee missing: %', html;
  end if;
  if html like '%Trainee Leave%' then
    raise exception 'trainee on leave should be omitted: %', html;
  end if;
  if html not like '%Closed through 21/12/2026 - Room closed%' then
    raise exception 'closure note missing: %', html;
  end if;
  if html not like '%Holiday: Sample holiday%' then
    raise exception 'holiday note missing: %', html;
  end if;
  if html like '%on-call%' or html like '%Monday activit%' or html like '%group therapy%' then
    raise exception 'email included non-clinic content: %', html;
  end if;
  if skip is not null then
    raise exception 'consultant with email should not be skipped';
  end if;

  select p.skip_note into skip
    from public.reminder_preview_consultant_week(date '2026-12-20') p
   where p.target = 'c-nomail';
  if skip is distinct from 'no email address' then
    raise exception 'missing no-email skip note, got %', skip;
  end if;

  select count(*) into n from public.admin_reminder_preview_consultant_week(date '2026-12-23');
  if n <> 2 then
    raise exception 'admin preview count %', n;
  end if;

  n := public.send_consultant_week_summary();
  if n <> 1 then
    raise exception 'expected one sent row, got %', n;
  end if;
  select count(*) into n from public.delivered;
  if n <> 2 then
    raise exception 'send should deliver or skip two consultants, got %', n;
  end if;
  if exists (select 1 from public.delivered where target in ('c-none', 'c-ended')) then
    raise exception 'empty or inactive consultants were sent';
  end if;
  if not exists (select 1 from public.reminder_sent where kind = 'consultant_week' and target = 'c-nomail' and status = 'skipped' and note = 'no email address') then
    raise exception 'no-email consultant was not logged as skipped';
  end if;

  -- Second run uses the same target/item/on_date. The stub still records the
  -- call; the real reminder_deliver returns already when status is sent.
  n := public.send_consultant_week_summary();
  select count(*) into n from public.reminder_sent where kind = 'consultant_week' and target = 'c-with' and status = 'sent';
  if n <> 1 then
    raise exception 'dedupe unique key failed, sent rows %', n;
  end if;

  select pg_get_constraintdef(oid) into kinds
    from pg_constraint
   where conname = 'reminder_sent_kind_check';
  if kinds not like '%consultant_week%' then
    raise exception 'kind check missing consultant_week: %', kinds;
  end if;
end
$assert$;

\i database/consultant-weekly-schedule-email-rollback.sql

do $rollback$
begin
  if to_regprocedure('public.send_consultant_week_summary()') is not null then
    raise exception 'send function still present after rollback';
  end if;
  if exists (select 1 from public.reminder_sent where kind = 'consultant_week') then
    raise exception 'consultant_week log rows remain after rollback';
  end if;
end
$rollback$;
