-- Local stub test for database/manual-reminder-templates.sql.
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

-- An in-flight job from before placeholders must still finish.
insert into public.manual_reminder_job (
  send_id, pres_id, subject, message, body_html, test_mode, people, audience
) values (
  'legacy-send-01',
  'p-today',
  'Old subject',
  'Old message',
  '<p>Old stored html</p>',
  false,
  '[{"id":"r-ok","name":"Resident Ok","email":"resident.ok@example.invalid","skip":null}]'::jsonb,
  '{"presenter":true,"supervisor":false,"residents":false,"consultants":false,"everyone":false}'::jsonb
);

\i database/manual-reminder-templates.sql
\i database/manual-reminder-templates.sql

update public.config set value = '{"testMode":false}'::jsonb where key = 'reminders';
update public.config set value = '{"on":true}'::jsonb where key = 'email';

insert into public.members (id, name, grp, supervisor_id, email, sort) values
  ('c-prof', 'Prof. Sample Consultant', 'consultant', null, 'prof.sample@example.invalid', 6),
  ('c-dr', 'Dr. Sample Consultant', 'consultant', null, 'dr.sample@example.invalid', 7),
  ('r-html', 'Sample <b>Name</b>', 'resident', 'c-prof', 'html.sample@example.invalid', 14),
  ('r-dr', 'Dr. Sample Resident', 'resident', 'c-sup', 'dr.resident@example.invalid', 15);

update public.members set supervisor_id = 'c-prof' where id = 'r-ok';
update public.config set value = '{"2026-12":["r-ok","r-nosup","r-nomail","r-inactive-roster","r-html","r-dr"]}'::jsonb where key = 'rosters';

insert into public.presentations (id, date, kind, member_id, topic, start_time) values
  ('p-notime', date '2026-12-30', 'talk', 'r-dr', 'No Time', null),
  ('p-prof', date '2026-12-28', 'talk', 'c-prof', 'Prof Topic', time '11:00');

do $assert$
declare
  preview jsonb;
  result jsonb;
  body text;
  subj text;
  filled text;
  owner_msg text := $msg$Dear Dr. [Name],

This is a kind reminder that Dr. [Presenter] is scheduled to present during the Child and Adolescent Psychiatry academic activity on [Date], at [Time].

You are receiving this reminder as [Role].

Best regards,
Chief Fellow
Child and Adolescent Psychiatry$msg$;
  owner_subj text := 'Reminder: Dr. [Presenter] is presenting on [Date]';
  n integer;
begin
  filled := public.reminder_fill_placeholders(
    'Dear Dr. [Name], Dr [Name], [Name], Dear Dr. [Presenter].',
    'Prof. Sample Consultant', 'a consultant in the department',
    'Dr. Sample Resident', 'Monday, 28 December 2026', '11:00 AM'
  );
  if filled is distinct from 'Dear Prof. Sample Consultant, Prof. Sample Consultant, Prof. Sample Consultant, Dear Dr. Sample Resident.' then
    raise exception 'title fill mismatch: %', filled;
  end if;

  filled := public.reminder_fill_placeholders(
    'Dear Dr. [Name], hello [Name]',
    'Sample Resident', 'the presenter', 'Sample Resident', 'Monday, 28 December 2026', ''
  );
  if filled is distinct from 'Dear Dr. Sample Resident, hello Sample Resident' then
    raise exception 'untitled fill mismatch: %', filled;
  end if;

  filled := public.reminder_fill_placeholders(
    'Meet on [Date], at [Time].',
    'Sample Resident', 'the presenter', 'Sample Resident', 'Wednesday, 30 December 2026', ''
  );
  if filled is distinct from 'Meet on Wednesday, 30 December 2026.' then
    raise exception 'missing time was not dropped: %', filled;
  end if;

  filled := public.reminder_fill_placeholders(
    'Hello [Name] [Role]',
    'Sample [Role]', 'the presenter', 'Sample Resident', 'Wednesday, 30 December 2026', '11:00 AM'
  );
  if filled is distinct from 'Hello Sample [Role] the presenter' then
    raise exception 'placeholder was expanded twice: %', filled;
  end if;

  preview := public.admin_manual_reminder_preview('p-today', false, true, false, false, false);
  if coalesce((preview ->> 'supportsPlaceholders')::boolean, false) is not true then
    raise exception 'preview did not report placeholder support';
  end if;
  if preview -> 'recipients' -> 0 ->> 'role' is distinct from 'the assigned supervisor for the presenter' then
    raise exception 'supervisor role missing: %', preview;
  end if;

  -- Supervisor included only through Everyone still gets the supervisor wording.
  preview := public.admin_manual_reminder_preview('p-today', false, false, false, false, true);
  if not exists (
    select 1 from jsonb_array_elements(preview -> 'recipients') r
     where r ->> 'id' = 'c-prof'
       and r ->> 'role' = 'the assigned supervisor for the presenter'
  ) then
    raise exception 'supervisor wording missing when Everyone is chosen: %', preview;
  end if;
  if not exists (
    select 1 from jsonb_array_elements(preview -> 'recipients') r
     where r ->> 'id' = 'r-ok' and r ->> 'role' = 'the presenter'
  ) then
    raise exception 'presenter wording missing: %', preview;
  end if;

  delete from public.delivered;
  result := public.admin_manual_reminder_send(
    'p-today', 'send-supervisor-1', false, true, false, false, false,
    owner_subj, owner_msg, false
  );
  if (result ->> 'remaining')::int <> 0 then
    raise exception 'supervisor send left people unsent: %', result;
  end if;
  select body_html, subject into body, subj from public.delivered where dest = 'prof.sample@example.invalid';
  if subj is distinct from 'Reminder: Dr. Resident Ok is presenting on Wednesday, 23 December 2026' then
    raise exception 'supervisor subject mismatch: %', subj;
  end if;
  if body not like '%Dear Prof. Sample Consultant,%'
     or body not like '%Dr. Resident Ok is scheduled to present%'
     or body not like '%Wednesday, 23 December 2026, at 11:00 AM%'
     or body not like '%You are receiving this reminder as the assigned supervisor for the presenter.%'
     or body not like '%Chief Fellow%'
     or body like '%[Name]%'
     or body like '%[Role]%'
     or body like '%Dr. Prof.%' then
    raise exception 'supervisor email did not match the owner text: %', body;
  end if;

  delete from public.delivered;
  perform public.admin_manual_reminder_send(
    'p-today', 'send-roles-0001', true, false, true, true, false,
    owner_subj, owner_msg, false
  );
  -- presenter batch may need a second call
  perform public.admin_manual_reminder_send(
    'p-today', 'send-roles-0001', true, false, true, true, false,
    owner_subj, owner_msg, false
  );
  perform public.admin_manual_reminder_send(
    'p-today', 'send-roles-0001', true, false, true, true, false,
    owner_subj, owner_msg, false
  );

  if not exists (select 1 from public.delivered where body_html like '%as the presenter.%' and dest = 'resident.ok@example.invalid') then
    raise exception 'presenter email missing';
  end if;
  if not exists (select 1 from public.delivered where body_html like '%as a resident in the department.%' and dest = 'resident.nosup@example.invalid') then
    raise exception 'resident email missing';
  end if;
  if not exists (select 1 from public.delivered where body_html like '%as a consultant in the department.%' and dest = 'consultant.two@example.invalid') then
    raise exception 'consultant email missing';
  end if;
  if not exists (select 1 from public.delivered where body_html like '%Dear Dr. Sample Resident,%' and dest = 'dr.resident@example.invalid') then
    raise exception 'Dr. prefix was not removed from the recipient name';
  end if;
  if exists (select 1 from public.delivered where body_html like '%Dr. Dr.%' or subject like '%Dr. Dr.%') then
    raise exception 'Dr. Dr. reached a recipient';
  end if;

  delete from public.delivered;
  perform public.admin_manual_reminder_send(
    'p-fellow', 'send-fellow-0001', false, false, false, false, true,
    owner_subj, owner_msg, false
  );
  perform public.admin_manual_reminder_send(
    'p-fellow', 'send-fellow-0001', false, false, false, false, true,
    owner_subj, owner_msg, false
  );
  perform public.admin_manual_reminder_send(
    'p-fellow', 'send-fellow-0001', false, false, false, false, true,
    owner_subj, owner_msg, false
  );
  if not exists (select 1 from public.delivered where body_html like '%as a fellow in the department.%') then
    raise exception 'fellow wording missing';
  end if;
  if not exists (select 1 from public.delivered where dest = 'fellow.one@example.invalid' and body_html like '%as the presenter.%') then
    raise exception 'fellow presenter wording missing';
  end if;

  delete from public.delivered;
  perform public.admin_manual_reminder_send(
    'p-notime', 'send-notime-001', true, false, false, false, false,
    owner_subj, owner_msg, false
  );
  select body_html into body from public.delivered where dest = 'dr.resident@example.invalid';
  if body is null or body like '%[Time]%' or body like '%at .%' or body not like '%Wednesday, 30 December 2026.%' then
    raise exception 'missing time email was wrong: %', body;
  end if;

  delete from public.delivered;
  perform public.admin_manual_reminder_send(
    'p-today', 'send-html-00001', false, false, true, false, false,
    'Reminder for [Name]', E'Hello [Name]\n<script>alert(1)</script>', false
  );
  select body_html into body from public.delivered where dest = 'html.sample@example.invalid';
  if body is null or body like '%<b>Name</b>%' or body not like '%Sample &lt;b&gt;Name&lt;/b&gt;%' or body not like '%&lt;script&gt;%' then
    raise exception 'HTML was not escaped: %', body;
  end if;

  delete from public.delivered;
  result := public.admin_manual_reminder_send(
    'p-today', 'send-batch-0001', false, false, false, false, true,
    owner_subj, owner_msg, false
  );
  if (result ->> 'remaining')::int <= 0 then
    raise exception 'expected more than one batch, got %', result;
  end if;
  select count(*) into n from public.delivered;
  if n <> 5 then
    raise exception 'first batch sent %, expected 5', n;
  end if;
  result := public.admin_manual_reminder_send(
    'p-today', 'send-batch-0001', false, false, false, false, true,
    owner_subj, owner_msg, false
  );
  result := public.admin_manual_reminder_send(
    'p-today', 'send-batch-0001', false, false, false, false, true,
    owner_subj, owner_msg, false
  );
  select count(*) into n from public.delivered;
  if n < 6 then
    raise exception 'later batches did not send, delivered %', n;
  end if;
  -- retry of the finished send must not email anyone again
  perform public.admin_manual_reminder_send(
    'p-today', 'send-batch-0001', false, false, false, false, true,
    owner_subj, owner_msg, false
  );
  select count(*) into n from public.delivered d
   where d.dest in (select dest from public.delivered);
  if (select count(*) from public.reminder_sent where kind = 'manual' and item = 'send-batch-0001' and status = 'sent')
     <> (select count(distinct dest) from public.delivered where dest <> 'admin@example.invalid') then
    raise exception 'retry changed the sent count';
  end if;

  -- old job finishes with the stored html
  delete from public.delivered;
  result := public.admin_manual_reminder_send(
    'p-today', 'legacy-send-01', true, false, false, false, false,
    'Old subject', 'Old message', false
  );
  select body_html, subject into body, subj from public.delivered where dest = 'resident.ok@example.invalid';
  if subj is distinct from 'Old subject' or body not like '%Old stored html%' then
    raise exception 'old in-flight job did not finish: % %', subj, body;
  end if;

  -- a plain message from the current live page still sends
  delete from public.delivered;
  perform public.admin_manual_reminder_send(
    'p-later', 'send-plain-0001', true, false, false, false, false,
    'Plain subject', 'Plain message for everyone.', false
  );
  select body_html into body from public.delivered where dest = 'resident.nosup@example.invalid';
  if body not like '%Plain message for everyone.%' then
    raise exception 'plain live-page message did not send: %', body;
  end if;
end
$assert$;

-- test mode: one copy, filled for the first recipient, naming that person and the full list
update public.config set value = '{"testMode":true}'::jsonb where key = 'reminders';
delete from public.delivered;
select public.admin_manual_reminder_send(
  'p-today', 'send-test-00001', true, true, false, false, false,
  'Reminder: Dr. [Presenter] is presenting on [Date]',
  E'Dear Dr. [Name],\n\nYou are receiving this reminder as [Role].',
  true
);
do $testmode$
declare
  n integer;
  body text;
  subj text;
begin
  select count(*) into n from public.delivered;
  if n <> 1 then
    raise exception 'test mode sent % copies', n;
  end if;
  select body_html, subject into body, subj from public.delivered;
  if subj not like '[TEST] %' then
    raise exception 'test subject missing marker: %', subj;
  end if;
  if body not like '%This copy shows the email for %'
     or body not like '%would have gone to %'
     or body like '%[Name]%'
     or body like '%[Role]%' then
    raise exception 'test copy was not filled: %', body;
  end if;
end
$testmode$;

-- test mode with only a presenter who has no email still records a subject
delete from public.delivered;
select public.admin_manual_reminder_send(
  'p-nomail', 'send-test-skip1', true, false, false, false, false,
  'Reminder: Dr. [Presenter] is presenting on [Date]',
  E'Dear Dr. [Name],\n\nYou are receiving this reminder as [Role].',
  true
);
do $skipcopy$
declare
  subj text;
  body text;
begin
  select subject, body_html into subj, body from public.delivered;
  if subj is null or subj not like '[TEST] %' then
    raise exception 'skipped test copy subject was %', subj;
  end if;
  if body is null or body like '%[Name]%' or body like '%[Role]%' or body like '%[Presenter]%' then
    raise exception 'skipped test copy was not filled: %', body;
  end if;
end
$skipcopy$;

-- non-admin cannot preview or send
select set_config('test.role', 'resident', false);
do $deny$
begin
  begin
    perform public.admin_manual_reminder_preview('p-today', true, false, false, false, false);
    raise exception 'resident preview was allowed';
  exception when insufficient_privilege then
    null;
  end;
  begin
    perform public.admin_manual_reminder_send(
      'p-today', 'send-denied-001', true, false, false, false, false, 'S', 'M', true
    );
    raise exception 'resident send was allowed';
  exception when insufficient_privilege then
    null;
  end;
end
$deny$;
select set_config('test.role', 'admin', false);

-- config.reminderTemplates is admin only
grant select, insert, update, delete on public.config to authenticated;
alter table public.config enable row level security;
drop policy if exists config_read on public.config;
create policy config_read on public.config for select to authenticated
  using (public.app_role() = 'admin' or key = 'settings');
drop policy if exists config_admin on public.config;
create policy config_admin on public.config for all to authenticated
  using (public.app_role() = 'admin') with check (public.app_role() = 'admin');

insert into public.config (key, value) values ('reminderTemplates', '{"defaultId":"builtin","items":[]}'::jsonb)
on conflict (key) do update set value = excluded.value;
insert into public.config (key, value) values ('settings', '{"dept":"CAP"}'::jsonb)
on conflict (key) do nothing;

set role authenticated;
select set_config('test.role', 'resident', false);
do $cfg$
declare
  n integer;
begin
  select count(*) into n from public.config where key = 'reminderTemplates';
  if n <> 0 then
    raise exception 'resident could read reminderTemplates';
  end if;
  begin
    insert into public.config (key, value) values ('reminderTemplates', '{"defaultId":"x"}'::jsonb);
    raise exception 'resident insert of reminderTemplates was allowed';
  exception when insufficient_privilege then
    null;
  end;
  begin
    update public.config set value = '{"defaultId":"x"}'::jsonb where key = 'reminderTemplates';
    if found then
      raise exception 'resident update of reminderTemplates was allowed';
    end if;
  exception when insufficient_privilege then
    null;
  end;
end
$cfg$;
reset role;

select set_config('test.role', 'admin', false);
set role authenticated;
do $admincfg$
declare
  n integer;
begin
  select count(*) into n from public.config where key = 'reminderTemplates';
  if n <> 1 then
    raise exception 'admin could not read reminderTemplates';
  end if;
end
$admincfg$;
reset role;

\i database/manual-reminder-templates-rollback.sql
\i database/manual-reminder-templates.sql

select 'manual reminder templates ok' as result;
