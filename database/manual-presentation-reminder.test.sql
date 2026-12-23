-- Local stub test for database/manual-presentation-reminder.sql.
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

grant usage on schema public to anon, authenticated;

create schema if not exists auth;
create or replace function auth.uid() returns uuid
language sql stable as $$
  select nullif(current_setting('test.uid', true), '')::uuid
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

create table public.reminder_sent (
  id bigserial primary key,
  kind text not null check (kind in (
    'allied_week', 'supervisor_30', 'supervisor_14', 'resident_30', 'resident_14', 'consultant_week'
  )),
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
  dest text,
  subject text,
  body_html text
);

create table public.test_fail_email (
  email text primary key
);

create or replace function public.riyadh_today() returns date
language sql stable as $$ select date '2026-12-23'; $$;

create or replace function public.h(t text) returns text
language sql immutable as $$
  select replace(replace(replace(replace(coalesce(t, ''), '&', '&amp;'), '<', '&lt;'), '>', '&gt;'), '"', '&quot;');
$$;

create or replace function public.pretty_date(d date) returns text
language sql immutable as $$ select to_char(d, 'FMDay FMDD FMMonth YYYY'); $$;

create or replace function public.email_wrap(p_body text, p_site text) returns text
language sql immutable as $$ select p_body; $$;

create or replace function public.member_active_on(p_id text, d date) returns boolean
language sql stable as $$
  select case
    when m.grp = 'resident' then coalesce(
      (select coalesce(c.value -> to_char(d, 'YYYY-MM'), '[]'::jsonb) ? p_id
         from public.config c where c.key = 'rosters'), true)
    else (m.start_date is null or d >= m.start_date) and (m.end_date is null or d <= m.end_date)
  end
  from public.members m where m.id = p_id;
$$;

create or replace function public.reminder_person_email(p_member text)
returns table (email text, name text)
language sql stable as $$
  select nullif(btrim(m.email), ''), m.name
    from public.members m
   where m.id = p_member;
$$;

create or replace function public.app_role() returns text
language sql stable as $$
  select coalesce(nullif(current_setting('test.role', true), ''), 'admin');
$$;

create schema if not exists net;
create table if not exists net._http_response (
  id bigint primary key,
  status_code integer,
  content text,
  error_msg text,
  timed_out boolean
);
alter table net._http_response add column if not exists error_msg text;
alter table net._http_response add column if not exists timed_out boolean;

create or replace function public.reminder_record_http_errors() returns void
language plpgsql as $$
begin
  update public.reminder_sent s
     set status = 'failed',
         note = left(coalesce(
           nullif(resp.error_msg, ''),
           case when coalesce(resp.timed_out, false) then 'timed out waiting for reminder-mail'
                else 'reminder-mail HTTP ' || coalesce(resp.status_code::text, '?')
           end
         ), 500)
    from net._http_response resp
   where s.status = 'sent'
     and s.request_id is not null
     and s.request_id = resp.id
     and (
       coalesce(resp.status_code, 0) >= 400
       or coalesce(resp.error_msg, '') <> ''
       or coalesce(resp.timed_out, false)
     );
end $$;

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

create or replace function public.reminder_send_gmail(p_to text, p_subject text, p_html text) returns bigint
language plpgsql as $$
begin
  if exists (select 1 from public.test_fail_email f where f.email = p_to) then
    raise exception 'stub send failed';
  end if;
  insert into public.delivered(dest, subject, body_html) values (p_to, p_subject, p_html);
  return 1;
end $$;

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
    return 'skipped';
  end if;
  perform public.reminder_send_gmail(v_to, v_subject, p_inner);
  perform public.reminder_log(
    p_kind, p_target, p_item, p_on, p_intended, v_to, 'sent', v_subject, v_note, 1
  );
  return 'sent';
end $$;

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
         'supervisor'::text,
         'supervisor body'::text,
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
         'resident'::text,
         'resident body'::text,
         case when coalesce(pe.email, '') = '' then 'no email address' else null end
    from public.presentations pr
    join public.members m on m.id = pr.member_id
    left join lateral public.reminder_person_email(m.id) pe on true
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

insert into public.config (key, value) values
  ('reminders', '{"testMode":true}'::jsonb),
  ('email', '{"on":true}'::jsonb),
  ('rosters', '{"2026-12":["r-ok","r-nosup","r-nomail","r-inactive-roster"]}'::jsonb);

insert into public.members (id, name, grp, supervisor_id, start_date, end_date, email, sort) values
  ('c-sup', 'Supervisor One', 'consultant', null, null, null, 'supervisor.one@example.invalid', 1),
  ('c-two', 'Consultant Two', 'consultant', null, null, null, 'consultant.two@example.invalid', 2),
  ('c-ended', 'Consultant Ended', 'consultant', null, null, date '2026-12-01', 'consultant.ended@example.invalid', 3),
  ('c-nomail', 'Consultant No Mail', 'consultant', null, null, null, null, 4),
  ('r-ok', 'Resident Ok', 'resident', 'c-sup', null, null, 'resident.ok@example.invalid', 10),
  ('r-nosup', 'Resident No Supervisor', 'resident', null, null, null, 'resident.nosup@example.invalid', 11),
  ('r-nomail', 'Resident No Mail', 'resident', 'c-sup', null, null, null, 12),
  ('r-left', 'Resident Left', 'resident', 'c-sup', null, null, 'resident.left@example.invalid', 13),
  ('f-one', 'Fellow One', 'fellow', 'c-sup', null, null, 'fellow.one@example.invalid', 20),
  ('f-ended', 'Fellow Ended', 'fellow', 'c-sup', null, date '2026-11-01', 'fellow.ended@example.invalid', 21),
  ('rr-one', 'Rotating Resident One', 'rotresident', 'c-sup', date '2026-12-01', date '2026-12-31', 'rot.resident@example.invalid', 30),
  ('rf-one', 'Rotating Fellow One', 'rotfellow', 'c-sup', date '2026-12-01', date '2026-12-31', 'rot.fellow@example.invalid', 31),
  ('ah-one', 'Allied One', 'allied', null, null, null, 'allied.one@example.invalid', 40),
  ('st-one', 'Staff One', 'staff', null, null, null, 'staff.one@example.invalid', 41),
  ('c-present', 'Consultant Presenter', 'consultant', null, null, null, 'consultant.present@example.invalid', 5);

insert into public.presentations (id, date, kind, member_id, topic, start_time) values
  ('p-today', date '2026-12-23', 'talk', 'r-ok', 'Hidden Topic', time '11:00'),
  ('p-later', date '2026-12-30', 'course', 'r-nosup', 'Course Topic', time '09:00'),
  ('p-nomail', date '2026-12-30', 'talk', 'r-nomail', 'No Mail Topic', time '11:00'),
  ('p-fellow', date '2026-12-30', 'talk', 'f-one', 'Fellow Topic', time '11:00'),
  ('p-cons', date '2026-12-30', 'course', 'c-present', 'Consultant Course', time '11:00'),
  ('p-past', date '2026-12-16', 'talk', 'r-ok', 'Past Topic', time '11:00'),
  ('p-meet', date '2026-12-30', 'meeting', 'r-ok', 'Meeting', time '11:00'),
  ('p-auto30', date '2027-01-22', 'talk', 'r-ok', 'Auto Topic', time '11:00');

select set_config('test.uid', '00000000-0000-4000-8000-000000000001', false);
select set_config('test.role', 'admin', false);

\i database/manual-presentation-reminder.sql
\i database/manual-presentation-reminder.sql

do $assert$
declare
  kinds text;
  preview jsonb;
  sent jsonb;
  n integer;
  html text;
  dest text;
  subj text;
begin
  select pg_get_constraintdef(oid) into kinds
    from pg_constraint
   where conname = 'reminder_sent_kind_check';
  if kinds not like '%manual%' then
    raise exception 'kind check missing manual: %', kinds;
  end if;
  if kinds not like '%resident_30%' or kinds not like '%consultant_week%' then
    raise exception 'kind check lost earlier kinds: %', kinds;
  end if;

  -- Presenter only, default audience.
  preview := public.admin_manual_reminder_preview('p-today', true, false, false, false, false);
  if preview ->> 'count' <> '1' then
    raise exception 'presenter preview count %', preview;
  end if;
  if preview -> 'recipients' -> 0 ->> 'name' <> 'Resident Ok' then
    raise exception 'presenter preview name %', preview;
  end if;
  if preview ->> 'hasSupervisor' <> 'true' then
    raise exception 'expected a supervisor: %', preview;
  end if;
  if preview ->> 'testMode' <> 'true' then
    raise exception 'preview should report test mode';
  end if;

  -- No supervisor.
  preview := public.admin_manual_reminder_preview('p-later', true, false, false, false, false);
  if preview ->> 'hasSupervisor' <> 'false' then
    raise exception 'no-supervisor presentation still reports a supervisor: %', preview;
  end if;
  if preview ->> 'supervisorReason' not like '%no supervisor%' then
    raise exception 'missing supervisor reason: %', preview;
  end if;

  -- Supervisor audience.
  preview := public.admin_manual_reminder_preview('p-today', false, true, false, false, false);
  if preview -> 'recipients' -> 0 ->> 'name' <> 'Supervisor One' then
    raise exception 'supervisor preview %', preview;
  end if;

  -- Presenter + supervisor, de-duplicated if they were the same person.
  preview := public.admin_manual_reminder_preview('p-today', true, true, false, false, false);
  if preview ->> 'count' <> '2' then
    raise exception 'presenter and supervisor should be two people: %', preview;
  end if;

  -- All residents: rostered active residents only. r-left is off the roster.
  preview := public.admin_manual_reminder_preview('p-today', false, false, true, false, false);
  if preview ->> 'count' <> '2' then
    raise exception 'all residents with email should be 2, got %', preview;
  end if;
  if preview ->> 'skippedCount' <> '1' then
    raise exception 'resident with no email should be skipped: %', preview;
  end if;
  if preview::text like '%Resident Left%' then
    raise exception 'inactive resident was included: %', preview;
  end if;

  -- All consultants, ended consultant left out, no-email skipped.
  preview := public.admin_manual_reminder_preview('p-today', false, false, false, true, false);
  if preview::text like '%Consultant Ended%' then
    raise exception 'ended consultant was included: %', preview;
  end if;
  if preview::text not like '%Consultant No Mail%' then
    raise exception 'consultant with no email should be listed as skipped: %', preview;
  end if;

  -- Everyone includes rotators and fellows, leaves out allied, staff, and inactive.
  preview := public.admin_manual_reminder_preview('p-today', false, false, false, false, true);
  if preview::text like '%Allied One%' or preview::text like '%Staff One%' then
    raise exception 'everyone included allied or staff: %', preview;
  end if;
  if preview::text like '%Fellow Ended%' or preview::text like '%Consultant Ended%' or preview::text like '%Resident Left%' then
    raise exception 'everyone included an inactive member: %', preview;
  end if;
  if preview::text not like '%Rotating Resident One%' or preview::text not like '%Fellow One%' then
    raise exception 'everyone missed a rotator or fellow: %', preview;
  end if;

  -- Combination de-duplicates the presenter.
  preview := public.admin_manual_reminder_preview('p-today', true, false, true, false, false);
  select count(*) into n
    from jsonb_array_elements(preview -> 'recipients') e
   where e ->> 'name' = 'Resident Ok';
  if n <> 1 then
    raise exception 'presenter was listed twice: %', preview;
  end if;

  -- Fellow presenter is covered by Presenter.
  preview := public.admin_manual_reminder_preview('p-fellow', true, false, false, false, false);
  if preview -> 'recipients' -> 0 ->> 'name' <> 'Fellow One' then
    raise exception 'fellow presenter preview %', preview;
  end if;

  -- No email skip for the presenter.
  preview := public.admin_manual_reminder_preview('p-nomail', true, false, false, false, false);
  if preview ->> 'count' <> '0' or preview -> 'skipped' -> 0 ->> 'name' <> 'Resident No Mail' then
    raise exception 'no-email presenter skip %', preview;
  end if;
end
$assert$;

-- Non-admin and missing uid are refused.
select set_config('test.role', 'resident', false);
do $deny$
begin
  begin
    perform public.admin_manual_reminder_preview('p-today', true, false, false, false, false);
    raise exception 'resident was allowed to preview';
  exception when insufficient_privilege then
    null;
  when others then
    if sqlerrm not like '%Only the admin%' then
      raise;
    end if;
  end;
  begin
    perform public.admin_manual_reminder_send(
      'p-today', 'send-deny-01', true, false, false, false, false, 'Subject', 'Message', true
    );
    raise exception 'resident was allowed to send';
  exception when insufficient_privilege then
    null;
  when others then
    if sqlerrm not like '%Only the admin%' then
      raise;
    end if;
  end;
end
$deny$;

select set_config('test.role', 'admin', false);
select set_config('test.uid', '', false);
do $anon$
begin
  begin
    perform public.admin_manual_reminder_send(
      'p-today', 'send-anon-01', true, false, false, false, false, 'Subject', 'Message', true
    );
    raise exception 'signed-out caller was allowed to send';
  exception when insufficient_privilege then
    null;
  when others then
    if sqlerrm not like '%Only the admin%' then
      raise;
    end if;
  end;
end
$anon$;
select set_config('test.uid', '00000000-0000-4000-8000-000000000001', false);

do $grants$
begin
  if has_function_privilege('anon', 'public.admin_manual_reminder_send(text, text, boolean, boolean, boolean, boolean, boolean, text, text, boolean)', 'execute') then
    raise exception 'anon can execute the send function';
  end if;
  if has_function_privilege('anon', 'public.admin_manual_reminder_preview(text, boolean, boolean, boolean, boolean, boolean)', 'execute') then
    raise exception 'anon can execute the preview function';
  end if;
  if not has_function_privilege('authenticated', 'public.admin_manual_reminder_send(text, text, boolean, boolean, boolean, boolean, boolean, text, text, boolean)', 'execute') then
    raise exception 'authenticated cannot execute the send function';
  end if;
  if has_function_privilege('anon', 'public.admin_manual_reminder_status(text)', 'execute') then
    raise exception 'anon can execute the status function';
  end if;
  if not has_function_privilege('authenticated', 'public.admin_manual_reminder_status(text)', 'execute') then
    raise exception 'authenticated cannot execute the status function';
  end if;
end
$grants$;

set role anon;
do $anonrole$
begin
  begin
    perform public.admin_manual_reminder_preview('p-today', true, false, false, false, false);
    raise exception 'anon role executed preview';
  exception when insufficient_privilege then
    null;
  end;
end
$anonrole$;
reset role;

-- Test mode: one admin copy, HTML escaped, line breaks kept, nobody else mailed.
delete from public.delivered;
delete from public.reminder_sent;
do $testmode$
declare
  sent jsonb;
  n integer;
  html text;
  v_dest text;
  v_subj text;
begin
  sent := public.admin_manual_reminder_send(
    'p-today', 'send-test-01', true, true, false, false, false,
    E'Reminder\nsubject',
    E'Hello <b>team</b>\n\nLine two',
    true
  );
  if sent ->> 'sent' <> '1' then
    raise exception 'test mode should send one copy: %', sent;
  end if;
  select count(*) into n from public.delivered;
  if n <> 1 then
    raise exception 'test mode delivered % copies', n;
  end if;
  select d.dest, d.subject, d.body_html into v_dest, v_subj, html from public.delivered d;
  if v_dest <> 'admin@example.invalid' then
    raise exception 'test copy went to %', v_dest;
  end if;
  if v_subj not like '[TEST]%' or v_subj like E'%\n%' then
    raise exception 'test subject is wrong: %', v_subj;
  end if;
  if html like '%<b>team</b>%' or html not like '%Hello &lt;b&gt;team&lt;/b&gt;%' then
    raise exception 'message HTML was not escaped: %', html;
  end if;
  if html not like '%<br>%' and html not like '%</p>%' then
    raise exception 'line breaks were not kept: %', html;
  end if;
  if html not like '%Resident Ok%' or html not like '%Supervisor One%' then
    raise exception 'test copy did not list intended people: %', html;
  end if;
  if exists (select 1 from public.delivered where dest <> 'admin@example.invalid') then
    raise exception 'test mode mailed someone other than the admin';
  end if;
end
$testmode$;

-- Double click with the same send id does not send twice.
do $dup$
declare
  sent jsonb;
  n integer;
begin
  sent := public.admin_manual_reminder_send(
    'p-today', 'send-test-01', true, true, false, false, false,
    E'Reminder\nsubject',
    E'Hello <b>team</b>\n\nLine two',
    true
  );
  if sent ->> 'already' <> 'true' then
    raise exception 'double click was not treated as already sent: %', sent;
  end if;
  select count(*) into n from public.delivered;
  if n <> 1 then
    raise exception 'double click sent another copy, delivered %', n;
  end if;
end
$dup$;

-- A deliberate second send the same day uses a new send id.
do $again$
declare
  sent jsonb;
  n integer;
begin
  sent := public.admin_manual_reminder_send(
    'p-today', 'send-test-02', true, false, false, false, false,
    'Reminder subject', 'Second send', true
  );
  if sent ->> 'already' <> 'false' or sent ->> 'sent' <> '1' then
    raise exception 'deliberate resend failed: %', sent;
  end if;
  select count(*) into n from public.delivered;
  if n <> 2 then
    raise exception 'deliberate resend delivered %', n;
  end if;
end
$again$;

-- Live mode: one email per person, one failure does not stop the others.
update public.config set value = '{"testMode":false}'::jsonb where key = 'reminders';
delete from public.delivered;
delete from public.reminder_sent;
insert into public.test_fail_email(email) values ('supervisor.one@example.invalid');

do $live$
declare
  sent jsonb;
  n integer;
begin
  sent := public.admin_manual_reminder_send(
    'p-today', 'send-live-01', true, true, false, false, false,
    'Live subject', 'Live message', false
  );
  if sent ->> 'sent' <> '1' or sent ->> 'failed' <> '1' then
    raise exception 'live send counts %', sent;
  end if;
  select count(*) into n from public.delivered;
  if n <> 1 then
    raise exception 'live mode delivered %', n;
  end if;
  if not exists (select 1 from public.delivered where dest = 'resident.ok@example.invalid') then
    raise exception 'live mode did not mail the presenter';
  end if;
  if exists (select 1 from public.delivered where dest = 'admin@example.invalid') then
    raise exception 'live mode mailed the admin instead of the presenter';
  end if;
  if not exists (
    select 1 from public.reminder_sent
     where kind = 'manual' and target = 'c-sup' and item = 'send-live-01' and status = 'failed'
  ) then
    raise exception 'failed supervisor send was not logged';
  end if;
end
$live$;

delete from public.test_fail_email;

-- Email switch off in live mode skips everyone.
update public.config set value = '{"on":false}'::jsonb where key = 'email';
delete from public.delivered;
delete from public.reminder_sent;
do $off$
declare
  sent jsonb;
begin
  sent := public.admin_manual_reminder_send(
    'p-today', 'send-off-01', true, false, false, false, false,
    'Off subject', 'Off message', false
  );
  if sent ->> 'sent' <> '0' or sent ->> 'skipped' <> '1' then
    raise exception 'email off counts %', sent;
  end if;
  if exists (select 1 from public.delivered) then
    raise exception 'email off still delivered mail';
  end if;
  if not exists (
    select 1 from public.reminder_sent
     where kind = 'manual' and item = 'send-off-01' and status = 'skipped'
       and note = 'email is switched off'
  ) then
    raise exception 'email off was not logged';
  end if;
end
$off$;

update public.config set value = '{"on":true}'::jsonb where key = 'email';
update public.config set value = '{"testMode":true}'::jsonb where key = 'reminders';

-- A manual send must not block the automatic 30-day reminder.
delete from public.delivered;
delete from public.reminder_sent;
do $auto$
declare
  n integer;
begin
  perform public.admin_manual_reminder_send(
    'p-auto30', 'send-auto-01', true, false, false, false, false,
    'Manual first', 'Manual message', true
  );
  n := public.send_supervisor_reminders();
  if n < 1 then
    raise exception 'automatic reminders sent nothing after a manual send';
  end if;
  if not exists (
    select 1 from public.reminder_sent
     where kind = 'resident_30' and item = 'p-auto30' and status = 'sent'
  ) then
    raise exception 'automatic resident 30-day reminder was blocked';
  end if;
  if not exists (
    select 1 from public.reminder_sent
     where kind = 'manual' and item = 'send-auto-01' and status = 'sent'
  ) then
    raise exception 'manual send log row missing';
  end if;
end
$auto$;


-- Mode mismatch sends nothing.
update public.config set value = '{"testMode":true}'::jsonb where key = 'reminders';
delete from public.delivered;
delete from public.reminder_sent;
delete from public.manual_reminder_job;
do $mode$
begin
  begin
    perform public.admin_manual_reminder_send(
      'p-today', 'send-mode-01', true, false, false, false, false,
      'Mode subject', 'Mode message', false
    );
    raise exception 'mode mismatch was allowed';
  exception when others then
    if sqlerrm not like '%Nothing was sent%' then
      raise;
    end if;
  end;
  if exists (select 1 from public.delivered) or exists (select 1 from public.manual_reminder_job) then
    raise exception 'mode mismatch still stored or sent';
  end if;
end
$mode$;

-- Live batches: first call queues at most 5 people. A later call with a
-- different audience and text still uses the stored list and message.
update public.config set value = '{"testMode":false}'::jsonb where key = 'reminders';
delete from public.delivered;
delete from public.reminder_sent;
delete from public.manual_reminder_job;
do $batch$
declare
  sent jsonb;
  n integer;
  html text;
begin
  sent := public.admin_manual_reminder_send(
    'p-today', 'send-batch-01', false, false, false, false, true,
    'Batch subject', 'Batch message', false
  );
  if sent ->> 'remaining' = '0' then
    raise exception 'first everyone batch finished too soon: %', sent;
  end if;
  select count(*) into n from public.delivered;
  if n > 5 or n < 1 then
    raise exception 'first batch queued %', n;
  end if;

  -- A changed request with the same send id is refused and sends nothing more.
  begin
    perform public.admin_manual_reminder_send(
      'p-later', 'send-batch-01', true, false, false, false, false,
      'Changed subject', 'Changed message', false
    );
    raise exception 'changed request was allowed';
  exception when others then
    if sqlerrm not like '%different presentation, audience or message%' then
      raise;
    end if;
  end;
  select count(*) into n from public.delivered;
  if n > 5 then
    raise exception 'changed request queued more mail, delivered %', n;
  end if;

  -- Interrupted here. Resume with the same send id and the original request.
  loop
    sent := public.admin_manual_reminder_send(
      'p-today', 'send-batch-01', false, false, false, false, true,
      'Batch subject', 'Batch message', false
    );
    exit when sent ->> 'remaining' = '0';
  end loop;

  select count(*) into n from public.delivered;
  if n < 6 then
    raise exception 'resume did not finish the stored audience, delivered %', n;
  end if;
  if exists (select 1 from public.delivered where subject <> 'Batch subject') then
    raise exception 'later batch changed the subject';
  end if;
  select d.body_html into html from public.delivered d limit 1;
  if html not like '%Batch message%' or html like '%Changed message%' then
    raise exception 'later batch changed the message: %', html;
  end if;
  if exists (
    select dest from public.delivered group by dest having count(*) > 1
  ) then
    raise exception 'someone was emailed twice';
  end if;

  -- Double click after the send is finished does not queue again.
  sent := public.admin_manual_reminder_send(
    'p-today', 'send-batch-01', false, false, false, false, true,
    'Batch subject', 'Batch message', false
  );
  if sent ->> 'already' <> 'true' and sent ->> 'remaining' <> '0' then
    raise exception 'finished send was not treated as already handled: %', sent;
  end if;
  select count(*) into n from public.delivered d2;
  if exists (select dest from public.delivered group by dest having count(*) > 1) then
    raise exception 'double click emailed someone twice';
  end if;
end
$batch$;

-- Status records later HTTP errors for that send id.
do $status$
declare
  st jsonb;
begin
  update public.reminder_sent
     set status = 'sent', request_id = 77
   where kind = 'manual' and item = 'send-batch-01' and status = 'sent'
     and target = (select target from public.reminder_sent where kind = 'manual' and item = 'send-batch-01' and status = 'sent' limit 1);
  insert into net._http_response(id, status_code, content, error_msg, timed_out)
  values (77, 500, 'no', null, false)
  on conflict (id) do update set status_code = 500;
  st := public.admin_manual_reminder_status('send-batch-01');
  if (st ->> 'failed')::int < 1 then
    raise exception 'status did not record the HTTP error: %', st;
  end if;
end
$status$;

-- Test mode changing after a job exists stops the send and reports what was queued.
update public.config set value = '{"testMode":false}'::jsonb where key = 'reminders';
delete from public.delivered;
delete from public.reminder_sent;
delete from public.manual_reminder_job;
do $modestop$
declare
  sent jsonb;
  n integer;
begin
  sent := public.admin_manual_reminder_send(
    'p-today', 'send-mode-02', false, false, false, false, true,
    'Batch subject', 'Batch message', false
  );
  select count(*) into n from public.delivered;
  update public.config set value = '{"testMode":true}'::jsonb where key = 'reminders';
  begin
    perform public.admin_manual_reminder_send(
      'p-today', 'send-mode-02', false, false, false, false, true,
      'Batch subject', 'Batch message', false
    );
    raise exception 'mode change after a job was allowed';
  exception when others then
    if sqlerrm not like '%Sending stopped%' or sqlerrm not like '%already queued%' then
      raise;
    end if;
    if sqlerrm like '%Nothing was sent%' then
      raise exception 'mode change after a job claimed nothing was sent';
    end if;
  end;
  if (select count(*) from public.delivered) <> n then
    raise exception 'mode change after a job queued more mail';
  end if;
end
$modestop$;

update public.config set value = '{"testMode":true}'::jsonb where key = 'reminders';

\i database/manual-presentation-reminder-rollback.sql

do $rollback$
declare
  kinds text;
begin
  if to_regprocedure('public.admin_manual_reminder_send(text, text, boolean, boolean, boolean, boolean, boolean, text, text, boolean)') is not null then
    raise exception 'send function still present after rollback';
  end if;
  if to_regprocedure('public.admin_manual_reminder_status(text)') is not null then
    raise exception 'status function still present after rollback';
  end if;
  if to_regclass('public.manual_reminder_job') is not null then
    raise exception 'job table still present after rollback';
  end if;
  if exists (select 1 from public.reminder_sent where kind = 'manual') then
    raise exception 'manual log rows remain after rollback';
  end if;
  select pg_get_constraintdef(oid) into kinds
    from pg_constraint
   where conname = 'reminder_sent_kind_check';
  if kinds like '%manual%' then
    raise exception 'kind check still allows manual after rollback: %', kinds;
  end if;
  if kinds not like '%resident_30%' or kinds not like '%consultant_week%' then
    raise exception 'rollback kind check lost prior kinds: %', kinds;
  end if;
end
$rollback$;

\i database/manual-presentation-reminder.sql

do $reapply$
declare
  kinds text;
  preview jsonb;
begin
  select pg_get_constraintdef(oid) into kinds
    from pg_constraint
   where conname = 'reminder_sent_kind_check';
  if kinds not like '%manual%' then
    raise exception 'reapply did not restore manual kind: %', kinds;
  end if;
  preview := public.admin_manual_reminder_preview('p-today', true, false, false, false, false);
  if preview ->> 'count' <> '1' then
    raise exception 'reapply preview count %', preview;
  end if;
end
$reapply$;
