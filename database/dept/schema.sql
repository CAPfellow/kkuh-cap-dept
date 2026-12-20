-- Department Supabase schema for KKUH CAP Hub.
-- Fresh project only. Do not run this on the live capsychiatry.org database.
-- TODO: project ref odlrbcsfmqzzjtmcjvia. Apply this file only with the owner's approval.
--
-- Derived from database/schema.sql, then the kept objects in:
--   database/2026-10-10-email-notifications.sql  (email helpers, period_on, clinic_residents, clinic_next)
--   database/2026-12-06-case-to-clinic-new.sql
--   database/2026-12-05-schedule-send.sql
--   database/2026-12-20-clinic-edits.sql         (clinics_on, schedule_send_preview, digest_html)
--   database/2026-12-09-service-visits-send.sql
-- No AI tables or functions. No question-bank, OSCE, SOE, Slack, family, referral,
-- refill, files, or medical-report tables.
--
-- The reminder jobs are NOT scheduled here. Reminder mail is sent by the
-- reminder-mail edge function over Gmail SMTP (smtp.gmail.com port 465).
-- Set edge secret GMAIL_SMTP_APP_PASSWORD and vault secrets supabase_url and
-- secret_key before scheduling cap-allied-week, cap-supervisor-reminders,
-- and cap-consultant-week.
-- Test mode stays on until Settings turns it off, and email stays off until config.email.on is true.
--
-- Day 5 data copy (profiles and auth.users are NOT copied; people register again):
--   members
--   config keys: settings, clinics, fixed, rosters, orders, access, clcover,
--     fellowTrack, reminders, email, clCountAdjust, groupTherapy, pagesSplit.
--     Do not copy config.slack. Clear activePages and activePagesMine (set off to [])
--     so a page hidden on the old site is not hidden here with no Active pages panel.
--   records where type in ('case','consult','clinicnew','leave','topic','cl')
--     NOT report, excuse, or cosign.
--     Monthly CL Counts writes type cl from its Add a CL case button, and reads
--     config.clCountAdjust. Group therapy holds are config.groupTherapy only.
--   oncall, periods, presentations, pres_swap_log, clinic_edits
--   fellow_leave, fellow_consult, fellow_report
--   training_services, training_service_providers, provider_sessions, resident_service_visits
--   reminder_sent (history only), assigned_task (home tasks)
--   storage bucket presentations (the slide files)
-- Old submitted_by and created_by ids will not match the new accounts.


-- KKUH CAP Hub: database setup for Supabase
-- Run this whole file once: Supabase dashboard > SQL Editor > New query > paste > Run.
-- It is safe to run again: it only creates what is missing and refreshes the rules.

begin;

create extension if not exists pgcrypto;


-- ============================================================ tables
create table if not exists public.members (
  id            text primary key,
  name          text not null,
  short         text,                       -- short name for consultants, e.g. "Dr. Noor"
  grp           text not null check (grp in ('consultant','fellow','resident','rotfellow','rotresident','allied','staff')),
  level         text,                       -- R3, R4, F1, Consultant...
  phone         text,
  specialty     text,                       -- for rotators
  supervisor_id text references public.members(id) on delete set null,
  start_date    date,
  end_date      date,
  notes         text,
  sort          int default 50
);

alter table public.members drop constraint if exists members_grp_check;

alter table public.members add constraint members_grp_check
  check (grp in ('consultant','fellow','resident','rotfellow','rotresident','allied','staff'));

alter table public.members add column if not exists email text;

alter table public.members add column if not exists pages text[];


create table if not exists public.profiles (
  user_id          uuid primary key references auth.users(id) on delete cascade,
  email            text,
  role             text not null default 'pending'
                   check (role in ('pending','viewer','resident','admin','fellow','consultant','rotresident','rotfellow','allied','cliniccoord','rescoord','nurse','chief','trainee')),
  member_id        text references public.members(id) on delete set null,
  requested_member text references public.members(id) on delete set null,
  slack_user_id    text,
  slack_name       text,
  slack_email      text,
  slack_status     text,
  slack_nonce      text,
  slack_nonce_at   timestamptz,
  created_at       timestamptz not null default now()
);

alter table public.profiles drop constraint if exists profiles_role_check;

alter table public.profiles add constraint profiles_role_check
  check (role in ('pending','viewer','resident','admin','fellow','consultant','rotresident','rotfellow','allied','cliniccoord','rescoord','nurse','chief','trainee'));

alter table public.profiles add column if not exists slack_user_id text;

alter table public.profiles add column if not exists slack_name text;

alter table public.profiles add column if not exists slack_email text;

alter table public.profiles add column if not exists slack_status text;

alter table public.profiles add column if not exists slack_nonce text;

alter table public.profiles add column if not exists slack_nonce_at timestamptz;

alter table public.profiles drop constraint if exists profiles_slack_status_check;

alter table public.profiles add constraint profiles_slack_status_check
  check (slack_status is null or slack_status in ('pending','connected','rejected'));

-- extra pages and closed pages for one account. Empty means the role's usual list.
alter table public.profiles add column if not exists access_add text[];

alter table public.profiles add column if not exists access_remove text[];

update public.profiles set access_add = '{}' where access_add is null;

update public.profiles set access_remove = '{}' where access_remove is null;

alter table public.profiles alter column access_add set default '{}';

alter table public.profiles alter column access_remove set default '{}';

alter table public.profiles alter column access_add set not null;

alter table public.profiles alter column access_remove set not null;

alter table public.profiles add column if not exists locked boolean not null default false;

alter table public.profiles add column if not exists has_mcq_access boolean not null default false;

alter table public.profiles add column if not exists requested_as text;


create table if not exists public.config (
  key   text primary key,                   -- clinics, fixed, rosters, orders, settings, groupTherapy
  value jsonb not null
);


create table if not exists public.periods (
  id        text primary key,
  label     text,
  date_from date not null,
  date_to   date,                           -- empty = until the next pattern starts
  assign    jsonb not null default '{}'::jsonb,
  closed    jsonb not null default '[]'::jsonb,
  note      text
);


create table if not exists public.oncall (
  id         text primary key,
  week_start date not null,
  week_end   date not null,
  member_id  text references public.members(id) on delete set null,
  note       text
);


-- Monday academic activities. Several can share a date, each with its own time.
create table if not exists public.presentations (
  id         text primary key,
  date       date not null,
  kind       text not null default 'talk' check (kind in ('talk','course','meeting','none')),
  member_id  text references public.members(id) on delete set null,
  topic      text,
  note       text,
  start_time time default '11:00',
  end_time   time default '12:00',
  file_path  text,                          -- slides in the 'presentations' storage bucket
  file_name  text
);

-- databases created before times, crash courses and slide uploads existed
alter table public.presentations add column if not exists start_time time;

alter table public.presentations add column if not exists end_time   time;

alter table public.presentations add column if not exists file_path  text;

alter table public.presentations add column if not exists file_name  text;

alter table public.presentations alter column start_time set default '11:00';

alter table public.presentations alter column end_time   set default '12:00';

alter table public.presentations drop constraint if exists presentations_kind_check;

alter table public.presentations add constraint presentations_kind_check
  check (kind in ('talk','course','meeting','none'));

create index if not exists presentations_date_idx on public.presentations (date);

-- An admin swaps two activities with swap_monday_activities, defined at the end of this file.

create table if not exists public.records (
  id            uuid primary key default gen_random_uuid(),
  type          text not null check (type in ('case','cl','cosign','consult','report','clinicnew','leave','excuse','topic')),
  member_id     text references public.members(id) on delete set null,
  data          jsonb not null default '{}'::jsonb,
  status        text not null default 'pending' check (status in ('pending','approved','rejected')),
  submitted_by  uuid default auth.uid(),
  submitted_at  timestamptz not null default now(),
  decided_by    uuid,
  decided_at    timestamptz,
  decision_note text
);

-- widen the list of record types on databases created before 'cl' and 'cosign' existed
alter table public.records drop constraint if exists records_type_check;

alter table public.records add constraint records_type_check
  check (type in ('case','cl','cosign','consult','report','clinicnew','leave','excuse','topic'));


create index if not exists records_type_idx on public.records (type);

create index if not exists records_member_idx on public.records (member_id);

create index if not exists records_status_idx on public.records (status);


-- ============================================================ who am I?
create or replace function public.app_role() returns text
language sql stable security definer set search_path = public as $$
  select coalesce((
    select case when coalesce(locked, false) then 'pending' else role end
      from public.profiles where user_id = auth.uid()
  ), 'pending');
$$;


-- A locked, pending, or trainee account has no member for access checks.
-- Otherwise a lock or a demotion would still match patient lists and refill routing.
create or replace function public.app_member() returns text
language sql stable security definer set search_path = public as $$
  select p.member_id
    from public.profiles p
   where p.user_id = auth.uid()
     and not coalesce(p.locked, false)
     and p.role <> 'pending'
     and p.role <> 'trainee';
$$;


revoke all on function public.app_role() from public, anon;

revoke all on function public.app_member() from public, anon;

grant execute on function public.app_role() to authenticated;

grant execute on function public.app_member() to authenticated;


-- any account the admin has given a role to: enough for the clinic schedule and Monday activities
create or replace function public.app_any_role() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((
    select role from public.profiles
     where user_id = auth.uid() and not coalesce(locked, false)
  ), 'pending') not in ('pending', 'trainee');
$$;


-- accounts allowed to see the department's clinical records. Rotators are deliberately out.
create or replace function public.app_full_access() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((
    select role from public.profiles
     where user_id = auth.uid() and not coalesce(locked, false)
  ), 'pending') in ('viewer','resident','admin','fellow','consultant');
$$;


-- every new account gets a profile that waits for the admin ("pending")
create or replace function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into public.profiles (user_id, email) values (new.id, new.email)
  on conflict (user_id) do nothing;
  return new;
end $$;


drop trigger if exists on_auth_user_created on auth.users;

create trigger on_auth_user_created after insert on auth.users
  for each row execute function public.handle_new_user();


-- names only, so a new account can say who they are before they are approved
create or replace function public.list_member_names()
returns table (id text, name text, grp text, level text)
language sql stable security definer set search_path = public as $$
  select m.id, m.name, m.grp, m.level from public.members m
  where auth.uid() is not null
    and public.app_role() <> 'trainee'
  order by m.grp, m.sort, m.name;
$$;


create or replace function public.request_member(p_member text) returns void
language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null then raise exception 'Sign in first.'; end if;
  if p_member = 'trainee' then
    update public.profiles
       set requested_member = null, requested_as = 'trainee'
     where user_id = auth.uid();
  else
    if p_member is not null and p_member <> '' and not exists (select 1 from public.members where id = p_member) then
      raise exception 'Choose a department name or Trainee.';
    end if;
    update public.profiles
       set requested_member = nullif(p_member, ''), requested_as = null
     where user_id = auth.uid();
  end if;
end $$;


create or replace function public.admin_set_profile(p_user uuid, p_role text, p_member text) returns void
language plpgsql security definer set search_path = public as $$
declare
  old_role text;
begin
  if public.app_role() <> 'admin' then
    raise exception 'Only the admin can change accounts.' using errcode = '42501';
  end if;
  if p_role not in ('pending','viewer','resident','admin','fellow','consultant','rotresident','rotfellow','allied','cliniccoord','rescoord','nurse','chief','trainee') then
    raise exception 'Unknown role %', p_role;
  end if;
  if p_user = auth.uid() and p_role <> 'admin'
     and (select count(*) from public.profiles where role = 'admin') <= 1 then
    raise exception 'You are the only admin. Make someone else admin first.';
  end if;
  select role into old_role from public.profiles where user_id = p_user;
  if old_role is null then
    raise exception 'That account no longer exists.';
  end if;
  if p_role = 'trainee' then
    update public.profiles
       set role = 'trainee',
           member_id = null,
           access_add = case when old_role is distinct from 'trainee' then '{}' else access_add end,
           access_remove = case when old_role is distinct from 'trainee' then '{}' else access_remove end,
           has_mcq_access = case when old_role is distinct from 'trainee' then true else has_mcq_access end
     where user_id = p_user;
  else
    update public.profiles
       set role = p_role,
           member_id = nullif(p_member, ''),
           access_add = case when old_role is distinct from p_role then '{}' else access_add end,
           access_remove = case when old_role is distinct from p_role then '{}' else access_remove end,
           has_mcq_access = case when old_role = 'trainee' then false else has_mcq_access end
     where user_id = p_user;
  end if;
end $$;


create or replace function public.owns_presentation(p_id text) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.presentations p
     where p.id = p_id
       and nullif(public.app_member(), '') is not null
       and p.member_id = public.app_member()
  );
$$;


-- the presenter uploads their own slides; every other change to this table stays admin-only
create or replace function public.pres_set_file(p_id text, p_path text, p_name text) returns void
language plpgsql security definer set search_path = public as $$
begin
  if public.app_role() <> 'admin' and not (public.app_page('pres') and public.owns_presentation(p_id)) then
    raise exception 'Only the presenter or the admin can change the slides.' using errcode = '42501';
  end if;
  update public.presentations
     set file_path = nullif(p_path, ''), file_name = nullif(p_name, '')
   where id = p_id;
  if not found then raise exception 'That activity no longer exists.'; end if;
end $$;


revoke execute on function public.list_member_names() from public, anon;

revoke execute on function public.app_any_role() from public, anon;

revoke execute on function public.app_full_access() from public, anon;

revoke execute on function public.owns_presentation(text) from public, anon;

revoke execute on function public.pres_set_file(text, text, text) from public, anon;

grant execute on function public.app_any_role() to authenticated;

grant execute on function public.app_full_access() to authenticated;

grant execute on function public.owns_presentation(text) to authenticated;

grant execute on function public.pres_set_file(text, text, text) to authenticated;

revoke execute on function public.request_member(text) from public, anon;

revoke execute on function public.admin_set_profile(uuid, text, text) from public, anon;

grant execute on function public.list_member_names() to authenticated;

grant execute on function public.request_member(text) to authenticated;

grant execute on function public.admin_set_profile(uuid, text, text) to authenticated;


-- ============================================================ access rules
grant usage on schema public to authenticated;

grant select, insert, update, delete on public.members, public.config, public.periods, public.oncall,
  public.presentations, public.records to authenticated;

grant select on public.profiles to authenticated;

revoke all on public.members, public.config, public.periods, public.oncall, public.presentations,
  public.records,  public.profiles from anon;


alter table public.members       enable row level security;

alter table public.profiles      enable row level security;

alter table public.config        enable row level security;

alter table public.periods       enable row level security;

alter table public.oncall        enable row level security;

alter table public.presentations enable row level security;

alter table public.records       enable row level security;


-- shared department data: only the admin changes it
do $$
declare t text;
begin
  foreach t in array array['members','config','periods','oncall','presentations'] loop
    execute format('drop policy if exists %I on public.%I', t || '_admin', t);
    execute format('create policy %I on public.%I for all to authenticated using (public.app_role() = ''admin'') with check (public.app_role() = ''admin'')', t || '_admin', t);
  end loop;
end $$;


-- First pass. members, config, periods and presentations are replaced below,
-- after app_page exists, so closing a page can hide those rows.
do $$
declare t text;
begin
  foreach t in array array['members','config','periods','presentations'] loop
    execute format('drop policy if exists %I on public.%I', t || '_read', t);
    execute format('create policy %I on public.%I for select to authenticated using (public.app_any_role())', t || '_read', t);
  end loop;
end $$;


-- consult-call roster: whoever has that page open. The role's usual list is the default.
create or replace function public.app_oncall_access() returns boolean
language sql stable security definer set search_path = public as $$
  select public.app_full_access()
      or coalesce((select role from public.profiles where user_id = auth.uid() and not coalesce(locked, false)), '') in ('cliniccoord','rescoord');
$$;


-- Which pages a role opens before any per-account add or remove. Home is always open.
create or replace function public.app_role_has_page(p_role text, p_member text, p_page text) returns boolean
language sql stable security definer set search_path = public as $$
  select case
    when p_role is null or p_role = 'pending' or coalesce(p_page, '') = '' then false
    -- Service visits is never a role default. The Access button grants it
    -- to one account. A saved config.access list cannot open it for a role.
    when p_page = 'svc' then false
    when p_role = 'trainee' then p_page = any (array['osce','results','mcq'])
    when p_page = 'home' then true
    when exists (select 1 from public.config c where c.key = 'access' and jsonb_exists(c.value, p_role)) then
      (
        p_page = any (
          select jsonb_array_elements_text(c.value -> p_role)
            from public.config c
           where c.key = 'access'
        )
        and (
          p_role = 'admin'
          or p_page <> all (array['approvals','mail','accounts','settings','mylog','mytask','resources'])
        )
        and (p_page <> 'mine' or (p_role = 'resident' and coalesce(p_member, '') <> ''))
        and (p_page <> 'queries' or p_role = 'admin' or coalesce(p_member, '') <> '')
        and (
          p_page <> 'panel'
          or p_role in ('admin', 'consultant', 'cliniccoord')
          or (p_role in ('fellow', 'resident') and coalesce(p_member, '') <> '')
        )
      )
      or (p_page = 'refill' and p_role = 'fellow' and exists (
            select 1 from public.members m
             where m.id = p_member and (m.id = 'f_alahmadi' or m.name ilike '%alameera%')
          ))
    when p_role in ('rotresident', 'rotfellow') then p_page = any (array['schedule','pres','files','places','slack','queries'])
    when p_role = 'allied' then p_page = any (array['schedule','pres','files','inref','waits','queries','places','slack'])
    when p_role = 'cliniccoord' then p_page = any (array['schedule','oncall','cl','files','inref','intake','waits','queries','panel','places','slack','refill'])
    when p_role = 'rescoord' then p_page = any (array['schedule','pres','oncall','leave','files','queries','places','slack'])
    when p_role = 'nurse' then p_page = any (array['schedule','nurse','refill'])
    when p_role = 'chief' then p_page = any (array['schedule','pres'])
    when p_role in ('viewer', 'resident', 'admin', 'fellow', 'consultant') then
      p_page = any (array['schedule','pres','oncall','leave','excuse','cases','cl','clinicnew','consults','reports','cosign','inref','waits','files','places','slack','people','rosters'])
      or (p_page = 'intake' and p_role in ('admin', 'consultant'))
      or (p_page = 'panel' and (
            p_role in ('admin', 'consultant')
            or (p_role in ('fellow', 'resident') and coalesce(p_member, '') <> '')
          ))
      or (p_page = 'queries' and (p_role = 'admin' or coalesce(p_member, '') <> ''))
      or (p_page = 'mine' and p_role = 'resident' and coalesce(p_member, '') <> '')
      or (p_page = any (array['approvals','mail','accounts','settings','mylog','mytask','resources','slots']) and p_role = 'admin')
      or (p_page = 'refill' and p_role in ('admin', 'consultant'))
      or (p_page = 'nurse' and p_role = 'admin')
      or (p_page = 'refill' and p_role = 'fellow' and exists (
            select 1 from public.members m
             where m.id = p_member and (m.id = 'f_alahmadi' or m.name ilike '%alameera%')
          ))
    else false
  end;
$$;


create or replace function public.record_page(p_type text) returns text
language sql immutable as $$
  select case p_type
    when 'case' then 'cases'
    when 'cl' then 'cl'
    when 'consult' then 'consults'
    when 'report' then 'reports'
    when 'clinicnew' then 'clinicnew'
    when 'leave' then 'leave'
    when 'excuse' then 'excuse'
    when 'cosign' then 'cosign'
    when 'topic' then 'pres'
    else ''
  end;
$$;


-- The signed-in account's pages: the role's list, plus access_add, minus access_remove.
-- plpgsql: the trainee branch used to read osce_examinees. Those pages are not
-- in this schema, so OSCE and results stay closed without that table.
create or replace function public.app_page(p_page text) returns boolean
language plpgsql stable security definer set search_path = public as $$
declare
  ok boolean;
begin
  select case
    when exists (
      select 1 from public.profiles p
       where p.user_id = auth.uid()
         and p.role = 'trainee'
         and not coalesce(p.locked, false)
    ) then
      case
        when p_page in ('osce', 'results') then false
        when p_page = 'mcq' then exists (
          select 1 from public.profiles p
           where p.user_id = auth.uid()
             and p.role = 'trainee'
             and p.has_mcq_access
             and not coalesce(p.locked, false)
        )
        else false
      end
    else exists (
      select 1 from public.profiles p
       where p.user_id = auth.uid()
         and p.role <> 'pending'
         and not coalesce(p.locked, false)
         and not (p_page = any (coalesce(p.access_remove, '{}')))
         and (
           p_page = 'home'
           or p_page = any (coalesce(p.access_add, '{}'))
           or (
             p.role <> 'admin'
             and p_page <> all (array['approvals','mail','accounts','settings','mylog','mytask','resources','svc'])
             and exists (
               select 1 from public.members m
                where m.id = p.member_id
                  and m.pages is not null
                  and p_page = any (m.pages)
             )
           )
           or (
             not exists (
               select 1 from public.members m
                where m.id = p.member_id and m.pages is not null and p.role <> 'admin'
             )
             and public.app_role_has_page(p.role, p.member_id, p_page)
           )
           or (p_page = 'refill' and exists (
                 select 1 from public.members m
                  where m.id = p.member_id and (m.id = 'f_alahmadi' or m.name ilike '%alameera%')
               ))
         )
    )
  end
  into ok;
  return coalesce(ok, false);
end $$;


-- True only when this page was given on top of the role, not when the role already had it.
-- A lock closes the extra page immediately. The saved list is left in place for an unlock.
-- Trainee and pending accounts have no department pages.
create or replace function public.app_page_added(p_page text) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.profiles p
     where p.user_id = auth.uid()
       and not coalesce(p.locked, false)
       and p.role <> 'pending'
       and p.role <> 'trainee'
       and p_page = any (coalesce(p.access_add, '{}'))
       and not (p_page = any (coalesce(p.access_remove, '{}')))
  );
$$;


-- svc-view-access-2026-11-29
-- page-access-2026-11-29-v4, plus Service visits as a page the admin can open
-- for one account. Writes stay with the admin. app_page('svc') stays false
-- until that tick is saved, including for the admin.
-- A role default and a saved members.pages list do not grant it.
-- The three books are stored as mcq. A missing role is not treated as admin.
-- A saved members.pages list is the baseline, the same way app_page uses it.
-- The role default is the baseline only when that list is null.
-- Refill for the Alameera member is a real grant, so closing it writes a removal.
-- The admin's question bank is the exam gate, so a tick for the admin is refused.
create or replace function public.admin_set_access(p_user uuid, p_page text, p_open boolean) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  p public.profiles;
  add text[];
  rem text[];
  page text := p_page;
  alameera boolean := false;
  personal boolean := false;
  held boolean := false;
  known text[] := array[
    'schedule','pres','oncall','leave','excuse','cases','cl','clinicnew','consults','reports','cosign',
    'panel','inref','intake','waits','queries','files','places','slack','people','rosters','mine',
    'nurse','refill','slots','svc','approvals','mail','accounts','settings','mylog','mytask','resources','mcq'
  ];
  mpages text[];
begin
  if page in ('book-red', 'book-dsm', 'book-dulcan') then page := 'mcq'; end if;
  if coalesce(public.app_role(), '') is distinct from 'admin' then
    raise exception 'Only the admin can change access.' using errcode = '42501';
  end if;
  if page = 'home' then
    raise exception 'Home stays open.';
  end if;
  if not (page = any (known)) then
    raise exception 'Unknown page.';
  end if;
  select * into p from public.profiles where user_id = p_user for update;
  if not found then raise exception 'That account no longer exists.'; end if;
  if p.role = 'pending' then raise exception 'Give this account a role first.'; end if;
  if p.role = 'trainee' then
    raise exception 'A trainee keeps the OSCE and question-bank switches. Change those on the Trainee page.';
  end if;
  if page = 'mcq' and p.role = 'admin' then
    raise exception 'The admin keeps the question bank. This does not change who can read the questions.';
  end if;
  if p_user = auth.uid() and page = 'accounts' and not coalesce(p_open, false) then
    raise exception 'Accounts stays open on your own account, so you can change this again.';
  end if;
  if coalesce(p_open, false) and p.role <> 'admin'
     and page = any (array['approvals','mail','accounts','settings','mylog','mytask','resources']) then
    raise exception 'Approvals, Send a message, Accounts, Settings, My cases, My tasks and Family resources stay with the admin role.';
  end if;
  add := array_remove(coalesce(p.access_add, '{}'), page);
  rem := array_remove(coalesce(p.access_remove, '{}'), page);
  select m.pages is not null, m.pages
    into personal, mpages
    from public.members m
   where m.id = p.member_id;
  if not found or p.role = 'admin' then
    personal := false;
  end if;
  personal := coalesce(personal, false);
  if page = 'refill' then
    select exists (
      select 1 from public.members m
       where m.id = p.member_id
         and (m.id = 'f_alahmadi' or m.name ilike '%alameera%')
    ) into alameera;
  end if;
  if personal
     and page = any (coalesce(mpages, '{}'))
     and page <> all (array['approvals','mail','accounts','settings','mylog','mytask','resources','svc']) then
    held := true;
  elsif not personal and public.app_role_has_page(p.role, p.member_id, page) then
    held := true;
  end if;
  if page = 'refill' and alameera then
    held := true;
  end if;
  if coalesce(p_open, false) then
    if not held then add := add || page; end if;
  elsif held then
    rem := rem || page;
  end if;
  update public.profiles set access_add = add, access_remove = rem where user_id = p_user;
end $$;


comment on function public.admin_set_access(uuid, text, boolean) is 'svc-view-access-2026-11-29';


revoke all on function public.app_role_has_page(text, text, text) from public, anon;

grant execute on function public.app_role_has_page(text, text, text) to authenticated;

revoke all on function public.record_page(text) from public, anon;

grant execute on function public.record_page(text) to authenticated;

revoke all on function public.app_page(text) from public, anon;

grant execute on function public.app_page(text) to authenticated;

revoke all on function public.app_page_added(text) from public, anon;

grant execute on function public.app_page_added(text) to authenticated;

revoke all on function public.admin_set_access(uuid, text, boolean) from public, anon;

grant execute on function public.admin_set_access(uuid, text, boolean) to authenticated;


-- true-page-lock-2026-11-29
-- A shared row is readable when any page that needs it is open. Home keeps
-- only the signed-in member's own row. The admin policies above stay.
create or replace function public.app_page_any(p_pages text[]) returns boolean
language sql stable security definer set search_path = public as $$
  select public.app_role() = 'admin'
      or exists (
        select 1
          from unnest(coalesce(p_pages, array[]::text[])) as p(page)
         where public.app_page(p.page)
      );
$$;


comment on function public.app_page_any(text[]) is 'true-page-lock-2026-11-29';


create or replace function public.config_key_open(p_key text) returns boolean
language sql stable security definer set search_path = public as $$
  select case p_key
    when 'settings' then public.app_page('home') or public.app_role() = 'admin'
    when 'access' then public.app_page('home') or public.app_role() = 'admin'
    when 'clinics' then public.app_page_any(array['schedule','clinicnew','cases','excuse','leave','slots','nurse','refill','cl','inref','intake','reports','oncall','people'])
    when 'fixed' then public.app_page_any(array['schedule'])
    when 'rosters' then public.app_page_any(array['rosters','schedule','clinicnew','consults','oncall','cases','leave','reports'])
    when 'orders' then public.app_page_any(array['consults','reports','clinicnew','oncall','rosters'])
    when 'clcover' then public.app_page_any(array['cl','oncall'])
    when 'slotPlan' then public.app_page_any(array['slots'])
    when 'slack' then public.app_page_any(array['slack'])
    when 'email' then public.app_role() = 'admin'
    else public.app_role() = 'admin'
  end;
$$;


create or replace function public.presentation_visible(p_id text) returns boolean
language sql stable security definer set search_path = public as $$
  select public.app_role() = 'admin'
      or public.app_page('pres')
      or (
        public.app_page('mine')
        and exists (
          select 1 from public.records r
           where r.type = 'topic'
             and r.submitted_by = auth.uid()
             and r.data->>'presId' = p_id
        )
      );
$$;


create or replace function public.pres_file_can_read(p_id text) returns boolean
language sql stable security definer set search_path = public as $$
  select public.presentation_visible(p_id);
$$;


revoke all on function public.app_page_any(text[]) from public, anon;

grant execute on function public.app_page_any(text[]) to authenticated;

revoke all on function public.config_key_open(text) from public, anon;

grant execute on function public.config_key_open(text) to authenticated;

revoke all on function public.presentation_visible(text) from public, anon;

grant execute on function public.presentation_visible(text) to authenticated;

revoke all on function public.pres_file_can_read(text) from public, anon;

grant execute on function public.pres_file_can_read(text) to authenticated;


-- Replaces the app_any_role read policies created above for these four tables.
drop policy if exists members_read on public.members;

create policy members_read on public.members for select to authenticated
  using (
    (select public.app_page_any(array[
      'schedule','pres','people','rosters','oncall','nurse','slack','refill','slots',
      'leave','excuse','cases','cl','clinicnew','consults','reports','cosign',
      'inref','intake','panel','queries','waits','files','mine','approvals','places'
    ]))
    or (
      (select public.app_page('home'))
      and id = (select public.app_member())
    )
  );


drop policy if exists config_read on public.config;

create policy config_read on public.config for select to authenticated
  using ((select public.config_key_open(key)));


drop policy if exists periods_read on public.periods;

create policy periods_read on public.periods for select to authenticated
  using ((select public.app_page_any(array['schedule','clinicnew','leave','excuse','cases','slots','nurse','refill','oncall','cl'])));


drop policy if exists presentations_read on public.presentations;

create policy presentations_read on public.presentations for select to authenticated
  using ((select public.presentation_visible(id)));


drop policy if exists oncall_read on public.oncall;

create policy oncall_read on public.oncall for select to authenticated
  using (public.app_page('oncall'));


-- accounts: you see your own; the admin sees everyone (changes go through admin_set_profile)
drop policy if exists profiles_read on public.profiles;

create policy profiles_read on public.profiles for select to authenticated
  using (user_id = auth.uid() or public.app_role() = 'admin');


-- A pending leave request is visible to a consultant when that resident is assigned
-- to one of their clinics on a day inside the leave. Approved leave stays on the leave page.
create or replace function public.leave_for_my_clinic(p_member text, p_from date, p_to date) returns boolean
language plpgsql stable security definer set search_path = public as $$
declare
  d date;
  cons text;
  clinic_key text;
  period_assign jsonb;
  period_closed jsonb;
  rosters jsonb;
begin
  if public.app_role() <> 'consultant' then return false; end if;
  cons := nullif(public.app_member(), '');
  if cons is null or coalesce(p_member, '') = '' or p_from is null or p_to is null or p_to < p_from then
    return false;
  end if;
  if p_to > p_from + 400 then return false; end if;
  select c.value into rosters from public.config c where c.key = 'rosters';
  d := p_from;
  while d <= p_to loop
    if rosters is null or rosters = '{}'::jsonb
       or coalesce(rosters -> to_char(d, 'YYYY-MM'), '[]'::jsonb) ? p_member then
      period_assign := null;
      period_closed := '[]'::jsonb;
      select p.assign, coalesce(p.closed, '[]'::jsonb)
        into period_assign, period_closed
        from public.periods p
       where p.date_from <= d
       order by (p.date_to is null or p.date_to >= d) desc, p.date_from desc
       limit 1;
      if period_assign is not null then
        for clinic_key in
          select e->>'key'
            from public.config c, lateral jsonb_array_elements(c.value) e
           where c.key = 'clinics' and e->>'consultant' = cons
        loop
          if not (period_closed ? clinic_key)
             and coalesce(period_assign -> clinic_key, '[]'::jsonb) ? p_member then
            return true;
          end if;
        end loop;
      end if;
    end if;
    d := d + 1;
  end loop;
  return false;
end $$;


revoke all on function public.leave_for_my_clinic(text, date, date) from public, anon;

grant execute on function public.leave_for_my_clinic(text, date, date) to authenticated;


-- records: a page that is closed returns no rows of that kind, including the
-- person's own rows. My submissions does not keep a row whose type page is closed.
-- An approved topic row needs a full clinical role and Monday activities.
-- Co-sign requests stay with the sender, the person asked, and the admin.
-- Pending leave is also readable by the consultant of a clinic that resident works in.
-- Clinic and resident coordinators may open the CL page for monthly counts only.
-- They never receive a CL brief row (MRN, referral, diagnosis, medication, or plan).
drop policy if exists records_read on public.records;

create policy records_read on public.records for select to authenticated using (
  public.app_role() = 'admin'
  or (
    submitted_by = auth.uid()
    and public.app_page(public.record_page(type))
    and not (type = 'cl' and public.app_role() in ('cliniccoord', 'rescoord'))
  )
  or (
    type = 'cosign'
    and public.app_page('cosign')
    and nullif(public.app_member(), '') is not null
    and data->>'toId' = public.app_member()
  )
  or (
    case
      when type = 'leave' and status = 'pending' and public.app_page('leave') then
        public.leave_for_my_clinic(
          member_id,
          case when coalesce(data->>'from', '') ~ '^\d{4}-\d{2}-\d{2}$' then (data->>'from')::date else null end,
          case when coalesce(data->>'to', '') ~ '^\d{4}-\d{2}-\d{2}$' then (data->>'to')::date else null end
        )
      else false
    end
  )
  or (
    status = 'approved'
    and type <> 'cosign'
    and type <> 'topic'
    and not (type = 'cl' and public.app_role() in ('cliniccoord', 'rescoord'))
    and public.app_page(public.record_page(type))
  )
  or (status = 'approved' and type = 'topic' and public.app_full_access() and public.app_page('pres'))
);


-- new CL consultations per month. Endorsed (carried over) cases are excluded.
-- A count only: the clinic coordinator never receives an MRN from this.
create or replace function public.cl_new_counts()
returns table (ym text, n bigint)
language plpgsql stable security definer set search_path = public as $$
begin
  if public.app_role() <> 'admin' and not public.app_page('cl') then
    return;
  end if;
  return query
    select to_char((r.data->>'date')::date, 'YYYY-MM'), count(*)
      from public.records r
     where r.type = 'cl' and r.status = 'approved'
       and coalesce(r.data->>'origin', 'new') <> 'endorsed'
       and coalesce(r.data->>'date', '') ~ '^\d{4}-\d{2}-\d{2}$'
     group by 1;
end $$;


revoke all on function public.app_oncall_access() from public, anon;

grant execute on function public.app_oncall_access() to authenticated;

revoke all on function public.cl_new_counts() from public, anon, authenticated;

grant execute on function public.cl_new_counts() to authenticated;


-- Same rows as cl_new_counts, split by the round label. No MRN or other record text.
-- admission + consultation + unspecified = cl_new_counts.n for that month.
-- The privileged read lives in private, which is not an exposed API schema.
-- public.cl_round_counts() only forwards the call and runs as the caller.
create schema if not exists private;

revoke all on schema private from public;

revoke all on schema private from anon;

grant usage on schema private to authenticated;


create or replace function private.cl_round_counts()
returns table (ym text, admission bigint, consultation bigint, unspecified bigint)
language plpgsql stable security definer set search_path = '' as $$
begin
  if public.app_role() <> 'admin' and not public.app_page('cl') then
    return;
  end if;
  return query
    select to_char((r.data->>'date')::date, 'YYYY-MM'),
           count(*) filter (where r.data->>'round' = 'admission'),
           count(*) filter (where r.data->>'round' = 'consultation'),
           count(*) filter (where coalesce(r.data->>'round', '') not in ('admission', 'consultation'))
      from public.records r
     where r.type = 'cl' and r.status = 'approved'
       and coalesce(r.data->>'origin', 'new') <> 'endorsed'
       and coalesce(r.data->>'date', '') ~ '^\d{4}-\d{2}-\d{2}$'
     group by 1;
end $$;


create or replace function public.cl_round_counts()
returns table (ym text, admission bigint, consultation bigint, unspecified bigint)
language sql stable security invoker set search_path = '' as $$
  select ym, admission, consultation, unspecified from private.cl_round_counts();
$$;


revoke all on function private.cl_round_counts() from public, anon, authenticated;

revoke all on function public.cl_round_counts() from public, anon, authenticated;

grant execute on function private.cl_round_counts() to authenticated;

grant execute on function public.cl_round_counts() to authenticated;

drop policy if exists records_insert on public.records;

create policy records_insert on public.records for insert to authenticated with check (
  public.app_role() = 'admin'
  or (public.app_role() = 'resident' and status = 'pending'
      and submitted_by = auth.uid() and member_id = public.app_member()
      and public.app_page(public.record_page(type))
      and (
        type is distinct from 'cosign'
        or (
          coalesce(data ->> 'toId', '') <> ''
          and coalesce(data ->> 'toId', '') is distinct from coalesce(member_id, '')
          and exists (
            select 1 from public.members m
             where m.id = data ->> 'toId' and m.grp in ('consultant', 'fellow')
          )
        )
      ))
);

drop policy if exists records_update on public.records;

create policy records_update on public.records for update to authenticated
  using (public.app_role() = 'admin') with check (public.app_role() = 'admin');

drop policy if exists records_delete on public.records;

create policy records_delete on public.records for delete to authenticated using (
  public.app_role() = 'admin' or (submitted_by = auth.uid() and status = 'pending')
);


-- which allied service a person belongs to. Kept in step with SERVICES in site/app.js.
create or replace function public.service_match(p_specialty text, p_level text, p_key text) returns boolean
language sql immutable as $$
  select case p_key
    when 'psychology' then (coalesce(p_specialty, '') || ' ' || coalesce(p_level, '')) ~* 'psycholog'
                            and (coalesce(p_specialty, '') || ' ' || coalesce(p_level, '')) !~* 'special education'
    when 'specialed' then (coalesce(p_specialty, '') || ' ' || coalesce(p_level, '')) ~* 'special education'
    when 'speech' then (coalesce(p_specialty, '') || ' ' || coalesce(p_level, '')) ~* 'speech'
    when 'social' then (coalesce(p_specialty, '') || ' ' || coalesce(p_level, '')) ~* 'social'
    when 'learning' then (coalesce(p_specialty, '') || ' ' || coalesce(p_level, '')) ~* 'learning'
    when 'testing' then (coalesce(p_specialty, '') || ' ' || coalesce(p_level, '')) ~* 'psycholog'
                         and (coalesce(p_specialty, '') || ' ' || coalesce(p_level, '')) !~* 'special education'
    else false
  end;
$$;


create or replace function public.member_in_service(p_member text, p_services text[]) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.members m
     where m.id = p_member
       and exists (
         select 1 from unnest(coalesce(p_services, array[]::text[])) s(key)
          where public.service_match(m.specialty, m.level, s.key)
       )
  );
$$;


create or replace function public.app_is_noor() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.members m
     where m.id = public.app_member() and (m.id = 'c_noor' or m.short = 'Dr. Noor')
  );
$$;


revoke all on function public.service_match(text, text, text) from public;

grant execute on function public.service_match(text, text, text) to authenticated, anon;

revoke all on function public.member_in_service(text, text[]) from public;

grant execute on function public.member_in_service(text, text[]) to authenticated;

revoke all on function public.app_is_noor() from public;

grant execute on function public.app_is_noor() to authenticated;


-- ============================================================ slide files
-- One private bucket for the Monday slides. A download needs Monday activities,
-- or the person's own topic row. The presenter of that activity, or the admin,
-- can put a file there or remove it. pres_set_file also requires the page.
insert into storage.buckets (id, name, public, file_size_limit)
values ('presentations', 'presentations', false, 26214400)
on conflict (id) do update set public = false, file_size_limit = 26214400;


drop policy if exists pres_files_read on storage.objects;

create policy pres_files_read on storage.objects for select to authenticated
  using (bucket_id = 'presentations' and public.pres_file_can_read((storage.foldername(name))[1]));


drop policy if exists pres_files_insert on storage.objects;

create policy pres_files_insert on storage.objects for insert to authenticated
  with check (bucket_id = 'presentations'
    and (public.app_role() = 'admin' or public.owns_presentation((storage.foldername(name))[1])));


drop policy if exists pres_files_delete on storage.objects;

create policy pres_files_delete on storage.objects for delete to authenticated
  using (bucket_id = 'presentations'
    and (public.app_role() = 'admin' or public.owns_presentation((storage.foldername(name))[1])));


drop policy if exists library_files_read on storage.objects;


drop policy if exists library_files_insert on storage.objects;


drop policy if exists library_files_delete on storage.objects;


-- ============================================================ after you create your own account on the website,
-- run this ONE line (with your email) to make yourself the admin:
-- update public.profiles set role = 'admin' where email = 'your-email@example.com';

-- ============================================================ 15 Oct 2026: one referral per service, patient lists, assigned reports
-- One internal referral per service, month counts stay in the app.
-- Consultant patient lists, 72-hour shares, and assigned medical reports.
-- Standardized testing (IQ, CARS) is answered by the psychologists.

create or replace function public.service_match(p_specialty text, p_level text, p_key text) returns boolean
language sql immutable as $$
  select case p_key
    when 'psychology' then (coalesce(p_specialty, '') || ' ' || coalesce(p_level, '')) ~* 'psycholog'
                            and (coalesce(p_specialty, '') || ' ' || coalesce(p_level, '')) !~* 'special education'
    when 'specialed' then (coalesce(p_specialty, '') || ' ' || coalesce(p_level, '')) ~* 'special education'
    when 'speech' then (coalesce(p_specialty, '') || ' ' || coalesce(p_level, '')) ~* 'speech'
    when 'social' then (coalesce(p_specialty, '') || ' ' || coalesce(p_level, '')) ~* 'social'
    when 'learning' then (coalesce(p_specialty, '') || ' ' || coalesce(p_level, '')) ~* 'learning'
    when 'testing' then (coalesce(p_specialty, '') || ' ' || coalesce(p_level, '')) ~* 'psycholog'
                         and (coalesce(p_specialty, '') || ' ' || coalesce(p_level, '')) !~* 'special education'
    else false
  end;
$$;


drop policy if exists report_files_read on storage.objects;


drop policy if exists report_files_insert on storage.objects;


drop policy if exists report_files_delete on storage.objects;


drop trigger if exists slack_record on public.records;


drop trigger if exists slack_oncall on public.oncall;


drop trigger if exists slack_pres on public.presentations;


drop trigger if exists slack_config on public.config;


create or replace function public.member_is_consultant(p_id text) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.members m where m.id = p_id and m.grp = 'consultant'
  );
$$;


create or replace function public.clinic_exists(p_key text) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.config c, lateral jsonb_array_elements(c.value) e
     where c.key = 'clinics' and e->>'key' = p_key
  );
$$;


-- Same helper as database/2026-10-10-email-notifications.sql.
-- Argument names stay p_id and d: clinics_on, clinic_residents and clinic_next call them.
-- A missing member returns null. An empty rosters object means a resident is not active.
-- A missing rosters row leaves residents active. Execute stays with the owner.
create or replace function public.member_active_on(p_id text, d date) returns boolean
language sql stable security definer set search_path = public as $$
  select case
    when m.grp = 'resident' then coalesce(
      (select coalesce(c.value -> to_char(d, 'YYYY-MM'), '[]'::jsonb) ? p_id
         from public.config c where c.key = 'rosters'), true)
    else (m.start_date is null or d >= m.start_date) and (m.end_date is null or d <= m.end_date)
  end
  from public.members m where m.id = p_id;
$$;


-- Who covers that clinic today (Riyadh). The consultant, if still active, plus people the
-- weekly pattern assigns, when the clinic is not closed and that person is active today.
-- A resident left off this month's roster, or a rotator whose end date has passed, is not included.
create or replace function public.clinic_cover_ids(p_clinic text) returns text[]
language sql stable security definer set search_path = public as $$
  with today as (
    select (timezone('Asia/Riyadh', now()))::date as d
  ),
  picked as (
    select p.assign, coalesce(p.closed, '[]'::jsonb) as closed
      from public.periods p, today t
     where p.date_from <= t.d
     order by (p.date_to is null or p.date_to >= t.d) desc, p.date_from desc
     limit 1
  ),
  assigned as (
    select x.id
      from picked, today t,
           lateral jsonb_array_elements_text(coalesce(picked.assign -> p_clinic, '[]'::jsonb)) as x(id)
     where not (picked.closed ? p_clinic)
       and public.member_active_on(x.id, t.d)
  ),
  consultant as (
    select e->>'consultant' as id
      from public.config c, lateral jsonb_array_elements(c.value) e, today t
     where c.key = 'clinics'
       and e->>'key' = p_clinic
       and public.member_active_on(e->>'consultant', t.d)
  ),
  ids as (
    select id from assigned where coalesce(id, '') <> ''
    union
    select id from consultant where coalesce(id, '') <> ''
  )
  select coalesce(array_agg(distinct id), array[]::text[]) from ids;
$$;


revoke all on function public.member_is_consultant(text) from public, anon;

grant execute on function public.member_is_consultant(text) to anon, authenticated;

revoke all on function public.clinic_exists(text) from public, anon;

grant execute on function public.clinic_exists(text) to authenticated;

revoke all on function public.member_active_on(text, date) from public, anon, authenticated;

revoke all on function public.clinic_cover_ids(text) from public, anon;

grant execute on function public.clinic_cover_ids(text) to authenticated;


-- Lock a finished account. A locked person can still sign in, and then sees only the lock notice.
create or replace function public.admin_set_lock(p_user uuid, p_locked boolean) returns void
language plpgsql security definer set search_path = public as $$
declare
  n int;
begin
  if public.app_role() <> 'admin' then
    raise exception 'Only the admin can lock an account.' using errcode = '42501';
  end if;
  if p_user = auth.uid() then
    raise exception 'You cannot lock your own account.';
  end if;
  if not exists (select 1 from public.profiles where user_id = p_user) then
    raise exception 'That account no longer exists.';
  end if;
  if coalesce(p_locked, false) then
    select count(*) into n from public.profiles
     where role = 'admin' and user_id <> p_user and not coalesce(locked, false);
    if (select role from public.profiles where user_id = p_user) = 'admin' and n < 1 then
      raise exception 'That is the only admin account. Make someone else admin first.';
    end if;
  end if;
  update public.profiles set locked = coalesce(p_locked, false) where user_id = p_user;
end $$;


revoke all on function public.admin_set_lock(uuid, boolean) from public, anon;

grant execute on function public.admin_set_lock(uuid, boolean) to authenticated;


create or replace function public.touch_updated_at() returns trigger
language plpgsql
set search_path = public as $$
begin
  new.updated_at := now();
  return new;
end $$;


revoke all on function public.touch_updated_at() from public, anon, authenticated;


-- The department schema does not create the OSCE tables, so there is nothing to grant.



-- Assigned tasks. Same statements as database/2026-11-07-assigned-task.sql.
-- Assign a task to an existing account. Additive only.
-- Does not alter admin_task, records, members, profiles, OSCE, grants on other tables, or RLS elsewhere.
-- Safe to run again. Do not run a destructive reseed with this file.
-- Visibility uses public.riyadh_today() from the email helpers above. Do not replace that function here.

create table if not exists public.assigned_task (
  id uuid primary key default gen_random_uuid(),
  assignee_id uuid not null references public.profiles (user_id) on delete cascade,
  assigned_by uuid references public.profiles (user_id) on delete set null,
  title text not null,
  details text,
  visible_from date not null,
  status text not null default 'open'
    check (status in ('open', 'awaiting_admin_verification', 'done')),
  recipient_done_at timestamptz,
  verified_by uuid references public.profiles (user_id) on delete set null,
  verified_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint assigned_task_title_len check (char_length(btrim(title)) between 1 and 120),
  constraint assigned_task_details_len check (details is null or char_length(details) <= 2000)
);


create index if not exists assigned_task_assignee_idx on public.assigned_task (assignee_id, visible_from);

create index if not exists assigned_task_status_idx on public.assigned_task (status);


create or replace function public.assigned_task_guard() returns trigger
language plpgsql
set search_path = pg_catalog
as $$
declare
  actor_is_admin boolean := public.app_role() = 'admin';
begin
  if tg_op = 'INSERT' then
    if not actor_is_admin then
      raise exception 'Only an admin can assign a task';
    end if;
    if new.assigned_by is distinct from auth.uid() then
      raise exception 'Assigner must be the signed-in admin';
    end if;
    if new.status is distinct from 'open' then
      raise exception 'A new task starts open';
    end if;
    if new.verified_by is not null or new.verified_at is not null or new.recipient_done_at is not null then
      raise exception 'A new task cannot be verified';
    end if;
    if not exists (select 1 from public.profiles p where p.user_id = new.assignee_id) then
      raise exception 'Choose an existing account';
    end if;
    new.updated_at := pg_catalog.now();
    return new;
  end if;

  if tg_op = 'UPDATE' then
    if new.id is distinct from old.id
       or new.assignee_id is distinct from old.assignee_id
       or new.assigned_by is distinct from old.assigned_by
       or new.created_at is distinct from old.created_at then
      raise exception 'Assignee and assigner cannot be changed';
    end if;

    if actor_is_admin then
      if new.status = 'done' and old.status is distinct from 'done' then
        new.verified_by := auth.uid();
        new.verified_at := pg_catalog.now();
      elsif new.status = 'open' and old.status is distinct from 'open' then
        new.verified_by := null;
        new.verified_at := null;
        new.recipient_done_at := null;
      elsif new.status = 'awaiting_admin_verification' and old.status = 'open' then
        raise exception 'Only the recipient marks a task done';
      elsif new.status is distinct from old.status then
        raise exception 'That status change is not allowed';
      end if;
      new.updated_at := pg_catalog.now();
      return new;
    end if;

    if old.assignee_id is distinct from auth.uid() then
      raise exception 'This task is not yours';
    end if;
    if new.title is distinct from old.title
       or new.details is distinct from old.details
       or new.visible_from is distinct from old.visible_from
       or new.verified_by is not null
       or new.verified_at is not null
       or new.recipient_done_at is distinct from old.recipient_done_at then
      raise exception 'You can only mark your task done';
    end if;
    if old.status = 'open' and new.status = 'awaiting_admin_verification' then
      new.recipient_done_at := pg_catalog.now();
      new.verified_by := null;
      new.verified_at := null;
      new.updated_at := pg_catalog.now();
      return new;
    end if;
    raise exception 'You cannot change this task';
  end if;

  if tg_op = 'DELETE' then
    if not actor_is_admin then
      raise exception 'Only an admin can delete an assignment';
    end if;
    return old;
  end if;

  return new;
end $$;


revoke all on function public.assigned_task_guard() from public, anon, authenticated;


drop trigger if exists assigned_task_guard on public.assigned_task;

create trigger assigned_task_guard
  before insert or update or delete on public.assigned_task
  for each row execute function public.assigned_task_guard();


-- Same helper as database/2026-10-10-email-notifications.sql. Assigned-task policies call it.
create or replace function public.riyadh_today() returns date
language sql stable as $$ select (now() at time zone 'Asia/Riyadh')::date; $$;

grant execute on function public.riyadh_today() to public;


alter table public.assigned_task enable row level security;


drop policy if exists assigned_task_admin_read on public.assigned_task;

create policy assigned_task_admin_read on public.assigned_task
  for select to authenticated
  using (public.app_role() = 'admin');


drop policy if exists assigned_task_assignee_read on public.assigned_task;

create policy assigned_task_assignee_read on public.assigned_task
  for select to authenticated
  using (
    assignee_id = auth.uid()
    and visible_from <= public.riyadh_today()
    and status <> 'done'
  );


drop policy if exists assigned_task_admin_insert on public.assigned_task;

create policy assigned_task_admin_insert on public.assigned_task
  for insert to authenticated
  with check (
    public.app_role() = 'admin'
    and assigned_by = auth.uid()
    and status = 'open'
    and verified_by is null
    and verified_at is null
    and recipient_done_at is null
  );


drop policy if exists assigned_task_admin_update on public.assigned_task;

create policy assigned_task_admin_update on public.assigned_task
  for update to authenticated
  using (public.app_role() = 'admin')
  with check (public.app_role() = 'admin');


drop policy if exists assigned_task_recipient_update on public.assigned_task;

create policy assigned_task_recipient_update on public.assigned_task
  for update to authenticated
  using (
    assignee_id = auth.uid()
    and visible_from <= public.riyadh_today()
    and status = 'open'
  )
  with check (
    assignee_id = auth.uid()
    and status = 'awaiting_admin_verification'
    and verified_by is null
    and verified_at is null
  );


drop policy if exists assigned_task_admin_delete on public.assigned_task;

create policy assigned_task_admin_delete on public.assigned_task
  for delete to authenticated
  using (public.app_role() = 'admin');


revoke all on public.assigned_task from public, anon, authenticated;

grant select, insert, update, delete on public.assigned_task to authenticated;


-- Trainee roster. Same rules as database/2026-11-12-trainee-roster.sql.
alter table public.profiles drop constraint if exists profiles_requested_as_check;

alter table public.profiles add constraint profiles_requested_as_check
  check (requested_as is null or requested_as = 'trainee');


-- ---------------------------------------------------------------- service visits
-- R3 residents attend one session with each allied-health service. Same as database/2026-11-23-service-visits.sql;
-- starting rows are in database/2026-11-23-service-visits-seed.sql.
-- The admin can read and change every row. Another account does not get a
-- select policy: svc_view() is the only read, and it leaves out visit notes,
-- session notes, and created_by. Insert, update and delete stay with the admin.
-- That tick does not open members, the on-call rota, clinics, rosters, or periods.
create table if not exists public.training_services (
  id text primary key,
  name text not null,
  sort int not null default 0,
  active boolean not null default true,
  created_at timestamptz default now()
);


create table if not exists public.training_service_providers (
  service_id text not null references public.training_services (id) on delete cascade,
  member_id text not null references public.members (id) on delete cascade,
  primary key (service_id, member_id)
);


create table if not exists public.provider_sessions (
  id uuid primary key default gen_random_uuid(),
  member_id text not null references public.members (id) on delete cascade,
  day text not null check (day in ('Sun', 'Mon', 'Tue', 'Wed', 'Thu')),
  half text not null check (half in ('AM', 'PM')),
  note text,
  unique (member_id, day, half)
);


create table if not exists public.resident_service_visits (
  id uuid primary key default gen_random_uuid(),
  member_id text references public.members (id) on delete set null,
  member_name text,
  service_id text not null references public.training_services (id),
  provider_id text references public.members (id) on delete set null,
  visit_date date not null,
  half text not null check (half in ('AM', 'PM')),
  excused_clinic text not null,
  status text not null default 'planned' check (status in ('planned', 'done', 'cancelled')),
  note text,
  created_by uuid default auth.uid(),
  created_at timestamptz default now(),
  updated_at timestamptz default now()
);


-- Each resident does each service once.
create unique index if not exists resident_service_visits_member_service_uidx
  on public.resident_service_visits (member_id, service_id) where status <> 'cancelled';

-- A provider takes one resident per session.
create unique index if not exists resident_service_visits_provider_slot_uidx
  on public.resident_service_visits (provider_id, visit_date, half) where status <> 'cancelled';

-- At most one resident is excused per morning and one per afternoon.
create unique index if not exists resident_service_visits_slot_uidx
  on public.resident_service_visits (visit_date, half) where status <> 'cancelled';

create index if not exists resident_service_visits_date_idx
  on public.resident_service_visits (visit_date);


-- Databases created before this kept the resident id as NOT NULL ON DELETE CASCADE,
-- so removing a person erased their R3 visits. Keep the row, drop the link, and
-- remember the name they had. member_name is left as it was when the link is cleared.
alter table public.resident_service_visits add column if not exists member_name text;

alter table public.resident_service_visits alter column member_id drop not null;


do $$
declare r record;
begin
  for r in
    select c.conname
      from pg_constraint c
      join pg_attribute a on a.attrelid = c.conrelid and a.attnum = any (c.conkey)
     where c.conrelid = 'public.resident_service_visits'::regclass
       and c.contype = 'f'
       and c.confrelid = 'public.members'::regclass
       and a.attname = 'member_id'
       and array_length(c.conkey, 1) = 1
  loop
    execute format('alter table public.resident_service_visits drop constraint %I', r.conname);
  end loop;
end $$;


alter table public.resident_service_visits
  drop constraint if exists resident_service_visits_member_id_fkey;

alter table public.resident_service_visits
  add constraint resident_service_visits_member_id_fkey
  foreign key (member_id) references public.members (id) on delete set null;


update public.resident_service_visits v
   set member_name = m.name
  from public.members m
 where v.member_id = m.id
   and v.member_name is distinct from m.name;


create or replace function public.resident_service_visits_keep_name() returns trigger
language plpgsql set search_path = public as $$
begin
  if new.member_id is not null and (tg_op = 'INSERT' or new.member_id is distinct from old.member_id) then
    select m.name into new.member_name from public.members m where m.id = new.member_id;
  end if;
  return new;
end $$;


revoke all on function public.resident_service_visits_keep_name() from public, anon;

grant execute on function public.resident_service_visits_keep_name() to authenticated;


drop trigger if exists resident_service_visits_keep_name on public.resident_service_visits;

create trigger resident_service_visits_keep_name
  before insert or update of member_id on public.resident_service_visits
  for each row execute function public.resident_service_visits_keep_name();


drop trigger if exists resident_service_visits_touch on public.resident_service_visits;

create trigger resident_service_visits_touch
  before update on public.resident_service_visits
  for each row execute function public.touch_updated_at();


alter table public.training_services enable row level security;

alter table public.training_service_providers enable row level security;

alter table public.provider_sessions enable row level security;

alter table public.resident_service_visits enable row level security;


revoke all on public.training_services, public.training_service_providers,
  public.provider_sessions, public.resident_service_visits from public, anon, authenticated;

grant select, insert, update, delete on public.training_services, public.training_service_providers,
  public.provider_sessions, public.resident_service_visits to authenticated;


drop policy if exists training_services_admin on public.training_services;

create policy training_services_admin on public.training_services
  for all to authenticated
  using (public.app_role() = 'admin') with check (public.app_role() = 'admin');


drop policy if exists training_services_read on public.training_services;


drop policy if exists training_service_providers_admin on public.training_service_providers;

create policy training_service_providers_admin on public.training_service_providers
  for all to authenticated
  using (public.app_role() = 'admin') with check (public.app_role() = 'admin');


drop policy if exists training_service_providers_read on public.training_service_providers;


drop policy if exists provider_sessions_admin on public.provider_sessions;

create policy provider_sessions_admin on public.provider_sessions
  for all to authenticated
  using (public.app_role() = 'admin') with check (public.app_role() = 'admin');


drop policy if exists provider_sessions_read on public.provider_sessions;


drop policy if exists resident_service_visits_admin on public.resident_service_visits;

create policy resident_service_visits_admin on public.resident_service_visits
  for all to authenticated
  using (public.app_role() = 'admin') with check (public.app_role() = 'admin');


drop policy if exists resident_service_visits_read on public.resident_service_visits;


-- Narrow read for an account that can look at Service visits. Names, the
-- excused-clinic label, and whether that resident is on call on a visit date.
-- Not the member list, and not the on-call rota. No note and no created_by.
create or replace function public.svc_view() returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  result jsonb;
begin
  if coalesce(public.app_role(), '') is distinct from 'admin'
     and not coalesce(public.app_page('svc'), false) then
    raise exception 'Service visits is closed.' using errcode = '42501';
  end if;
  select jsonb_build_object(
    'services', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', s.id, 'name', s.name, 'sort', s.sort, 'active', s.active
      ) order by s.sort, s.name)
      from public.training_services s
    ), '[]'::jsonb),
    'providers', coalesce((
      select jsonb_agg(jsonb_build_object(
        'service_id', p.service_id, 'member_id', p.member_id
      ) order by p.service_id, p.member_id)
      from public.training_service_providers p
    ), '[]'::jsonb),
    'sessions', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', x.id, 'member_id', x.member_id, 'day', x.day, 'half', x.half
      ) order by x.member_id, x.day, x.half)
      from public.provider_sessions x
    ), '[]'::jsonb),
    'visits', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', v.id,
        'member_id', v.member_id,
        'member_name', v.member_name,
        'service_id', v.service_id,
        'provider_id', v.provider_id,
        'visit_date', v.visit_date,
        'half', v.half,
        'excused_clinic', v.excused_clinic,
        'status', v.status
      ) order by v.visit_date, v.half, v.id)
      from public.resident_service_visits v
    ), '[]'::jsonb),
    'people', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', m.id,
        'name', m.name,
        'grp', m.grp,
        'level', m.level,
        'sort', m.sort,
        'phone', case when exists (
          select 1 from public.resident_service_visits v where v.member_id = m.id
        ) then m.phone else null end,
        'email', case when exists (
          select 1 from public.resident_service_visits v where v.member_id = m.id
        ) then m.email else null end
      ) order by m.name)
      from public.members m
      where (m.grp = 'resident' and m.level = 'R3')
         or m.grp = 'allied'
         or exists (select 1 from public.training_service_providers p where p.member_id = m.id)
         or exists (select 1 from public.resident_service_visits v where v.member_id = m.id)
         or exists (select 1 from public.resident_service_visits v where v.provider_id = m.id)
    ), '[]'::jsonb),
    'on_call', coalesce((
      select jsonb_agg(q.row order by q.row->>'visit_date', q.row->>'member_id')
      from (
        select distinct jsonb_build_object(
          'member_id', v.member_id,
          'visit_date', v.visit_date
        ) as row
        from public.resident_service_visits v
        join public.oncall o on o.member_id = v.member_id
        where v.member_id is not null
          and o.week_start <= (v.visit_date - extract(dow from v.visit_date)::int + 4)
          and o.week_end >= (v.visit_date - extract(dow from v.visit_date)::int)
      ) q
    ), '[]'::jsonb),
    'clinics', coalesce((
      select jsonb_agg(jsonb_build_object(
        'key', c.clinic->>'key',
        'label', concat(
          coalesce(nullif(m.short, ''), nullif(m.name, ''), '—'),
          case when coalesce(c.clinic->>'label', '') <> ''
            then ' (' || (c.clinic->>'label') || ')' else '' end,
          ' · ', coalesce(c.clinic->>'day', ''), ' ', coalesce(c.clinic->>'half', '')
        )
      ) order by c.clinic->>'key')
      from public.config cfg
      cross join lateral jsonb_array_elements(cfg.value) as c(clinic)
      left join public.members m on m.id = c.clinic->>'consultant'
      where cfg.key = 'clinics'
        and c.clinic->>'key' in (
          select v.excused_clinic from public.resident_service_visits v
        )
    ), '[]'::jsonb)
  ) into result;
  return result;
end $$;


revoke all on function public.svc_view() from public, anon;

grant execute on function public.svc_view() to authenticated;


comment on function public.svc_view() is 'svc-view-access-2026-11-29';


-- A saved role list cannot contain Service visits. The Access button is the
-- only grant. This runs before the row is stored.
create or replace function public.config_strip_role_svc() returns trigger
language plpgsql set search_path = public, pg_temp as $$
declare
  role_name text;
  pages jsonb;
  clean jsonb := '{}'::jsonb;
begin
  if new.key is distinct from 'access' or jsonb_typeof(new.value) is distinct from 'object' then
    return new;
  end if;
  for role_name, pages in select e.key, e.value from jsonb_each(new.value) as e loop
    if jsonb_typeof(pages) = 'array' then
      clean := clean || jsonb_build_object(role_name, coalesce((
        select jsonb_agg(item order by ord)
        from jsonb_array_elements_text(pages) with ordinality as u(item, ord)
        where item is distinct from 'svc'
      ), '[]'::jsonb));
    else
      clean := clean || jsonb_build_object(role_name, pages);
    end if;
  end loop;
  new.value := clean;
  return new;
end $$;


revoke all on function public.config_strip_role_svc() from public, anon, authenticated;


drop trigger if exists config_strip_role_svc on public.config;

create trigger config_strip_role_svc
  before insert or update of value on public.config
  for each row execute function public.config_strip_role_svc();


-- ============================================================ SOE self-training
-- Same objects as database/2026-11-23-soe-self-training.sql.
-- SOE Self-Training. New objects only.
-- Does not change any existing table, column, or row-level security policy.
-- Safe to run again. Do not run this until it has been reviewed.
--
-- app_settings holds soe_allow_osce_examinees (default false).
-- The admin writes it. Any signed-in account may read it, so the page can hide itself.
-- user_has_soe_access() is true for the admin, or when that flag is on and the
-- account already has OSCE access.
-- soe_attempts stores one finished run: the examinee, the station id from the
-- JSON file, and each question's Pass/Fail plus the seconds on the stopwatch.





-- NOT APPLIED. Same objects as database/2026-11-30-perplexity-work.sql.
-- The owner runs that file in the Supabase SQL Editor. An agent must not apply it.

-- NOT APPLIED. Perplexity work: two gated question-bank versions and saved marks.
-- Run in the Supabase SQL Editor after database/2026-11-29-true-page-lock.sql.
-- Then run the seed files (see the pull request). One transaction.
-- Does not change any existing table, policy or function. Does not send mail.


set local lock_timeout = '3s';





-- ============================================================ leave on the schedule and reminder emails
-- Same objects as database/2026-11-30-leave-and-reminders.sql.
-- Depends on email_cfg, email_wrap, h, pretty_date, and reminder_send_gmail.
-- reminder_deliver does not call email_send (Resend). Schedule mail still does.
-- Does not change cap-monday-mail or send_monday_mail.
-- Does not send mail while this file is running.

-- Supabase already has these. A database without the extension files continues;
-- a local test stubs the cron and net schemas instead.
do $ext$
begin
  create extension if not exists pg_cron;
exception
  when undefined_file or feature_not_supported then
    raise notice 'pg_cron is not installed in this database';
end
$ext$;

do $ext$
begin
  create extension if not exists pg_net;
exception
  when undefined_file or feature_not_supported then
    raise notice 'pg_net is not installed in this database';
end
$ext$;


-- ---------------------------------------------------------------- settings
insert into public.config (key, value)
values ('reminders', jsonb_build_object('testMode', true))
on conflict (key) do nothing;


-- ---------------------------------------------------------------- sent log
create table if not exists public.reminder_sent (
  id         bigserial primary key,
  kind       text not null check (kind in ('allied_week', 'supervisor_30', 'supervisor_14', 'consultant_week')),
  target     text not null check (char_length(target) between 1 and 80),
  item       text not null check (char_length(item) between 1 and 80),
  on_date    date not null,
  recipient  text,
  sent_to    text,
  status     text not null check (status in ('sent', 'skipped', 'failed')),
  subject    text,
  note       text,
  request_id bigint,
  sent_at    timestamptz not null default now(),
  constraint reminder_sent_once unique (kind, target, item, on_date)
);

create index if not exists reminder_sent_at_idx on public.reminder_sent (sent_at desc);

alter table public.reminder_sent enable row level security;

revoke all on public.reminder_sent from public, anon, authenticated;

grant select on public.reminder_sent to authenticated;

drop policy if exists reminder_sent_admin on public.reminder_sent;

create policy reminder_sent_admin on public.reminder_sent
  for select to authenticated
  using (public.app_role() = 'admin');

alter table public.reminder_sent drop constraint if exists reminder_sent_kind_check;

alter table public.reminder_sent
  add constraint reminder_sent_kind_check
  check (kind in ('allied_week', 'supervisor_30', 'supervisor_14', 'consultant_week'));

comment on table public.reminder_sent is
  'One row per reminder attempt. A status of sent blocks a second send for the same kind, target, item and date. Admin read only.';


-- ---------------------------------------------------------------- small helpers
create or replace function public.safe_date(p_text text) returns date
language plpgsql immutable set search_path = public as $$
begin
  if p_text is null or p_text !~ '^\d{4}-\d{2}-\d{2}$' then
    return null;
  end if;
  return p_text::date;
exception when others then
  return null;
end $$;


-- Sunday 07:00 looks one week ahead. On a Sunday this is that Sunday + 7 days.
-- The summary then runs through Thursday, four days later (that Sunday + 11).
create or replace function public.reminder_week_start(p_today date) returns date
language sql immutable set search_path = public as $$
  select (p_today + ((7 - extract(dow from p_today)::int) % 7) + 7)::date;
$$;


create or replace function public.reminder_test_mode() returns boolean
language sql stable security definer set search_path = public as $$
  select case
    when coalesce((select value ->> 'testMode' from public.config where key = 'reminders'), 'true') = 'false'
      then false
    else true
  end;
$$;


create or replace function public.reminder_admin_email() returns text
language sql stable security definer set search_path = public as $$
  select btrim(p.email)
    from public.profiles p
   where p.role = 'admin'
     and coalesce(p.locked, false) = false
     and coalesce(btrim(p.email), '') <> ''
   order by p.created_at, p.user_id
   limit 1;
$$;


create or replace function public.reminder_person_email(p_member text)
returns table (email text, name text)
language sql stable security definer set search_path = public as $$
  select coalesce(nullif(btrim(m.email), ''), nullif(btrim(p.email), '')) as email,
         m.name
    from public.members m
    left join lateral (
      select pr.email
        from public.profiles pr
       where pr.member_id = m.id
         and pr.role <> 'pending'
         and coalesce(pr.locked, false) = false
         and coalesce(btrim(pr.email), '') <> ''
       order by pr.created_at, pr.user_id
       limit 1
    ) p on true
   where m.id = p_member;
$$;


create or replace function public.reminder_clinic_label(p_key text) returns text
language sql stable security definer set search_path = public as $$
  select coalesce(
    (
      select coalesce(nullif(btrim(cm.short), ''), nullif(btrim(cm.name), ''), 'Clinic')
             || case
                  when coalesce(btrim(e.value ->> 'label'), '') = '' then ''
                  else ' (' || btrim(e.value ->> 'label') || ')'
                end
        from public.config c
        cross join lateral jsonb_array_elements(c.value) e
        left join public.members cm on cm.id = e.value ->> 'consultant'
       where c.key = 'clinics'
         and e.value ->> 'key' = p_key
       limit 1
    ),
    nullif(btrim(p_key), ''),
    'Clinic'
  );
$$;


-- ---------------------------------------------------------------- approved leave for the schedule
create or replace function public.approved_leave_between(p_from date, p_to date)
returns table (member_id text, name text, from_date date, to_date date)
language plpgsql stable security definer set search_path = public as $$
declare
  v_to date;
begin
  if auth.uid() is null then
    return;
  end if;
  if public.app_role() is distinct from 'admin' and not public.app_page('schedule') then
    return;
  end if;
  if p_from is null or p_to is null or p_to < p_from then
    return;
  end if;
  v_to := p_to;
  if v_to > p_from + 1600 then
    v_to := p_from + 1600;
  end if;
  return query
    select q.member_id, q.name, q.from_date, q.to_date
      from (
        select m.id as member_id, m.name as name, d.df as from_date, d.dt as to_date
          from public.records r
          join public.members m on m.id = r.member_id
          cross join lateral (
            select public.safe_date(r.data ->> 'from') as df,
                   public.safe_date(r.data ->> 'to') as dt
          ) d
         where r.type = 'leave'
           and r.status = 'approved'
           and m.grp = 'resident'
           and d.df is not null
           and d.dt is not null
           and d.df <= d.dt
           and d.df <= v_to
           and d.dt >= p_from
        union all
        select m.id, m.name, fl.date_from, fl.date_to
          from public.fellow_leave fl
          join public.members m on m.id = fl.member_id
         where m.grp = 'fellow'
           and fl.date_from <= fl.date_to
           and fl.date_from <= v_to
           and fl.date_to >= p_from
      ) q
     order by q.from_date, q.name, q.member_id;
end $$;


comment on function public.approved_leave_between(date, date) is
  'Approved leave for the clinic schedule. Residents are approved leave records. Fellows are rows in fellow_leave. Columns are id, display name, from, to. No leave type and no notes.';


revoke all on function public.approved_leave_between(date, date) from public, anon, authenticated;

grant execute on function public.approved_leave_between(date, date) to authenticated;


-- ---------------------------------------------------------------- log and send
create or replace function public.reminder_log(
  p_kind text,
  p_target text,
  p_item text,
  p_on date,
  p_recipient text,
  p_sent_to text,
  p_status text,
  p_subject text,
  p_note text,
  p_request bigint
) returns void
language plpgsql security definer set search_path = public as $$
begin
  insert into public.reminder_sent (
    kind, target, item, on_date, recipient, sent_to, status, subject, note, request_id
  ) values (
    p_kind, p_target, p_item, p_on,
    nullif(btrim(coalesce(p_recipient, '')), ''),
    nullif(btrim(coalesce(p_sent_to, '')), ''),
    p_status,
    nullif(btrim(coalesce(p_subject, '')), ''),
    nullif(btrim(coalesce(p_note, '')), ''),
    p_request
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


-- Queues one reminder through the reminder-mail edge function (Gmail SMTP).
-- Does not call Resend. Does not read or change test mode.
create or replace function public.reminder_send_gmail(p_to text, p_subject text, p_html text) returns bigint
language plpgsql security definer set search_path = public, vault as $$
declare
  v_url text;
  v_key text;
  v_id bigint;
begin
  select s.decrypted_secret into v_url
    from vault.decrypted_secrets s
   where s.name = 'supabase_url'
   limit 1;
  select s.decrypted_secret into v_key
    from vault.decrypted_secrets s
   where s.name = 'secret_key'
   limit 1;

  v_url := rtrim(btrim(coalesce(v_url, '')), '/');
  v_key := btrim(coalesce(v_key, ''));

  if v_url = '' or v_key = '' then
    raise exception 'Reminder mail is not configured. Set vault secrets supabase_url and secret_key, and set edge secret GMAIL_SMTP_APP_PASSWORD on reminder-mail.';
  end if;
  if v_url !~ '^https://[A-Za-z0-9.-]+\.supabase\.co$' then
    raise exception 'Vault secret supabase_url must be the project API origin, https://<project-ref>.supabase.co.';
  end if;

  select net.http_post(
    url := v_url || '/functions/v1/reminder-mail',
    body := jsonb_build_object('to', p_to, 'subject', p_subject, 'html', p_html),
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'apikey', v_key
    ),
    timeout_milliseconds := 15000
  ) into v_id;
  return v_id;
end $$;

revoke all on function public.reminder_send_gmail(text, text, text) from public, anon, authenticated;

comment on function public.reminder_send_gmail(text, text, text) is
  'Queues one reminder through the reminder-mail edge function (Gmail SMTP on port 465). Not granted to anon or authenticated. Does not read or change test mode.';


create or replace function public.reminder_deliver(
  p_kind text,
  p_target text,
  p_item text,
  p_on date,
  p_intended text,
  p_intended_name text,
  p_subject text,
  p_inner text,
  p_skip_note text
) returns text
language plpgsql security definer set search_path = public as $$
declare
  v_test boolean;
  v_admin text;
  v_to text;
  v_subject text;
  v_html text;
  v_site text;
  v_id bigint;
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
      p_kind, p_target, p_item, p_on, p_intended, null, 'skipped', p_subject, left(btrim(p_skip_note), 500), null
    );
    return 'skipped';
  end if;

  v_test := public.reminder_test_mode();
  if not v_test and coalesce((public.email_cfg() ->> 'on')::boolean, false) is not true then
    perform public.reminder_log(
      p_kind, p_target, p_item, p_on, p_intended, null, 'skipped', p_subject, 'email is switched off', null
    );
    return 'skipped';
  end if;

  v_subject := left(btrim(coalesce(p_subject, '')), 180);
  v_site := coalesce(public.email_cfg() ->> 'site', 'https://kkuh-cap-hub.netlify.app');
  v_html := coalesce(p_inner, '');
  if v_test then
    v_admin := public.reminder_admin_email();
    if coalesce(v_admin, '') = '' then
      perform public.reminder_log(
        p_kind, p_target, p_item, p_on, p_intended, null, 'failed', v_subject,
        'test mode is on and the admin has no email', null
      );
      return 'failed';
    end if;
    v_to := v_admin;
    v_subject := '[TEST] ' || v_subject;
    v_html := '<p style="margin:0 0 14px;padding:8px 10px;background:#fbeac6;border-radius:8px"><b>Test mode.</b> This message would have gone to '
      || public.h(coalesce(nullif(btrim(p_intended_name), ''), 'the recipient'))
      || case when coalesce(btrim(p_intended), '') = '' then ''
              else ' &lt;' || public.h(btrim(p_intended)) || '&gt;' end
      || '.</p>' || v_html;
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

  begin
    v_id := public.reminder_send_gmail(v_to, v_subject, public.email_wrap(v_html, v_site));
  exception when others then
    perform public.reminder_log(
      p_kind, p_target, p_item, p_on, p_intended, v_to, 'failed', v_subject, left(sqlerrm, 500), null
    );
    return 'failed';
  end;

  perform public.reminder_log(
    p_kind, p_target, p_item, p_on, p_intended, v_to, 'sent', v_subject, v_note, v_id
  );
  -- Short pause between Gmail SMTP handshakes.
  perform pg_sleep(0.2);
  return 'sent';
end $$;


create or replace function public.reminder_record_http_errors() returns void
language plpgsql security definer set search_path = public as $$
begin
  if to_regclass('net._http_response') is null then
    return;
  end if;
  update public.reminder_sent s
     set status = 'failed',
         note = left(coalesce(
           nullif(resp.error_msg, ''),
           case when coalesce(resp.timed_out, false) then 'timed out waiting for reminder-mail'
                else 'reminder-mail HTTP ' || coalesce(resp.status_code::text, '?')
                     || case
                          when coalesce(resp.content, '') = '' then ''
                          else ': ' || left(resp.content, 240)
                        end
           end
         ), 500)
    from net._http_response resp
   where s.status = 'sent'
     and s.request_id is not null
     and s.request_id = resp.id
     and s.sent_at > now() - interval '8 days'
     and (
       coalesce(resp.status_code, 0) >= 400
       or coalesce(resp.error_msg, '') <> ''
       or coalesce(resp.timed_out, false)
     );
end $$;


-- ---------------------------------------------------------------- what the emails say
create or replace function public.reminder_preview_allied(p_today date)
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
  v_start date := public.reminder_week_start(v_today);
  v_end date := v_start + 4;
begin
  return query
  with visits as (
    select v.id,
           v.provider_id,
           v.visit_date,
           v.half,
           v.excused_clinic,
           coalesce(nullif(btrim(rm.name), ''), nullif(btrim(v.member_name), ''), 'A resident') as resident_name
      from public.resident_service_visits v
      left join public.members rm on rm.id = v.member_id
     where v.status <> 'cancelled'
       and v.visit_date between v_start and v_end
  ),
  grouped as (
    select vis.provider_id,
           string_agg(
             '<li>' || public.h(vis.resident_name)
             || ' — ' || public.h(public.pretty_date(vis.visit_date))
             || ', ' || case vis.half when 'AM' then 'morning' when 'PM' then 'afternoon' else public.h(vis.half) end
             || ', ' || public.h(public.reminder_clinic_label(vis.excused_clinic))
             || '</li>',
             '' order by vis.visit_date, vis.half, vis.resident_name
           ) as items
      from visits vis
     where vis.provider_id is not null
     group by vis.provider_id
  )
  select 'allied_week'::text,
         g.provider_id,
         v_start::text,
         v_start,
         pe.email,
         pe.name,
         ('Service visits next week · ' || to_char(v_start, 'DD Mon') || ' – ' || to_char(v_end, 'DD Mon YYYY'))::text,
         (
           '<p style="margin:0 0 14px;font-size:15px">Hello '
           || public.h(coalesce(nullif(btrim(pe.name), ''), 'there'))
           || ',</p><p style="margin:0 0 14px">Here are your service visits for the week of <b>'
           || public.h(public.pretty_date(v_start)) || '</b> to <b>'
           || public.h(public.pretty_date(v_end)) || '</b>.</p><ul style="margin:0 0 14px;padding-left:18px">'
           || g.items || '</ul>'
         )::text,
         case when coalesce(pe.email, '') = '' then 'no email address' else null end
    from grouped g
    left join lateral public.reminder_person_email(g.provider_id) pe on true
  union all
  select 'allied_week'::text,
         'none'::text,
         v.id::text,
         v_start,
         null::text,
         null::text,
         null::text,
         null::text,
         'no provider'::text
    from visits v
   where v.provider_id is null;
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
         ('Presentation in ' || case when pr.date = v_today + 30 then '30' else '14' end || ' days · ' || m.name)::text,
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


create or replace function public.send_allied_week_summary() returns integer
language plpgsql security definer set search_path = public as $$
declare
  r record;
  n integer := 0;
  v_today date := public.riyadh_today();
  v_start date := public.reminder_week_start(v_today);
  v_result text;
  v_any boolean := false;
begin
  perform public.reminder_record_http_errors();
  for r in select * from public.reminder_preview_allied(v_today) loop
    v_any := true;
    v_result := public.reminder_deliver(
      r.kind, r.target, r.item, r.on_date, r.intended_email, r.intended_name, r.subject, r.body_html, r.skip_note
    );
    if v_result = 'sent' then
      n := n + 1;
    end if;
  end loop;
  if not v_any then
    perform public.reminder_deliver(
      'allied_week', '-', v_start::text, v_start, null, null, null, null, 'no visits next week'
    );
  end if;
  return n;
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


revoke all on function public.safe_date(text) from public, anon, authenticated;

revoke all on function public.reminder_week_start(date) from public, anon, authenticated;

revoke all on function public.reminder_test_mode() from public, anon, authenticated;

revoke all on function public.reminder_admin_email() from public, anon, authenticated;

revoke all on function public.reminder_person_email(text) from public, anon, authenticated;

revoke all on function public.reminder_clinic_label(text) from public, anon, authenticated;

revoke all on function public.reminder_log(text, text, text, date, text, text, text, text, text, bigint) from public, anon, authenticated;

revoke all on function public.reminder_deliver(text, text, text, date, text, text, text, text, text) from public, anon, authenticated;

revoke all on function public.reminder_send_gmail(text, text, text) from public, anon, authenticated;

revoke all on function public.reminder_record_http_errors() from public, anon, authenticated;

revoke all on function public.reminder_preview_allied(date) from public, anon, authenticated;

revoke all on function public.reminder_preview_supervisor(date) from public, anon, authenticated;

revoke all on function public.send_allied_week_summary() from public, anon, authenticated;

revoke all on function public.send_supervisor_reminders() from public, anon, authenticated;


-- Sunday of the week that contains p_day. On a Sunday this is p_day itself.
-- The consultant clinic email uses this week, not the following week.
create or replace function public.consultant_week_start(p_day date) returns date
language sql stable set search_path = public as $$
  select (coalesce(p_day, public.riyadh_today())
          - extract(dow from coalesce(p_day, public.riyadh_today()))::int)::date;
$$;


-- Internal preview. Cron and service_role call this with no admin check.
-- p_week_start is any date in the week; it is moved back to that week's Sunday.
-- A null date uses today in Asia/Riyadh.
create or replace function public.reminder_preview_consultant_week(p_week_start date default null)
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
  v_start date := public.consultant_week_start(coalesce(p_week_start, public.riyadh_today()));
  v_end date;
  cons record;
  d date;
  per public.periods;
  cl jsonb;
  hol jsonb;
  holiday text;
  rows jsonb;
  people jsonb;
  day text;
  html text;
  cur text;
  clinic_n integer;
  line text;
begin
  v_end := v_start + 4;
  select coalesce(c.value -> 'holidays', '[]'::jsonb) into hol
    from public.config c where c.key = 'settings';

  for cons in
    select m.id,
           m.name,
           coalesce(nullif(btrim(m.short), ''), m.name) as short_name
      from public.members m
     where m.grp = 'consultant'
       and exists (
         select 1
           from generate_series(v_start, v_end, interval '1 day') as g(day)
          where coalesce(public.member_active_on(m.id, g.day::date), false)
       )
     order by m.sort, m.name, m.id
  loop
    rows := '[]'::jsonb;
    clinic_n := 0;

    for d in select generate_series(v_start, v_end, interval '1 day')::date loop
      if extract(dow from d) in (5, 6) then
        continue;
      end if;
      if not coalesce(public.member_active_on(cons.id, d), false) then
        continue;
      end if;

      day := public.dow_short(d);
      holiday := null;
      select nullif(btrim(e.value ->> 'label'), '')
        into holiday
        from jsonb_array_elements(coalesce(hol, '[]'::jsonb)) e
       where e.value ->> 'date' = d::text
       limit 1;
      if holiday is not null
         or exists (
           select 1 from jsonb_array_elements(coalesce(hol, '[]'::jsonb)) e
            where e.value ->> 'date' = d::text
         ) then
        rows := rows || jsonb_build_array(jsonb_build_object(
          'date', d, 'day', day, 'holiday', true,
          'note', coalesce(holiday, 'Holiday')));
        continue;
      end if;

      select * into per from public.periods p where p.date_from <= d
       order by (p.date_to is null or d <= p.date_to) desc, p.date_from desc, p.id desc
       limit 1;
      if per.id is null then
        continue;
      end if;

      for cl in
        select x from public.config c, jsonb_array_elements(c.value) x
         where c.key = 'clinics' and x ->> 'day' = day
         order by x ->> 'half', x ->> 'key'
      loop
        if coalesce(cl ->> 'from', '') ~ '^\d{4}-\d{2}-\d{2}$'
           and (cl ->> 'from') > d::text then
          continue;
        end if;
        if cl ->> 'consultant' is distinct from cons.id
           and not coalesce(per.assign -> (cl ->> 'key'), '[]'::jsonb) ? cons.id then
          continue;
        end if;

        if public.clinic_is_closed(cl ->> 'key', d, coalesce(per.closed, '[]'::jsonb)) then
          rows := rows || jsonb_build_array(jsonb_build_object(
            'date', d, 'day', day, 'half', cl ->> 'half', 'clinic', cl ->> 'key',
            'label', coalesce(cl ->> 'label', ''),
            'consultant', cons.short_name,
            'people', '[]'::jsonb, 'closed', true, 'holiday', false,
            'note', coalesce((
              select case when e.date_to is null then 'Closed until further notice'
                          else 'Closed through ' || to_char(e.date_to, 'DD/MM/YYYY') end
                     || case when coalesce(e.reason, '') <> '' then ' - ' || e.reason else '' end
                from public.clinic_edit_on(cl ->> 'key', d) e), 'Closed')));
          clinic_n := clinic_n + 1;
          continue;
        end if;

        select coalesce(jsonb_agg(m.name order by m.sort, m.name), '[]'::jsonb) into people
          from jsonb_array_elements_text(coalesce(per.assign -> (cl ->> 'key'), '[]'::jsonb)) a(id)
          join public.members m on m.id = a.id
         where coalesce(public.member_active_on(m.id, d), false)
           and not exists (
             select 1 from public.records r
              where r.type = 'leave' and r.status = 'approved' and r.member_id = m.id
                and d between (r.data ->> 'from')::date
                          and coalesce((r.data ->> 'to')::date, (r.data ->> 'from')::date))
           and not exists (
             select 1 from public.fellow_leave f
              where f.member_id = m.id and d between f.date_from and f.date_to);

        rows := rows || jsonb_build_array(jsonb_build_object(
          'date', d, 'day', day, 'half', cl ->> 'half', 'clinic', cl ->> 'key',
          'closed', false, 'holiday', false, 'note', '',
          'label', coalesce(cl ->> 'label', ''),
          'consultant', cons.short_name,
          'people', people));
        clinic_n := clinic_n + 1;
      end loop;
    end loop;

    -- No clinic that week: do not return a row, so no empty email is sent.
    if clinic_n = 0 then
      continue;
    end if;

    html := '<p style="margin:0 0 14px;font-size:15px">Hello '
         || public.h(coalesce(nullif(btrim(cons.name), ''), 'there'))
         || ',</p><p style="margin:0 0 14px">Here are your clinics for the week of <b>'
         || public.h(public.pretty_date(v_start)) || '</b> to <b>'
         || public.h(public.pretty_date(v_end)) || '</b>.</p>';
    cur := '';
    for cl in select * from jsonb_array_elements(rows) loop
      if cl ->> 'date' <> cur then
        cur := cl ->> 'date';
        html := html || '<h3 style="margin:14px 0 4px;font-size:15px">'
             || public.h((cl ->> 'day') || ' ' || cur) || '</h3>';
      end if;
      if coalesce((cl ->> 'holiday')::boolean, false) then
        html := html || '<p style="margin:0 0 4px">Holiday: '
             || public.h(coalesce(cl ->> 'note', 'Holiday')) || '</p>';
      elsif coalesce((cl ->> 'closed')::boolean, false) then
        line := (cl ->> 'half') || ' - ' || coalesce(cl ->> 'consultant', '')
             || coalesce(nullif(' (' || (cl ->> 'label') || ')', ' ()'), '')
             || ': ' || coalesce(cl ->> 'note', 'Closed');
        html := html || '<p style="margin:0 0 4px">' || public.h(line) || '</p>';
      else
        line := (cl ->> 'half') || ' - ' || coalesce(cl ->> 'consultant', '')
             || coalesce(nullif(' (' || (cl ->> 'label') || ')', ' ()'), '')
             || ': ' || coalesce((
                  select string_agg(x, ', ')
                    from jsonb_array_elements_text(cl -> 'people') x), '-');
        html := html || '<p style="margin:0 0 4px">' || public.h(line) || '</p>';
      end if;
    end loop;

    kind := 'consultant_week';
    target := cons.id;
    item := v_start::text;
    on_date := v_start;
    intended_email := (select pe.email from public.reminder_person_email(cons.id) pe);
    intended_name := cons.name;
    subject := 'Clinic schedule this week - '
            || to_char(v_start, 'DD Mon') || ' - ' || to_char(v_end, 'DD Mon YYYY');
    body_html := html;
    skip_note := case when coalesce(intended_email, '') = '' then 'no email address' else null end;
    return next;
  end loop;
end $$;


-- Admin preview of the same rows. Cron uses the internal function above.
create or replace function public.admin_reminder_preview_consultant_week(p_week_start date default null)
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
begin
  if public.app_role() is distinct from 'admin' then
    raise exception 'Only the admin can preview consultant clinic emails.' using errcode = '42501';
  end if;
  return query
    select * from public.reminder_preview_consultant_week(p_week_start);
end $$;


create or replace function public.send_consultant_week_summary() returns integer
language plpgsql security definer set search_path = public as $$
declare
  r record;
  n integer := 0;
  v_start date := public.consultant_week_start(public.riyadh_today());
  v_result text;
begin
  perform public.reminder_record_http_errors();
  for r in select * from public.reminder_preview_consultant_week(v_start) loop
    v_result := public.reminder_deliver(
      r.kind, r.target, r.item, r.on_date, r.intended_email, r.intended_name,
      r.subject, r.body_html, r.skip_note
    );
    if v_result = 'sent' then
      n := n + 1;
    end if;
  end loop;
  return n;
end $$;


revoke all on function public.consultant_week_start(date) from public, anon, authenticated;

revoke all on function public.reminder_preview_consultant_week(date) from public, anon, authenticated;

revoke all on function public.admin_reminder_preview_consultant_week(date) from public, anon, authenticated;

revoke all on function public.send_consultant_week_summary() from public, anon, authenticated;

grant execute on function public.admin_reminder_preview_consultant_week(date) to authenticated;

comment on function public.consultant_week_start(date) is
  'Sunday of the week that contains the given date. On Sunday this is that same day.';

comment on function public.reminder_preview_consultant_week(date) is
  'Clinic-only weekly rows for active consultants. Internal. No admin check, so cron can call it. Consultants with no clinics that week are omitted.';

comment on function public.admin_reminder_preview_consultant_week(date) is
  'Admin preview of the Sunday consultant clinic emails. Same rows as reminder_preview_consultant_week.';

comment on function public.send_consultant_week_summary() is
  'Sends each active consultant their Sunday-Thursday clinic schedule. Not granted to anon or authenticated. Does not schedule cron.';

-- Opt-in. Do not run this as part of schema setup.
-- Sunday 06:00 Asia/Riyadh is 03:00 UTC.
-- select cron.schedule('cap-consultant-week', '0 3 * * 0', $$select public.send_consultant_week_summary();$$);


-- Fellow tracking (2026-12-01). The statements below are the definitions in force.
-- Earlier copies of app_role_has_page, admin_set_access, and config_key_open stay above so this file can be read from the top. The last definition wins.

create or replace function public.app_role_has_page(p_role text, p_member text, p_page text) returns boolean
language sql stable security definer set search_path = public as $$
  select case
    when p_role is null or p_role = 'pending' or coalesce(p_page, '') = '' then false
    -- Service visits is never a role default. The Access button grants it
    -- to one account. A saved config.access list cannot open it for a role.
    when p_page = 'svc' then false
    when p_role = 'trainee' then p_page = any (array['osce','results','mcq'])
    when p_page = 'home' then true
    when exists (select 1 from public.config c where c.key = 'access' and jsonb_exists(c.value, p_role)) then
      (
        p_page = any (
          select jsonb_array_elements_text(c.value -> p_role)
            from public.config c
           where c.key = 'access'
        )
        and (
          p_role = 'admin'
          or p_page <> all (array['approvals','mail','accounts','settings','mylog','mytask','resources'])
        )
        and (p_page <> 'mine' or (p_role = 'resident' and coalesce(p_member, '') <> ''))
        and (p_page <> 'queries' or p_role = 'admin' or coalesce(p_member, '') <> '')
        and (
          p_page <> 'panel'
          or p_role in ('admin', 'consultant', 'cliniccoord')
          or (p_role in ('fellow', 'resident') and coalesce(p_member, '') <> '')
        )
      )
      or (p_page = 'refill' and p_role = 'fellow' and exists (
            select 1 from public.members m
             where m.id = p_member and (m.id = 'f_alahmadi' or m.name ilike '%alameera%')
          ))
    when p_role in ('rotresident', 'rotfellow') then p_page = any (array['schedule','pres','files','places','slack','queries'])
    when p_role = 'allied' then p_page = any (array['schedule','pres','files','inref','waits','queries','places','slack'])
    when p_role = 'cliniccoord' then p_page = any (array['schedule','oncall','cl','files','inref','intake','waits','queries','panel','places','slack','refill'])
    when p_role = 'rescoord' then p_page = any (array['schedule','pres','oncall','leave','files','queries','places','slack'])
    when p_role = 'nurse' then p_page = any (array['schedule','nurse','refill'])
    when p_role = 'chief' then p_page = any (array['schedule','pres'])
    when p_role in ('viewer', 'resident', 'admin', 'fellow', 'consultant') then
      p_page = any (array['schedule','pres','oncall','leave','excuse','cases','cl','clinicnew','consults','reports','cosign','inref','waits','files','places','slack','people','rosters'])
      or (p_page = 'intake' and p_role in ('admin', 'consultant'))
      or (p_page = 'panel' and (
            p_role in ('admin', 'consultant')
            or (p_role in ('fellow', 'resident') and coalesce(p_member, '') <> '')
          ))
      or (p_page = 'queries' and (p_role = 'admin' or coalesce(p_member, '') <> ''))
      or (p_page = 'mine' and p_role = 'resident' and coalesce(p_member, '') <> '')
      or (p_page = any (array['approvals','mail','accounts','settings','mylog','mytask','resources','slots']) and p_role = 'admin')
      or (p_page = 'refill' and p_role in ('admin', 'consultant'))
      or (p_page = 'nurse' and p_role = 'admin')
      or (p_page = 'refill' and p_role = 'fellow' and exists (
            select 1 from public.members m
             where m.id = p_member and (m.id = 'f_alahmadi' or m.name ilike '%alameera%')
          ))
      or (p_page = any (array['fellow','fellowleave','fellowconsult','fellowreport','fellowscreen']) and p_role = 'admin')
    else false
  end;
$$;


create or replace function public.admin_set_access(p_user uuid, p_page text, p_open boolean) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  p public.profiles;
  add text[];
  rem text[];
  page text := p_page;
  alameera boolean := false;
  personal boolean := false;
  held boolean := false;
  known text[] := array[
    'schedule','pres','oncall','leave','excuse','cases','cl','clinicnew','consults','reports','cosign',
    'panel','inref','intake','waits','queries','files','places','slack','people','rosters','mine',
    'nurse','refill','slots','svc','approvals','mail','accounts','settings','mylog','mytask','resources','mcq',
    'fellow','fellowleave','fellowconsult','fellowreport','fellowscreen'
  ];
  mpages text[];
begin
  if page in ('book-red', 'book-dsm', 'book-dulcan') then page := 'mcq'; end if;
  if coalesce(public.app_role(), '') is distinct from 'admin' then
    raise exception 'Only the admin can change access.' using errcode = '42501';
  end if;
  if page = 'home' then
    raise exception 'Home stays open.';
  end if;
  if not (page = any (known)) then
    raise exception 'Unknown page.';
  end if;
  select * into p from public.profiles where user_id = p_user for update;
  if not found then raise exception 'That account no longer exists.'; end if;
  if p.role = 'pending' then raise exception 'Give this account a role first.'; end if;
  if p.role = 'trainee' then
    raise exception 'A trainee keeps the OSCE and question-bank switches. Change those on the Trainee page.';
  end if;
  if page = 'mcq' and p.role = 'admin' then
    raise exception 'The admin keeps the question bank. This does not change who can read the questions.';
  end if;
  if p_user = auth.uid() and page = 'accounts' and not coalesce(p_open, false) then
    raise exception 'Accounts stays open on your own account, so you can change this again.';
  end if;
  if coalesce(p_open, false) and p.role <> 'admin'
     and page = any (array['approvals','mail','accounts','settings','mylog','mytask','resources']) then
    raise exception 'Approvals, Send a message, Accounts, Settings, My cases, My tasks and Family resources stay with the admin role.';
  end if;
  add := array_remove(coalesce(p.access_add, '{}'), page);
  rem := array_remove(coalesce(p.access_remove, '{}'), page);
  select m.pages is not null, m.pages
    into personal, mpages
    from public.members m
   where m.id = p.member_id;
  if not found or p.role = 'admin' then
    personal := false;
  end if;
  personal := coalesce(personal, false);
  if page = 'refill' then
    select exists (
      select 1 from public.members m
       where m.id = p.member_id
         and (m.id = 'f_alahmadi' or m.name ilike '%alameera%')
    ) into alameera;
  end if;
  if personal
     and page = any (coalesce(mpages, '{}'))
     and page <> all (array['approvals','mail','accounts','settings','mylog','mytask','resources','svc']) then
    held := true;
  elsif not personal and public.app_role_has_page(p.role, p.member_id, page) then
    held := true;
  end if;
  if page = 'refill' and alameera then
    held := true;
  end if;
  if coalesce(p_open, false) then
    if not held then add := add || page; end if;
  elsif held then
    rem := rem || page;
  end if;
  update public.profiles set access_add = add, access_remove = rem where user_id = p_user;
end $$;


comment on function public.admin_set_access(uuid, text, boolean) is 'fellow-tracking-2026-12-01';


create or replace function public.config_key_open(p_key text) returns boolean
language sql stable security definer set search_path = public as $$
  select case p_key
    when 'settings' then public.app_page('home') or public.app_role() = 'admin'
    when 'access' then public.app_page('home') or public.app_role() = 'admin'
    when 'clinics' then public.app_page_any(array['schedule','clinicnew','cases','excuse','leave','slots','nurse','refill','cl','inref','intake','reports','oncall','people'])
    when 'fixed' then public.app_page_any(array['schedule'])
    when 'rosters' then public.app_page_any(array['rosters','schedule','clinicnew','consults','oncall','cases','leave','reports'])
    when 'orders' then public.app_page_any(array['consults','reports','clinicnew','oncall','rosters'])
    when 'clcover' then public.app_page_any(array['cl','oncall'])
    when 'slotPlan' then public.app_page_any(array['slots'])
    when 'slack' then public.app_page_any(array['slack'])
    when 'email' then public.app_role() = 'admin'
    when 'fellowTrack' then public.app_page_any(array['fellow','fellowleave','fellowconsult','fellowreport','fellowscreen'])
    else public.app_role() = 'admin'
  end;
$$;



revoke all on function public.app_role_has_page(text, text, text) from public, anon;

grant execute on function public.app_role_has_page(text, text, text) to authenticated;

revoke all on function public.admin_set_access(uuid, text, boolean) from public, anon;

grant execute on function public.admin_set_access(uuid, text, boolean) to authenticated;

revoke all on function public.config_key_open(text) from public, anon;

grant execute on function public.config_key_open(text) to authenticated;



-- New tables only. Resident rows stay in public.records.
create table if not exists public.fellow_leave (
  id uuid primary key,
  member_id text not null references public.members (id),
  date_from date not null,
  date_to date not null,
  leave_type text not null default '',
  notes text not null default '',
  created_by uuid default auth.uid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint fellow_leave_range check (date_to >= date_from),
  constraint fellow_leave_type_len check (char_length(leave_type) <= 80),
  constraint fellow_leave_notes_len check (char_length(notes) <= 2000)
);


create table if not exists public.fellow_consult (
  id uuid primary key,
  member_id text not null references public.members (id),
  case_date date not null,
  initials text not null default '',
  mrn3 text not null default '',
  team text not null default '',
  notes text not null default '',
  created_by uuid default auth.uid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint fellow_consult_initials check (char_length(btrim(initials)) between 1 and 20),
  constraint fellow_consult_mrn3 check (mrn3 ~ '^[0-9]{3}$'),
  constraint fellow_consult_team check (team in ('primary', 'consult')),
  constraint fellow_consult_notes_len check (char_length(notes) <= 2000)
);


create table if not exists public.fellow_report (
  id uuid primary key,
  member_id text not null references public.members (id),
  case_date date not null,
  mrn text not null default '',
  notes text not null default '',
  created_by uuid default auth.uid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint fellow_report_mrn check (char_length(btrim(mrn)) between 1 and 20),
  constraint fellow_report_notes_len check (char_length(notes) <= 2000)
);


create index if not exists fellow_leave_member_idx on public.fellow_leave (member_id);

create index if not exists fellow_leave_dates_idx on public.fellow_leave (date_from, date_to);

create index if not exists fellow_consult_member_idx on public.fellow_consult (member_id);

create index if not exists fellow_consult_date_idx on public.fellow_consult (case_date);

create index if not exists fellow_report_member_idx on public.fellow_report (member_id);

create index if not exists fellow_report_date_idx on public.fellow_report (case_date);


-- Same helper used by other tables. Created only when this database does not have it yet.
do $$
begin
  if to_regprocedure('public.touch_updated_at()') is null then
    execute $f$
      create function public.touch_updated_at() returns trigger
      language plpgsql
      set search_path = public as $b$
      begin
        new.updated_at := now();
        return new;
      end $b$
    $f$;
    execute 'revoke all on function public.touch_updated_at() from public, anon, authenticated';
  end if;
end $$;


drop trigger if exists fellow_leave_touch on public.fellow_leave;

create trigger fellow_leave_touch before update on public.fellow_leave
  for each row execute function public.touch_updated_at();

drop trigger if exists fellow_consult_touch on public.fellow_consult;

create trigger fellow_consult_touch before update on public.fellow_consult
  for each row execute function public.touch_updated_at();

drop trigger if exists fellow_report_touch on public.fellow_report;

create trigger fellow_report_touch before update on public.fellow_report
  for each row execute function public.touch_updated_at();


create or replace function public.fellow_is_fellow(p_id text) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.members m
     where m.id = p_id and m.grp = 'fellow'
  );
$$;


create or replace function public.fellow_names()
returns table (id text, name text, level text, grp text, sort int)
language sql stable security definer set search_path = public as $$
  select m.id, m.name, coalesce(m.level, ''), m.grp, coalesce(m.sort, 50)
    from public.members m
   where m.grp = 'fellow'
     and public.app_page_any(array['fellow','fellowleave','fellowconsult','fellowreport','fellowscreen']);
$$;


revoke all on function public.fellow_is_fellow(text) from public, anon;

grant execute on function public.fellow_is_fellow(text) to authenticated;

revoke all on function public.fellow_names() from public, anon;

grant execute on function public.fellow_names() to authenticated;


alter table public.fellow_leave enable row level security;

alter table public.fellow_consult enable row level security;

alter table public.fellow_report enable row level security;


revoke all on public.fellow_leave, public.fellow_consult, public.fellow_report from public, anon, authenticated;

grant select, insert, update, delete on public.fellow_leave, public.fellow_consult, public.fellow_report to authenticated;


drop policy if exists fellow_leave_read on public.fellow_leave;

create policy fellow_leave_read on public.fellow_leave
  for select to authenticated
  using ((select public.app_page('fellowleave') or public.app_page('fellow')));

drop policy if exists fellow_leave_insert on public.fellow_leave;

create policy fellow_leave_insert on public.fellow_leave
  for insert to authenticated
  with check ((select public.app_page('fellowleave')) and (select public.fellow_is_fellow(member_id)));

drop policy if exists fellow_leave_update on public.fellow_leave;

create policy fellow_leave_update on public.fellow_leave
  for update to authenticated
  using ((select public.app_page('fellowleave')))
  with check ((select public.app_page('fellowleave')) and (select public.fellow_is_fellow(member_id)));

drop policy if exists fellow_leave_delete on public.fellow_leave;

create policy fellow_leave_delete on public.fellow_leave
  for delete to authenticated
  using ((select public.app_page('fellowleave')));


drop policy if exists fellow_consult_read on public.fellow_consult;

create policy fellow_consult_read on public.fellow_consult
  for select to authenticated
  using ((select public.app_page('fellowconsult') or public.app_page('fellow')));

drop policy if exists fellow_consult_insert on public.fellow_consult;

create policy fellow_consult_insert on public.fellow_consult
  for insert to authenticated
  with check ((select public.app_page('fellowconsult')) and (select public.fellow_is_fellow(member_id)));

drop policy if exists fellow_consult_update on public.fellow_consult;

create policy fellow_consult_update on public.fellow_consult
  for update to authenticated
  using ((select public.app_page('fellowconsult')))
  with check ((select public.app_page('fellowconsult')) and (select public.fellow_is_fellow(member_id)));

drop policy if exists fellow_consult_delete on public.fellow_consult;

create policy fellow_consult_delete on public.fellow_consult
  for delete to authenticated
  using ((select public.app_page('fellowconsult')));


drop policy if exists fellow_report_read on public.fellow_report;

create policy fellow_report_read on public.fellow_report
  for select to authenticated
  using ((select public.app_page('fellowreport') or public.app_page('fellow')));

drop policy if exists fellow_report_insert on public.fellow_report;

create policy fellow_report_insert on public.fellow_report
  for insert to authenticated
  with check ((select public.app_page('fellowreport')) and (select public.fellow_is_fellow(member_id)));

drop policy if exists fellow_report_update on public.fellow_report;

create policy fellow_report_update on public.fellow_report
  for update to authenticated
  using ((select public.app_page('fellowreport')))
  with check ((select public.app_page('fellowreport')) and (select public.fellow_is_fellow(member_id)));

drop policy if exists fellow_report_delete on public.fellow_report;

create policy fellow_report_delete on public.fellow_report
  for delete to authenticated
  using ((select public.app_page('fellowreport')));


comment on table public.fellow_leave is 'Fellow leave. Not resident leave.';

comment on table public.fellow_consult is 'Fellow consultation cases. Not resident consultations.';

comment on table public.fellow_report is 'Fellow medical-report cases. Not resident reports.';


-- Monday activity swap (2026-12-01). The statements below match
-- database/2026-12-01-monday-activity-swap.sql, apart from slack_on_pres,
-- which is replaced in place above. Safe to run again.

create table if not exists public.pres_swap_log (
  id                bigserial primary key,
  at                timestamptz not null default now(),
  actor             uuid,
  mode              text not null check (mode in ('slot', 'presenter')),
  left_id           text not null,
  right_id          text not null,
  before            jsonb not null,
  after             jsonb not null,
  reminders_cleared integer not null default 0 check (reminders_cleared >= 0)
);

create index if not exists pres_swap_log_at_idx on public.pres_swap_log (at desc);

alter table public.pres_swap_log enable row level security;

revoke all on public.pres_swap_log from public, anon, authenticated;

grant select on public.pres_swap_log to authenticated;

drop policy if exists pres_swap_log_admin on public.pres_swap_log;

create policy pres_swap_log_admin on public.pres_swap_log
  for select to authenticated
  using (public.app_role() = 'admin');

comment on table public.pres_swap_log is
  'One row each time an admin swaps two Monday activities. Admin read only. The swap function is the only writer.';


create or replace function public.swap_monday_activities(
  p_left text,
  p_right text,
  p_mode text default 'slot'
) returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_mode text;
  v_first text;
  v_second text;
  a public.presentations%rowtype;
  b public.presentations%rowtype;
  tmp public.presentations%rowtype;
  v_before jsonb;
  v_after jsonb;
  v_cleared integer := 0;
  v_hold constant date := date '1900-01-01';
begin
  if auth.uid() is null or public.app_role() is distinct from 'admin' then
    raise exception 'Only the admin can swap Monday activities.' using errcode = '42501';
  end if;

  v_mode := lower(btrim(coalesce(p_mode, 'slot')));
  if v_mode not in ('slot', 'presenter') then
    raise exception 'Choose dates or presenters.';
  end if;

  p_left := btrim(coalesce(p_left, ''));
  p_right := btrim(coalesce(p_right, ''));
  if p_left = '' or p_right = '' then
    raise exception 'Choose two activities.';
  end if;
  if p_left = p_right then
    raise exception 'Choose two different activities.';
  end if;

  -- One swap at a time, so the holding date cannot be used by a second swap.
  perform pg_advisory_xact_lock(881122334);
  -- The Slack trigger sees this and stays quiet until the transaction ends.
  perform set_config('kkuh.pres_swap', '1', true);

  if p_left < p_right then
    v_first := p_left;
    v_second := p_right;
  else
    v_first := p_right;
    v_second := p_left;
  end if;

  select * into a from public.presentations where id = v_first for update;
  if not found then
    raise exception 'That activity no longer exists.';
  end if;
  select * into b from public.presentations where id = v_second for update;
  if not found then
    raise exception 'That activity no longer exists.';
  end if;
  if a.id <> p_left then
    tmp := a;
    a := b;
    b := tmp;
  end if;

  v_before := jsonb_build_object(
    'left', jsonb_build_object(
      'id', a.id, 'date', a.date,
      'startTime', to_char(a.start_time, 'HH24:MI'),
      'endTime', to_char(a.end_time, 'HH24:MI'),
      'memberId', a.member_id, 'kind', a.kind, 'topic', a.topic
    ),
    'right', jsonb_build_object(
      'id', b.id, 'date', b.date,
      'startTime', to_char(b.start_time, 'HH24:MI'),
      'endTime', to_char(b.end_time, 'HH24:MI'),
      'memberId', b.member_id, 'kind', b.kind, 'topic', b.topic
    )
  );

  if v_mode = 'slot' then
    if exists (
      select 1 from public.presentations p
       where p.date = v_hold
         and p.id <> a.id
         and p.id <> b.id
    ) then
      raise exception 'The swap could not be saved. Nothing was changed.';
    end if;

    update public.presentations
       set date = v_hold,
           start_time = time '00:00',
           end_time = time '00:01'
     where id = a.id;
    if not found then
      raise exception 'That activity no longer exists.';
    end if;

    update public.presentations
       set date = a.date,
           start_time = a.start_time,
           end_time = a.end_time
     where id = b.id;
    if not found then
      raise exception 'That activity no longer exists.';
    end if;

    update public.presentations
       set date = b.date,
           start_time = b.start_time,
           end_time = b.end_time
     where id = a.id;
    if not found then
      raise exception 'That activity no longer exists.';
    end if;

    if a.date is distinct from b.date then
      update public.records
         set data = jsonb_set(coalesce(data, '{}'::jsonb), '{date}', to_jsonb(b.date::text), true)
       where type = 'topic'
         and data ->> 'presId' = a.id;
      update public.records
         set data = jsonb_set(coalesce(data, '{}'::jsonb), '{date}', to_jsonb(a.date::text), true)
       where type = 'topic'
         and data ->> 'presId' = b.id;
    end if;
  else
    update public.presentations
       set member_id = b.member_id
     where id = a.id;
    if not found then
      raise exception 'That activity no longer exists.';
    end if;
    update public.presentations
       set member_id = a.member_id
     where id = b.id;
    if not found then
      raise exception 'That activity no longer exists.';
    end if;

    -- The old sent email names the previous presenter. Leave it in the log
    -- as skipped so it cannot block a reminder for the new presenter.
    -- Failed and already-skipped rows stay as they are. No email is sent.
    if a.member_id is distinct from b.member_id
       and to_regclass('public.reminder_sent') is not null then
      update public.reminder_sent
         set status = 'skipped',
             note = 'Presenter changed by a swap. A later reminder can use the new presenter.'
       where kind in ('supervisor_30', 'supervisor_14')
         and item in (a.id, b.id)
         and status = 'sent';
      get diagnostics v_cleared = row_count;
    end if;
  end if;

  select * into a from public.presentations where id = p_left;
  select * into b from public.presentations where id = p_right;
  v_after := jsonb_build_object(
    'mode', v_mode,
    'remindersCleared', v_cleared,
    'left', jsonb_build_object(
      'id', a.id, 'date', a.date,
      'startTime', to_char(a.start_time, 'HH24:MI'),
      'endTime', to_char(a.end_time, 'HH24:MI'),
      'memberId', a.member_id, 'kind', a.kind, 'topic', a.topic
    ),
    'right', jsonb_build_object(
      'id', b.id, 'date', b.date,
      'startTime', to_char(b.start_time, 'HH24:MI'),
      'endTime', to_char(b.end_time, 'HH24:MI'),
      'memberId', b.member_id, 'kind', b.kind, 'topic', b.topic
    )
  );

  insert into public.pres_swap_log (actor, mode, left_id, right_id, before, after, reminders_cleared)
  values (auth.uid(), v_mode, p_left, p_right, v_before, v_after, v_cleared);

  return v_after;
end $$;


comment on function public.swap_monday_activities(text, text, text) is
  'Admin only. Swaps two Monday activities in one transaction. slot exchanges date and time. presenter exchanges who presents. Does not send email.';


revoke all on function public.swap_monday_activities(text, text, text) from public, anon, authenticated;

grant execute on function public.swap_monday_activities(text, text, text) to authenticated;



-- Active pages (2026-12-01). Same statements as database/2026-12-01-active-pages.sql.
-- The definitions above stay so this file can be read from the top. The last definition wins.

-- Active pages. The owner runs this in the Supabase SQL Editor.
-- Safe to run again. One transaction. Does not send mail and does not
-- schedule or remove a job.
--
-- Unticking a page hides it for every account, including the admin.
-- Saved grants (access_add, access_remove, members.pages, and the role
-- default) are not changed. Ticking the page again restores the previous
-- access. Settings cannot be turned off.
--
-- Monday mail (send_monday_mail) and the reminder jobs
-- (send_allied_week_summary, send_supervisor_reminders, send_consultant_week_summary) are not in this
-- file. They keep sending when a page is off. phone_widget() is not
-- changed either.
--
-- Objects created:
--   function public.page_is_active(text)
--   function public.active_pages_guard()
--   trigger active_pages_guard on public.config
--   restrictive policy <table>_page_active on each page table
--     (family_resource uses select and delete policies, so the public
--     form can still send a suggestion)
-- Objects replaced (the rollback restores the previous body):
--   public.app_page(text)
--   public.config_key_open(text)
--   public.user_has_osce_access()
--   public.user_has_soe_access()
--   public.user_has_mcq_access()
--   public.presentation_visible(text)
--   public.library_can_read(text)
--   public.cl_new_counts()
--   private.cl_round_counts()
--   public.svc_view()
--   public.swap_monday_activities(text, text, text)
--   public.decide_inref(text, boolean, text)
--   public.decide_intake(text, boolean, text)
--   public.decide_panel(text, boolean, text)
--   public.cosign_decide(uuid, boolean, text)
--   public.admin_send_message(text, text, text[])
--   public.admin_set_profile(uuid, text, text)
--   public.admin_set_lock(uuid, boolean)
--   public.admin_set_trainee_access(uuid, boolean, boolean)
--   public.resources_confirm_save(text, text, text)  -- only when that table already exists
--
-- Config key activePages is { "off": ["schedule", ...] }.
-- A missing key means every page is on. Any signed-in account that is
-- not pending or locked can read it. Only the admin can write config.
-- The trigger drops "settings" from the off list.


set local lock_timeout = '3s';

set local statement_timeout = '180s';


create or replace function public.page_is_active(p_page text) returns boolean
language sql stable security definer set search_path = public as $$
  select case
    when p_page = 'settings' then true
    when coalesce(p_page, '') = '' then true
    else not exists (
      select 1
        from public.config c
       where c.key = 'activePages'
         and jsonb_typeof(c.value -> 'off') = 'array'
         and (c.value -> 'off') ? p_page
    )
  end;
$$;


comment on function public.page_is_active(text) is
  'active-pages-2026-12-01. True unless this page id is listed in config.activePages.off. Settings is always true.';


revoke all on function public.page_is_active(text) from public, anon;

grant execute on function public.page_is_active(text) to authenticated;


create or replace function public.active_pages_guard() returns trigger
language plpgsql set search_path = public, pg_temp as $$
begin
  if new.key is distinct from 'activePages' then
    return new;
  end if;
  if jsonb_typeof(new.value) is distinct from 'object'
     or jsonb_typeof(new.value -> 'off') is distinct from 'array' then
    new.value := '{"off":[]}'::jsonb;
    return new;
  end if;
  new.value := jsonb_build_object('off', coalesce((
    select jsonb_agg(distinct item)
      from jsonb_array_elements_text(new.value -> 'off') as u(item)
     where item is distinct from 'settings'
       and item <> ''
  ), '[]'::jsonb));
  return new;
end $$;


revoke all on function public.active_pages_guard() from public, anon, authenticated;


drop trigger if exists active_pages_guard on public.config;

create trigger active_pages_guard
  before insert or update of value on public.config
  for each row execute function public.active_pages_guard();


create or replace function public.app_page(p_page text) returns boolean
language plpgsql stable security definer set search_path = public as $$
declare
  ok boolean;
begin
  if not public.page_is_active(p_page) then
    return false;
  end if;
  select case
    when exists (
      select 1 from public.profiles p
       where p.user_id = auth.uid()
         and p.role = 'trainee'
         and not coalesce(p.locked, false)
    ) then
      case
        when p_page in ('osce', 'results') then false
        when p_page = 'mcq' then exists (
          select 1 from public.profiles p
           where p.user_id = auth.uid()
             and p.role = 'trainee'
             and p.has_mcq_access
             and not coalesce(p.locked, false)
        )
        else false
      end
    else exists (
      select 1 from public.profiles p
       where p.user_id = auth.uid()
         and p.role <> 'pending'
         and not coalesce(p.locked, false)
         and not (p_page = any (coalesce(p.access_remove, '{}')))
         and (
           p_page = 'home'
           or p_page = any (coalesce(p.access_add, '{}'))
           or (
             p.role <> 'admin'
             and p_page <> all (array['approvals','mail','accounts','settings','mylog','mytask','resources','svc'])
             and exists (
               select 1 from public.members m
                where m.id = p.member_id
                  and m.pages is not null
                  and p_page = any (m.pages)
             )
           )
           or (
             not exists (
               select 1 from public.members m
                where m.id = p.member_id and m.pages is not null and p.role <> 'admin'
             )
             and public.app_role_has_page(p.role, p.member_id, p_page)
           )
           or (p_page = 'refill' and exists (
                 select 1 from public.members m
                  where m.id = p.member_id and (m.id = 'f_alahmadi' or m.name ilike '%alameera%')
               ))
         )
    )
  end
  into ok;
  return coalesce(ok, false);
end $$;


create or replace function public.config_key_open(p_key text) returns boolean
language sql stable security definer set search_path = public as $$
  select case p_key
    when 'settings' then public.app_page('home') or public.app_role() = 'admin'
    when 'access' then public.app_page('home') or public.app_role() = 'admin'
    when 'clinics' then public.app_page_any(array['schedule','clinicnew','cases','excuse','leave','slots','nurse','refill','cl','inref','intake','reports','oncall','people'])
    when 'fixed' then public.app_page_any(array['schedule'])
    when 'groupTherapy' then public.app_page_any(array['schedule'])
    when 'rosters' then public.app_page_any(array['rosters','schedule','clinicnew','consults','oncall','cases','leave','reports'])
    when 'orders' then public.app_page_any(array['consults','reports','clinicnew','oncall','rosters'])
    when 'clcover' then public.app_page_any(array['cl','oncall'])
    when 'slotPlan' then public.app_page_any(array['slots'])
    when 'slack' then public.app_page_any(array['slack'])
    when 'email' then public.app_role() = 'admin'
    when 'fellowTrack' then public.app_page_any(array['fellow','fellowleave','fellowconsult','fellowreport','fellowscreen'])
    when 'activePages' then public.app_role() <> 'pending'
    else public.app_role() = 'admin'
  end;
$$;


create or replace function public.presentation_visible(p_id text) returns boolean
language sql stable security definer set search_path = public as $$
  select public.page_is_active('pres')
     and (public.app_role() = 'admin'
      or public.app_page('pres')
      or (
        public.app_page('mine')
        and exists (
          select 1 from public.records r
           where r.type = 'topic'
             and r.submitted_by = auth.uid()
             and r.data->>'presId' = p_id
        )
      ));
$$;


create or replace function public.cl_new_counts()
returns table (ym text, n bigint)
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.page_is_active('cl') then
    return;
  end if;
  if public.app_role() <> 'admin' and not public.app_page('cl') then
    return;
  end if;
  return query
    select to_char((r.data->>'date')::date, 'YYYY-MM'), count(*)
      from public.records r
     where r.type = 'cl' and r.status = 'approved'
       and coalesce(r.data->>'origin', 'new') <> 'endorsed'
       and coalesce(r.data->>'date', '') ~ '^\d{4}-\d{2}-\d{2}$'
     group by 1;
end $$;


create or replace function private.cl_round_counts()
returns table (ym text, admission bigint, consultation bigint, unspecified bigint)
language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.page_is_active('cl') then
    return;
  end if;
  if public.app_role() <> 'admin' and not public.app_page('cl') then
    return;
  end if;
  return query
    select to_char((r.data->>'date')::date, 'YYYY-MM'),
           count(*) filter (where r.data->>'round' = 'admission'),
           count(*) filter (where r.data->>'round' = 'consultation'),
           count(*) filter (where coalesce(r.data->>'round', '') not in ('admission', 'consultation'))
      from public.records r
     where r.type = 'cl' and r.status = 'approved'
       and coalesce(r.data->>'origin', 'new') <> 'endorsed'
       and coalesce(r.data->>'date', '') ~ '^\d{4}-\d{2}-\d{2}$'
     group by 1;
end $$;


create or replace function public.svc_view() returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  result jsonb;
begin
  if not public.page_is_active('svc')
     or (
       coalesce(public.app_role(), '') is distinct from 'admin'
       and not coalesce(public.app_page('svc'), false)
     ) then
    raise exception 'Service visits is closed.' using errcode = '42501';
  end if;
  select jsonb_build_object(
    'services', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', s.id, 'name', s.name, 'sort', s.sort, 'active', s.active
      ) order by s.sort, s.name)
      from public.training_services s
    ), '[]'::jsonb),
    'providers', coalesce((
      select jsonb_agg(jsonb_build_object(
        'service_id', p.service_id, 'member_id', p.member_id
      ) order by p.service_id, p.member_id)
      from public.training_service_providers p
    ), '[]'::jsonb),
    'sessions', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', x.id, 'member_id', x.member_id, 'day', x.day, 'half', x.half
      ) order by x.member_id, x.day, x.half)
      from public.provider_sessions x
    ), '[]'::jsonb),
    'visits', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', v.id,
        'member_id', v.member_id,
        'member_name', v.member_name,
        'service_id', v.service_id,
        'provider_id', v.provider_id,
        'visit_date', v.visit_date,
        'half', v.half,
        'excused_clinic', v.excused_clinic,
        'status', v.status
      ) order by v.visit_date, v.half, v.id)
      from public.resident_service_visits v
    ), '[]'::jsonb),
    'people', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', m.id,
        'name', m.name,
        'grp', m.grp,
        'level', m.level,
        'sort', m.sort,
        'phone', case when exists (
          select 1 from public.resident_service_visits v where v.member_id = m.id
        ) then m.phone else null end,
        'email', case when exists (
          select 1 from public.resident_service_visits v where v.member_id = m.id
        ) then m.email else null end
      ) order by m.name)
      from public.members m
      where (m.grp = 'resident' and m.level = 'R3')
         or m.grp = 'allied'
         or exists (select 1 from public.training_service_providers p where p.member_id = m.id)
         or exists (select 1 from public.resident_service_visits v where v.member_id = m.id)
         or exists (select 1 from public.resident_service_visits v where v.provider_id = m.id)
    ), '[]'::jsonb),
    'on_call', coalesce((
      select jsonb_agg(q.row order by q.row->>'visit_date', q.row->>'member_id')
      from (
        select distinct jsonb_build_object(
          'member_id', v.member_id,
          'visit_date', v.visit_date
        ) as row
        from public.resident_service_visits v
        join public.oncall o on o.member_id = v.member_id
        where v.member_id is not null
          and o.week_start <= (v.visit_date - extract(dow from v.visit_date)::int + 4)
          and o.week_end >= (v.visit_date - extract(dow from v.visit_date)::int)
      ) q
    ), '[]'::jsonb),
    'clinics', coalesce((
      select jsonb_agg(jsonb_build_object(
        'key', c.clinic->>'key',
        'label', concat(
          coalesce(nullif(m.short, ''), nullif(m.name, ''), '—'),
          case when coalesce(c.clinic->>'label', '') <> ''
            then ' (' || (c.clinic->>'label') || ')' else '' end,
          ' · ', coalesce(c.clinic->>'day', ''), ' ', coalesce(c.clinic->>'half', '')
        )
      ) order by c.clinic->>'key')
      from public.config cfg
      cross join lateral jsonb_array_elements(cfg.value) as c(clinic)
      left join public.members m on m.id = c.clinic->>'consultant'
      where cfg.key = 'clinics'
        and c.clinic->>'key' in (
          select v.excused_clinic from public.resident_service_visits v
        )
    ), '[]'::jsonb)
  ) into result;
  return result;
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
declare
  v_mode text;
  v_first text;
  v_second text;
  a public.presentations%rowtype;
  b public.presentations%rowtype;
  tmp public.presentations%rowtype;
  v_before jsonb;
  v_after jsonb;
  v_cleared integer := 0;
  v_hold constant date := date '1900-01-01';
begin
  if auth.uid() is null or public.app_role() is distinct from 'admin' then
    raise exception 'Only the admin can swap Monday activities.' using errcode = '42501';
  end if;
  if not public.page_is_active('pres') then
    raise exception 'Monday activities are turned off.' using errcode = '42501';
  end if;

  v_mode := lower(btrim(coalesce(p_mode, 'slot')));
  if v_mode not in ('slot', 'presenter') then
    raise exception 'Choose dates or presenters.';
  end if;

  p_left := btrim(coalesce(p_left, ''));
  p_right := btrim(coalesce(p_right, ''));
  if p_left = '' or p_right = '' then
    raise exception 'Choose two activities.';
  end if;
  if p_left = p_right then
    raise exception 'Choose two different activities.';
  end if;

  -- One swap at a time, so the holding date cannot be used by a second swap.
  perform pg_advisory_xact_lock(881122334);
  -- The Slack trigger sees this and stays quiet until the transaction ends.
  perform set_config('kkuh.pres_swap', '1', true);

  if p_left < p_right then
    v_first := p_left;
    v_second := p_right;
  else
    v_first := p_right;
    v_second := p_left;
  end if;

  select * into a from public.presentations where id = v_first for update;
  if not found then
    raise exception 'That activity no longer exists.';
  end if;
  select * into b from public.presentations where id = v_second for update;
  if not found then
    raise exception 'That activity no longer exists.';
  end if;
  if a.id <> p_left then
    tmp := a;
    a := b;
    b := tmp;
  end if;

  v_before := jsonb_build_object(
    'left', jsonb_build_object(
      'id', a.id, 'date', a.date,
      'startTime', to_char(a.start_time, 'HH24:MI'),
      'endTime', to_char(a.end_time, 'HH24:MI'),
      'memberId', a.member_id, 'kind', a.kind, 'topic', a.topic
    ),
    'right', jsonb_build_object(
      'id', b.id, 'date', b.date,
      'startTime', to_char(b.start_time, 'HH24:MI'),
      'endTime', to_char(b.end_time, 'HH24:MI'),
      'memberId', b.member_id, 'kind', b.kind, 'topic', b.topic
    )
  );

  if v_mode = 'slot' then
    if exists (
      select 1 from public.presentations p
       where p.date = v_hold
         and p.id <> a.id
         and p.id <> b.id
    ) then
      raise exception 'The swap could not be saved. Nothing was changed.';
    end if;

    update public.presentations
       set date = v_hold,
           start_time = time '00:00',
           end_time = time '00:01'
     where id = a.id;
    if not found then
      raise exception 'That activity no longer exists.';
    end if;

    update public.presentations
       set date = a.date,
           start_time = a.start_time,
           end_time = a.end_time
     where id = b.id;
    if not found then
      raise exception 'That activity no longer exists.';
    end if;

    update public.presentations
       set date = b.date,
           start_time = b.start_time,
           end_time = b.end_time
     where id = a.id;
    if not found then
      raise exception 'That activity no longer exists.';
    end if;

    if a.date is distinct from b.date then
      update public.records
         set data = jsonb_set(coalesce(data, '{}'::jsonb), '{date}', to_jsonb(b.date::text), true)
       where type = 'topic'
         and data ->> 'presId' = a.id;
      update public.records
         set data = jsonb_set(coalesce(data, '{}'::jsonb), '{date}', to_jsonb(a.date::text), true)
       where type = 'topic'
         and data ->> 'presId' = b.id;
    end if;
  else
    update public.presentations
       set member_id = b.member_id
     where id = a.id;
    if not found then
      raise exception 'That activity no longer exists.';
    end if;
    update public.presentations
       set member_id = a.member_id
     where id = b.id;
    if not found then
      raise exception 'That activity no longer exists.';
    end if;

    -- The old sent email names the previous presenter. Leave it in the log
    -- as skipped so it cannot block a reminder for the new presenter.
    -- Failed and already-skipped rows stay as they are. No email is sent.
    if a.member_id is distinct from b.member_id
       and to_regclass('public.reminder_sent') is not null then
      update public.reminder_sent
         set status = 'skipped',
             note = 'Presenter changed by a swap. A later reminder can use the new presenter.'
       where kind in ('supervisor_30', 'supervisor_14')
         and item in (a.id, b.id)
         and status = 'sent';
      get diagnostics v_cleared = row_count;
    end if;
  end if;

  select * into a from public.presentations where id = p_left;
  select * into b from public.presentations where id = p_right;
  v_after := jsonb_build_object(
    'mode', v_mode,
    'remindersCleared', v_cleared,
    'left', jsonb_build_object(
      'id', a.id, 'date', a.date,
      'startTime', to_char(a.start_time, 'HH24:MI'),
      'endTime', to_char(a.end_time, 'HH24:MI'),
      'memberId', a.member_id, 'kind', a.kind, 'topic', a.topic
    ),
    'right', jsonb_build_object(
      'id', b.id, 'date', b.date,
      'startTime', to_char(b.start_time, 'HH24:MI'),
      'endTime', to_char(b.end_time, 'HH24:MI'),
      'memberId', b.member_id, 'kind', b.kind, 'topic', b.topic
    )
  );

  insert into public.pres_swap_log (actor, mode, left_id, right_id, before, after, reminders_cleared)
  values (auth.uid(), v_mode, p_left, p_right, v_before, v_after, v_cleared);

  return v_after;
end $$;


create or replace function public.admin_set_profile(p_user uuid, p_role text, p_member text) returns void
language plpgsql security definer set search_path = public as $$
declare
  old_role text;
begin
  if public.app_role() <> 'admin' then
    raise exception 'Only the admin can change accounts.' using errcode = '42501';
  end if;
  if not public.page_is_active('accounts') then
    raise exception 'Accounts is turned off.' using errcode = '42501';
  end if;
  if p_role not in ('pending','viewer','resident','admin','fellow','consultant','rotresident','rotfellow','allied','cliniccoord','rescoord','nurse','chief','trainee') then
    raise exception 'Unknown role %', p_role;
  end if;
  if p_user = auth.uid() and p_role <> 'admin'
     and (select count(*) from public.profiles where role = 'admin') <= 1 then
    raise exception 'You are the only admin. Make someone else admin first.';
  end if;
  select role into old_role from public.profiles where user_id = p_user;
  if old_role is null then
    raise exception 'That account no longer exists.';
  end if;
  if p_role = 'trainee' then
    update public.profiles
       set role = 'trainee',
           member_id = null,
           access_add = case when old_role is distinct from 'trainee' then '{}' else access_add end,
           access_remove = case when old_role is distinct from 'trainee' then '{}' else access_remove end,
           has_mcq_access = case when old_role is distinct from 'trainee' then true else has_mcq_access end
     where user_id = p_user;
  else
    update public.profiles
       set role = p_role,
           member_id = nullif(p_member, ''),
           access_add = case when old_role is distinct from p_role then '{}' else access_add end,
           access_remove = case when old_role is distinct from p_role then '{}' else access_remove end,
           has_mcq_access = case when old_role = 'trainee' then false else has_mcq_access end
     where user_id = p_user;
  end if;
end $$;


create or replace function public.admin_set_lock(p_user uuid, p_locked boolean) returns void
language plpgsql security definer set search_path = public as $$
declare
  n int;
begin
  if public.app_role() <> 'admin' then
    raise exception 'Only the admin can lock an account.' using errcode = '42501';
  end if;
  if not public.page_is_active('accounts') then
    raise exception 'Accounts is turned off.' using errcode = '42501';
  end if;
  if p_user = auth.uid() then
    raise exception 'You cannot lock your own account.';
  end if;
  if not exists (select 1 from public.profiles where user_id = p_user) then
    raise exception 'That account no longer exists.';
  end if;
  if coalesce(p_locked, false) then
    select count(*) into n from public.profiles
     where role = 'admin' and user_id <> p_user and not coalesce(locked, false);
    if (select role from public.profiles where user_id = p_user) = 'admin' and n < 1 then
      raise exception 'That is the only admin account. Make someone else admin first.';
    end if;
  end if;
  update public.profiles set locked = coalesce(p_locked, false) where user_id = p_user;
end $$;


-- Restrictive policies sit on top of the policies already there.
-- A missing table is skipped. Members, config, and periods are left alone
-- because Settings and the pages that are still on use those rows.
-- A shared table stays readable while any page that needs it is still on.
-- Family-resource inserts stay open, so the public form can still send a row.
-- Refill rows already follow app_page inside clinic_req_can_read.
do $policies$
declare
  r record;
  pol text;
begin
  for r in
    select * from (values
      ('oncall', 'all', 'public.page_is_active(''oncall'')'),
      ('presentations', 'all', 'public.page_is_active(''pres'')'),
      ('pres_swap_log', 'all', 'public.page_is_active(''pres'')'),
      ('records', 'all', 'public.page_is_active(public.record_page(type))'),
      ('fellow_leave', 'all', 'public.page_is_active(''fellowleave'')'),
      ('fellow_consult', 'all', 'public.page_is_active(''fellowconsult'')'),
      ('fellow_report', 'all', 'public.page_is_active(''fellowreport'')'),
      ('training_services', 'all', 'public.page_is_active(''svc'')'),
      ('training_service_providers', 'all', 'public.page_is_active(''svc'')'),
      ('provider_sessions', 'all', 'public.page_is_active(''svc'')'),
      ('resident_service_visits', 'all', 'public.page_is_active(''svc'')'),
      ('profiles', 'all', 'public.page_is_active(''accounts'') or user_id = auth.uid()')
    ) as v(tbl, cmd, expr)
  loop
    if to_regclass('public.' || r.tbl) is null then
      continue;
    end if;
    pol := r.tbl || '_page_active' || case when r.cmd = 'all' then '' else '_' || r.cmd end;
    execute format('drop policy if exists %I on public.%I', pol, r.tbl);
    if r.cmd = 'all' then
      execute format(
        'create policy %I on public.%I as restrictive for all to authenticated using (%s) with check (%s)',
        pol, r.tbl, r.expr, r.expr
      );
    else
      execute format(
        'create policy %I on public.%I as restrictive for %s to authenticated using (%s)',
        pol, r.tbl, r.cmd, r.expr
      );
    end if;
  end loop;
end
$policies$;




-- ============================================================ Substance and Forensic question bank
-- NOT APPLIED. Same objects as database/2026-12-11-substance-forensic.sql.
-- The owner runs that file in the Supabase SQL Editor. An agent must not apply it.

-- NOT APPLIED. Substance and Forensic: a gated question-bank category and its saved marks.
-- Run in the Supabase SQL Editor after database/2026-11-30-perplexity-work.sql and
-- database/2026-12-01-active-pages.sql. Then run the two 2026-12-11 seed files. One transaction.
-- Does not change any existing table, policy or function. Does not send mail. No triggers.


set local lock_timeout = '3s';




-- ============================================================ Question bank Exam mode
-- NOT APPLIED. Same objects as database/2026-12-12-question-bank-exam-mode.sql.
-- The owner runs that file in the Supabase SQL Editor. An agent must not apply it.

-- NOT APPLIED. Question bank Exam mode: frozen exam attempts scored on the server.
-- Run in the Supabase SQL Editor after database/2026-12-11-substance-forensic.sql
-- (and its two seed files). One transaction. Safe to run again.
-- Does not change any existing table, policy, function or saved Practice mark.
-- No triggers, no email, no Slack, no cron.
--
-- Design
--   * mcq_exam_pool() reads the question bank tables that already exist
--     (mcq_questions, alameera_batches, perplexity_versions, substance_forensic_sets)
--     and lists only items whose answer the source confirms. It is internal:
--     no role can call it directly.
--   * mcq_exam_start() picks the items on the server, without duplicates
--     (one item per equivalence key), and freezes them, with their order, in
--     mcq_exam_items. That table has no grant and no policy: the browser never
--     reads it. Answer keys and rationales leave the database only through
--     mcq_exam_get()/mcq_exam_submit() after the attempt is submitted.
--   * mcq_exam_attempts holds one row per exam (history, scores). No keys in it.
--     Read access follows the Practice pattern: mcq_can_use_examinee().


set local lock_timeout = '3s';




-- Active pages split (2026-12-18). Same statements as database/2026-12-18-active-pages-split.sql.
-- Built from the live function bodies. The last definition wins.

-- Monthly CL Counts as its own page, Active pages scope, and hand-set month totals.
-- The owner runs this in the Supabase SQL Editor. Do not apply it from an agent.
-- One transaction. Does not send mail and does not schedule or remove a job.
-- Replayed locally on Postgres 16: schema.sql loaded, this file run again, then the
-- rollback. The second run copied the current off list into activePagesMine and
-- left settings out. A third run completed. The rollback left activePagesMine
-- and restored the previous function bodies. pg_cron and pg_net are not in that
-- local install, so those two extension lines were skipped and stubbed the same
-- way tests/ai_local_db.sh does.
-- Does not widen who can read CL case rows.
--
-- Each replaced function starts from the live definition. Personal-assistant
-- handling is unchanged: app_role_has_page still maps pa to admin, admin_set_access
-- still refuses a personal assistant changing an admin or pa account, and app_page
-- still uses not in ('admin', 'pa').
--
-- Before this file is applied the website still works, with two limits:
--   Hiding CL Round for everyone also zeroes the month counts for anyone who is
--   not the admin, because the live cl_new_counts and cl_round_counts functions
--   check only page cl. After this file, either open page is enough.
--   A hand-set total is visible to the admin only, until clCountAdjust can be read
--   by the counts page.
--
-- After this file:
--   cl and clcounts are separate. A saved role list that named cl is given clcounts
--   once, in the data step below. The functions do not keep granting clcounts just
--   because the list still names cl, so a role can keep CL Round and drop the counts.
--   The clinic coordinator default is clcounts, not cl. A saved list or name list
--   for that role swaps cl for clcounts when clcounts was not already listed.
--   CL case rows stay closed to that role.
--   The count functions return totals when cl or clcounts is open. No MRN, no case text.
--   config.clcover is readable from cl, clcounts, or oncall.
--   config.clCountAdjust is the per-month adjustment. Shown number = counted cases
--   plus that adjustment. Only an unlocked admin can write it.
--   config.activePages stays Everyone else. Once activePagesSplit.ownerExempt is
--   true, that list no longer hides pages from the owner. That key stays
--   admin-only. config.pagesSplit is a boolean every signed-in account can
--   read, so the screen stops treating CL Round as Monthly CL Counts.
--   config.activePagesMine is seeded from the current activePages.off list, without
--   settings, so the owner's own menu does not suddenly show pages that were off.
--   A later run does not overwrite activePagesMine if it already exists.
--
-- This does not replace the records policies. type = cl stays unreadable by
-- cliniccoord and rescoord.


set local lock_timeout = '3s';

set local statement_timeout = '180s';


-- Saved role defaults that name CL Round also name Monthly CL Counts, once.
-- The clinic coordinator's saved list swaps cl for clcounts. Order is kept.
-- A second run finds clcounts already present and writes the same list.
do $$
declare
  cur jsonb;
  role text;
  pages jsonb;
  ids text[];
  out text[];
  id text;
  result jsonb := '{}'::jsonb;
begin
  select value into cur from public.config where key = 'access';
  if cur is null or jsonb_typeof(cur) is distinct from 'object' then
    return;
  end if;
  for role, pages in
    select e.key, e.value from jsonb_each(cur) as e(key, value)
  loop
    if jsonb_typeof(pages) is distinct from 'array' then
      result := result || jsonb_build_object(role, pages);
      continue;
    end if;
    select coalesce(array_agg(x order by ordinality), '{}') into ids
      from jsonb_array_elements_text(pages) with ordinality as t(x, ordinality);
    out := '{}';
    if ids is not null then
      foreach id in array ids loop
        if role = 'cliniccoord' and id = 'cl' and not ('clcounts' = any (ids)) then
          id := 'clcounts';
        end if;
        if coalesce(id, '') <> '' and not (id = any (out)) then
          out := out || id;
        end if;
      end loop;
    end if;
    if role is distinct from 'cliniccoord'
       and ids is not null
       and 'cl' = any (ids)
       and not ('clcounts' = any (out)) then
      -- array_append keeps this one text element. A bare literal beside || is read as a text[] constant.
      out := array_append(out, 'clcounts');
    end if;
    result := result || jsonb_build_object(role, to_jsonb(out));
  end loop;
  if result is distinct from cur then
    update public.config set value = result where key = 'access';
  end if;
end $$;


-- Name lists. A clinic coordinator who still has only cl moves to clcounts.
-- Anyone else who has cl and not clcounts gains clcounts, once.
update public.members m
   set pages = (
     select coalesce(array_agg(x order by ord), '{}')
       from (
         select case when id = 'cl' then 'clcounts' else id end as x,
                ord
           from unnest(m.pages) with ordinality as u(id, ord)
       ) s
   )
 where m.pages is not null
   and 'cl' = any (m.pages)
   and not ('clcounts' = any (m.pages))
   and exists (
     select 1 from public.profiles p
      where p.member_id = m.id and p.role = 'cliniccoord'
   );


update public.members m
   set pages = m.pages || array['clcounts']
 where m.pages is not null
   and 'cl' = any (m.pages)
   and not ('clcounts' = any (m.pages))
   and not exists (
     select 1 from public.profiles p
      where p.member_id = m.id and p.role = 'cliniccoord'
   );


insert into public.config (key, value)
values ('activePagesSplit', '{"ownerExempt":true}'::jsonb)
on conflict (key) do update
  set value = jsonb_set(coalesce(public.config.value, '{}'::jsonb), '{ownerExempt}', 'true'::jsonb, true);


-- Every signed-in account can read this. It tells the screen that CL Round
-- and Monthly CL Counts are separate. activePagesSplit stays admin-only.
insert into public.config (key, value)
values ('pagesSplit', 'true'::jsonb)
on conflict (key) do update set value = 'true'::jsonb;


-- Copy the pages that are off for everyone into the owner's own list, once.
-- Settings is never copied. A second run leaves a list the owner has edited.
insert into public.config (key, value)
select 'activePagesMine', jsonb_build_object(
  'off',
  coalesce((
    select jsonb_agg(distinct item)
      from public.config c,
           jsonb_array_elements_text(
             case when jsonb_typeof(c.value -> 'off') = 'array' then c.value -> 'off' else '[]'::jsonb end
           ) as u(item)
     where c.key = 'activePages'
       and item is distinct from 'settings'
       and item <> ''
  ), '[]'::jsonb)
)
where not exists (select 1 from public.config where key = 'activePagesMine');


CREATE OR REPLACE FUNCTION public.app_is_pa()
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select exists (
    select 1 from public.profiles
     where user_id = auth.uid() and role = 'pa' and not coalesce(locked, false)
  );
$function$;


CREATE OR REPLACE FUNCTION public.app_role_has_page(p_role text, p_member text, p_page text)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  -- A personal assistant ('pa') has the admin's role pages.
  select case
    when n.r is null or n.r = 'pending' or coalesce(p_page, '') = '' then false
    -- Service visits is never a role default. The Access button grants it
    -- to one account. A saved config.access list cannot open it for a role.
    when p_page = 'svc' then false
    when n.r = 'trainee' then p_page = any (array['osce','results','mcq'])
    when p_page = 'home' then true
    when exists (select 1 from public.config c where c.key = 'access' and jsonb_exists(c.value, n.r)) then
      (
        p_page = any (
          select jsonb_array_elements_text(c.value -> n.r)
            from public.config c
           where c.key = 'access'
        )
        and (
          n.r = 'admin'
          or p_page <> all (array['approvals','mail','accounts','settings','mylog','mytask','resources'])
        )
        and (p_page <> 'mine' or (n.r = 'resident' and coalesce(p_member, '') <> ''))
        and (p_page <> 'queries' or n.r = 'admin' or coalesce(p_member, '') <> '')
        and (
          p_page <> 'panel'
          or n.r in ('admin', 'consultant', 'cliniccoord')
          or (n.r in ('fellow', 'resident') and coalesce(p_member, '') <> '')
        )
      )
      or (p_page = 'refill' and n.r = 'fellow' and exists (
            select 1 from public.members m
             where m.id = p_member and (m.id = 'f_alahmadi' or m.name ilike '%alameera%')
          ))
    when n.r in ('rotresident', 'rotfellow') then p_page = any (array['schedule','pres','files','places','slack','queries'])
    when n.r = 'allied' then p_page = any (array['schedule','pres','files','inref','waits','queries','places','slack'])
    when n.r = 'cliniccoord' then p_page = any (array['schedule','oncall','clcounts','files','inref','intake','waits','queries','panel','places','slack','refill'])
    when n.r = 'rescoord' then p_page = any (array['schedule','pres','oncall','leave','files','queries','places','slack'])
    when n.r = 'nurse' then p_page = any (array['schedule','nurse','refill'])
    when n.r = 'chief' then p_page = any (array['schedule','pres'])
    when n.r in ('viewer', 'resident', 'admin', 'fellow', 'consultant') then
      p_page = any (array['schedule','pres','oncall','leave','excuse','cases','cl','clcounts','clinicnew','consults','reports','cosign','inref','waits','files','places','slack','people','rosters'])
      or (p_page = 'intake' and n.r in ('admin', 'consultant'))
      or (p_page = 'panel' and (
            n.r in ('admin', 'consultant')
            or (n.r in ('fellow', 'resident') and coalesce(p_member, '') <> '')
          ))
      or (p_page = 'queries' and (n.r = 'admin' or coalesce(p_member, '') <> ''))
      or (p_page = 'mine' and n.r = 'resident' and coalesce(p_member, '') <> '')
      or (p_page = any (array['approvals','mail','accounts','settings','mylog','mytask','resources','slots']) and n.r = 'admin')
      or (p_page = 'refill' and n.r in ('admin', 'consultant'))
      or (p_page = 'nurse' and n.r = 'admin')
      or (p_page = 'refill' and n.r = 'fellow' and exists (
            select 1 from public.members m
             where m.id = p_member and (m.id = 'f_alahmadi' or m.name ilike '%alameera%')
          ))
      or (p_page = any (array['fellow','fellowleave','fellowconsult','fellowreport','fellowscreen']) and n.r = 'admin')
    else false
  end
  from (select case when p_role = 'pa' then 'admin' else p_role end as r) n;
$function$;


CREATE OR REPLACE FUNCTION public.admin_set_access(p_user uuid, p_page text, p_open boolean)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  p public.profiles;
  add text[];
  rem text[];
  page text := p_page;
  alameera boolean := false;
  personal boolean := false;
  held boolean := false;
  known text[] := array[
    'schedule','pres','oncall','leave','excuse','cases','cl','clcounts','clinicnew','consults','reports','cosign',
    'panel','inref','intake','waits','queries','files','places','slack','people','rosters','mine',
    'nurse','refill','slots','svc','approvals','mail','accounts','settings','mylog','mytask','resources','mcq',
    'fellow','fellowleave','fellowconsult','fellowreport','fellowscreen'
  ];
  mpages text[];
begin
  if page in ('book-red', 'book-dsm', 'book-dulcan') then page := 'mcq'; end if;
  if coalesce(public.app_role(), '') is distinct from 'admin' then
    raise exception 'Only the admin can change access.' using errcode = '42501';
  end if;
  if page = 'home' then
    raise exception 'Home stays open.';
  end if;
  if not (page = any (known)) then
    raise exception 'Unknown page.';
  end if;
  select * into p from public.profiles where user_id = p_user for update;
  if not found then raise exception 'That account no longer exists.'; end if;
  if public.app_is_pa() and p.role in ('admin', 'pa') then
    raise exception 'Only the owner can change this account.' using errcode = '42501';
  end if;
  if p.role = 'pending' then raise exception 'Give this account a role first.'; end if;
  if p.role = 'trainee' then
    raise exception 'A trainee keeps the OSCE and question-bank switches. Change those on the Trainee page.';
  end if;
  if page = 'mcq' and p.role in ('admin', 'pa') then
    raise exception 'The admin keeps the question bank. This does not change who can read the questions.';
  end if;
  if p_user = auth.uid() and page = 'accounts' and not coalesce(p_open, false) then
    raise exception 'Accounts stays open on your own account, so you can change this again.';
  end if;
  if coalesce(p_open, false) and p.role not in ('admin', 'pa')
     and page = any (array['approvals','mail','accounts','settings','mylog','mytask','resources']) then
    raise exception 'Approvals, Send a message, Accounts, Settings, My cases, My tasks and Family resources stay with the admin role.';
  end if;
  add := array_remove(coalesce(p.access_add, '{}'), page);
  rem := array_remove(coalesce(p.access_remove, '{}'), page);
  select m.pages is not null, m.pages
    into personal, mpages
    from public.members m
   where m.id = p.member_id;
  if not found or p.role in ('admin', 'pa') then
    personal := false;
  end if;
  personal := coalesce(personal, false);
  if page = 'refill' then
    select exists (
      select 1 from public.members m
       where m.id = p.member_id
         and (m.id = 'f_alahmadi' or m.name ilike '%alameera%')
    ) into alameera;
  end if;
  if personal
     and page = any (coalesce(mpages, '{}'))
     and page <> all (array['approvals','mail','accounts','settings','mylog','mytask','resources','svc']) then
    held := true;
  elsif not personal and public.app_role_has_page(p.role, p.member_id, page) then
    held := true;
  end if;
  if page = 'refill' and alameera then
    held := true;
  end if;
  if coalesce(p_open, false) then
    if not held then add := add || page; end if;
  elsif held then
    rem := rem || page;
  end if;
  update public.profiles set access_add = add, access_remove = rem where user_id = p_user;
end $function$;


CREATE OR REPLACE FUNCTION public.page_is_active(p_page text)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select case
    when p_page = 'settings' or coalesce(p_page, '') = '' then true
    -- The everyone-else list does not hide pages from the owner once this flag is set.
    -- Only me is not applied here, so the owner cannot lose the rows behind Settings.
    when exists (
      select 1 from public.profiles
       where user_id = auth.uid()
         and role = 'admin'
         and not coalesce(locked, false)
    ) and exists (
      select 1 from public.config c
       where c.key = 'activePagesSplit'
         and (
           case jsonb_typeof(c.value -> 'ownerExempt')
             when 'boolean' then (c.value -> 'ownerExempt') = 'true'::jsonb
             when 'string' then lower(c.value ->> 'ownerExempt') in ('true', 't', '1', 'yes')
             else false
           end
         )
    ) then true
    else not exists (
      select 1
        from public.config c
       where c.key = 'activePages'
         and jsonb_typeof(c.value -> 'off') = 'array'
         and (c.value -> 'off') ? p_page
    )
  end;
$function$;


CREATE OR REPLACE FUNCTION public.active_pages_guard()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
begin
  if new.key = 'clCountAdjust' then
    if auth.uid() is not null and not exists (
      select 1 from public.profiles
       where user_id = auth.uid() and role = 'admin' and not coalesce(locked, false)
    ) then
      raise exception 'Only the admin can change the monthly CL counts.' using errcode = '42501';
    end if;
    if jsonb_typeof(new.value) is distinct from 'object' then
      new.value := '{}'::jsonb;
      return new;
    end if;
    select coalesce(jsonb_object_agg(q.k, jsonb_build_object('admission', q.a, 'consultation', q.c)), '{}'::jsonb)
      into new.value
      from (
        select e.key as k,
               case when coalesce(e.value->>'admission', '') ~ '^-?\d{1,6}$'
                    then least(greatest((e.value->>'admission')::integer, -100000), 100000)
                    else 0 end as a,
               case when coalesce(e.value->>'consultation', '') ~ '^-?\d{1,6}$'
                    then least(greatest((e.value->>'consultation')::integer, -100000), 100000)
                    else 0 end as c
          from jsonb_each(new.value) as e
         where e.key ~ '^\d{4}-(0[1-9]|1[0-2])$'
           and jsonb_typeof(e.value) = 'object'
      ) q
     where q.a <> 0 or q.c <> 0;
    new.value := coalesce(new.value, '{}'::jsonb);
    return new;
  end if;
  if new.key = 'activePagesMine' then
    if auth.uid() is not null and not exists (
      select 1 from public.profiles
       where user_id = auth.uid() and role = 'admin' and not coalesce(locked, false)
    ) then
      raise exception 'Only the admin can change their own page list.' using errcode = '42501';
    end if;
  end if;
  if new.key is distinct from 'activePages' and new.key is distinct from 'activePagesMine' then
    return new;
  end if;
  if jsonb_typeof(new.value) is distinct from 'object'
     or jsonb_typeof(new.value -> 'off') is distinct from 'array' then
    new.value := '{"off":[]}'::jsonb;
    return new;
  end if;
  new.value := jsonb_build_object('off', coalesce((
    select jsonb_agg(distinct item)
      from jsonb_array_elements_text(new.value -> 'off') as u(item)
     where item is distinct from 'settings'
       and item <> ''
  ), '[]'::jsonb));
  return new;
end $function$;


CREATE OR REPLACE FUNCTION public.app_page(p_page text)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  ok boolean;
begin
  if not public.page_is_active(p_page) then
    return false;
  end if;
  select case
    when exists (
      select 1 from public.profiles p
       where p.user_id = auth.uid()
         and p.role = 'trainee'
         and not coalesce(p.locked, false)
    ) then
      case
        when p_page in ('osce', 'results') then false
        when p_page = 'mcq' then exists (
          select 1 from public.profiles p
           where p.user_id = auth.uid()
             and p.role = 'trainee'
             and p.has_mcq_access
             and not coalesce(p.locked, false)
        )
        else false
      end
    else exists (
      select 1 from public.profiles p
       where p.user_id = auth.uid()
         and p.role <> 'pending'
         and not coalesce(p.locked, false)
         and not (p_page = any (coalesce(p.access_remove, '{}')))
         and (
           p_page = 'home'
           or p_page = any (coalesce(p.access_add, '{}'))
           or (
             p.role not in ('admin', 'pa')
             and p_page <> all (array['approvals','mail','accounts','settings','mylog','mytask','resources','svc'])
             and exists (
               select 1 from public.members m
                where m.id = p.member_id
                  and m.pages is not null
                  and p_page = any (m.pages)
             )
           )
           or (
             not exists (
               select 1 from public.members m
                where m.id = p.member_id and m.pages is not null and p.role not in ('admin', 'pa')
             )
             and public.app_role_has_page(p.role, p.member_id, p_page)
           )
           or (p_page = 'refill' and exists (
                 select 1 from public.members m
                  where m.id = p.member_id and (m.id = 'f_alahmadi' or m.name ilike '%alameera%')
               ))
         )
    )
  end
  into ok;
  return coalesce(ok, false);
end $function$;


CREATE OR REPLACE FUNCTION public.config_key_open(p_key text)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select case p_key
    when 'settings' then public.app_page('home') or public.app_role() = 'admin'
    when 'access' then public.app_page('home') or public.app_role() = 'admin'
    when 'clinics' then public.app_page_any(array['schedule','clinicnew','cases','excuse','leave','slots','nurse','refill','cl','inref','intake','reports','oncall','people'])
    when 'fixed' then public.app_page_any(array['schedule'])
    when 'groupTherapy' then public.app_page_any(array['schedule'])
    when 'rosters' then public.app_page_any(array['rosters','schedule','clinicnew','consults','oncall','cases','leave','reports'])
    when 'orders' then public.app_page_any(array['consults','reports','clinicnew','oncall','rosters'])
    when 'clcover' then public.app_page_any(array['cl','clcounts','oncall'])
    when 'slotPlan' then public.app_page_any(array['slots'])
    when 'slack' then public.app_page_any(array['slack'])
    when 'email' then public.app_role() = 'admin'
    when 'fellowTrack' then public.app_page_any(array['fellow','fellowleave','fellowconsult','fellowreport','fellowscreen'])
    when 'activePages' then public.app_role() <> 'pending'
    when 'pagesSplit' then true
    when 'activePagesMine' then public.app_role() = 'admin'
    when 'activePagesSplit' then public.app_role() = 'admin'
    when 'clCountAdjust' then public.app_role() = 'admin' or public.app_page('cl') or public.app_page('clcounts')
    else public.app_role() = 'admin'
  end;
$function$;


CREATE OR REPLACE FUNCTION public.cl_new_counts()
 RETURNS TABLE(ym text, n bigint)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
begin
  if not public.page_is_active('cl') and not public.page_is_active('clcounts') then
    return;
  end if;
  if public.app_role() <> 'admin'
     and not public.app_page('cl')
     and not public.app_page('clcounts') then
    return;
  end if;
  return query
    select to_char((r.data->>'date')::date, 'YYYY-MM'), count(*)
      from public.records r
     where r.type = 'cl' and r.status = 'approved'
       and coalesce(r.data->>'origin', 'new') <> 'endorsed'
       and coalesce(r.data->>'date', '') ~ '^\d{4}-\d{2}-\d{2}$'
     group by 1;
end $function$;


CREATE OR REPLACE FUNCTION private.cl_round_counts()
 RETURNS TABLE(ym text, admission bigint, consultation bigint, unspecified bigint)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
  if not public.page_is_active('cl') and not public.page_is_active('clcounts') then
    return;
  end if;
  if public.app_role() <> 'admin'
     and not public.app_page('cl')
     and not public.app_page('clcounts') then
    return;
  end if;
  return query
    select to_char((r.data->>'date')::date, 'YYYY-MM'),
           count(*) filter (where r.data->>'round' = 'admission'),
           count(*) filter (where r.data->>'round' = 'consultation'),
           count(*) filter (where coalesce(r.data->>'round', '') not in ('admission', 'consultation'))
      from public.records r
     where r.type = 'cl' and r.status = 'approved'
       and coalesce(r.data->>'origin', 'new') <> 'endorsed'
       and coalesce(r.data->>'date', '') ~ '^\d{4}-\d{2}-\d{2}$'
     group by 1;
end $function$;




-- ============================================================ security hardening (2026-12-19)
-- Same rules as database/2026-12-19-security-hardening.sql.
-- Public places still go live immediately. app_role() is not replaced, so an
-- unlocked personal assistant still counts as admin.
-- The owner runs the dated file on an existing database. This section keeps a
-- fresh run of schema.sql on the same rules.


set local lock_timeout = '3s';

set local statement_timeout = '180s';


alter table public.profiles add column if not exists slack_nonce_at timestamptz;


-- The department schema has no public places, intake, clinic-request, or
-- family-resource table, so this trigger does not count those rows.
create or replace function public.public_form_throttle() returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  -- Places, intake, clinic requests, and family resources are not in this schema.
  return new;
end $$;


revoke all on function public.public_form_throttle() from public;

grant execute on function public.public_form_throttle() to anon, authenticated;


-- Co-sign: the recipient is a consultant or fellow, and not the sender.
-- Audit columns for a non-admin insert come from the session. The admin path,
-- including a personal assistant, is left as the client sent it.
create or replace function public.records_before_insert() returns trigger
language plpgsql
set search_path = public
as $$
declare
  dest text;
begin
  if new.type = 'cosign' then
    dest := coalesce(new.data ->> 'toId', '');
    if dest = '' or dest = coalesce(new.member_id, '') then
      raise exception 'Send a co-sign request to a consultant or fellow, not to yourself.'
        using errcode = '42501';
    end if;
    if not exists (
      select 1 from public.members m
       where m.id = dest and m.grp in ('consultant', 'fellow')
    ) then
      raise exception 'Send a co-sign request to a consultant or fellow, not to yourself.'
        using errcode = '42501';
    end if;
  end if;
  if auth.uid() is not null and public.app_role() is distinct from 'admin' then
    new.submitted_by := auth.uid();
    new.submitted_at := now();
    new.decided_by := null;
    new.decided_at := null;
    new.decision_note := null;
  end if;
  return new;
end $$;


revoke all on function public.records_before_insert() from public;

grant execute on function public.records_before_insert() to authenticated;


drop trigger if exists records_audit_guard on public.records;

create trigger records_audit_guard before insert on public.records
  for each row execute function public.records_before_insert();


drop policy if exists records_insert on public.records;

create policy records_insert on public.records for insert to authenticated with check (
  public.app_role() = 'admin'
  or (public.app_role() = 'resident' and status = 'pending'
      and submitted_by = auth.uid() and member_id = public.app_member()
      and public.app_page(public.record_page(type))
      and (
        type is distinct from 'cosign'
        or (
          coalesce(data ->> 'toId', '') <> ''
          and coalesce(data ->> 'toId', '') is distinct from coalesce(member_id, '')
          and exists (
            select 1 from public.members m
             where m.id = data ->> 'toId' and m.grp in ('consultant', 'fellow')
          )
        )
      ))
);


-- Fellow rows: created_by is the signed-in account. A seed with no session
-- keeps the value it supplies.
create or replace function public.fellow_stamp_creator() returns trigger
language plpgsql
set search_path = public
as $$
begin
  if auth.uid() is not null then
    new.created_by := auth.uid();
    new.created_at := now();
  end if;
  return new;
end $$;


revoke all on function public.fellow_stamp_creator() from public;

grant execute on function public.fellow_stamp_creator() to authenticated;


drop trigger if exists fellow_leave_stamp on public.fellow_leave;

create trigger fellow_leave_stamp before insert on public.fellow_leave
  for each row execute function public.fellow_stamp_creator();

drop trigger if exists fellow_consult_stamp on public.fellow_consult;

create trigger fellow_consult_stamp before insert on public.fellow_consult
  for each row execute function public.fellow_stamp_creator();

drop trigger if exists fellow_report_stamp on public.fellow_report;

create trigger fellow_report_stamp before insert on public.fellow_report
  for each row execute function public.fellow_stamp_creator();




-- ============================================================ dated clinic changes (2026-12-20)
-- Same rules as database/2026-12-20-clinic-edits.sql for the objects this file
-- already defines (the table, the helper, leave notices, who covers a clinic,
-- and the phone widget). clinics_on, the schedule email, and Slack are updated
-- in the dated file, because those functions are created by later migrations.
-- The owner runs the dated file on an existing database.


set local lock_timeout = '3s';

set local statement_timeout = '120s';



create extension if not exists btree_gist;


create table if not exists public.clinic_edits (
  id         uuid primary key default gen_random_uuid(),
  clinic_key text not null,
  date_from  date not null,
  date_to    date,
  state      text not null,
  reason     text,
  created_by uuid not null,
  created_at timestamptz not null default now(),
  constraint clinic_edits_state check (state in ('closed', 'open')),
  constraint clinic_edits_key check (char_length(btrim(clinic_key)) between 1 and 80),
  constraint clinic_edits_range check (date_to is null or date_to >= date_from),
  constraint clinic_edits_reason check (reason is null or char_length(reason) <= 200)
);


comment on table public.clinic_edits is
  'Dated open or closed change for one clinic. The weekly pattern stays the regular schedule.';


create index if not exists clinic_edits_clinic_from_idx
  on public.clinic_edits (clinic_key, date_from);


alter table public.clinic_edits drop constraint if exists clinic_edits_no_overlap;

alter table public.clinic_edits add constraint clinic_edits_no_overlap
  exclude using gist (
    clinic_key with =,
    daterange(date_from, coalesce(date_to, 'infinity'::date), '[]') with &&
  );


create or replace function public.clinic_edits_stamp()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if tg_op = 'INSERT' then
    if auth.uid() is null then
      raise exception 'Sign in to save a clinic change.' using errcode = '42501';
    end if;
    new.created_by := auth.uid();
    new.created_at := now();
  else
    new.created_by := old.created_by;
    new.created_at := old.created_at;
  end if;
  new.clinic_key := btrim(coalesce(new.clinic_key, ''));
  if new.clinic_key = '' or char_length(new.clinic_key) > 80 then
    raise exception 'Choose a clinic.';
  end if;
  if not exists (
    select 1 from public.config c, lateral jsonb_array_elements(c.value) e
     where c.key = 'clinics' and e->>'key' = new.clinic_key
  ) then
    raise exception 'Choose a clinic.';
  end if;
  if new.state is null or new.state not in ('closed', 'open') then
    raise exception 'Choose closed or open.';
  end if;
  new.reason := nullif(btrim(coalesce(new.reason, '')), '');
  if new.reason is not null and char_length(new.reason) > 200 then
    raise exception 'The reason can be at most 200 characters.';
  end if;
  if new.date_from is null then
    raise exception 'Choose a start date.';
  end if;
  if new.date_to is not null and new.date_to < new.date_from then
    raise exception 'The end date is before the start date.';
  end if;
  return new;
end $$;


drop trigger if exists clinic_edits_stamp on public.clinic_edits;

create trigger clinic_edits_stamp
  before insert or update on public.clinic_edits
  for each row execute function public.clinic_edits_stamp();


-- The change in force on that date, if any. A later start wins.
create or replace function public.clinic_edit_on(p_key text, d date)
returns table (state text, reason text, date_from date, date_to date)
language sql
stable
security definer
set search_path = public
as $$
  select s.state, coalesce(s.reason, ''), s.date_from, s.date_to
    from public.clinic_edits s
   where s.clinic_key = p_key
     and d is not null
     and s.date_from <= d
     and (s.date_to is null or d <= s.date_to)
   order by s.date_from desc, s.created_at desc
   limit 1;
$$;


-- A dated change wins. With no change, the weekly pattern's closed list is used.
create or replace function public.clinic_is_closed(p_key text, d date, p_closed jsonb)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(
    (select s.state = 'closed' from public.clinic_edit_on(p_key, d) s),
    coalesce(p_closed, '[]'::jsonb) ? coalesce(p_key, '')
  );
$$;


revoke all on function public.clinic_edits_stamp() from public, anon, authenticated;

revoke all on function public.clinic_edit_on(text, date) from public, anon, authenticated;

revoke all on function public.clinic_is_closed(text, date, jsonb) from public, anon, authenticated;


alter table public.clinic_edits enable row level security;


drop policy if exists clinic_edits_admin on public.clinic_edits;

create policy clinic_edits_admin on public.clinic_edits
  for all to authenticated
  using (public.app_role() = 'admin')
  with check (public.app_role() = 'admin');


drop policy if exists clinic_edits_read on public.clinic_edits;

create policy clinic_edits_read on public.clinic_edits
  for select to authenticated
  using ((select public.app_page_any(array[
    'schedule','clinicnew','leave','excuse','cases','slots','nurse','refill','oncall','cl'
  ])));


grant select, insert, update, delete on public.clinic_edits to authenticated;

revoke all on public.clinic_edits from anon;


create or replace function public.leave_for_my_clinic(p_member text, p_from date, p_to date) returns boolean
language plpgsql stable security definer set search_path = public as $$
declare
  d date;
  cons text;
  clinic_key text;
  period_assign jsonb;
  period_closed jsonb;
  rosters jsonb;
begin
  if public.app_role() <> 'consultant' then return false; end if;
  cons := nullif(public.app_member(), '');
  if cons is null or coalesce(p_member, '') = '' or p_from is null or p_to is null or p_to < p_from then
    return false;
  end if;
  if p_to > p_from + 400 then return false; end if;
  select c.value into rosters from public.config c where c.key = 'rosters';
  d := p_from;
  while d <= p_to loop
    if rosters is null or rosters = '{}'::jsonb
       or coalesce(rosters -> to_char(d, 'YYYY-MM'), '[]'::jsonb) ? p_member then
      period_assign := null;
      period_closed := '[]'::jsonb;
      select p.assign, coalesce(p.closed, '[]'::jsonb)
        into period_assign, period_closed
        from public.periods p
       where p.date_from <= d
       order by (p.date_to is null or p.date_to >= d) desc, p.date_from desc
       limit 1;
      if period_assign is not null then
        for clinic_key in
          select e->>'key'
            from public.config c, lateral jsonb_array_elements(c.value) e
           where c.key = 'clinics' and e->>'consultant' = cons
        loop
          if not public.clinic_is_closed(clinic_key, d, period_closed)
             and coalesce(period_assign -> clinic_key, '[]'::jsonb) ? p_member then
            return true;
          end if;
        end loop;
      end if;
    end if;
    d := d + 1;
  end loop;
  return false;
end $$;


create or replace function public.clinic_cover_ids(p_clinic text) returns text[]
language sql stable security definer set search_path = public as $$
  with today as (
    select (timezone('Asia/Riyadh', now()))::date as d
  ),
  picked as (
    select p.assign, coalesce(p.closed, '[]'::jsonb) as closed
      from public.periods p, today t
     where p.date_from <= t.d
     order by (p.date_to is null or p.date_to >= t.d) desc, p.date_from desc
     limit 1
  ),
  assigned as (
    select x.id
      from picked, today t,
           lateral jsonb_array_elements_text(coalesce(picked.assign -> p_clinic, '[]'::jsonb)) as x(id)
     where not public.clinic_is_closed(p_clinic, t.d, picked.closed)
       and public.member_active_on(x.id, t.d)
  ),
  consultant as (
    select e->>'consultant' as id
      from public.config c, lateral jsonb_array_elements(c.value) e, today t
     where c.key = 'clinics'
       and e->>'key' = p_clinic
       and public.member_active_on(e->>'consultant', t.d)
  ),
  ids as (
    select id from assigned where coalesce(id, '') <> ''
    union
    select id from consultant where coalesce(id, '') <> ''
  )
  select coalesce(array_agg(distinct id), array[]::text[]) from ids;
$$;




-- -------- email helpers and schedule functions the kept pages call --------



create or replace function public.email_cfg() returns jsonb
language sql stable security definer set search_path = public as $$
  select coalesce((select value from public.config where key = 'email'), '{}'::jsonb);
$$;


-- the Resend key lives in Supabase's vault, never in a table anyone can read
create or replace function public.resend_key() returns text
language sql stable security definer set search_path = public, vault as $$
  select decrypted_secret from vault.decrypted_secrets where name = 'resend_api_key' limit 1;
$$;


create table if not exists public.email_log (
  id         bigserial primary key,
  sent_at    timestamptz not null default now(),
  kind       text not null,
  recipient  text not null,
  subject    text,
  request_id bigint,                         -- look it up in net._http_response
  note       text
);

create index if not exists email_log_sent_idx on public.email_log (sent_at desc);

alter table public.email_log enable row level security;

drop policy if exists email_log_admin on public.email_log;

create policy email_log_admin on public.email_log for select to authenticated
  using (public.app_role() = 'admin');

grant select on public.email_log to authenticated;

revoke all on public.email_log from anon;


-- ============================================================ small helpers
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


create or replace function public.email_wrap(p_body text, p_site text) returns text
language sql immutable as $$
  select '<!doctype html><html><body style="margin:0;padding:0;background:#f4f5f7">'
      || '<div style="max-width:560px;margin:0 auto;padding:24px 20px;font-family:-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;color:#111;line-height:1.5">'
      || '<div style="font-weight:700;font-size:13px;letter-spacing:.04em;text-transform:uppercase;color:#6b7280;margin:0 0 16px">Child &amp; Adolescent Psychiatry · KKUH</div>'
      || p_body
      || '<p style="margin:24px 0 0"><a href="' || p_site || '" style="background:#1d4ed8;color:#fff;text-decoration:none;padding:10px 16px;border-radius:8px;display:inline-block">Open the hub</a></p>'
      || '<p style="margin:20px 0 0;font-size:12px;color:#9ca3af">You get this because you have an account on the department hub. Ask the admin to stop them.</p>'
      || '</div></body></html>';
$$;


-- the weekly pattern in force on a date: the latest one covering it, else the latest that started earlier
create or replace function public.period_on(d date) returns public.periods
language sql stable security definer set search_path = public as $$
  select p.* from public.periods p
   where p.date_from <= d
   order by (p.date_to is null or d <= p.date_to) desc, p.date_from desc
   limit 1;
$$;


-- Everyone who counts as being in this clinic during a month. Mirrors clinicResidents() in app.js:
-- the residents the pattern puts there on any of the month's clinic days, plus anyone who already
-- has an approved answer for it.
create or replace function public.clinic_residents(p_key text, p_month text)
returns setof text
language sql stable security definer set search_path = public as $$
  with days as (
    select dd::date as d from generate_series(
      (p_month || '-01')::date,
      ((p_month || '-01')::date + interval '1 month' - interval '1 day')::date,
      interval '1 day') dd
  ),
  cday as (
    select e.value ->> 'day' as day
      from public.config c, lateral jsonb_array_elements(c.value) e
     where c.key = 'clinics' and e.value ->> 'key' = p_key
  )
  select distinct mem.id
    from days join cday on cday.day = public.dow_short(days.d),
         lateral (select * from public.period_on(days.d)) per,
         lateral jsonb_array_elements_text(coalesce(per.assign -> p_key, '[]'::jsonb)) a(mid)
    join public.members mem on mem.id = a.mid
   where mem.grp = 'resident' and public.member_active_on(mem.id, days.d)
  union
  select distinct r.member_id
    from public.records r
   where r.type = 'clinicnew' and r.status = 'approved' and r.member_id is not null
     and r.data ->> 'clinic' = p_key
     and to_char(nullif(r.data ->> 'date', '')::date, 'YYYY-MM') = p_month;
$$;


-- Whose turn it is to take a new patient in this clinic on this date. Mirrors turnClinic() and
-- availableTurn() in app.js: fewest approved "Yes" answers first, someone who joined this month
-- starts level with the lowest of the continuing residents, anyone on approved leave is skipped,
-- and only residents the pattern actually puts in the clinic that day are considered.
create or replace function public.clinic_next(p_key text, d date, p_limit int)
returns table (member_id text, name text, score bigint)
language sql stable security definer set search_path = public as $$
  with mon as (select to_char(d, 'YYYY-MM') as m),
  pm as (
    select max(z.k) as m
      from (select jsonb_object_keys(value) k from public.config where key = 'rosters') z, mon
     where z.k < mon.m
  ),
  ordr as (
    select a.mid, a.i
      from public.config c,
           lateral jsonb_array_elements_text(coalesce(c.value -> 'clinic' -> p_key, '[]'::jsonb))
             with ordinality a(mid, i)
     where c.key = 'orders'
  ),
  cand as (
    select mem.id, mem.name, mem.sort
      from (select * from public.period_on(d)) per,
           lateral jsonb_array_elements_text(coalesce(per.assign -> p_key, '[]'::jsonb)) a(mid)
      join public.members mem on mem.id = a.mid
     where mem.grp = 'resident' and public.member_active_on(mem.id, d)
       and not exists (
         select 1 from public.records r
          where r.type = 'leave' and r.status = 'approved' and r.member_id = mem.id
            and nullif(r.data ->> 'from', '')::date <= d
            and d <= nullif(r.data ->> 'to', '')::date)
  ),
  seen as (
    select r.member_id, to_char(nullif(r.data ->> 'date', '')::date, 'YYYY-MM') as mth
      from public.records r
     where r.type = 'clinicnew' and r.status = 'approved'
       and r.data ->> 'clinic' = p_key and coalesce(r.data ->> 'saw', '') = 'Yes'
  ),
  counts as (
    select c.id, c.name, c.sort,
           (select count(*) from seen s where s.member_id = c.id and s.mth < (select m from mon)) as prev,
           (select count(*) from seen s where s.member_id = c.id and s.mth = (select m from mon)) as cur,
           case when (select m from pm) is null then true
                else exists (select 1 from public.clinic_residents(p_key, (select m from pm)) pr
                              where pr = c.id) end as cont
      from cand c
  ),
  base as (select coalesce(min(prev), 0) as b from counts where cont)
  select x.id, x.name, x.score from (
    select counts.id, counts.name, counts.sort,
           (case when counts.cont then counts.prev else (select b from base) end) + counts.cur as score,
           coalesce((select i from ordr where ordr.mid = counts.id), 999) as ord
      from counts
  ) x
  order by x.score, x.ord, x.sort, x.name
  limit greatest(p_limit, 0);
$$;


-- ============================================================ sending
create or replace function public.email_send(p_kind text, p_to text, p_subject text, p_html text) returns bigint
language plpgsql security definer set search_path = public as $$
declare k text; rid bigint;
begin
  k := public.resend_key();
  if coalesce(k, '') = '' then
    raise exception 'The Resend API key is not in the vault yet (secret name: resend_api_key).';
  end if;
  select net.http_post(
    url := 'https://api.resend.com/emails',
    headers := jsonb_build_object('Authorization', 'Bearer ' || k, 'Content-Type', 'application/json'),
    body := jsonb_build_object(
      'from', coalesce(public.email_cfg() ->> 'from', 'KKUH CAP Hub <hub@send.caprota.com>'),
      'to', jsonb_build_array(p_to),
      'subject', p_subject,
      'html', p_html)
  ) into rid;
  insert into public.email_log (kind, recipient, subject, request_id) values (p_kind, p_to, p_subject, rid);
  return rid;
end $$;


-- -------- approved case also writes the OPD new-patient row --------

-- Approved case -> Clinic new patients, automatically.
-- The owner runs this in the Supabase SQL Editor after review. Safe to run
-- again. No mail, no Slack, no jobs.
--
-- Before: approving a resident's new-case log changed only that log. The
-- admin had to tick the same patient again on Clinic new patients, and the
-- clinic turn order drifted when that was forgotten.
--
-- Now a database trigger does it in the same save as the approval, from
-- every path (Approvals page, admin edit, bulk save, SQL editor):
--   * a case becomes approved, its clinic is a new-patient clinic, and the
--     first date seen falls on that clinic's weekday ->
--     one approved "Yes" row on Clinic new patients for that resident,
--     clinic and date (source 'case', caseId = the case).
--     A "No" or pending answer already there becomes approved "Yes"; its old
--     answer is kept so it can come back. An approved "Yes" already there is
--     left alone (no duplicate).
--   * the case is un-approved, deleted, or its resident, clinic or date is
--     edited -> the row it made is removed (or the old answer restored),
--     then rebuilt if the case is still approved.
--   * an approved "Yes" entered by hand for the same resident, clinic and
--     date replaces the case's row, so a patient is counted once.
--   * nothing is written while the Clinic new patients page is turned off.
-- Rows the admin or residents entered by hand are never deleted. Only these
-- functions can set the link (source, caseId, prior); it is stripped from
-- any other write, and kept when the admin re-saves a linked Yes.
--
-- Objects created:
--   function public.case_clinicnew_release(public.records)
--   function public.case_clinicnew_unlink(uuid)
--   function public.case_clinicnew_link(public.records)
--   function public.case_clinicnew_guard()   (trigger function)
--   function public.case_to_clinicnew()      (trigger function)
--   trigger  case_clinicnew_guard on public.records (before)
--   trigger  case_to_clinicnew on public.records (after)
-- No existing object is changed. Past cases are not touched: see
-- 2026-12-06-case-to-clinic-new-backfill.sql (preview only, not run).

-- begin;

-- The link keys (source, caseId, prior) are trusted only while kkuh.case_link
-- is '1', which only these functions set, inside the same transaction.

-- Puts a case-made row back to the answer it replaced, or deletes it.
-- First day a case was seen: data.date, or the earliest of data.dates.
create or replace function public.case_first_date(d jsonb) returns text
language sql immutable set search_path = public as $$
  select coalesce(nullif(d ->> 'date', ''),
                  (select min(x) from jsonb_array_elements_text(case when jsonb_typeof(d -> 'dates') = 'array' then d -> 'dates' else '[]'::jsonb end) x))
$$;

create or replace function public.case_clinicnew_release(r public.records) returns void
language plpgsql security definer set search_path = public as $$
declare prev text := coalesce(current_setting('kkuh.case_link', true), '');
begin
  perform set_config('kkuh.case_link', '1', true);
  if r.data ? 'prior' then
    update public.records set data = r.data -> 'prior' -> 'data', status = r.data -> 'prior' ->> 'status' where id = r.id;
  else
    delete from public.records where id = r.id;
  end if;
  perform set_config('kkuh.case_link', prev, true);
end $$;

create or replace function public.case_clinicnew_unlink(p_case uuid) returns void
language plpgsql security definer set search_path = public as $$
declare r public.records;
begin
  for r in select * from public.records where type = 'clinicnew' and status = 'approved'
              and data ->> 'source' = 'case' and data ->> 'caseId' = p_case::text for update loop
    perform public.case_clinicnew_release(r);
  end loop;
end $$;

create or replace function public.case_clinicnew_link(c public.records) returns void
language plpgsql security definer set search_path = public as $$
declare
  d date;
  clinic jsonb;
  ex public.records;
  prev text;
begin
  if c.type <> 'case' or c.status <> 'approved' or c.member_id is null then return; end if;
  if not public.page_is_active('clinicnew') then return; end if;
  begin
    d := coalesce((c.data ->> 'date')::date,
                  (select min(x::date) from jsonb_array_elements_text(case when jsonb_typeof(c.data -> 'dates') = 'array' then c.data -> 'dates' else '[]'::jsonb end) x));
  exception when others then return;
  end;
  if d is null then return; end if;
  select x into clinic from public.config cf, jsonb_array_elements(case when jsonb_typeof(cf.value) = 'array' then cf.value else '[]'::jsonb end) x
   where cf.key = 'clinics' and x ->> 'key' = c.data ->> 'clinic' limit 1;
  if clinic is null or not coalesce((clinic ->> 'trackNew')::boolean, false) then return; end if;
  if clinic ->> 'day' is distinct from (array['Sun','Mon','Tue','Wed','Thu','Fri','Sat'])[extract(dow from d)::int + 1] then return; end if;

  select * into ex from public.records
   where type = 'clinicnew' and member_id = c.member_id and data ->> 'clinic' = c.data ->> 'clinic' and data ->> 'date' = d::text
   order by (status = 'approved' and data ->> 'saw' = 'Yes') desc, submitted_at
   limit 1 for update;
  if ex.id is not null and ex.status = 'approved' and ex.data ->> 'saw' = 'Yes' then return; end if;
  prev := coalesce(current_setting('kkuh.case_link', true), '');
  perform set_config('kkuh.case_link', '1', true);
  if ex.id is null then
    insert into public.records (type, member_id, status, data, submitted_by, decided_by, decided_at)
    values ('clinicnew', c.member_id, 'approved',
            jsonb_build_object('clinic', c.data ->> 'clinic', 'date', d::text, 'saw', 'Yes', 'source', 'case', 'caseId', c.id::text),
            c.submitted_by, c.decided_by, coalesce(c.decided_at, now()));
  else
    update public.records
       set status = 'approved', decided_by = c.decided_by, decided_at = coalesce(c.decided_at, now()),
           data = ex.data || jsonb_build_object('saw', 'Yes', 'source', 'case', 'caseId', c.id::text,
                                               'prior', jsonb_build_object('data', ex.data, 'status', ex.status))
     where id = ex.id;
  end if;
  perform set_config('kkuh.case_link', prev, true);
end $$;

-- Any other write to a clinicnew row: the link keys are dropped, except that
-- a linked row re-saved as the same approved Yes (Save this clinic) keeps them.
create or replace function public.case_clinicnew_guard() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.type <> 'clinicnew' or coalesce(current_setting('kkuh.case_link', true), '') = '1' then return new; end if;
  new.data := coalesce(new.data, '{}'::jsonb) - 'source' - 'caseId' - 'prior';
  if tg_op = 'UPDATE' and old.type = 'clinicnew' and old.data ? 'caseId'
     and new.status = 'approved' and new.data ->> 'saw' = 'Yes' and new.member_id is not distinct from old.member_id
     and new.data ->> 'clinic' is not distinct from old.data ->> 'clinic' and new.data ->> 'date' is not distinct from old.data ->> 'date' then
    new.data := new.data || jsonb_strip_nulls(jsonb_build_object('source', old.data -> 'source', 'caseId', old.data -> 'caseId', 'prior', old.data -> 'prior'));
  end if;
  return new;
end $$;

create or replace function public.case_to_clinicnew() returns trigger
language plpgsql security definer set search_path = public as $$
declare r public.records;
begin
  if coalesce(current_setting('kkuh.case_link', true), '') = '1' then return null; end if;
  -- A hand-entered approved Yes that is deleted or moved to another resident,
  -- clinic or day: approved cases of that day get their own row back. A No or a
  -- rejection saved on the same row is the admin's correction and is kept.
  if tg_op in ('UPDATE', 'DELETE') and old.type = 'clinicnew' and old.status = 'approved'
     and old.data ->> 'saw' = 'Yes' and not old.data ? 'caseId'
     and (tg_op = 'DELETE'
          or (new.type, new.member_id, new.data ->> 'clinic', new.data ->> 'date')
             is distinct from (old.type, old.member_id, old.data ->> 'clinic', old.data ->> 'date')) then
    for r in select * from public.records x where x.type = 'case' and x.status = 'approved'
                and x.member_id = old.member_id and x.data ->> 'clinic' = old.data ->> 'clinic'
                and public.case_first_date(x.data) = old.data ->> 'date' order by x.submitted_at loop
      perform public.case_clinicnew_link(r);
    end loop;
  end if;
  -- A hand-entered approved Yes: the case-made row for that day steps aside.
  if tg_op in ('INSERT', 'UPDATE') and new.type = 'clinicnew' and new.status = 'approved' and new.data ->> 'saw' = 'Yes'
     and not new.data ? 'caseId' then
    for r in select * from public.records x where x.type = 'clinicnew' and x.id <> new.id and x.status = 'approved'
                and x.data ? 'caseId' and x.member_id = new.member_id
                and x.data ->> 'clinic' = new.data ->> 'clinic' and x.data ->> 'date' = new.data ->> 'date' for update loop
      perform public.case_clinicnew_release(r);
    end loop;
    return null;
  end if;
  if tg_op in ('UPDATE', 'DELETE') and old.type = 'case' then
    if tg_op = 'DELETE'
       or new.type is distinct from old.type
       or new.status is distinct from old.status
       or new.member_id is distinct from old.member_id
       or new.data ->> 'clinic' is distinct from old.data ->> 'clinic'
       or new.data ->> 'date' is distinct from old.data ->> 'date'
       or new.data -> 'dates' is distinct from old.data -> 'dates' then
      if old.status = 'approved' then
        perform public.case_clinicnew_unlink(old.id);
        -- Another approved case for the same resident and clinic may have
        -- shared that row; give it its own.
        for r in select * from public.records x where x.type = 'case' and x.status = 'approved' and x.id <> old.id
                    and x.member_id = old.member_id and x.data ->> 'clinic' = old.data ->> 'clinic'
                    and public.case_first_date(x.data) = public.case_first_date(old.data) order by x.submitted_at loop
          perform public.case_clinicnew_link(r);
        end loop;
      end if;
    else
      return null;
    end if;
  end if;
  if tg_op in ('INSERT', 'UPDATE') and new.type = 'case' and new.status = 'approved' then
    perform public.case_clinicnew_link(new);
  end if;
  return null;
end $$;

revoke all on function public.case_clinicnew_release(public.records) from public, anon, authenticated;
revoke all on function public.case_clinicnew_unlink(uuid) from public, anon, authenticated;
revoke all on function public.case_clinicnew_link(public.records) from public, anon, authenticated;
revoke all on function public.case_clinicnew_guard() from public, anon, authenticated;
revoke all on function public.case_to_clinicnew() from public, anon, authenticated;

drop trigger if exists case_clinicnew_guard on public.records;
create trigger case_clinicnew_guard before insert or update on public.records
  for each row execute function public.case_clinicnew_guard();
drop trigger if exists case_to_clinicnew on public.records;
create trigger case_to_clinicnew after insert or update of status, data, member_id, type or delete on public.records
  for each row execute function public.case_to_clinicnew();

-- commit;



-- -------- send the clinic schedule to one person --------

-- Send the clinic schedule to one person: in-site inbox or email.
-- The owner runs this in the Supabase SQL Editor after review. Safe to run
-- again. Admin only. Email goes through the existing email_send() (Resend).
-- No new provider, no new secret.
--
-- Test mode: while config 'reminders' has testMode on (the default, and it
-- stays on), an email goes ONLY to the admin (reminder_admin_email()), the
-- subject starts with [TEST], and the message names the intended recipient.
-- In-site messages are not email and are delivered as normal.
-- Every attempt is written to schedule_send_log.
--
-- Objects created:
--   table    public.member_inbox
--   table    public.schedule_send_log
--   function public.schedule_send_preview(text, text, date, date)
--   function public.schedule_send(text, text, text, text, date, date)
--   function public.inbox_mark_read(uuid)
-- No existing object is changed.

-- begin;

create table if not exists public.member_inbox (
  id        uuid primary key default gen_random_uuid(),
  member_id text not null references public.members (id) on delete cascade,
  subject   text not null,
  body      jsonb not null,
  sent_by   uuid,
  sent_at   timestamptz not null default now(),
  read_at   timestamptz
);
create index if not exists member_inbox_member on public.member_inbox (member_id, sent_at desc);

create table if not exists public.schedule_send_log (
  id             bigserial primary key,
  at             timestamptz not null default now(),
  admin_uid      uuid,
  channel        text not null check (channel in ('inbox', 'email')),
  member_id      text,
  intended_email text,
  sent_to        text,
  scope          text not null,
  date_from      date not null,
  date_to        date not null,
  test_mode      boolean not null default true,
  status         text not null check (status in ('sent', 'queued', 'failed')),
  note           text,
  request_id     bigint
);
create index if not exists schedule_send_log_at on public.schedule_send_log (at desc);

alter table public.member_inbox enable row level security;
alter table public.schedule_send_log enable row level security;
revoke all on public.member_inbox from public, anon, authenticated;
revoke all on public.schedule_send_log from public, anon, authenticated;
revoke all on sequence public.schedule_send_log_id_seq from public, anon, authenticated;
grant select on public.member_inbox to authenticated;
grant select on public.schedule_send_log to authenticated;

drop policy if exists member_inbox_read on public.member_inbox;
create policy member_inbox_read on public.member_inbox for select to authenticated
  using (public.app_role() = 'admin' or (public.app_any_role() and member_id = public.app_member()));
drop policy if exists schedule_send_log_admin on public.schedule_send_log;
create policy schedule_send_log_admin on public.schedule_send_log for select to authenticated
  using (public.app_role() = 'admin');

-- Rows: one per working day, clinic and half-day in the range.
create or replace function public.schedule_send_preview(p_member text, p_scope text, p_from date, p_to date) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  d date;
  per public.periods;
  cl jsonb;
  hol jsonb;
  rows jsonb := '[]'::jsonb;
  people jsonb;
  name text;
  day text;
  txt text := '';
  html text := '';
  cur text := '';
begin
  if public.app_role() <> 'admin' then raise exception 'Only the admin can send the schedule.' using errcode = '42501'; end if;
  if p_scope not in ('own', 'department') then raise exception 'Choose own clinics or the whole department.'; end if;
  if p_from is null or p_to is null or p_to < p_from then raise exception 'Choose a date range.'; end if;
  if p_to - p_from > 55 then raise exception 'Choose 8 weeks or less.'; end if;
  select m.name into name from public.members m where m.id = p_member;
  if p_scope = 'own' and name is null then raise exception 'Choose the person for own clinics.'; end if;
  select coalesce(c.value -> 'holidays', '[]'::jsonb) into hol from public.config c where c.key = 'settings';
  for d in select generate_series(p_from, p_to, interval '1 day')::date loop
    if extract(dow from d) in (5, 6) then continue; end if;
    if exists (select 1 from jsonb_array_elements(coalesce(hol, '[]'::jsonb)) h where h ->> 'date' = d::text) then continue; end if;
    day := (array['Sun','Mon','Tue','Wed','Thu','Fri','Sat'])[extract(dow from d)::int + 1];
    select * into per from public.periods p where p.date_from <= d
     order by (p.date_to is null or d <= p.date_to) desc, p.date_from desc, p.id desc limit 1;
    if per.id is null then continue; end if;
    for cl in select x from public.config c, jsonb_array_elements(c.value) x
               where c.key = 'clinics' and x ->> 'day' = day order by x ->> 'half', x ->> 'key' loop
      if coalesce(per.closed, '[]'::jsonb) ? (cl ->> 'key') then continue; end if;
      select coalesce(jsonb_agg(m.name order by m.sort, m.name), '[]'::jsonb) into people
        from jsonb_array_elements_text(coalesce(per.assign -> (cl ->> 'key'), '[]'::jsonb)) a(id)
        join public.members m on m.id = a.id
       where coalesce(public.member_active_on(m.id, d), false)
         and not exists (select 1 from public.records r where r.type = 'leave' and r.status = 'approved' and r.member_id = m.id
                          and d between (r.data ->> 'from')::date and coalesce((r.data ->> 'to')::date, (r.data ->> 'from')::date))
         and not exists (select 1 from public.fellow_leave f where f.member_id = m.id and d between f.date_from and f.date_to);
      if p_scope = 'own' and cl ->> 'consultant' is distinct from p_member
         and not coalesce(per.assign -> (cl ->> 'key'), '[]'::jsonb) ? p_member then continue; end if;
      rows := rows || jsonb_build_array(jsonb_build_object('date', d, 'day', day, 'half', cl ->> 'half', 'clinic', cl ->> 'key',
        'label', coalesce(cl ->> 'label', ''), 'consultant', (select coalesce(nullif(m.short, ''), m.name) from public.members m where m.id = cl ->> 'consultant'),
        'people', people));
    end loop;
  end loop;
  for cl in select * from jsonb_array_elements(rows) loop
    if cl ->> 'date' <> cur then
      cur := cl ->> 'date';
      txt := txt || E'\n' || (cl ->> 'day') || ' ' || cur || E'\n';
      html := html || '<h3 style="margin:14px 0 4px;font-size:15px">' || public.h((cl ->> 'day') || ' ' || cur) || '</h3>';
    end if;
    txt := txt || '  ' || (cl ->> 'half') || '  ' || coalesce(cl ->> 'consultant', '') || coalesce(nullif(' (' || (cl ->> 'label') || ')', ' ()'), '')
               || ': ' || coalesce((select string_agg(x, ', ') from jsonb_array_elements_text(cl -> 'people') x), '—') || E'\n';
    html := html || '<p style="margin:0 0 4px">' || public.h((cl ->> 'half') || ' · ' || coalesce(cl ->> 'consultant', '')
               || coalesce(nullif(' (' || (cl ->> 'label') || ')', ' ()'), '') || ': '
               || coalesce((select string_agg(x, ', ') from jsonb_array_elements_text(cl -> 'people') x), '—')) || '</p>';
  end loop;
  return jsonb_build_object(
    'subject', 'Clinic schedule ' || to_char(p_from, 'DD Mon') || ' – ' || to_char(p_to, 'DD Mon YYYY') || case when p_scope = 'own' then ' · ' || name else '' end,
    'scope', p_scope, 'from', p_from, 'to', p_to, 'member', p_member, 'rows', rows,
    'text', case when rows = '[]'::jsonb then 'No clinics in this range.' else ltrim(txt, E'\n') end,
    'html', case when rows = '[]'::jsonb then '<p>No clinics in this range.</p>' else html end);
end $$;

-- p_channel 'inbox' needs a member with an active account. 'email' uses
-- p_email if given, otherwise the member's email.
create or replace function public.schedule_send(p_channel text, p_member text, p_email text, p_scope text, p_from date, p_to date) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  pv jsonb;
  v_test boolean := public.reminder_test_mode();
  v_to text;
  v_intended text;
  v_name text;
  v_subject text;
  v_html text;
  v_site text;
  rid bigint;
  v_err text;
begin
  if public.app_role() <> 'admin' then raise exception 'Only the admin can send the schedule.' using errcode = '42501'; end if;
  if not public.page_is_active('schedule') then raise exception 'The Clinic schedule page is turned off.' using errcode = '42501'; end if;
  if p_channel not in ('inbox', 'email') then raise exception 'Choose in-site or email.'; end if;
  pv := public.schedule_send_preview(p_member, p_scope, p_from, p_to);
  select m.name into v_name from public.members m where m.id = p_member;

  if p_channel = 'inbox' then
    if v_name is null or not exists (select 1 from public.profiles p where p.member_id = p_member and p.role not in ('pending')
                                                                      and coalesce(p.locked, false) = false) then
      raise exception 'That person has no active account. Send by email instead.';
    end if;
    insert into public.member_inbox (member_id, subject, body, sent_by)
    values (p_member, pv ->> 'subject', jsonb_build_object('kind', 'schedule', 'text', pv ->> 'text', 'rows', pv -> 'rows'), auth.uid());
    insert into public.schedule_send_log (admin_uid, channel, member_id, sent_to, scope, date_from, date_to, test_mode, status)
    values (auth.uid(), 'inbox', p_member, 'inbox', p_scope, p_from, p_to, v_test, 'sent');
    return jsonb_build_object('channel', 'inbox', 'sentTo', v_name, 'test', false);
  end if;

  v_intended := lower(btrim(coalesce(nullif(btrim(p_email), ''),
    (select coalesce(nullif(btrim(m.email), ''), (select nullif(btrim(p.email), '') from public.profiles p where p.member_id = m.id limit 1))
       from public.members m where m.id = p_member), '')));
  if v_intended = '' or v_intended !~ '^[^\s@]+@[^\s@]+\.[^\s@]+$' then raise exception 'Write a valid email address.'; end if;
  v_subject := left(pv ->> 'subject', 170);
  v_html := pv ->> 'html';
  if v_test then
    v_to := public.reminder_admin_email();
    if coalesce(v_to, '') = '' then
      insert into public.schedule_send_log (admin_uid, channel, member_id, intended_email, scope, date_from, date_to, test_mode, status, note)
      values (auth.uid(), 'email', p_member, v_intended, p_scope, p_from, p_to, true, 'failed', 'test mode is on and the admin has no email');
      raise exception 'Test mode is on and the admin account has no email.';
    end if;
    v_subject := '[TEST] ' || v_subject;
    v_html := '<p style="margin:0 0 14px;padding:8px 10px;background:#fbeac6;border-radius:8px"><b>Test mode.</b> This message would have gone to '
      || public.h(coalesce(v_name, 'the recipient')) || ' &lt;' || public.h(v_intended) || '&gt;.</p>' || v_html;
  else
    if coalesce((public.email_cfg() ->> 'on')::boolean, false) is not true then raise exception 'Email is switched off.'; end if;
    v_to := v_intended;
  end if;
  v_site := coalesce(public.email_cfg() ->> 'site', 'https://kkuh-cap-hub.netlify.app');
  begin
    rid := public.email_send('schedule', v_to, v_subject, public.email_wrap(v_html, v_site));
  exception when others then
    v_err := sqlerrm;
  end;
  insert into public.schedule_send_log (admin_uid, channel, member_id, intended_email, sent_to, scope, date_from, date_to, test_mode, status, note, request_id)
  values (auth.uid(), 'email', p_member, v_intended, v_to, p_scope, p_from, p_to, v_test,
          case when v_err is null then 'queued' else 'failed' end, left(v_err, 300), rid);
  if v_err is not null then
    return jsonb_build_object('channel', 'email', 'error', v_err, 'test', v_test);
  end if;
  return jsonb_build_object('channel', 'email', 'sentTo', v_to, 'intended', v_intended, 'test', v_test, 'queued', true, 'requestId', rid);
end $$;

create or replace function public.inbox_mark_read(p_id uuid) returns void
language sql security definer set search_path = public as $$
  update public.member_inbox set read_at = coalesce(read_at, now())
   where id = p_id and member_id = public.app_member() and public.app_role() <> 'pending';
$$;

revoke all on function public.schedule_send_preview(text, text, date, date) from public, anon;
revoke all on function public.schedule_send(text, text, text, text, date, date) from public, anon;
revoke all on function public.inbox_mark_read(uuid) from public, anon;
grant execute on function public.schedule_send_preview(text, text, date, date) to authenticated;
grant execute on function public.schedule_send(text, text, text, text, date, date) to authenticated;
grant execute on function public.inbox_mark_read(uuid) to authenticated;

-- commit;



-- -------- clinics_on and the schedule preview that uses clinic_edits (PR #68) --------


create or replace function public.clinics_on(d date)
returns table (clinic_key text, half text, consultant text, label text, new_slots int, closed boolean, people text)
language sql stable security definer set search_path = public as $$
  with per as (select * from public.period_on(d)),
  cl as (
    select e.value ->> 'key' as clinic_key, e.value ->> 'half' as half,
           e.value ->> 'consultant' as consultant_id, coalesce(e.value ->> 'label', '') as label,
           case when coalesce((e.value ->> 'trackNew'), 'false')::boolean
                then coalesce((e.value ->> 'newSlots')::int,
                              case when coalesce(e.value ->> 'label', '') = 'New' then 2 else 1 end)
                else 0 end as new_slots
      from public.config c, lateral jsonb_array_elements(c.value) e
     where c.key = 'clinics' and e.value ->> 'day' = public.dow_short(d)
       and (case when coalesce(e.value ->> 'from', '') ~ '^\d{4}-\d{2}-\d{2}$' then (e.value ->> 'from')::date <= d else true end)
  )
  select cl.clinic_key,
         cl.half,
         coalesce(cm.short, cm.name, '—') as consultant,
         cl.label,
         cl.new_slots,
         public.clinic_is_closed(cl.clinic_key, d, coalesce((select per.closed from per), '[]'::jsonb)) as closed,
         coalesce((
           select string_agg(m.name || coalesce(' (' || m.level || ')', ''), ', ' order by m.sort, m.name)
             from per, lateral jsonb_array_elements_text(coalesce(per.assign -> cl.clinic_key, '[]'::jsonb)) a(mid)
             join public.members m on m.id = a.mid
            where public.member_active_on(m.id, d)
         ), '') as people
    from cl left join public.members cm on cm.id = cl.consultant_id
   order by cl.half, 3;
$$;


create or replace function public.schedule_send_preview(p_member text, p_scope text, p_from date, p_to date) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  d date;
  per public.periods;
  cl jsonb;
  hol jsonb;
  rows jsonb := '[]'::jsonb;
  people jsonb;
  name text;
  day text;
  txt text := '';
  html text := '';
  cur text := '';
begin
  if public.app_role() <> 'admin' then raise exception 'Only the admin can send the schedule.' using errcode = '42501'; end if;
  if p_scope not in ('own', 'department') then raise exception 'Choose own clinics or the whole department.'; end if;
  if p_from is null or p_to is null or p_to < p_from then raise exception 'Choose a date range.'; end if;
  if p_to - p_from > 55 then raise exception 'Choose 8 weeks or less.'; end if;
  select m.name into name from public.members m where m.id = p_member;
  if p_scope = 'own' and name is null then raise exception 'Choose the person for own clinics.'; end if;
  select coalesce(c.value -> 'holidays', '[]'::jsonb) into hol from public.config c where c.key = 'settings';
  for d in select generate_series(p_from, p_to, interval '1 day')::date loop
    if extract(dow from d) in (5, 6) then continue; end if;
    if exists (select 1 from jsonb_array_elements(coalesce(hol, '[]'::jsonb)) h where h ->> 'date' = d::text) then continue; end if;
    day := (array['Sun','Mon','Tue','Wed','Thu','Fri','Sat'])[extract(dow from d)::int + 1];
    select * into per from public.periods p where p.date_from <= d
     order by (p.date_to is null or d <= p.date_to) desc, p.date_from desc, p.id desc limit 1;
    if per.id is null then continue; end if;
    for cl in select x from public.config c, jsonb_array_elements(c.value) x
               where c.key = 'clinics' and x ->> 'day' = day order by x ->> 'half', x ->> 'key' loop
      if coalesce(cl ->> 'from', '') ~ '^\d{4}-\d{2}-\d{2}$' and (cl ->> 'from') > d::text then continue; end if;
      if p_scope = 'own' and cl ->> 'consultant' is distinct from p_member
         and not coalesce(per.assign -> (cl ->> 'key'), '[]'::jsonb) ? p_member then continue; end if;
      if public.clinic_is_closed(cl ->> 'key', d, coalesce(per.closed, '[]'::jsonb)) then
        rows := rows || jsonb_build_array(jsonb_build_object(
          'date', d, 'day', day, 'half', cl ->> 'half', 'clinic', cl ->> 'key',
          'label', coalesce(cl ->> 'label', ''),
          'consultant', (select coalesce(nullif(m.short, ''), m.name) from public.members m where m.id = cl ->> 'consultant'),
          'people', '[]'::jsonb, 'closed', true,
          'note', coalesce((select case when e.date_to is null then 'Closed until further notice'
                                        else 'Closed through ' || to_char(e.date_to, 'DD/MM/YYYY') end
                                 || case when coalesce(e.reason, '') <> '' then ' · ' || e.reason else '' end
                            from public.clinic_edit_on(cl ->> 'key', d) e), 'Closed')));
        continue;
      end if;
      select coalesce(jsonb_agg(m.name order by m.sort, m.name), '[]'::jsonb) into people
        from jsonb_array_elements_text(coalesce(per.assign -> (cl ->> 'key'), '[]'::jsonb)) a(id)
        join public.members m on m.id = a.id
       where coalesce(public.member_active_on(m.id, d), false)
         and not exists (select 1 from public.records r where r.type = 'leave' and r.status = 'approved' and r.member_id = m.id
                          and d between (r.data ->> 'from')::date and coalesce((r.data ->> 'to')::date, (r.data ->> 'from')::date))
         and not exists (select 1 from public.fellow_leave f where f.member_id = m.id and d between f.date_from and f.date_to);
      rows := rows || jsonb_build_array(jsonb_build_object('date', d, 'day', day, 'half', cl ->> 'half', 'clinic', cl ->> 'key',
        'closed', false, 'note', '',
        'label', coalesce(cl ->> 'label', ''), 'consultant', (select coalesce(nullif(m.short, ''), m.name) from public.members m where m.id = cl ->> 'consultant'),
        'people', people));
    end loop;
  end loop;
  for cl in select * from jsonb_array_elements(rows) loop
    if cl ->> 'date' <> cur then
      cur := cl ->> 'date';
      txt := txt || E'\n' || (cl ->> 'day') || ' ' || cur || E'\n';
      html := html || '<h3 style="margin:14px 0 4px;font-size:15px">' || public.h((cl ->> 'day') || ' ' || cur) || '</h3>';
    end if;
    if coalesce((cl ->> 'closed')::boolean, false) then
      txt := txt || '  ' || (cl ->> 'half') || '  ' || coalesce(cl ->> 'consultant', '') || coalesce(nullif(' (' || (cl ->> 'label') || ')', ' ()'), '')
                 || ': ' || coalesce(cl ->> 'note', 'Closed') || E'\n';
      html := html || '<p style="margin:0 0 4px">' || public.h((cl ->> 'half') || ' · ' || coalesce(cl ->> 'consultant', '')
                 || coalesce(nullif(' (' || (cl ->> 'label') || ')', ' ()'), '') || ': ' || coalesce(cl ->> 'note', 'Closed')) || '</p>';
    else
      txt := txt || '  ' || (cl ->> 'half') || '  ' || coalesce(cl ->> 'consultant', '') || coalesce(nullif(' (' || (cl ->> 'label') || ')', ' ()'), '')
                 || ': ' || coalesce((select string_agg(x, ', ') from jsonb_array_elements_text(cl -> 'people') x), '—') || E'\n';
      html := html || '<p style="margin:0 0 4px">' || public.h((cl ->> 'half') || ' · ' || coalesce(cl ->> 'consultant', '')
                 || coalesce(nullif(' (' || (cl ->> 'label') || ')', ' ()'), '') || ': '
                 || coalesce((select string_agg(x, ', ') from jsonb_array_elements_text(cl -> 'people') x), '—')) || '</p>';
    end if;
  end loop;
  return jsonb_build_object(
    'subject', 'Clinic schedule ' || to_char(p_from, 'DD Mon') || ' – ' || to_char(p_to, 'DD Mon YYYY') || case when p_scope = 'own' then ' · ' || name else '' end,
    'scope', p_scope, 'from', p_from, 'to', p_to, 'member', p_member, 'rows', rows,
    'text', case when rows = '[]'::jsonb then 'No clinics in this range.' else ltrim(txt, E'\n') end,
    'html', case when rows = '[]'::jsonb then '<p>No clinics in this range.</p>' else html end);
end $$;


create or replace function public.digest_html(d date, p_member text, p_name text) returns text
language plpgsql stable security definer set search_path = public as $$
declare
  site text := coalesce(public.email_cfg() ->> 'site', 'https://kkuh-cap-hub.netlify.app');
  body text := '';
  holiday text;
  clinics text;
  oncall_line text;
  leave_line text;
  mon text;
begin
  select e.value ->> 'label' into holiday
    from public.config c, lateral jsonb_array_elements(coalesce(c.value -> 'holidays', '[]'::jsonb)) e
   where c.key = 'settings' and e.value ->> 'date' = d::text limit 1;

  -- a session with no clinic still has something in it (academic activity, CL rounds): say so
  select string_agg(x.line, '' order by x.hf) into clinics from (
    select hf,
      '<li style="margin:0 0 6px"><b>' || case when hf = 'AM' then 'Morning' else 'Afternoon' end || '</b> · '
      || coalesce(
           (select string_agg(public.h(c.consultant)
                              || case when c.label <> '' then ' (' || public.h(c.label) || ')' else '' end
                              || case when c.closed then ' — <i>' || public.h(coalesce((
                  select case when e.date_to is null then 'Closed until further notice'
                              else 'Closed through ' || to_char(e.date_to, 'DD/MM/YYYY') end
                      || case when coalesce(e.reason, '') <> '' then ' · ' || e.reason else '' end
                    from public.clinic_edit_on(c.clinic_key, d) e), 'Closed')) || '</i>'
                                      when c.people = '' then ' — <i>no one assigned</i>'
                                      else '<br>' || public.h(c.people) end
                              || case when c.closed or c.new_slots < 1 or t.who is null then ''
                                      else '<br><span style="display:inline-block;margin-top:3px;background:#fef3c7;'
                                           || 'border-left:3px solid #d97706;padding:3px 8px;border-radius:3px">'
                                           || 'New patient' || case when c.new_slots > 1 then 's' else '' end
                                           || ': ' || t.who || '</span>' end
                              , '<br>' order by c.consultant)
              from public.clinics_on(d) c
              left join lateral (
                select string_agg('<b>' || public.h(n.name) || '</b>', ', ') as who
                  from public.clinic_next(c.clinic_key, d, c.new_slots) n
              ) t on true
             where c.half = hf),
           (select public.h(f.value ->> (public.dow_short(d) || ' ' || hf))
              from public.config f where f.key = 'fixed' and f.value ? (public.dow_short(d) || ' ' || hf)),
           '<i>Nothing scheduled</i>')
      || '</li>' as line
      from unnest(array['AM', 'PM']) hf
  ) x;

  select m.name || coalesce(' · ' || m.phone, '')
         || case when p_member is not null and o.member_id = p_member then ' (that''s you)' else '' end
    into oncall_line
    from public.oncall o join public.members m on m.id = o.member_id
   where o.week_start <= d and d <= o.week_end limit 1;

  select string_agg(m.name, ', ' order by m.name) into leave_line
    from public.records r join public.members m on m.id = r.member_id
   where r.type = 'leave' and r.status = 'approved'
     and nullif(r.data ->> 'from', '')::date <= d and d <= nullif(r.data ->> 'to', '')::date;

  body := '<p style="margin:0 0 4px;font-size:15px">Good morning' ||
          case when p_name is null then '' else ' ' || public.h(split_part(p_name, ' ', 1)) end || ',</p>' ||
          '<p style="margin:0 0 18px;color:#555">' || public.h(public.pretty_date(d)) ||
          case when holiday is null then '' else ' · <b>' || public.h(holiday) || '</b>' end || '</p>';

  -- Monday leads with the academic programme; Sunday gives a day's notice of it
  if extract(dow from d) = 1 then
    mon := public.monday_html(d, p_member);
    if mon <> '' then
      body := body || '<h3 style="margin:0 0 6px;font-size:15px">Today''s Monday activities</h3><ul style="margin:0 0 18px;padding-left:18px">' || mon || '</ul>';
    end if;
  elsif extract(dow from d) = 0 then
    mon := public.monday_html(d + 1, p_member);
    if mon <> '' then
      body := body || '<h3 style="margin:0 0 6px;font-size:15px">Tomorrow — Monday activities</h3><ul style="margin:0 0 18px;padding-left:18px">' || mon || '</ul>';
    end if;
  end if;

  body := body || '<h3 style="margin:0 0 6px;font-size:15px">Today</h3>'
       || '<ul style="margin:0 0 18px;padding-left:18px">' || coalesce(clinics, '') || '</ul>';

  body := body || '<h3 style="margin:0 0 6px;font-size:15px">Consult call this week</h3><p style="margin:0 0 18px">'
       || coalesce(public.h(oncall_line), '<span style="color:#555">Nobody listed for this week.</span>') || '</p>';

  if leave_line is not null then
    body := body || '<h3 style="margin:0 0 6px;font-size:15px">On leave today</h3><p style="margin:0 0 18px">' || public.h(leave_line) || '</p>';
  end if;

  return public.email_wrap(body, site);
end $$;


-- -------- service visit emails --------

-- Send one week of Service visits to one person: in-site inbox or email.
-- The owner runs this in the Supabase SQL Editor after review. Safe to run
-- again. Admin only (app_role() = 'admin'; a personal assistant counts as
-- admin there). Needs database/2026-12-05-schedule-send.sql first: it reuses
-- member_inbox and schedule_send_log, and the existing email_send() (Resend).
-- No new provider, no new secret, no new table, no change to an existing object.
--
-- Test mode: while config 'reminders' has testMode on (the default, and it
-- stays on), an email goes ONLY to the admin (reminder_admin_email()), the
-- subject starts with [TEST], and the message names the intended recipient.
-- In-site messages are not email and are delivered as normal.
-- Every attempt is written to schedule_send_log with scope 'service_visits'.
--
-- Objects created (the clinic-schedule functions are not touched):
--   function public.service_visits_send_preview(date, text)
--   function public.service_visits_send(text, text, text, date, text)

-- begin;

-- One week (Sunday to Thursday) of visits, cancelled ones left out. p_week is
-- any date in that week. p_filter is empty (everyone) or one resident or provider.
create or replace function public.service_visits_send_preview(p_week date, p_filter text default null) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  v_start date;
  v_end date;
  v_filter text := nullif(btrim(p_filter), '');
  v_name text;
  r record;
  rows jsonb := '[]'::jsonb;
  txt text := '';
  html text := '';
  cur date;
  day text;
begin
  if public.app_role() <> 'admin' then raise exception 'Only the admin can send the schedule.' using errcode = '42501'; end if;
  if not public.page_is_active('svc') then raise exception 'The Service visits page is turned off.' using errcode = '42501'; end if;
  if p_week is null then raise exception 'Choose the week.'; end if;
  v_start := p_week - extract(dow from p_week)::int;
  v_end := v_start + 4;
  if v_filter is not null then
    select m.name into v_name from public.members m where m.id = v_filter;
    if v_name is null then raise exception 'Choose a resident or provider from the list.'; end if;
  end if;
  for r in
    select v.visit_date as d, v.half, v.status,
           coalesce(ts.name, 'Service') as service,
           coalesce(rm.name, nullif(btrim(v.member_name), ''), 'Former resident') as resident,
           pm.name as provider,
           coalesce((select coalesce(nullif(cm.short, ''), cm.name) || coalesce(nullif(' (' || (x ->> 'label') || ')', ' ()'), '') || ' · ' || (x ->> 'day') || ' ' || (x ->> 'half')
                       from public.config c
                       cross join lateral jsonb_array_elements(c.value) x
                       left join public.members cm on cm.id = x ->> 'consultant'
                      where c.key = 'clinics' and x ->> 'key' = v.excused_clinic limit 1), v.excused_clinic) as clinic
      from public.resident_service_visits v
      left join public.training_services ts on ts.id = v.service_id
      left join public.members rm on rm.id = v.member_id
      left join public.members pm on pm.id = v.provider_id
     where v.visit_date between v_start and v_end
       and v.status <> 'cancelled'
       and (v_filter is null or v.member_id = v_filter or v.provider_id = v_filter)
     order by v.visit_date, v.half, 5
  loop
    day := (array['Sun','Mon','Tue','Wed','Thu','Fri','Sat'])[extract(dow from r.d)::int + 1];
    rows := rows || jsonb_build_array(jsonb_build_object('date', r.d, 'day', day, 'half', r.half, 'service', r.service,
      'resident', r.resident, 'provider', coalesce(r.provider, ''), 'clinic', coalesce(r.clinic, ''), 'status', r.status));
    if cur is distinct from r.d then
      cur := r.d;
      txt := txt || E'\n' || day || ' ' || r.d::text || E'\n';
      html := html || '<h3 style="margin:14px 0 4px;font-size:15px">' || public.h(day || ' ' || r.d::text) || '</h3>';
    end if;
    txt := txt || '  ' || r.half || '  ' || r.service || ': ' || r.resident
               || coalesce(nullif(' with ' || coalesce(r.provider, ''), ' with '), '')
               || coalesce(nullif(' (excused from ' || coalesce(r.clinic, '') || ')', ' (excused from )'), '')
               || case when r.status = 'done' then ' [done]' else '' end || E'\n';
    html := html || '<p style="margin:0 0 4px">' || public.h(r.half || ' · ' || r.service || ': ' || r.resident
               || coalesce(nullif(' with ' || coalesce(r.provider, ''), ' with '), '')
               || coalesce(nullif(' (excused from ' || coalesce(r.clinic, '') || ')', ' (excused from )'), '')
               || case when r.status = 'done' then ' [done]' else '' end) || '</p>';
  end loop;
  return jsonb_build_object(
    'subject', 'Service visits ' || to_char(v_start, 'DD Mon') || ' – ' || to_char(v_end, 'DD Mon YYYY') || case when v_name is not null then ' · ' || v_name else '' end,
    'kind', 'service_visits', 'from', v_start, 'to', v_end, 'filter', v_filter, 'rows', rows,
    'text', case when rows = '[]'::jsonb then 'No service visits in this week.' else ltrim(txt, E'\n') end,
    'html', case when rows = '[]'::jsonb then '<p>No service visits in this week.</p>' else html end);
end $$;

-- p_channel 'inbox' needs a member with an active account. 'email' uses
-- p_email if given, otherwise the member's email. Same rules as schedule_send().
create or replace function public.service_visits_send(p_channel text, p_member text, p_email text, p_week date, p_filter text default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  pv jsonb;
  v_test boolean := public.reminder_test_mode();
  v_to text;
  v_intended text;
  v_name text;
  v_subject text;
  v_html text;
  v_site text;
  v_from date;
  v_end date;
  rid bigint;
  v_err text;
begin
  if public.app_role() <> 'admin' then raise exception 'Only the admin can send the schedule.' using errcode = '42501'; end if;
  if not public.page_is_active('svc') then raise exception 'The Service visits page is turned off.' using errcode = '42501'; end if;
  if p_channel not in ('inbox', 'email') then raise exception 'Choose in-site or email.'; end if;
  pv := public.service_visits_send_preview(p_week, p_filter);
  v_from := (pv ->> 'from')::date;
  v_end := (pv ->> 'to')::date;
  select m.name into v_name from public.members m where m.id = p_member;

  if p_channel = 'inbox' then
    if v_name is null or not exists (select 1 from public.profiles p where p.member_id = p_member and p.role not in ('pending')
                                                                      and coalesce(p.locked, false) = false) then
      raise exception 'That person has no active account. Send by email instead.';
    end if;
    insert into public.member_inbox (member_id, subject, body, sent_by)
    values (p_member, pv ->> 'subject', jsonb_build_object('kind', 'service_visits', 'text', pv ->> 'text', 'rows', pv -> 'rows'), auth.uid());
    insert into public.schedule_send_log (admin_uid, channel, member_id, sent_to, scope, date_from, date_to, test_mode, status)
    values (auth.uid(), 'inbox', p_member, 'inbox', 'service_visits', v_from, v_end, v_test, 'sent');
    return jsonb_build_object('channel', 'inbox', 'sentTo', v_name, 'test', false);
  end if;

  v_intended := lower(btrim(coalesce(nullif(btrim(p_email), ''),
    (select coalesce(nullif(btrim(m.email), ''), (select nullif(btrim(p.email), '') from public.profiles p where p.member_id = m.id limit 1))
       from public.members m where m.id = p_member), '')));
  if v_intended = '' or v_intended !~ '^[^\s@]+@[^\s@]+\.[^\s@]+$' then raise exception 'Write a valid email address.'; end if;
  v_subject := left(pv ->> 'subject', 170);
  v_html := pv ->> 'html';
  if v_test then
    v_to := public.reminder_admin_email();
    if coalesce(v_to, '') = '' then
      insert into public.schedule_send_log (admin_uid, channel, member_id, intended_email, scope, date_from, date_to, test_mode, status, note)
      values (auth.uid(), 'email', p_member, v_intended, 'service_visits', v_from, v_end, true, 'failed', 'test mode is on and the admin has no email');
      raise exception 'Test mode is on and the admin account has no email.';
    end if;
    v_subject := '[TEST] ' || v_subject;
    v_html := '<p style="margin:0 0 14px;padding:8px 10px;background:#fbeac6;border-radius:8px"><b>Test mode.</b> This message would have gone to '
      || public.h(coalesce(v_name, 'the recipient')) || ' &lt;' || public.h(v_intended) || '&gt;.</p>' || v_html;
  else
    if coalesce((public.email_cfg() ->> 'on')::boolean, false) is not true then raise exception 'Email is switched off.'; end if;
    v_to := v_intended;
  end if;
  v_site := coalesce(public.email_cfg() ->> 'site', 'https://kkuh-cap-hub.netlify.app');
  begin
    rid := public.email_send('schedule', v_to, v_subject, public.email_wrap(v_html, v_site));
  exception when others then
    v_err := sqlerrm;
  end;
  insert into public.schedule_send_log (admin_uid, channel, member_id, intended_email, sent_to, scope, date_from, date_to, test_mode, status, note, request_id)
  values (auth.uid(), 'email', p_member, v_intended, v_to, 'service_visits', v_from, v_end, v_test,
          case when v_err is null then 'queued' else 'failed' end, left(v_err, 300), rid);
  if v_err is not null then
    return jsonb_build_object('channel', 'email', 'error', v_err, 'test', v_test);
  end if;
  return jsonb_build_object('channel', 'email', 'sentTo', v_to, 'intended', v_intended, 'test', v_test, 'queued', true, 'requestId', rid);
end $$;

revoke all on function public.service_visits_send_preview(date, text) from public, anon;
revoke all on function public.service_visits_send(text, text, text, date, text) from public, anon;
grant execute on function public.service_visits_send_preview(date, text) to authenticated;
grant execute on function public.service_visits_send(text, text, text, date, text) to authenticated;


-- Postgres grants EXECUTE to PUBLIC on every new function. That is how anon
-- could call the email and vault helpers. Take that grant off every function
-- in public, including ones created earlier in this file, and do not give it
-- to functions created later by this role. Extension support functions
-- (pgcrypto, btree_gist) are handed back to PUBLIC so indexes and defaults
-- keep working. Then grant only what a signed-in account needs.
revoke execute on all functions in schema public from public, anon;
revoke execute on all functions in schema public from authenticated;

alter default privileges in schema public revoke execute on functions from public, anon;

do $ext_exec$
declare
  r record;
begin
  for r in
    select p.oid::regprocedure as sig
      from pg_proc p
      join pg_namespace n on n.oid = p.pronamespace
      join pg_depend d on d.objid = p.oid and d.deptype = 'e'
     where n.nspname = 'public'
       and p.prokind = 'f'
  loop
    execute format('grant execute on function %s to public', r.sig);
  end loop;
end
$ext_exec$;

-- Anon is signed out. The department sign-in page uses Supabase Auth, not
-- member_is_consultant or public_form_throttle, so anon is granted nothing.
-- Authenticated gets each rpc the site calls, plus each function a row
-- policy evaluates in that account's name. Helpers used only inside
-- security-definer functions (email_*, resend_key, digest_html,
-- handle_new_user, and the rest) stay ungranted. Trigger functions are
-- invoked by the table owner path and are not granted here.
grant execute on function public.app_role() to authenticated;
grant execute on function public.app_member() to authenticated;
grant execute on function public.app_any_role() to authenticated;
grant execute on function public.app_full_access() to authenticated;
grant execute on function public.app_page(text) to authenticated;
grant execute on function public.app_page_any(text[]) to authenticated;
grant execute on function public.config_key_open(text) to authenticated;
grant execute on function public.presentation_visible(text) to authenticated;
grant execute on function public.pres_file_can_read(text) to authenticated;
grant execute on function public.owns_presentation(text) to authenticated;
grant execute on function public.record_page(text) to authenticated;
grant execute on function public.riyadh_today() to authenticated;
grant execute on function public.leave_for_my_clinic(text, date, date) to authenticated;
grant execute on function public.fellow_is_fellow(text) to authenticated;
grant execute on function public.page_is_active(text) to authenticated;
grant execute on function public.list_member_names() to authenticated;
grant execute on function public.request_member(text) to authenticated;
grant execute on function public.admin_set_profile(uuid, text, text) to authenticated;
grant execute on function public.admin_set_lock(uuid, boolean) to authenticated;
grant execute on function public.admin_set_access(uuid, text, boolean) to authenticated;
grant execute on function public.pres_set_file(text, text, text) to authenticated;
grant execute on function public.cl_new_counts() to authenticated;
grant execute on function public.cl_round_counts() to authenticated;
grant execute on function public.approved_leave_between(date, date) to authenticated;
grant execute on function public.fellow_names() to authenticated;
grant execute on function public.svc_view() to authenticated;
grant execute on function public.swap_monday_activities(text, text, text) to authenticated;
grant execute on function public.schedule_send_preview(text, text, date, date) to authenticated;
grant execute on function public.schedule_send(text, text, text, text, date, date) to authenticated;
grant execute on function public.inbox_mark_read(uuid) to authenticated;
grant execute on function public.service_visits_send_preview(date, text) to authenticated;
grant execute on function public.service_visits_send(text, text, text, date, text) to authenticated;
grant execute on function public.admin_reminder_preview_consultant_week(date) to authenticated;

-- Account deletion, same end state as database/account-deletion.sql.
-- Account deletion for the department database.
-- Apply only with the owner's approval, on top of database/dept/schema.sql.
-- Safe to run twice. Does not send email or notifications.
--
-- public.delete_account(target uuid) removes that sign-in and its profile.
-- The department member row stays on the list and the rosters. Past entries
-- stay. A cascade that would delete those entries is changed to ON DELETE SET
-- NULL, and the person's name is stored on the row (and in public.kept_names)
-- before the link is cleared.
--
-- Review fixes (14 Dec 2026): the one-time task backfill pauses assigned_task_guard (the
-- old guard rejected it whenever a task row existed); delete_account uses app_role() so a
-- locked admin cannot delete anyone; the last-admin check counts unlocked admins only.
--
-- Grants: authenticated may execute delete_account. anon and public may not.
-- resend_key, email_send, digest_html and handle_new_user are not touched.


-- ---------------------------------------------------------------- names kept on the row
alter table public.records add column if not exists member_name text;
alter table public.records add column if not exists member_key text;
alter table public.presentations add column if not exists member_name text;
alter table public.presentations add column if not exists member_key text;
alter table public.oncall add column if not exists member_name text;
alter table public.oncall add column if not exists member_key text;
alter table public.fellow_leave add column if not exists member_name text;
alter table public.fellow_leave add column if not exists member_key text;
alter table public.fellow_consult add column if not exists member_name text;
alter table public.fellow_consult add column if not exists member_key text;
alter table public.fellow_report add column if not exists member_name text;
alter table public.fellow_report add column if not exists member_key text;
alter table public.member_inbox add column if not exists member_name text;
alter table public.member_inbox add column if not exists member_key text;
alter table public.provider_sessions add column if not exists member_name text;
alter table public.provider_sessions add column if not exists member_key text;
alter table public.training_service_providers add column if not exists member_name text;
alter table public.training_service_providers add column if not exists member_key text;
alter table public.training_service_providers add column if not exists id uuid default gen_random_uuid();
alter table public.resident_service_visits add column if not exists member_key text;
alter table public.resident_service_visits add column if not exists provider_name text;
alter table public.resident_service_visits add column if not exists provider_key text;
alter table public.schedule_send_log add column if not exists member_name text;
alter table public.schedule_send_log add column if not exists member_key text;
alter table public.assigned_task add column if not exists assignee_name text;
alter table public.assigned_task add column if not exists assignee_key uuid;
alter table public.clinic_edits add column if not exists created_by_name text;

update public.training_service_providers set id = gen_random_uuid() where id is null;

create table if not exists public.kept_names (
  member_id text primary key,
  name text not null
);

alter table public.kept_names enable row level security;

drop policy if exists kept_names_read on public.kept_names;

create policy kept_names_read on public.kept_names
  for select to authenticated
  using (true);

revoke all on public.kept_names from public, anon;
grant select on public.kept_names to authenticated;

-- Copy the current name onto every row that still points at a member.
update public.records r set member_name = m.name, member_key = m.id
  from public.members m where r.member_id = m.id
   and (r.member_name is distinct from m.name or r.member_key is distinct from m.id);
update public.presentations r set member_name = m.name, member_key = m.id
  from public.members m where r.member_id = m.id
   and (r.member_name is distinct from m.name or r.member_key is distinct from m.id);
update public.oncall r set member_name = m.name, member_key = m.id
  from public.members m where r.member_id = m.id
   and (r.member_name is distinct from m.name or r.member_key is distinct from m.id);
update public.fellow_leave r set member_name = m.name, member_key = m.id
  from public.members m where r.member_id = m.id
   and (r.member_name is distinct from m.name or r.member_key is distinct from m.id);
update public.fellow_consult r set member_name = m.name, member_key = m.id
  from public.members m where r.member_id = m.id
   and (r.member_name is distinct from m.name or r.member_key is distinct from m.id);
update public.fellow_report r set member_name = m.name, member_key = m.id
  from public.members m where r.member_id = m.id
   and (r.member_name is distinct from m.name or r.member_key is distinct from m.id);
update public.member_inbox r set member_name = m.name, member_key = m.id
  from public.members m where r.member_id = m.id
   and (r.member_name is distinct from m.name or r.member_key is distinct from m.id);
update public.provider_sessions r set member_name = m.name, member_key = m.id
  from public.members m where r.member_id = m.id
   and (r.member_name is distinct from m.name or r.member_key is distinct from m.id);
update public.training_service_providers r set member_name = m.name, member_key = m.id
  from public.members m where r.member_id = m.id
   and (r.member_name is distinct from m.name or r.member_key is distinct from m.id);
update public.resident_service_visits r set member_name = m.name, member_key = m.id
  from public.members m where r.member_id = m.id
   and (r.member_name is distinct from m.name or r.member_key is distinct from m.id);
update public.resident_service_visits r set provider_name = m.name, provider_key = m.id
  from public.members m where r.provider_id = m.id
   and (r.provider_name is distinct from m.name or r.provider_key is distinct from m.id);
update public.schedule_send_log r set member_name = m.name, member_key = m.id
  from public.members m where r.member_id = m.id
   and (r.member_name is distinct from m.name or r.member_key is distinct from m.id);
alter table public.clinic_edits disable trigger clinic_edits_stamp;
update public.clinic_edits e
   set created_by_name = coalesce(m.name, p.email)
  from public.profiles p
  left join public.members m on m.id = p.member_id
 where e.created_by = p.user_id
   and e.created_by_name is distinct from coalesce(m.name, p.email);
alter table public.clinic_edits enable trigger clinic_edits_stamp;
alter table public.assigned_task disable trigger assigned_task_guard;
update public.assigned_task t
   set assignee_name = coalesce(m.name, p.email),
       assignee_key = p.user_id
  from public.profiles p
  left join public.members m on m.id = p.member_id
 where t.assignee_id = p.user_id
   and (t.assignee_name is distinct from coalesce(m.name, p.email) or t.assignee_key is distinct from p.user_id);
alter table public.assigned_task enable trigger assigned_task_guard;

insert into public.kept_names (member_id, name)
select m.id, m.name from public.members m
on conflict (member_id) do update set name = excluded.name;

-- ---------------------------------------------------------------- foreign keys that would erase entries
-- Drop a single-column foreign key, then add it back as ON DELETE SET NULL.
-- profiles.user_id stays ON DELETE CASCADE: that row is the account itself.

do $drop_fk$
declare r record;
begin
  for r in
    select c.conrelid::regclass as rel, c.conname
      from pg_constraint c
      join pg_attribute a on a.attrelid = c.conrelid and a.attnum = any (c.conkey)
     where c.contype = 'f'
       and array_length(c.conkey, 1) = 1
       and (
         (c.conrelid = 'public.assigned_task'::regclass and c.confrelid = 'public.profiles'::regclass and a.attname = 'assignee_id')
         or (c.conrelid = 'public.fellow_leave'::regclass and c.confrelid = 'public.members'::regclass and a.attname = 'member_id')
         or (c.conrelid = 'public.fellow_consult'::regclass and c.confrelid = 'public.members'::regclass and a.attname = 'member_id')
         or (c.conrelid = 'public.fellow_report'::regclass and c.confrelid = 'public.members'::regclass and a.attname = 'member_id')
         or (c.conrelid = 'public.member_inbox'::regclass and c.confrelid = 'public.members'::regclass and a.attname = 'member_id')
         or (c.conrelid = 'public.provider_sessions'::regclass and c.confrelid = 'public.members'::regclass and a.attname = 'member_id')
         or (c.conrelid = 'public.training_service_providers'::regclass and c.confrelid = 'public.members'::regclass and a.attname = 'member_id')
       )
  loop
    execute format('alter table %s drop constraint %I', r.rel, r.conname);
  end loop;
end
$drop_fk$;

alter table public.assigned_task alter column assignee_id drop not null;
alter table public.fellow_leave alter column member_id drop not null;
alter table public.fellow_consult alter column member_id drop not null;
alter table public.fellow_report alter column member_id drop not null;
alter table public.member_inbox alter column member_id drop not null;
alter table public.provider_sessions alter column member_id drop not null;

-- The provider link used (service_id, member_id) as its primary key, so the
-- member column could not be cleared. Give the row its own id and keep a
-- unique index for the live links. The member column is cleared only after
-- it is no longer part of the primary key.
do $pk$
declare def text;
begin
  select pg_get_constraintdef(oid) into def
    from pg_constraint
   where conrelid = 'public.training_service_providers'::regclass
     and contype = 'p';
  if def is not null and def not like '%(id)%' then
    alter table public.training_service_providers drop constraint training_service_providers_pkey;
    alter table public.training_service_providers alter column id set not null;
    alter table public.training_service_providers
      add constraint training_service_providers_pkey primary key (id);
  end if;
end
$pk$;

alter table public.training_service_providers alter column member_id drop not null;

create unique index if not exists training_service_providers_live_uidx
  on public.training_service_providers (service_id, member_id)
  where member_id is not null;

alter table public.assigned_task drop constraint if exists assigned_task_assignee_id_fkey;
alter table public.assigned_task
  add constraint assigned_task_assignee_id_fkey
  foreign key (assignee_id) references public.profiles (user_id) on delete set null;

alter table public.fellow_leave drop constraint if exists fellow_leave_member_id_fkey;
alter table public.fellow_leave
  add constraint fellow_leave_member_id_fkey
  foreign key (member_id) references public.members (id) on delete set null;

alter table public.fellow_consult drop constraint if exists fellow_consult_member_id_fkey;
alter table public.fellow_consult
  add constraint fellow_consult_member_id_fkey
  foreign key (member_id) references public.members (id) on delete set null;

alter table public.fellow_report drop constraint if exists fellow_report_member_id_fkey;
alter table public.fellow_report
  add constraint fellow_report_member_id_fkey
  foreign key (member_id) references public.members (id) on delete set null;

alter table public.member_inbox drop constraint if exists member_inbox_member_id_fkey;
alter table public.member_inbox
  add constraint member_inbox_member_id_fkey
  foreign key (member_id) references public.members (id) on delete set null;

alter table public.provider_sessions drop constraint if exists provider_sessions_member_id_fkey;
alter table public.provider_sessions
  add constraint provider_sessions_member_id_fkey
  foreign key (member_id) references public.members (id) on delete set null;

alter table public.training_service_providers drop constraint if exists training_service_providers_member_id_fkey;
alter table public.training_service_providers
  add constraint training_service_providers_member_id_fkey
  foreign key (member_id) references public.members (id) on delete set null;

-- Clearing an assignee used to be rejected. Account deletion is the one case
-- that may clear it, and only while this function is running.
create or replace function public.assigned_task_guard() returns trigger
language plpgsql
set search_path = pg_catalog
as $$
declare
  actor_is_admin boolean := public.app_role() = 'admin';
begin
  if coalesce(current_setting('kkuh.account_delete', true), '') = '1' then
    if tg_op = 'DELETE' then return old; end if;
    return new;
  end if;

  if tg_op = 'INSERT' then
    if not actor_is_admin then
      raise exception 'Only an admin can assign a task';
    end if;
    if new.assigned_by is distinct from auth.uid() then
      raise exception 'Assigner must be the signed-in admin';
    end if;
    if new.status is distinct from 'open' then
      raise exception 'A new task starts open';
    end if;
    if new.verified_by is not null or new.verified_at is not null or new.recipient_done_at is not null then
      raise exception 'A new task cannot be verified';
    end if;
    if not exists (select 1 from public.profiles p where p.user_id = new.assignee_id) then
      raise exception 'Choose an existing account';
    end if;
    new.updated_at := pg_catalog.now();
    return new;
  end if;

  if tg_op = 'UPDATE' then
    if new.id is distinct from old.id
       or new.assignee_id is distinct from old.assignee_id
       or new.assigned_by is distinct from old.assigned_by
       or new.created_at is distinct from old.created_at then
      raise exception 'Assignee and assigner cannot be changed';
    end if;

    if actor_is_admin then
      if new.status = 'done' and old.status is distinct from 'done' then
        new.verified_by := auth.uid();
        new.verified_at := pg_catalog.now();
      elsif new.status = 'open' and old.status is distinct from 'open' then
        new.verified_by := null;
        new.verified_at := null;
        new.recipient_done_at := null;
      elsif new.status = 'awaiting_admin_verification' and old.status = 'open' then
        raise exception 'Only the recipient marks a task done';
      elsif new.status is distinct from old.status then
        raise exception 'That status change is not allowed';
      end if;
      new.updated_at := pg_catalog.now();
      return new;
    end if;

    if old.assignee_id is distinct from auth.uid() then
      raise exception 'This task is not yours';
    end if;
    if new.title is distinct from old.title
       or new.details is distinct from old.details
       or new.visible_from is distinct from old.visible_from
       or new.verified_by is not null
       or new.verified_at is not null
       or new.recipient_done_at is distinct from old.recipient_done_at then
      raise exception 'You can only mark your task done';
    end if;
    if old.status = 'open' and new.status = 'awaiting_admin_verification' then
      new.recipient_done_at := pg_catalog.now();
      new.verified_by := null;
      new.verified_at := null;
      new.updated_at := pg_catalog.now();
      return new;
    end if;
    raise exception 'You cannot change this task';
  end if;

  if tg_op = 'DELETE' then
    if not actor_is_admin then
      raise exception 'Only an admin can delete an assignment';
    end if;
    return old;
  end if;

  return new;
end $$;

revoke all on function public.assigned_task_guard() from public, anon, authenticated;

-- ---------------------------------------------------------------- the delete
create or replace function public.delete_account(target uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_caller uuid := auth.uid();
  v_caller_role text;
  v_email text;
  v_role text;
  v_member text;
  v_name text;
  v_admins int;
begin
  if v_caller is null then
    raise exception 'Sign in before deleting an account.' using errcode = '42501';
  end if;

  -- app_role() reads 'pending' for a locked account, so a locked admin has no admin power here.
  v_caller_role := public.app_role();
  if v_caller is distinct from target and coalesce(v_caller_role, '') <> 'admin' then
    raise exception 'You can only delete your own account.' using errcode = '42501';
  end if;

  select p.email, p.role, p.member_id
    into v_email, v_role, v_member
    from public.profiles p
   where p.user_id = target;

  if v_email is null then
    select u.email into v_email from auth.users u where u.id = target;
  end if;

  if v_email is null
     and not exists (select 1 from auth.users u where u.id = target)
     and not exists (select 1 from public.profiles p where p.user_id = target) then
    raise exception 'That account no longer exists.';
  end if;

  if lower(btrim(coalesce(v_email, ''))) = 'mnas55589@gmail.com' and v_caller is distinct from target then
    raise exception 'Only that person can delete this account.' using errcode = '42501';
  end if;

  if v_role = 'admin' then
    select count(*) into v_admins
      from public.profiles p
     where p.role = 'admin' and not coalesce(p.locked, false) and p.user_id is distinct from target;
    if v_admins < 1 then
      raise exception 'The last admin account cannot be deleted.' using errcode = '42501';
    end if;
  end if;

  -- Keep the case-to-clinic link trigger from removing a row when the
  -- member id is cleared, and let the task guard clear the assignee.
  perform set_config('kkuh.case_link', '1', true);
  perform set_config('kkuh.account_delete', '1', true);

  if v_member is not null then
    select m.name into v_name from public.members m where m.id = v_member;
    if v_name is not null then
      insert into public.kept_names (member_id, name) values (v_member, v_name)
      on conflict (member_id) do update set name = excluded.name;
    end if;

    update public.records set member_name = coalesce(v_name, member_name), member_key = coalesce(member_key, member_id) where member_id = v_member;
    update public.presentations set member_name = coalesce(v_name, member_name), member_key = coalesce(member_key, member_id) where member_id = v_member;
    update public.oncall set member_name = coalesce(v_name, member_name), member_key = coalesce(member_key, member_id) where member_id = v_member;
    update public.fellow_leave set member_name = coalesce(v_name, member_name), member_key = coalesce(member_key, member_id) where member_id = v_member;
    update public.fellow_consult set member_name = coalesce(v_name, member_name), member_key = coalesce(member_key, member_id) where member_id = v_member;
    update public.fellow_report set member_name = coalesce(v_name, member_name), member_key = coalesce(member_key, member_id) where member_id = v_member;
    update public.member_inbox set member_name = coalesce(v_name, member_name), member_key = coalesce(member_key, member_id) where member_id = v_member;
    update public.provider_sessions set member_name = coalesce(v_name, member_name), member_key = coalesce(member_key, member_id) where member_id = v_member;
    update public.training_service_providers set member_name = coalesce(v_name, member_name), member_key = coalesce(member_key, member_id) where member_id = v_member;
    update public.resident_service_visits set member_name = coalesce(v_name, member_name), member_key = coalesce(member_key, member_id) where member_id = v_member;
    update public.resident_service_visits set provider_name = coalesce(v_name, provider_name), provider_key = coalesce(provider_key, provider_id) where provider_id = v_member;
    update public.schedule_send_log set member_name = coalesce(v_name, member_name), member_key = coalesce(member_key, member_id) where member_id = v_member;
  end if;

  update public.assigned_task
     set assignee_name = coalesce(v_name, assignee_name, v_email),
         assignee_key = coalesce(assignee_key, assignee_id)
   where assignee_id = target;
  alter table public.clinic_edits disable trigger clinic_edits_stamp;
  update public.clinic_edits
     set created_by_name = coalesce(v_name, created_by_name, v_email)
   where created_by = target;
  alter table public.clinic_edits enable trigger clinic_edits_stamp;

  delete from public.profiles where user_id = target;
  delete from auth.users where id = target;
end $$;

revoke all on function public.delete_account(uuid) from public, anon;
grant execute on function public.delete_account(uuid) to authenticated;

comment on function public.delete_account(uuid) is
  'Deletes one sign-in and its profile. The department member stays. Past entries stay, with the name they had. No email is sent.';

commit;
