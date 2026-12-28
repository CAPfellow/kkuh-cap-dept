-- Empty local database only. All HTTP and scheduler calls are stubs.
\set ON_ERROR_STOP on
\set QUIET on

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
create table if not exists auth.users (id uuid primary key, email text);
create or replace function auth.uid() returns uuid
language sql stable as $$
  select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
$$;
grant usage on schema auth to authenticated;
grant execute on function auth.uid() to authenticated;

create schema if not exists storage;
create table if not exists storage.buckets (id text primary key, name text, public boolean, file_size_limit bigint);
create table if not exists storage.objects (id uuid primary key default gen_random_uuid(), bucket_id text, name text);
create or replace function storage.foldername(name text) returns text[]
language sql immutable as $$ select string_to_array(name, '/') $$;

create schema if not exists vault;
create table if not exists vault.decrypted_secrets (name text primary key, decrypted_secret text);

create schema if not exists net;
create table if not exists net._http_response (id bigint primary key, status_code integer, content text);
create or replace function net.http_post(url text, body jsonb default '{}'::jsonb, params jsonb default '{}'::jsonb, headers jsonb default '{}'::jsonb, timeout_milliseconds integer default 5000)
returns bigint language sql as $$ select 1::bigint $$;
alter table net._http_response add column error_msg text, add column timed_out boolean;
create table net.calls(id bigserial primary key, endpoint text, payload jsonb);
create or replace function net.http_post(url text, body jsonb default '{}', params jsonb default '{}', headers jsonb default '{}', timeout_milliseconds integer default 5000)
returns bigint language sql as $$ insert into net.calls(endpoint,payload) values(url,body) returning id $$;
create schema cron;
create table cron.job(jobid bigserial, active boolean default true, jobname text unique, username text default current_user, command text);
create function cron.schedule(text,text,text) returns bigint language sql as $$
 insert into cron.job(jobname,command) values($1,$3)
 on conflict(jobname) do update set command=excluded.command returning jobid
$$;
create function cron.unschedule(bigint) returns boolean language sql as $$
 delete from cron.job where jobid=$1 returning true
$$;
\i database/dept/schema.sql
\i database/2026-12-28-clinic-schedule-email-rollback.sql
\i database/2026-12-28-clinic-schedule-email.sql
\i database/2026-12-28-clinic-schedule-email.sql
\i database/2026-12-28-clinic-schedule-email-rollback.sql
\i database/2026-12-28-clinic-schedule-email-rollback.sql
do $$ begin
 if exists(select from cron.job) or to_regclass('private.clinic_mail') is not null
   or pg_get_functiondef('public.schedule_send(text,text,text,text,date,date)'::regprocedure) like '%queue_clinic_mail%'
 then raise exception 'rollback incomplete'; end if;
end $$;
\i database/2026-12-28-clinic-schedule-email.sql
begin;
create or replace function public.riyadh_today() returns date language sql stable as $$select date '2026-12-20'$$;
insert into vault.decrypted_secrets values ('supabase_url','https://placeholder.supabase.co'),
 ('secret_key','placeholder'),('resend_api_key','placeholder');
insert into auth.users values ('00000000-0000-4000-8000-000000000001','admin@example.invalid');
insert into public.profiles(user_id,email,role) select id,email,'admin' from auth.users
 on conflict(user_id) do update set role='admin';
insert into public.members(id,name,short,grp,level,supervisor_id,email) values
 ('c','Consultant C','Dr. C','consultant',null,null,'c@example.invalid'),
 ('r','Resident A',null,'resident','R3','c',null),
 ('f','Fellow B',null,'fellow','F1',null,null);
insert into public.config(key,value) values
 ('email','{"on":true,"from":"schedule@example.invalid"}'),
 ('reminders','{"testMode":true}'),
 ('rosters','{"2026-12":["r"]}'),
 ('groupTherapy','[{"id":"g","from":"","to":"","members":[{"memberId":"r","clinic":"a"}]},
 {"id":"h","from":"2026-12-21","members":[{"memberId":"f","clinic":"a"}]}]'),
 ('settings','{"holidays":[{"date":"2026-12-24","label":"Holiday A"}]}'),
 ('clinics','[{"key":"a","day":"Sun","half":"AM","consultant":"c","label":"New"},
 {"key":"b","day":"Sun","half":"PM","consultant":"c"},
 {"key":"other","day":"Mon","half":"PM","label":"Clinic D"}]')
 on conflict(key) do update set value=excluded.value;
insert into public.periods(id,date_from,assign,closed) values
 ('p','2026-12-01','{"a":["r","f"],"b":["r"],"other":["f"]}','["other"]');
insert into public.records(type,status,member_id,data) values
 ('leave','approved','r','{"from":"2026-12-19","to":"2026-12-20"}'),
 ('leave','pending','r','{"from":"2026-12-27","to":"2026-12-27"}');
insert into public.fellow_leave(id,member_id,date_from,date_to) values(gen_random_uuid(),'f','2026-12-20','2026-12-20');
set local request.jwt.claim.sub='00000000-0000-4000-8000-000000000001';
do $test$
declare
 pv jsonb;
 html text;
 marker text:='Resident A (On leave) (On hold for group therapy)';
begin
 assert (select count(*)=1 from cron.job where command='select private.dispatch_clinic_mail()');
 assert not has_table_privilege('anon','private.clinic_mail','select');
 assert not has_function_privilege('authenticated','public.email_send(text,text,text,text,jsonb)','execute');
 pv:=public.schedule_send_preview('c','own','2026-12-20','2026-12-27');
 assert position(marker in pv->>'text')>0 and position(marker in pv->>'html')>0;
 assert pv#>>'{rows,1,people,0}'='Resident A (On leave)';
 assert pv#>>'{rows,2,people,1}'='Resident A (On hold for group therapy)';
 assert pv->>'text' not like '%Clinic D%';
 select body_html into html from public.reminder_preview_consultant_week('2026-12-20');
 assert position(marker in html)>0 and html like '%Fellow B (On leave)%' and html like '%Holiday A%';
 perform public.schedule_send('email','c',null,'own','2026-12-20','2026-12-27');
 assert public.send_consultant_week_summary()=1;
 assert public.send_consultant_week_summary()=0;
 assert (select count(*)=2 from private.clinic_mail where recipient='admin@example.invalid' and subject like '[TEST] %' and position(marker in clinic_mail.html)>0);
 assert (select count(*)=2 from net.calls where endpoint like '%/schedule-pdf'
   and payload#>>'{days,0,clinics,0,people,1,star}'='true'
   and payload#>>'{days,0,clinics,0,people,1,hold}'='true'
   and payload#>>'{days,0,clinics,0,people,1,leave}'='true'
   and payload#>>'{days,1,clinics,0,closed}'='true'
   and payload#>>'{days,4,holiday}'='Holiday A');
 assert (select jsonb_array_length(payload->'days')=6 from net.calls where id=1);
 assert (select jsonb_array_length(payload->'days')=5 from net.calls where id=2);
 perform private.dispatch_clinic_mail();
 assert (select count(*)=2 from private.clinic_mail);
 insert into net._http_response(id,status_code,content)
 select id,200,jsonb_build_object('content',replace(encode(convert_to('%PDF-1.7'||repeat(' ',90)||'%%EOF','UTF8'),'base64'),E'\n',''))::text
 from net.calls;
 perform private.dispatch_clinic_mail();
 assert (select count(*)=2 from net.calls where payload#>>'{attachments,0,filename}'='clinic-schedule.pdf'
   and payload#>>'{attachments,0,content}' like 'JVBERi0%' and payload->>'subject' like '[TEST] %'
   and position(marker in payload->>'html')>0 and
   ((endpoint like '%/reminder-mail' and payload->>'to'='admin@example.invalid')
    or (endpoint like '%/emails' and payload#>>'{to,0}'='admin@example.invalid')));
 assert (select request_id>0 from public.reminder_sent where kind='consultant_week');
 assert (select request_id>0 from public.schedule_send_log);
 update public.config set value='{"testMode":false}' where key='reminders';
 perform public.schedule_send('email','c',null,'own','2026-12-20','2026-12-20');
 update private.clinic_mail set queued_at=now()-interval '2 minutes';
 perform private.dispatch_clinic_mail();
 assert exists(select from net.calls where payload#>>'{to,0}'='c@example.invalid' and not payload?'attachments'
  and payload->>'subject' not like '[TEST] %');
 assert exists(select from public.schedule_send_log where note like 'PDF rendering failed%' and request_id>0);
 perform public.reminder_deliver('consultant_week','c','next','2026-12-27','c@example.invalid','Dr. C','Week','Body',null);
 insert into net._http_response(id,status_code,content) select render_id,200,'broken' from private.clinic_mail;
 perform private.dispatch_clinic_mail();
 assert exists(select from public.reminder_sent where note like 'PDF rendering failed%' and request_id>0);
 assert exists(select from net.calls where payload->>'to'='c@example.invalid' and not payload?'attachments');
 assert not exists(select from private.clinic_mail);
 update cron.job set active=false;
 perform public.schedule_send('email','c',null,'own','2026-12-20','2026-12-20');
 assert not exists(select from private.clinic_mail);
 assert (select count(*)=2 from net.calls where payload#>>'{to,0}'='c@example.invalid');
 update public.profiles set member_id='c' where role='admin';
 perform public.schedule_send('inbox','c',null,'own','2026-12-20','2026-12-20');
 assert exists(select from public.member_inbox where member_id='c' and not body?'attachments');
 assert not exists(select from private.clinic_mail);
end $test$;
rollback;
\echo 'clinic schedule email ok'
