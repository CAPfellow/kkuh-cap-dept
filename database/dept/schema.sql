-- Department Supabase schema for KKUH CAP Hub.
-- Fresh project only. Apply this file only to a new department database.
-- TODO: project ref odlrbcsfmqzzjtmcjvia. Apply this file only with the owner's approval.
--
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
--     fellowTrack, reminders, email, clCountAdjust, groupTherapy.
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
                   check (role in ('pending','viewer','resident','admin','fellow','consultant','rotresident','rotfellow','cliniccoord','rescoord','chief')),
  member_id        text references public.members(id) on delete set null,
  requested_member text references public.members(id) on delete set null,
  created_at       timestamptz not null default now()
);

alter table public.profiles drop constraint if exists profiles_role_check;

alter table public.profiles add constraint profiles_role_check
  check (role in ('pending','viewer','resident','admin','fellow','consultant','rotresident','rotfellow','cliniccoord','rescoord','chief'));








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
  type          text not null check (type in ('case','cl','consult','clinicnew','leave','topic')),
  member_id     text references public.members(id) on delete set null,
  data          jsonb not null default '{}'::jsonb,
  status        text not null default 'pending' check (status in ('pending','approved','rejected')),
  submitted_by  uuid default auth.uid(),
  submitted_at  timestamptz not null default now(),
  decided_by    uuid,
  decided_at    timestamptz,
  decision_note text
);

-- widen the list of record types on databases created before 'cl' existed
alter table public.records drop constraint if exists records_type_check;

alter table public.records add constraint records_type_check
  check (type in ('case','cl','consult','clinicnew','leave','topic'));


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


-- A locked or pending account has no member for access checks.
create or replace function public.app_member() returns text
language sql stable security definer set search_path = public as $$
  select p.member_id
    from public.profiles p
   where p.user_id = auth.uid()
     and not coalesce(p.locked, false)
     and p.role <> 'pending';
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
  ), 'pending') <> 'pending';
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
  order by m.grp, m.sort, m.name;
$$;


create or replace function public.request_member(p_member text) returns void
language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null then raise exception 'Sign in first.'; end if;
  if p_member is not null and p_member <> '' and not exists (select 1 from public.members where id = p_member) then
    raise exception 'Choose a department name.';
  end if;
  update public.profiles
     set requested_member = nullif(p_member, '')
   where user_id = auth.uid();
end $$;


create or replace function public.admin_set_profile(p_user uuid, p_role text, p_member text) returns void
language plpgsql security definer set search_path = public as $$
declare
  old_role text;
begin
  if public.app_role() <> 'admin' then
    raise exception 'Only the admin can change accounts.' using errcode = '42501';
  end if;
  if p_role not in ('pending','viewer','resident','admin','fellow','consultant','rotresident','rotfellow','cliniccoord','rescoord','chief') then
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
  update public.profiles
     set role = p_role,
         member_id = nullif(p_member, ''),
         access_add = case when old_role is distinct from p_role then '{}' else access_add end,
         access_remove = case when old_role is distinct from p_role then '{}' else access_remove end
   where user_id = p_user;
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


-- Which pages a role opens before any per-account add or remove. Home is always open.
create or replace function public.app_role_has_page(p_role text, p_member text, p_page text) returns boolean
language sql stable security definer set search_path = public as $$
  select case
    when p_role is null or p_role = 'pending' or coalesce(p_page, '') = '' then false
    -- Service visits is never a role default. The Access button grants it
    -- to one account. A saved config.access list cannot open it for a role.
    when p_page = 'svc' then false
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
          or p_page <> all (array['approvals','accounts','settings'])
        )
        and (p_page <> 'mine' or (p_role = 'resident' and coalesce(p_member, '') <> ''))
      )
    when p_role in ('rotresident', 'rotfellow') then p_page = any (array['schedule','pres'])
    when p_role = 'cliniccoord' then p_page = any (array['schedule','oncall','clcounts'])
    when p_role = 'rescoord' then p_page = any (array['schedule','pres','oncall','leave'])
    when p_role = 'chief' then p_page = any (array['schedule','pres'])
    when p_role in ('viewer', 'resident', 'admin', 'fellow', 'consultant') then
      p_page = any (array['schedule','pres','oncall','leave','cases','clcounts','clinicnew','consults','people','rosters'])
      or (p_page = 'mine' and p_role = 'resident' and coalesce(p_member, '') <> '')
      or (p_page = any (array['approvals','accounts','settings']) and p_role = 'admin')
      or (p_page = any (array['fellow','fellowleave','fellowconsult','fellowreport','fellowscreen']) and p_role = 'admin')
    else false
  end;
$$;


create or replace function public.record_page(p_type text) returns text
language sql immutable as $$
  select case p_type
    when 'case' then 'cases'
    when 'cl' then ''
    when 'consult' then 'consults'
    when 'clinicnew' then 'clinicnew'
    when 'leave' then 'leave'
    when 'topic' then 'pres'
    else ''
  end;
$$;


-- The signed-in account's pages: the role's list, plus access_add, minus access_remove.
create or replace function public.app_page(p_page text) returns boolean
language plpgsql stable security definer set search_path = public as $$
declare
  ok boolean;
begin
  select exists (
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
           and p_page <> all (array['approvals','accounts','settings','svc'])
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
       )
  )
  into ok;
  return coalesce(ok, false);
end $$;


-- True only when this page was given on top of the role, not when the role already had it.
-- A lock closes the extra page immediately. The saved list is left in place for an unlock.


-- svc-view-access-2026-11-29
-- page-access-2026-11-29-v4, plus Service visits as a page the admin can open
-- for one account. Writes stay with the admin. app_page('svc') stays false
-- until that tick is saved, including for the admin.
-- A role default and a saved members.pages list do not grant it.
-- A saved members.pages list is the baseline, the same way app_page uses it.
-- The role default is the baseline only when that list is null.
create or replace function public.admin_set_access(p_user uuid, p_page text, p_open boolean) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  p public.profiles;
  add text[];
  rem text[];
  page text := p_page;
  personal boolean := false;
  held boolean := false;
  known text[] := array[
    'schedule','pres','oncall','leave','cases','clcounts','clinicnew','consults',
    'people','rosters','mine','svc','approvals','accounts','settings',
    'fellow','fellowleave','fellowconsult','fellowreport','fellowscreen'
  ];
  mpages text[];
begin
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
  if p_user = auth.uid() and page = 'accounts' and not coalesce(p_open, false) then
    raise exception 'Accounts stays open on your own account, so you can change this again.';
  end if;
  if coalesce(p_open, false) and p.role <> 'admin'
     and page = any (array['approvals','accounts','settings']) then
    raise exception 'Approvals, Accounts and Settings stay with the admin role.';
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
  if personal
     and page = any (coalesce(mpages, '{}'))
     and page <> all (array['approvals','accounts','settings','svc']) then
    held := true;
  elsif not personal and public.app_role_has_page(p.role, p.member_id, page) then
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
    when 'clinics' then public.app_page_any(array['schedule','clinicnew','cases','leave','clcounts','oncall','people'])
    when 'fixed' then public.app_page_any(array['schedule'])
    when 'groupTherapy' then public.app_page_any(array['schedule'])
    when 'rosters' then public.app_page_any(array['rosters','schedule','clinicnew','consults','oncall','cases','leave'])
    when 'orders' then public.app_page_any(array['consults','clinicnew','oncall','rosters'])
    when 'clcover' then public.app_page_any(array['clcounts','oncall'])
    when 'email' then public.app_role() = 'admin'
    when 'fellowTrack' then public.app_page_any(array['fellow','fellowleave','fellowconsult','fellowreport','fellowscreen'])
    when 'clCountAdjust' then public.app_role() = 'admin' or public.app_page('clcounts')
    when 'reminders' then public.app_role() = 'admin'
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
      'schedule','pres','people','rosters','oncall',
      'leave','cases','clcounts','clinicnew','consults',
      'mine','approvals','fellow','fellowleave','fellowconsult','fellowreport','fellowscreen','svc'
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
  using ((select public.app_page_any(array['schedule','clinicnew','leave','cases','oncall','clcounts'])));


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
-- Pending leave is also readable by the consultant of a clinic that resident works in.
drop policy if exists records_read on public.records;

create policy records_read on public.records for select to authenticated using (
  public.app_role() = 'admin'
  or (
    submitted_by = auth.uid()
    and public.app_page(public.record_page(type))
    and not (type = 'cl' and public.app_role() in ('cliniccoord', 'rescoord'))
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
    and type <> 'topic'
    and not (type = 'cl' and public.app_role() in ('cliniccoord', 'rescoord'))
    and public.app_page(public.record_page(type))
  )
  or (status = 'approved' and type = 'topic' and public.app_full_access() and public.app_page('pres'))
);


-- new CL consultations per month. Endorsed (carried over) cases are excluded.
-- Aggregate counts only. Approved case access is governed by records policies.
create or replace function public.cl_new_counts()
returns table (ym text, n bigint)
language plpgsql stable security definer set search_path = public as $$
begin
  if public.app_role() <> 'admin' and not public.app_page('clcounts') then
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




revoke all on function public.cl_new_counts() from public, anon, authenticated;

grant execute on function public.cl_new_counts() to authenticated;


-- Same rows as cl_new_counts, split by the round label. No record text.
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
  if public.app_role() <> 'admin' and not public.app_page('clcounts') then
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
      and public.app_page(public.record_page(type)))
);

drop policy if exists records_update on public.records;

create policy records_update on public.records for update to authenticated
  using (public.app_role() = 'admin') with check (public.app_role() = 'admin');

drop policy if exists records_delete on public.records;

create policy records_delete on public.records for delete to authenticated using (
  public.app_role() = 'admin' or (submitted_by = auth.uid() and status = 'pending')
);


-- which allied service a person belongs to. Kept in step with SERVICES in site/app.js.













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








-- ============================================================ after you create your own account on the website,
-- run this ONE line (with your email) to make yourself the admin:
-- update public.profiles set role = 'admin' where email = 'your-email@example.com';




















create or replace function public.clinic_exists(p_key text) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.config c, lateral jsonb_array_elements(c.value) e
     where c.key = 'clinics' and e->>'key' = p_key
  );
$$;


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




revoke all on function public.clinic_exists(text) from public, anon;

grant execute on function public.clinic_exists(text) to authenticated;

revoke all on function public.member_active_on(text, date) from public, anon, authenticated;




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





-- Assign a task to an existing account. Additive only.
-- Does not alter records, members, profiles, grants on other tables, or RLS elsewhere.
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




-- ---------------------------------------------------------------- service visits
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

-- At most one resident is excused from a given clinic per morning and per afternoon.
-- Two residents may share a date and half when they are excused from different clinics.
drop index if exists public.resident_service_visits_slot_uidx;
create unique index if not exists resident_service_visits_slot_clinic_uidx
  on public.resident_service_visits (visit_date, half, excused_clinic) where status <> 'cancelled';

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
          coalesce(nullif(m.short, ''), nullif(m.name, ''), '-'),
          case when coalesce(c.clinic->>'label', '') <> ''
            then ' (' || (c.clinic->>'label') || ')' else '' end,
          ' | ', coalesce(c.clinic->>'day', ''), ' ', coalesce(c.clinic->>'half', '')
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

-- Keep monthly CL count adjustments to real months and whole numbers.
create or replace function public.cl_count_adjust_guard() returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  if new.key is distinct from 'clCountAdjust' then
    return new;
  end if;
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
end;
$$;

drop trigger if exists config_cl_count_adjust on public.config;

create trigger config_cl_count_adjust
  before insert or update of value on public.config
  for each row execute function public.cl_count_adjust_guard();




-- ============================================================ leave on the schedule and reminder emails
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
  kind       text not null check (kind in ('allied_week', 'supervisor_30', 'supervisor_14', 'resident_30', 'resident_14', 'consultant_week', 'manual')),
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
  check (kind in ('allied_week', 'supervisor_30', 'supervisor_14', 'resident_30', 'resident_14', 'consultant_week', 'manual'));

comment on table public.reminder_sent is
  'One row per reminder attempt. A status of sent blocks a second send for the same kind, target, item and date. Admin read only. Manual reminders use a send id as the item, so a later send of the same presentation still works.';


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
             || ' - ' || public.h(public.pretty_date(vis.visit_date))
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
         ('Service visits next week | ' || to_char(v_start, 'DD Mon') || ' - ' || to_char(v_end, 'DD Mon YYYY'))::text,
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


-- Supervisor and resident rows for talk or course presentations 30 or 14 days
-- away. 14-day rows are selected only by date and do not read 30-day status.
-- Bodies name the presenter and the date. They do not include the topic.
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


-- Sends supervisor and resident presentation reminders for today in Riyadh.
-- A 14-day send does not depend on whether the 30-day reminder was sent,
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
          or p_page <> all (array['approvals','accounts','settings'])
        )
        and (p_page <> 'mine' or (p_role = 'resident' and coalesce(p_member, '') <> ''))
      )
    when p_role in ('rotresident', 'rotfellow') then p_page = any (array['schedule','pres'])
    when p_role = 'cliniccoord' then p_page = any (array['schedule','oncall','clcounts'])
    when p_role = 'rescoord' then p_page = any (array['schedule','pres','oncall','leave'])
    when p_role = 'chief' then p_page = any (array['schedule','pres'])
    when p_role in ('viewer', 'resident', 'admin', 'fellow', 'consultant') then
      p_page = any (array['schedule','pres','oncall','leave','cases','clcounts','clinicnew','consults','people','rosters'])
      or (p_page = 'mine' and p_role = 'resident' and coalesce(p_member, '') <> '')
      or (p_page = any (array['approvals','accounts','settings']) and p_role = 'admin')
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
  personal boolean := false;
  held boolean := false;
  known text[] := array[
    'schedule','pres','oncall','leave','cases','clcounts','clinicnew','consults',
    'people','rosters','mine','svc','approvals','accounts','settings',
    'fellow','fellowleave','fellowconsult','fellowreport','fellowscreen'
  ];
  mpages text[];
begin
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
  if p_user = auth.uid() and page = 'accounts' and not coalesce(p_open, false) then
    raise exception 'Accounts stays open on your own account, so you can change this again.';
  end if;
  if coalesce(p_open, false) and p.role <> 'admin'
     and page = any (array['approvals','accounts','settings']) then
    raise exception 'Approvals, Accounts and Settings stay with the admin role.';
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
  if personal
     and page = any (coalesce(mpages, '{}'))
     and page <> all (array['approvals','accounts','settings','svc']) then
    held := true;
  elsif not personal and public.app_role_has_page(p.role, p.member_id, page) then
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
    when 'clinics' then public.app_page_any(array['schedule','clinicnew','cases','leave','clcounts','oncall','people'])
    when 'fixed' then public.app_page_any(array['schedule'])
    when 'groupTherapy' then public.app_page_any(array['schedule'])
    when 'rosters' then public.app_page_any(array['rosters','schedule','clinicnew','consults','oncall','cases','leave'])
    when 'orders' then public.app_page_any(array['consults','clinicnew','oncall','rosters'])
    when 'clcover' then public.app_page_any(array['clcounts','oncall'])
    when 'email' then public.app_role() = 'admin'
    when 'fellowTrack' then public.app_page_any(array['fellow','fellowleave','fellowconsult','fellowreport','fellowscreen'])
    when 'clCountAdjust' then public.app_role() = 'admin' or public.app_page('clcounts')
    when 'reminders' then public.app_role() = 'admin'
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
  team text not null default '',
  notes text not null default '',
  created_by uuid default auth.uid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint fellow_consult_initials check (char_length(btrim(initials)) between 1 and 20),
  constraint fellow_consult_team check (team in ('primary', 'consult')),
  constraint fellow_consult_notes_len check (char_length(notes) <= 2000)
);


create table if not exists public.fellow_report (
  id uuid primary key,
  member_id text not null references public.members (id),
  case_date date not null,
  notes text not null default '',
  created_by uuid default auth.uid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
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


-- Monday activity swap. Safe to run again.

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
       where kind in ('supervisor_30', 'supervisor_14', 'resident_30', 'resident_14')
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



create or replace function public.app_page(p_page text) returns boolean
language plpgsql stable security definer set search_path = public as $$
declare
  ok boolean;
begin
  select exists (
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
           and p_page <> all (array['approvals','accounts','settings','svc'])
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
       )
  )
  into ok;
  return coalesce(ok, false);
end $$;


create or replace function public.config_key_open(p_key text) returns boolean
language sql stable security definer set search_path = public as $$
  select case p_key
    when 'settings' then public.app_page('home') or public.app_role() = 'admin'
    when 'access' then public.app_page('home') or public.app_role() = 'admin'
    when 'clinics' then public.app_page_any(array['schedule','clinicnew','cases','leave','clcounts','oncall','people'])
    when 'fixed' then public.app_page_any(array['schedule'])
    when 'groupTherapy' then public.app_page_any(array['schedule'])
    when 'rosters' then public.app_page_any(array['rosters','schedule','clinicnew','consults','oncall','cases','leave'])
    when 'orders' then public.app_page_any(array['consults','clinicnew','oncall','rosters'])
    when 'clcover' then public.app_page_any(array['clcounts','oncall'])
    when 'email' then public.app_role() = 'admin'
    when 'fellowTrack' then public.app_page_any(array['fellow','fellowleave','fellowconsult','fellowreport','fellowscreen'])
    when 'clCountAdjust' then public.app_role() = 'admin' or public.app_page('clcounts')
    when 'reminders' then public.app_role() = 'admin'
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


create or replace function public.cl_new_counts()
returns table (ym text, n bigint)
language plpgsql stable security definer set search_path = public as $$
begin
  if public.app_role() <> 'admin' and not public.app_page('clcounts') then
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
  if public.app_role() <> 'admin' and not public.app_page('clcounts') then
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
  if (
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
          coalesce(nullif(m.short, ''), nullif(m.name, ''), '-'),
          case when coalesce(c.clinic->>'label', '') <> ''
            then ' (' || (c.clinic->>'label') || ')' else '' end,
          ' | ', coalesce(c.clinic->>'day', ''), ' ', coalesce(c.clinic->>'half', '')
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
       where kind in ('supervisor_30', 'supervisor_14', 'resident_30', 'resident_14')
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
  if p_role not in ('pending','viewer','resident','admin','fellow','consultant','rotresident','rotfellow','cliniccoord','rescoord','chief') then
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
  update public.profiles
     set role = p_role,
         member_id = nullif(p_member, ''),
         access_add = case when old_role is distinct from p_role then '{}' else access_add end,
         access_remove = case when old_role is distinct from p_role then '{}' else access_remove end
   where user_id = p_user;
end $$;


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


create or replace function public.app_role_has_page(p_role text, p_member text, p_page text) returns boolean
language sql stable security definer set search_path = public as $$
  select case
    when p_role is null or p_role = 'pending' or coalesce(p_page, '') = '' then false
    -- Service visits is never a role default. The Access button grants it
    -- to one account. A saved config.access list cannot open it for a role.
    when p_page = 'svc' then false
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
          or p_page <> all (array['approvals','accounts','settings'])
        )
        and (p_page <> 'mine' or (p_role = 'resident' and coalesce(p_member, '') <> ''))
      )
    when p_role in ('rotresident', 'rotfellow') then p_page = any (array['schedule','pres'])
    when p_role = 'cliniccoord' then p_page = any (array['schedule','oncall','clcounts'])
    when p_role = 'rescoord' then p_page = any (array['schedule','pres','oncall','leave'])
    when p_role = 'chief' then p_page = any (array['schedule','pres'])
    when p_role in ('viewer', 'resident', 'admin', 'fellow', 'consultant') then
      p_page = any (array['schedule','pres','oncall','leave','cases','clcounts','clinicnew','consults','people','rosters'])
      or (p_page = 'mine' and p_role = 'resident' and coalesce(p_member, '') <> '')
      or (p_page = any (array['approvals','accounts','settings']) and p_role = 'admin')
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
  personal boolean := false;
  held boolean := false;
  known text[] := array[
    'schedule','pres','oncall','leave','cases','clcounts','clinicnew','consults',
    'people','rosters','mine','svc','approvals','accounts','settings',
    'fellow','fellowleave','fellowconsult','fellowreport','fellowscreen'
  ];
  mpages text[];
begin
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
  if p_user = auth.uid() and page = 'accounts' and not coalesce(p_open, false) then
    raise exception 'Accounts stays open on your own account, so you can change this again.';
  end if;
  if coalesce(p_open, false) and p.role <> 'admin'
     and page = any (array['approvals','accounts','settings']) then
    raise exception 'Approvals, Accounts and Settings stay with the admin role.';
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
  if personal
     and page = any (coalesce(mpages, '{}'))
     and page <> all (array['approvals','accounts','settings','svc']) then
    held := true;
  elsif not personal and public.app_role_has_page(p.role, p.member_id, page) then
    held := true;
  end if;
  if coalesce(p_open, false) then
    if not held then add := add || page; end if;
  elsif held then
    rem := rem || page;
  end if;
  update public.profiles set access_add = add, access_remove = rem where user_id = p_user;
end $$;






create or replace function public.app_page(p_page text) returns boolean
language plpgsql stable security definer set search_path = public as $$
declare
  ok boolean;
begin
  select exists (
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
           and p_page <> all (array['approvals','accounts','settings','svc'])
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
       )
  )
  into ok;
  return coalesce(ok, false);
end $$;


create or replace function public.config_key_open(p_key text) returns boolean
language sql stable security definer set search_path = public as $$
  select case p_key
    when 'settings' then public.app_page('home') or public.app_role() = 'admin'
    when 'access' then public.app_page('home') or public.app_role() = 'admin'
    when 'clinics' then public.app_page_any(array['schedule','clinicnew','cases','leave','clcounts','oncall','people'])
    when 'fixed' then public.app_page_any(array['schedule'])
    when 'groupTherapy' then public.app_page_any(array['schedule'])
    when 'rosters' then public.app_page_any(array['rosters','schedule','clinicnew','consults','oncall','cases','leave'])
    when 'orders' then public.app_page_any(array['consults','clinicnew','oncall','rosters'])
    when 'clcover' then public.app_page_any(array['clcounts','oncall'])
    when 'email' then public.app_role() = 'admin'
    when 'fellowTrack' then public.app_page_any(array['fellow','fellowleave','fellowconsult','fellowreport','fellowscreen'])
    when 'clCountAdjust' then public.app_role() = 'admin' or public.app_page('clcounts')
    when 'reminders' then public.app_role() = 'admin'
    else public.app_role() = 'admin'
  end;
$$;


create or replace function public.cl_new_counts()
returns table (ym text, n bigint)
language plpgsql stable security definer set search_path = public as $$
begin
  if public.app_role() <> 'admin' and not public.app_page('clcounts') then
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
  if public.app_role() <> 'admin' and not public.app_page('clcounts') then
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




-- ============================================================ security hardening (2026-12-19)
-- Public places still go live immediately. app_role() is not replaced, so an
-- unlocked admin still counts as admin.
-- This section keeps a fresh run of this schema on the same rules.


set local lock_timeout = '3s';

set local statement_timeout = '180s';






create or replace function public.records_before_insert() returns trigger
language plpgsql
set search_path = public
as $$
begin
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
      and public.app_page(public.record_page(type)))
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
-- Dated clinic changes for the table, helper, leave notices, and who covers a clinic.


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
    'schedule','clinicnew','leave','cases','oncall','clcounts'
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
      || '<div style="font-weight:700;font-size:13px;letter-spacing:.04em;text-transform:uppercase;color:#6b7280;margin:0 0 16px">Child &amp; Adolescent Psychiatry | KKUH</div>'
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
-- again. No mail and no jobs.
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
-- No existing object is changed. Past cases are not backfilled by this file.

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
               || ': ' || coalesce((select string_agg(x, ', ') from jsonb_array_elements_text(cl -> 'people') x), '-') || E'\n';
    html := html || '<p style="margin:0 0 4px">' || public.h((cl ->> 'half') || ' | ' || coalesce(cl ->> 'consultant', '')
               || coalesce(nullif(' (' || (cl ->> 'label') || ')', ' ()'), '') || ': '
               || coalesce((select string_agg(x, ', ') from jsonb_array_elements_text(cl -> 'people') x), '-')) || '</p>';
  end loop;
  return jsonb_build_object(
    'subject', 'Clinic schedule ' || to_char(p_from, 'DD Mon') || ' - ' || to_char(p_to, 'DD Mon YYYY') || case when p_scope = 'own' then ' | ' || name else '' end,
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
         coalesce(cm.short, cm.name, '-') as consultant,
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
                                 || case when coalesce(e.reason, '') <> '' then ' | ' || e.reason else '' end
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
      html := html || '<p style="margin:0 0 4px">' || public.h((cl ->> 'half') || ' | ' || coalesce(cl ->> 'consultant', '')
                 || coalesce(nullif(' (' || (cl ->> 'label') || ')', ' ()'), '') || ': ' || coalesce(cl ->> 'note', 'Closed')) || '</p>';
    else
      txt := txt || '  ' || (cl ->> 'half') || '  ' || coalesce(cl ->> 'consultant', '') || coalesce(nullif(' (' || (cl ->> 'label') || ')', ' ()'), '')
                 || ': ' || coalesce((select string_agg(x, ', ') from jsonb_array_elements_text(cl -> 'people') x), '-') || E'\n';
      html := html || '<p style="margin:0 0 4px">' || public.h((cl ->> 'half') || ' | ' || coalesce(cl ->> 'consultant', '')
                 || coalesce(nullif(' (' || (cl ->> 'label') || ')', ' ()'), '') || ': '
                 || coalesce((select string_agg(x, ', ') from jsonb_array_elements_text(cl -> 'people') x), '-')) || '</p>';
    end if;
  end loop;
  return jsonb_build_object(
    'subject', 'Clinic schedule ' || to_char(p_from, 'DD Mon') || ' - ' || to_char(p_to, 'DD Mon YYYY') || case when p_scope = 'own' then ' | ' || name else '' end,
    'scope', p_scope, 'from', p_from, 'to', p_to, 'member', p_member, 'rows', rows,
    'text', case when rows = '[]'::jsonb then 'No clinics in this range.' else ltrim(txt, E'\n') end,
    'html', case when rows = '[]'::jsonb then '<p>No clinics in this range.</p>' else html end);
end $$;




-- -------- service visit emails --------

-- Send one week of Service visits to one person: in-site inbox or email.
-- The owner runs this in the Supabase SQL Editor after review. Safe to run
-- again. Admin only. It reuses member_inbox and schedule_send_log, and the existing email_send() (Resend).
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
           coalesce((select coalesce(nullif(cm.short, ''), cm.name) || coalesce(nullif(' (' || (x ->> 'label') || ')', ' ()'), '') || ' | ' || (x ->> 'day') || ' ' || (x ->> 'half')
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
    html := html || '<p style="margin:0 0 4px">' || public.h(r.half || ' | ' || r.service || ': ' || r.resident
               || coalesce(nullif(' with ' || coalesce(r.provider, ''), ' with '), '')
               || coalesce(nullif(' (excused from ' || coalesce(r.clinic, '') || ')', ' (excused from )'), '')
               || case when r.status = 'done' then ' [done]' else '' end) || '</p>';
  end loop;
  return jsonb_build_object(
    'subject', 'Service visits ' || to_char(v_start, 'DD Mon') || ' - ' || to_char(v_end, 'DD Mon YYYY') || case when v_name is not null then ' | ' || v_name else '' end,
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
-- so anon is granted nothing.
-- Authenticated gets each rpc the site calls, plus each function a row
-- policy evaluates in that account's name. Helpers used only inside
-- security-definer functions (email_*, resend_key,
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
-- resend_key, email_send and handle_new_user are not touched.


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


-- ============================================================ manual presentation reminder
-- Admin RPCs for a hand-sent presentation reminder. Does not schedule cron.
-- Daily presentation reminders, when the owner schedules them, run at
-- 0 3 * * * UTC, which is 06:00 Asia/Riyadh.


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


create table if not exists public.manual_reminder_job (
  send_id    text primary key check (char_length(send_id) between 8 and 80),
  pres_id    text not null,
  subject    text not null,
  message    text not null,
  body_html  text not null,
  test_mode  boolean not null,
  people     jsonb not null,
  audience   jsonb,
  fill_presenter text,
  fill_date text,
  fill_time text,
  created_at timestamptz not null default now()
);

alter table public.manual_reminder_job add column if not exists audience jsonb;
alter table public.manual_reminder_job add column if not exists fill_presenter text;
alter table public.manual_reminder_job add column if not exists fill_date text;
alter table public.manual_reminder_job add column if not exists fill_time text;

alter table public.manual_reminder_job enable row level security;
revoke all on public.manual_reminder_job from public, anon, authenticated;

comment on table public.manual_reminder_job is
  'Frozen recipient list, subject and message for one manual reminder send. Written only by the admin send function.';


-- Turn a plain message into HTML. The text is escaped. Blank lines start a
-- new paragraph. Other line breaks become <br>.
create or replace function public.reminder_message_html(p_text text) returns text
language plpgsql immutable set search_path = public as $$
declare
  v text := replace(replace(coalesce(p_text, ''), E'\r\n', E'\n'), E'\r', E'\n');
  parts text[];
  para text;
  line text;
  inner_html text;
  html text := '';
begin
  parts := regexp_split_to_array(v, E'\n{2,}');
  foreach para in array parts loop
    inner_html := '';
    foreach line in array regexp_split_to_array(para, E'\n') loop
      if inner_html <> '' then
        inner_html := inner_html || '<br>';
      end if;
      inner_html := inner_html || public.h(line);
    end loop;
    if btrim(replace(inner_html, '<br>', '')) <> '' then
      html := html || '<p style="margin:0 0 14px">' || inner_html || '</p>';
    end if;
  end loop;
  return html;
end $$;


create or replace function public.reminder_manual_active(p_id text) returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce(public.member_active_on(p_id, public.riyadh_today()), false);
$$;


create or replace function public.reminder_manual_audience_ok(
  p_presenter boolean,
  p_supervisor boolean,
  p_residents boolean,
  p_consultants boolean,
  p_everyone boolean
) returns boolean
language sql immutable set search_path = public as $$
  select coalesce(p_presenter, false)
      or coalesce(p_supervisor, false)
      or coalesce(p_residents, false)
      or coalesce(p_consultants, false)
      or coalesce(p_everyone, false);
$$;


create or replace function public.reminder_manual_people(
  p_pres_id text,
  p_presenter boolean,
  p_supervisor boolean,
  p_residents boolean,
  p_consultants boolean,
  p_everyone boolean
) returns table (
  member_id text,
  member_name text,
  email text,
  skip_note text
)
language plpgsql stable security definer set search_path = public as $$
declare
  v_today date := public.riyadh_today();
  pr public.presentations%rowtype;
  presenter public.members%rowtype;
begin
  if char_length(btrim(coalesce(p_pres_id, ''))) not between 1 and 80 then
    raise exception 'Choose a presentation.';
  end if;
  if not public.reminder_manual_audience_ok(
    p_presenter, p_supervisor, p_residents, p_consultants, p_everyone
  ) then
    raise exception 'Choose who should receive the reminder.';
  end if;

  select * into pr from public.presentations where id = btrim(p_pres_id);
  if not found then
    raise exception 'That presentation is no longer on the list.';
  end if;
  if pr.kind not in ('talk', 'course') or pr.member_id is null then
    raise exception 'Choose a talk or course that has a presenter.';
  end if;
  if pr.date < v_today then
    raise exception 'Choose a presentation from today onward.';
  end if;

  select * into presenter from public.members where id = pr.member_id;

  return query
  with chosen as (
    select m.id, m.name, m.sort
      from public.members m
     where public.reminder_manual_active(m.id)
       and (
         (coalesce(p_everyone, false) and m.grp in ('resident', 'fellow', 'consultant', 'rotresident', 'rotfellow'))
         or (coalesce(p_residents, false) and m.grp = 'resident')
         or (coalesce(p_consultants, false) and m.grp = 'consultant')
         or (coalesce(p_presenter, false) and m.id = pr.member_id)
         or (
           coalesce(p_supervisor, false)
           and presenter.supervisor_id is not null
           and m.id = presenter.supervisor_id
         )
       )
  )
  select c.id,
         c.name,
         pe.email,
         case when coalesce(pe.email, '') = '' then 'no email address' else null end
    from chosen c
    left join lateral public.reminder_person_email(c.id) pe on true
   order by c.sort, c.name, c.id;
end $$;


create or replace function public.reminder_manual_counts(p_send_id text)
returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  v_sent integer := 0;
  v_skipped integer := 0;
  v_failed integer := 0;
  v_pending integer := 0;
  v_remaining integer := 0;
  v_total integer := 0;
  job public.manual_reminder_job%rowtype;
begin
  select count(*) filter (where status = 'sent'),
         count(*) filter (where status = 'skipped'),
         count(*) filter (where status = 'failed')
    into v_sent, v_skipped, v_failed
    from public.reminder_sent
   where kind = 'manual' and item = p_send_id;

  if to_regclass('net._http_response') is not null then
    select count(*) into v_pending
      from public.reminder_sent s
     where s.kind = 'manual'
       and s.item = p_send_id
       and s.status = 'sent'
       and s.request_id is not null
       and not exists (
         select 1 from net._http_response resp where resp.id = s.request_id
       );
  end if;

  select * into job from public.manual_reminder_job where send_id = p_send_id;
  if found then
    if job.test_mode then
      v_total := 1;
      if exists (
        select 1 from public.reminder_sent
         where kind = 'manual' and item = p_send_id and target = 'admin'
      ) then
        v_remaining := 0;
      else
        v_remaining := 1;
      end if;
    else
      select count(*) into v_total
        from jsonb_array_elements(job.people) p
       where coalesce(p ->> 'skip', '') = '';
      select count(*) into v_remaining
        from jsonb_array_elements(job.people) p
       where coalesce(p ->> 'skip', '') = ''
         and not exists (
           select 1 from public.reminder_sent s
            where s.kind = 'manual'
              and s.item = p_send_id
              and s.target = p ->> 'id'
         );
    end if;
  end if;

  return jsonb_build_object(
    'sent', v_sent,
    'skipped', v_skipped,
    'failed', v_failed,
    'pending', v_pending,
    'remaining', v_remaining,
    'total', v_total,
    'handled', greatest(v_total - v_remaining, 0),
    'done', v_remaining = 0
  );
end $$;


create or replace function public.reminder_titled_name(p_name text) returns text
language plpgsql immutable set search_path = public as $$
declare
  v text := btrim(regexp_replace(coalesce(p_name, ''), '\s+', ' ', 'g'));
begin
  v := regexp_replace(v, '^(Dr\.\s*|Dr\s+)', '', 'i');
  return v;
end $$;

create or replace function public.reminder_name_is_prof(p_name text) returns boolean
language sql immutable set search_path = public as $$
  select public.reminder_titled_name(p_name) ~* '^(Prof\.\s*|Prof\s+|Prof\.?$)';
$$;

create or replace function public.reminder_date_text(p_date date) returns text
language sql immutable set search_path = public as $$
  select case when p_date is null then ''
    else trim(to_char(p_date, 'FMDay')) || ', ' || trim(to_char(p_date, 'FMDD')) || ' ' || trim(to_char(p_date, 'FMMonth')) || ' ' || trim(to_char(p_date, 'YYYY'))
  end;
$$;

create or replace function public.reminder_time_text(p_time time) returns text
language sql immutable set search_path = public as $$
  select case when p_time is null then ''
    else trim(to_char(p_time, 'FMHH12:MI AM'))
  end;
$$;

create or replace function public.reminder_manual_role(
  p_member_id text,
  p_grp text,
  p_presenter_id text,
  p_supervisor_id text
) returns text
language sql immutable set search_path = public as $$
  select case
    when p_member_id is not null and p_member_id = p_presenter_id then 'the presenter'
    when p_supervisor_id is not null and p_member_id = p_supervisor_id then 'the assigned supervisor for the presenter'
    when p_grp in ('resident', 'rotresident') then 'a resident in the department'
    when p_grp in ('fellow', 'rotfellow') then 'a fellow in the department'
    when p_grp = 'consultant' then 'a consultant in the department'
    else ''
  end;
$$;

-- One pass over the plain text. Replacement text is not scanned again.
create or replace function public.reminder_fill_placeholders(
  p_text text,
  p_name text,
  p_role text,
  p_presenter text,
  p_date text,
  p_time text
) returns text
language plpgsql immutable set search_path = public as $$
declare
  src text := coalesce(p_text, '');
  out text := '';
  i integer := 1;
  n integer;
  rest text;
  hit text[];
  key text;
  display text;
  is_prof boolean;
begin
  if coalesce(btrim(p_time), '') = '' then
    src := regexp_replace(src, ',\s*at\s*\[time\]', '', 'gi');
    src := regexp_replace(src, '\s+at\s*\[time\]', '', 'gi');
  end if;
  n := char_length(src);
  while i <= n loop
    rest := substr(src, i);
    hit := regexp_match(rest, '^(Dr\.?)(\s*)\[(name|presenter)\]', 'i');
    if hit is not null then
      key := lower(hit[3]);
      if key = 'name' then
        display := public.reminder_titled_name(p_name);
        is_prof := public.reminder_name_is_prof(p_name);
      else
        display := public.reminder_titled_name(p_presenter);
        is_prof := public.reminder_name_is_prof(p_presenter);
      end if;
      if is_prof then
        out := out || display;
      else
        out := out || hit[1] || hit[2] || display;
      end if;
      i := i + char_length(hit[1] || hit[2] || '[' || hit[3] || ']');
    else
      hit := regexp_match(rest, '^\[(name|role|presenter|date|time)\]', 'i');
      if hit is not null then
        key := lower(hit[1]);
        if key = 'name' then
          out := out || public.reminder_titled_name(p_name);
        elsif key = 'role' then
          out := out || coalesce(p_role, '');
        elsif key = 'presenter' then
          out := out || public.reminder_titled_name(p_presenter);
        elsif key = 'date' then
          out := out || coalesce(p_date, '');
        else
          out := out || coalesce(p_time, '');
        end if;
        i := i + char_length(hit[1]) + 2;
      else
        out := out || substr(src, i, 1);
        i := i + 1;
      end if;
    end if;
  end loop;
  return out;
end $$;

create or replace function public.reminder_filled_subject(
  p_text text,
  p_name text,
  p_role text,
  p_presenter text,
  p_date text,
  p_time text
) returns text
language sql immutable set search_path = public as $$
  select left(btrim(regexp_replace(
    public.reminder_fill_placeholders(p_text, p_name, p_role, p_presenter, p_date, p_time),
    E'[\r\n]+', ' ', 'g'
  )), 180);
$$;

create or replace function public.admin_manual_reminder_preview(
  p_pres_id text,
  p_presenter boolean default true,
  p_supervisor boolean default false,
  p_residents boolean default false,
  p_consultants boolean default false,
  p_everyone boolean default false
) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  pr public.presentations%rowtype;
  presenter public.members%rowtype;
  recs jsonb := '[]'::jsonb;
  skips jsonb := '[]'::jsonb;
  r record;
  n integer := 0;
  skip_n integer := 0;
  has_sup boolean := false;
  reason text := '';
  v_role text;
  v_grp text;
begin
  if auth.uid() is null or public.app_role() is distinct from 'admin' then
    raise exception 'Only the admin can send a presentation reminder.' using errcode = '42501';
  end if;

  if char_length(btrim(coalesce(p_pres_id, ''))) between 1 and 80 then
    select * into pr from public.presentations where id = btrim(p_pres_id);
    if found and pr.member_id is not null then
      select * into presenter from public.members where id = pr.member_id;
      if presenter.supervisor_id is null then
        reason := 'This presenter has no supervisor.';
      elsif not public.reminder_manual_active(presenter.supervisor_id) then
        reason := 'Their supervisor is no longer active.';
        has_sup := false;
      else
        has_sup := true;
      end if;
    end if;
  end if;

  for r in
    select * from public.reminder_manual_people(
      p_pres_id, p_presenter, p_supervisor, p_residents, p_consultants, p_everyone
    )
  loop
    select m.grp into v_grp from public.members m where m.id = r.member_id;
    v_role := public.reminder_manual_role(r.member_id, v_grp, pr.member_id, presenter.supervisor_id);
    if r.skip_note is null then
      recs := recs || jsonb_build_array(jsonb_build_object('id', r.member_id, 'name', r.member_name, 'role', v_role));
      n := n + 1;
    else
      skips := skips || jsonb_build_array(jsonb_build_object(
        'id', r.member_id, 'name', r.member_name, 'reason', r.skip_note, 'role', v_role
      ));
      skip_n := skip_n + 1;
    end if;
  end loop;

  return jsonb_build_object(
    'testMode', public.reminder_test_mode(),
    'emailOn', coalesce((public.email_cfg() ->> 'on')::boolean, false),
    'hasSupervisor', has_sup,
    'supervisorReason', reason,
    'recipients', recs,
    'skipped', skips,
    'count', n,
    'skippedCount', skip_n,
    'supportsPlaceholders', true
  );
end $$;

create or replace function public.admin_manual_reminder_send(
  p_pres_id text,
  p_send_id text,
  p_presenter boolean,
  p_supervisor boolean,
  p_residents boolean,
  p_consultants boolean,
  p_everyone boolean,
  p_subject text,
  p_message text,
  p_test_mode boolean
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_today date := public.riyadh_today();
  v_send text := btrim(coalesce(p_send_id, ''));
  v_subject text;
  v_message text;
  v_html text;
  v_test boolean;
  v_admin text;
  v_site text;
  v_to text;
  v_id bigint;
  v_names text := '';
  v_batch integer := 0;
  v_limit integer := 5;
  v_legacy boolean := false;
  v_presenter text;
  v_date text;
  v_time text;
  v_filled_subject text;
  v_filled_message text;
  v_first_name text := '';
  job public.manual_reminder_job%rowtype;
  person jsonb;
  pr public.presentations%rowtype;
  presenter public.members%rowtype;
  counts jsonb;
begin
  if auth.uid() is null or public.app_role() is distinct from 'admin' then
    raise exception 'Only the admin can send a presentation reminder.' using errcode = '42501';
  end if;

  if v_send !~ '^[A-Za-z0-9._-]{8,80}$' then
    raise exception 'The send could not be started. Close the form and try again.';
  end if;

  v_test := public.reminder_test_mode();
  perform pg_advisory_xact_lock(hashtext('manual-reminder-' || v_send));

  select * into job from public.manual_reminder_job where send_id = v_send;
  if p_test_mode is distinct from v_test then
    if not found then
      raise exception 'Test mode changed. Close the form and open Send reminder again. Nothing was sent.';
    end if;
    raise exception 'Test mode changed. Sending stopped. % emails were already queued.',
      (select count(*) from public.reminder_sent
        where kind = 'manual' and item = v_send and status = 'sent');
  end if;

  if not found then
    v_subject := btrim(regexp_replace(coalesce(p_subject, ''), E'[\r\n]+', ' ', 'g'));
    v_subject := left(v_subject, 180);
    if v_subject = '' then
      raise exception 'Write a subject.';
    end if;

    v_message := replace(replace(coalesce(p_message, ''), E'\r\n', E'\n'), E'\r', E'\n');
    if btrim(v_message) = '' then
      raise exception 'Write a message.';
    end if;
    if char_length(v_message) > 8000 then
      raise exception 'The message is too long.';
    end if;

    select * into pr from public.presentations where id = btrim(p_pres_id);
    if not found then
      raise exception 'That presentation is no longer on the list.';
    end if;
    select * into presenter from public.members where id = pr.member_id;
    v_presenter := coalesce(presenter.name, '');
    v_date := public.reminder_date_text(pr.date);
    v_time := public.reminder_time_text(pr.start_time);

    v_html := public.reminder_message_html(v_message);
    insert into public.manual_reminder_job (
      send_id, pres_id, subject, message, body_html, test_mode, people, audience,
      fill_presenter, fill_date, fill_time
    )
    select v_send,
           btrim(p_pres_id),
           v_subject,
           v_message,
           v_html,
           v_test,
           resolved.people,
           jsonb_build_object(
             'presenter', coalesce(p_presenter, false),
             'supervisor', coalesce(p_supervisor, false),
             'residents', coalesce(p_residents, false),
             'consultants', coalesce(p_consultants, false),
             'everyone', coalesce(p_everyone, false)
           ),
           v_presenter,
           v_date,
           v_time
      from (
        select coalesce(jsonb_agg(jsonb_build_object(
                 'id', p.member_id,
                 'name', p.member_name,
                 'email', p.email,
                 'skip', p.skip_note,
                 'role', public.reminder_manual_role(
                   p.member_id, m.grp, pr.member_id, presenter.supervisor_id
                 )
               ) order by p.member_name, p.member_id), '[]'::jsonb) as people
          from public.reminder_manual_people(
            p_pres_id, p_presenter, p_supervisor, p_residents, p_consultants, p_everyone
          ) p
          join public.members m on m.id = p.member_id
      ) resolved;

    select * into job from public.manual_reminder_job where send_id = v_send;
  else
    v_subject := btrim(regexp_replace(coalesce(p_subject, ''), E'[\r\n]+', ' ', 'g'));
    v_subject := left(v_subject, 180);
    v_message := replace(replace(coalesce(p_message, ''), E'\r\n', E'\n'), E'\r', E'\n');
    if job.pres_id is distinct from btrim(coalesce(p_pres_id, ''))
       or job.subject is distinct from v_subject
       or job.message is distinct from v_message
       or (
         job.audience is not null
         and job.audience is distinct from jsonb_build_object(
           'presenter', coalesce(p_presenter, false),
           'supervisor', coalesce(p_supervisor, false),
           'residents', coalesce(p_residents, false),
           'consultants', coalesce(p_consultants, false),
           'everyone', coalesce(p_everyone, false)
         )
       ) then
      raise exception 'This send already started with a different presentation, audience or message. Continue that send, or start a new reminder.';
    end if;
  end if;

  if jsonb_typeof(job.people) = 'array'
     and jsonb_array_length(job.people) > 0
     and not (job.people -> 0 ? 'role') then
    v_legacy := true;
  end if;

  v_site := coalesce(public.email_cfg() ->> 'site', 'https://kkuh-cap-hub.netlify.app');
  perform public.reminder_record_http_errors();

  if job.test_mode then
    if exists (
      select 1 from public.reminder_sent
       where kind = 'manual' and item = v_send and target = 'admin'
    ) then
      counts := public.reminder_manual_counts(v_send);
      return counts || jsonb_build_object('testMode', true, 'already', true);
    end if;

    for person in select value from jsonb_array_elements(job.people)
    loop
      if coalesce(person ->> 'skip', '') <> '' then
        perform public.reminder_log(
          'manual', person ->> 'id', v_send, v_today, person ->> 'email', null, 'skipped',
          job.subject, person ->> 'skip', null
        );
      else
        if v_first_name = '' then
          v_first_name := coalesce(person ->> 'name', '');
          if not v_legacy then
            v_filled_subject := public.reminder_filled_subject(
              job.subject, person ->> 'name', person ->> 'role',
              job.fill_presenter, job.fill_date, job.fill_time
            );
            v_filled_message := public.reminder_fill_placeholders(
              job.message, person ->> 'name', person ->> 'role',
              job.fill_presenter, job.fill_date, job.fill_time
            );
            v_html := public.reminder_message_html(v_filled_message);
          end if;
        end if;
        if v_names <> '' then
          v_names := v_names || ', ';
        end if;
        v_names := v_names || coalesce(person ->> 'name', '');
      end if;
    end loop;

    if v_legacy then
      v_filled_subject := job.subject;
      v_html := job.body_html;
    elsif v_filled_subject is null then
      select value into person
        from jsonb_array_elements(job.people)
       limit 1;
      v_filled_subject := public.reminder_filled_subject(
        job.subject,
        coalesce(person ->> 'name', ''),
        coalesce(person ->> 'role', ''),
        job.fill_presenter, job.fill_date, job.fill_time
      );
      v_filled_message := public.reminder_fill_placeholders(
        job.message,
        coalesce(person ->> 'name', ''),
        coalesce(person ->> 'role', ''),
        job.fill_presenter, job.fill_date, job.fill_time
      );
      v_html := public.reminder_message_html(v_filled_message);
    end if;

    v_admin := public.reminder_admin_email();
    if coalesce(v_admin, '') = '' then
      perform public.reminder_log(
        'manual', 'admin', v_send, v_today, null, null, 'failed',
        job.subject, 'test mode is on and the admin has no email', null
      );
    else
      begin
        v_id := public.reminder_send_gmail(
          v_admin,
          '[TEST] ' || v_filled_subject,
          public.email_wrap(
            '<p style="margin:0 0 14px;padding:8px 10px;background:#fbeac6;border-radius:8px"><b>Test mode.</b> '
            || case when v_legacy or v_first_name = '' then ''
                    else 'This copy shows the email for ' || public.h(v_first_name) || '. ' end
            || 'This message would have gone to '
            || public.h(coalesce(nullif(v_names, ''), 'nobody'))
            || '.</p>' || v_html,
            v_site
          )
        );
        perform public.reminder_log(
          'manual', 'admin', v_send, v_today, nullif(v_names, ''), v_admin, 'sent',
          '[TEST] ' || v_filled_subject, 'test mode', v_id
        );
      exception when others then
        perform public.reminder_log(
          'manual', 'admin', v_send, v_today, nullif(v_names, ''), v_admin, 'failed',
          '[TEST] ' || v_filled_subject, left(sqlerrm, 500), null
        );
      end;
    end if;

    counts := public.reminder_manual_counts(v_send);
    return counts || jsonb_build_object('testMode', true, 'already', false);
  end if;

  if coalesce((public.email_cfg() ->> 'on')::boolean, false) is not true then
    for person in select value from jsonb_array_elements(job.people)
    loop
      if not exists (
        select 1 from public.reminder_sent s
         where s.kind = 'manual' and s.item = v_send and s.target = person ->> 'id'
      ) then
        perform public.reminder_log(
          'manual', person ->> 'id', v_send, v_today, person ->> 'email', null, 'skipped',
          job.subject, 'email is switched off', null
        );
      end if;
    end loop;
    counts := public.reminder_manual_counts(v_send);
    return counts || jsonb_build_object('testMode', false, 'already', false);
  end if;

  for person in select value from jsonb_array_elements(job.people)
  loop
    if exists (
      select 1 from public.reminder_sent s
       where s.kind = 'manual' and s.item = v_send and s.target = person ->> 'id'
    ) then
      continue;
    end if;

    if coalesce(person ->> 'skip', '') <> '' then
      perform public.reminder_log(
        'manual', person ->> 'id', v_send, v_today, person ->> 'email', null, 'skipped',
        job.subject, person ->> 'skip', null
      );
      continue;
    end if;

    if v_batch >= v_limit then
      exit;
    end if;

    v_to := btrim(coalesce(person ->> 'email', ''));
    if v_legacy then
      v_filled_subject := job.subject;
      v_html := job.body_html;
    else
      v_filled_subject := public.reminder_filled_subject(
        job.subject, person ->> 'name', person ->> 'role',
        job.fill_presenter, job.fill_date, job.fill_time
      );
      v_filled_message := public.reminder_fill_placeholders(
        job.message, person ->> 'name', person ->> 'role',
        job.fill_presenter, job.fill_date, job.fill_time
      );
      v_html := public.reminder_message_html(v_filled_message);
    end if;
    begin
      v_id := public.reminder_send_gmail(
        v_to, v_filled_subject, public.email_wrap(v_html, v_site)
      );
      perform public.reminder_log(
        'manual', person ->> 'id', v_send, v_today, v_to, v_to, 'sent',
        v_filled_subject, 'presentation ' || job.pres_id, v_id
      );
    exception when others then
      perform public.reminder_log(
        'manual', person ->> 'id', v_send, v_today, v_to, v_to, 'failed',
        v_filled_subject, left(sqlerrm, 500), null
      );
    end;
    v_batch := v_batch + 1;
  end loop;

  counts := public.reminder_manual_counts(v_send);
  return counts || jsonb_build_object('testMode', false, 'already', false);
end $$;

create or replace function public.admin_manual_reminder_status(p_send_id text)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_send text := btrim(coalesce(p_send_id, ''));
  counts jsonb;
  job public.manual_reminder_job%rowtype;
begin
  if auth.uid() is null or public.app_role() is distinct from 'admin' then
    raise exception 'Only the admin can send a presentation reminder.' using errcode = '42501';
  end if;
  if v_send !~ '^[A-Za-z0-9._-]{8,80}$' then
    raise exception 'The send could not be started. Close the form and try again.';
  end if;

  perform public.reminder_record_http_errors();
  counts := public.reminder_manual_counts(v_send);
  select * into job from public.manual_reminder_job where send_id = v_send;
  return counts || jsonb_build_object(
    'testMode', case when found then job.test_mode else public.reminder_test_mode() end,
    'stored', found
  );
end $$;


revoke all on function public.reminder_message_html(text) from public, anon, authenticated;
revoke all on function public.reminder_manual_active(text) from public, anon, authenticated;
revoke all on function public.reminder_manual_audience_ok(boolean, boolean, boolean, boolean, boolean) from public, anon, authenticated;
revoke all on function public.reminder_manual_people(text, boolean, boolean, boolean, boolean, boolean) from public, anon, authenticated;
revoke all on function public.reminder_manual_counts(text) from public, anon, authenticated;
revoke all on function public.reminder_titled_name(text) from public, anon, authenticated;
revoke all on function public.reminder_name_is_prof(text) from public, anon, authenticated;
revoke all on function public.reminder_date_text(date) from public, anon, authenticated;
revoke all on function public.reminder_time_text(time) from public, anon, authenticated;
revoke all on function public.reminder_manual_role(text, text, text, text) from public, anon, authenticated;
revoke all on function public.reminder_fill_placeholders(text, text, text, text, text, text) from public, anon, authenticated;
revoke all on function public.reminder_filled_subject(text, text, text, text, text, text) from public, anon, authenticated;

revoke all on function public.admin_manual_reminder_preview(text, boolean, boolean, boolean, boolean, boolean) from public, anon, authenticated;
revoke all on function public.admin_manual_reminder_send(text, text, boolean, boolean, boolean, boolean, boolean, text, text, boolean) from public, anon, authenticated;
revoke all on function public.admin_manual_reminder_status(text) from public, anon, authenticated;

grant execute on function public.admin_manual_reminder_preview(text, boolean, boolean, boolean, boolean, boolean) to authenticated;
grant execute on function public.admin_manual_reminder_send(text, text, boolean, boolean, boolean, boolean, boolean, text, text, boolean) to authenticated;
grant execute on function public.admin_manual_reminder_status(text) to authenticated;

comment on function public.admin_manual_reminder_preview(text, boolean, boolean, boolean, boolean, boolean) is
  'Admin preview of a manual presentation reminder. Resolves recipients and each person''s role wording. Does not send email.';

comment on function public.admin_manual_reminder_send(text, text, boolean, boolean, boolean, boolean, boolean, text, text, boolean) is
  'Admin send of one batch of a manual presentation reminder. Fills Name and Role for each person. A job started before placeholders still finishes with its stored HTML.';

comment on function public.admin_manual_reminder_status(text) is
  'Admin status for one manual reminder send. Records later mail errors and returns queued, skipped, failed and still-waiting counts.';



-- Monthly CL Counts access (2026-12-28)

set local lock_timeout = '3s';
set local statement_timeout = '120s';

do $pre$
begin
  if to_regclass('public.records') is null
     or to_regclass('public.config') is null
     or to_regclass('public.profiles') is null
     or to_regclass('public.members') is null
     or to_regprocedure('public.app_role()') is null
     or to_regprocedure('public.app_page(text)') is null then
    raise exception 'Apply database/dept/schema.sql (the department schema) first.';
  end if;
end
$pre$;

create schema if not exists private;

-- ---------------------------------------------------------------- what the rollback undoes
-- kind 'access_list': clcounts was appended to config.access -> target.
-- kind 'member_pages': clcounts was appended to members.pages of member target.
-- kind 'profile_page': clcounts was appended only to the coordinator account.
-- kind 'object': detail is the definition this file replaced, or null when
-- this file created the object.
create table if not exists private.cl_coord_access_undo (
  kind     text not null check (kind in ('access_list', 'member_pages', 'profile_page', 'object')),
  target   text not null,
  detail   text,
  added_at timestamptz not null default now(),
  primary key (kind, target)
);

alter table private.cl_coord_access_undo enable row level security;
revoke all on private.cl_coord_access_undo from public, anon, authenticated;

comment on table private.cl_coord_access_undo is
  'What database/2026-12-28-clinic-coordinator-cl-access.sql added, so its rollback removes exactly that. No API role can read it.';


-- ---------------------------------------------------------------- CL case rows
drop policy if exists records_cl_coord_read on public.records;
create policy records_cl_coord_read on public.records for select to authenticated
  using (
    type = 'cl'
    and status = 'approved'
    and (select public.app_role()) = 'cliniccoord'
    and (select public.app_page('clcounts'))
  );

drop policy if exists records_cl_coord_insert on public.records;
create policy records_cl_coord_insert on public.records for insert to authenticated
  with check (
    type = 'cl'
    and status = 'approved'
    and (select public.app_role()) = 'cliniccoord'
    and (select public.app_page('clcounts'))
  );

drop policy if exists records_cl_coord_update on public.records;
create policy records_cl_coord_update on public.records for update to authenticated
  using (
    type = 'cl'
    and status = 'approved'
    and (select public.app_role()) = 'cliniccoord'
    and (select public.app_page('clcounts'))
  )
  with check (
    type = 'cl'
    and status = 'approved'
    and (select public.app_role()) = 'cliniccoord'
    and (select public.app_page('clcounts'))
  );

drop policy if exists records_cl_coord_delete on public.records;
create policy records_cl_coord_delete on public.records for delete to authenticated
  using (
    type = 'cl'
    and status = 'approved'
    and (select public.app_role()) = 'cliniccoord'
    and (select public.app_page('clcounts'))
  );

comment on policy records_cl_coord_read on public.records is
  'Clinic coordinator with Monthly CL Counts open: approved CL case rows. Other roles use records_read.';


-- Audit columns for a CL row written by an account other than the admin.
-- The admin path, and SQL with no session, are left as they are.
create or replace function public.records_cl_stamp() returns trigger
language plpgsql
set search_path = public
as $$
begin
  -- cl-coord-access-2026-12-28
  if auth.uid() is null or public.app_role() is not distinct from 'admin' then
    return new;
  end if;
  if tg_op = 'INSERT' then
    if new.type = 'cl' and new.status = 'approved' then
      new.decided_by := auth.uid();
      new.decided_at := now();
    end if;
  elsif old.type = 'cl' or new.type = 'cl' then
    new.submitted_by := old.submitted_by;
    new.submitted_at := old.submitted_at;
    new.decided_by := auth.uid();
    new.decided_at := now();
    new.decision_note := old.decision_note;
  end if;
  return new;
end $$;

revoke all on function public.records_cl_stamp() from public, anon, authenticated;

-- Runs after records_audit_guard (triggers fire in name order).
drop trigger if exists records_cl_stamp on public.records;
create trigger records_cl_stamp before insert or update on public.records
  for each row execute function public.records_cl_stamp();


-- ---------------------------------------------------------------- Choose and Edit numbers
drop policy if exists config_cl_coord_insert on public.config;
create policy config_cl_coord_insert on public.config for insert to authenticated
  with check (
    key in ('clcover', 'clCountAdjust')
    and jsonb_typeof(value) = 'object'
    and (select public.app_role()) = 'cliniccoord'
    and (select public.app_page('clcounts'))
  );

drop policy if exists config_cl_coord_update on public.config;
create policy config_cl_coord_update on public.config for update to authenticated
  using (
    key in ('clcover', 'clCountAdjust')
    and (select public.app_role()) = 'cliniccoord'
    and (select public.app_page('clcounts'))
  )
  with check (
    key in ('clcover', 'clCountAdjust')
    and jsonb_typeof(value) = 'object'
    and (select public.app_role()) = 'cliniccoord'
    and (select public.app_page('clcounts'))
  );


-- Keep the definition (or the absence) of cl_count_adjust_guard and its
-- trigger for the rollback. A copy already marked as this file's version is
-- not kept, so a second run never stores this file's own text.
do $keep$
declare
  v_def text;
begin
  if to_regprocedure('public.cl_count_adjust_guard()') is null then
    insert into private.cl_coord_access_undo (kind, target, detail)
    values ('object', 'function public.cl_count_adjust_guard()', null)
    on conflict (kind, target) do nothing;
  else
    select p.prosrc into v_def from pg_proc p where p.oid = to_regprocedure('public.cl_count_adjust_guard()');
    if position('cl-coord-access-2026-12-28' in v_def) = 0 then
      insert into private.cl_coord_access_undo (kind, target, detail)
      values ('object', 'function public.cl_count_adjust_guard()',
              pg_get_functiondef('public.cl_count_adjust_guard()'::regprocedure))
      on conflict (kind, target) do nothing;
    end if;
  end if;
  if not exists (
    select 1 from pg_trigger t
     where t.tgrelid = 'public.config'::regclass and t.tgname = 'config_cl_count_adjust' and not t.tgisinternal
  ) then
    insert into private.cl_coord_access_undo (kind, target, detail)
    values ('object', 'trigger config_cl_count_adjust', null)
    on conflict (kind, target) do nothing;
  end if;
end
$keep$;

-- Same number cleanup as before. The admin, or an unlocked clinic coordinator
-- who can open Monthly CL Counts, may save it. SQL with no session still can.
create or replace function public.cl_count_adjust_guard() returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  -- cl-coord-access-2026-12-28
  if new.key is distinct from 'clCountAdjust' then
    return new;
  end if;
  if auth.uid() is not null and not exists (
    select 1 from public.profiles
     where user_id = auth.uid()
       and not coalesce(locked, false)
       and (role = 'admin' or (role = 'cliniccoord' and public.app_page('clcounts')))
  ) then
    raise exception 'Only the admin or the clinic coordinator can change the monthly CL counts.' using errcode = '42501';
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
end;
$$;

revoke all on function public.cl_count_adjust_guard() from public, anon, authenticated;

drop trigger if exists config_cl_count_adjust on public.config;
create trigger config_cl_count_adjust
  before insert or update of value on public.config
  for each row execute function public.cl_count_adjust_guard();


-- Older base schema only: active_pages_guard() also refuses clCountAdjust for
-- anyone but the admin. Leave that key to config_cl_count_adjust above.
do $apg$
declare
  v_def text;
begin
  select pg_get_triggerdef(t.oid) into v_def
    from pg_trigger t
   where t.tgrelid = 'public.config'::regclass
     and t.tgname = 'active_pages_guard'
     and not t.tgisinternal;
  if v_def is null or v_def ilike '%clCountAdjust%'
     or pg_get_functiondef(to_regprocedure('public.active_pages_guard()')) not ilike '%clCountAdjust%' then
    return;
  end if;
  insert into private.cl_coord_access_undo (kind, target, detail)
  values ('object', 'trigger active_pages_guard', v_def)
  on conflict (kind, target) do nothing;
  drop trigger active_pages_guard on public.config;
  create trigger active_pages_guard
    before insert or update of value on public.config
    for each row
    when (new.key is distinct from 'clCountAdjust')
    execute function public.active_pages_guard();
end
$apg$;


-- ---------------------------------------------------------------- saved page lists
-- A saved role list for cliniccoord that lacks clcounts gains it at the end.
do $access$
declare
  v_cur jsonb;
begin
  select c.value into v_cur from public.config c where c.key = 'access' for update;
  if v_cur is null
     or jsonb_typeof(v_cur) is distinct from 'object'
     or jsonb_typeof(v_cur -> 'cliniccoord') is distinct from 'array'
     or (v_cur -> 'cliniccoord') ? 'clcounts' then
    return;
  end if;
  update public.config
     set value = jsonb_set(v_cur, '{cliniccoord}', (v_cur -> 'cliniccoord') || '["clcounts"]'::jsonb)
   where key = 'access';
  insert into private.cl_coord_access_undo (kind, target)
  values ('access_list', 'cliniccoord')
  on conflict (kind, target) do nothing;
end
$access$;

-- A person's own page list (members.pages) when that person's accounts are
-- clinic coordinator accounts. A person who also has an account with another
-- role (other than admin, which ignores this list, or waiting) is left alone,
-- so no other role gains the page.
with target as (
  select m.id
    from public.members m
   where m.pages is not null
     and not ('clcounts' = any (m.pages))
     and exists (
       select 1 from public.profiles p
        where p.member_id = m.id and p.role = 'cliniccoord'
     )
     and not exists (
       select 1 from public.profiles p
        where p.member_id = m.id and p.role not in ('cliniccoord', 'admin', 'pending')
     )
), changed as (
  update public.members m
     set pages = m.pages || array['clcounts']
    from target t
   where m.id = t.id
  returning m.id
)
insert into private.cl_coord_access_undo (kind, target)
select 'member_pages', c.id from changed c
on conflict (kind, target) do nothing;

-- A shared member's saved pages override role defaults. Grant the missing
-- page to the coordinator profile alone. Explicit page removals still win.
with changed as (
  update public.profiles p
     set access_add = array_append(p.access_add, 'clcounts')
    from public.members m
   where p.role = 'cliniccoord' and p.member_id = m.id
     and m.pages is not null and not ('clcounts' = any(m.pages))
     and not ('clcounts' = any(p.access_add)) and not ('clcounts' = any(p.access_remove))
  returning p.user_id
)
insert into private.cl_coord_access_undo (kind, target)
select 'profile_page', user_id::text from changed
on conflict (kind, target) do nothing;

-- Clinic email attachments (2026-12-28)
create schema if not exists private;

-- Shared by the two previews and the full (unfiltered) PDF.
create or replace function private.clinic_people(ids jsonb, clinic jsonb, d date)
returns table(display_name text, person jsonb)
language sql stable set search_path = public, pg_temp as $$
  with assigned as (
    select m.*,
      (exists (select from public.records r where r.type='leave' and r.status='approved'
        and r.member_id=m.id and d between public.safe_date(r.data->>'from')
          and public.safe_date(coalesce(nullif(r.data->>'to',''),r.data->>'from')))
       or exists (select from public.fellow_leave f where f.member_id=m.id
        and d between f.date_from and f.date_to)) as away,
      exists (
        select from public.config c,
          jsonb_array_elements(case when jsonb_typeof(c.value)='array' then c.value else '[]' end) g
        where c.key='groupTherapy' and coalesce(g->>'id','') <> ''
          and (coalesce(g->>'from','')='' or (g->>'from' ~ '^\d{4}-\d{2}-\d{2}$' and g->>'from' <= d::text))
          and (coalesce(g->>'to','')='' or (g->>'to' ~ '^\d{4}-\d{2}-\d{2}$' and g->>'to' >= d::text))
          and (select a->>'clinic' from jsonb_array_elements(
            case when jsonb_typeof(g->'members')='array' then g->'members' else '[]' end) a
            where a->>'memberId'=m.id and coalesce(a->>'clinic','')<>'' limit 1) = clinic->>'key'
      ) as held
    from jsonb_array_elements_text(ids) a(id) join public.members m on m.id=a.id
    where public.member_active_on(m.id,d)
  )
  select name || case when away then ' (On leave)' else '' end
              || case when held then ' (On hold for group therapy)' else '' end,
    jsonb_build_object('name',name,'grp',grp,'level',level,'leave',away,'hold',held,
      'star',supervisor_id=clinic->>'consultant')
  from assigned order by sort,name
$$;

create or replace function private.clinic_grid(first_day date,last_day date) returns jsonb
language plpgsql stable set search_path = public, pg_temp as $$
declare
  d date;
  wd text;
  per public.periods;
  clinics jsonb;
  fixed jsonb;
  holidays jsonb;
  boxes jsonb;
  days jsonb := '[]';
begin
  select value into clinics from public.config where key='clinics';
  select value into fixed from public.config where key='fixed';
  select value->'holidays' into holidays from public.config where key='settings';
  for d in select first_day+i from generate_series(0,last_day-first_day) i loop
    if extract(dow from d)>4 then continue; end if;
    wd := public.dow_short(d);
    select * into per from public.periods p where p.date_from <= d
      order by (p.date_to is null or d <= p.date_to) desc,p.date_from desc,p.id desc limit 1;
    select jsonb_agg(jsonb_build_object(
      'half',cl->>'half','label',cl->>'label','consultant',coalesce(nullif(m.short,''),m.name,''),
      'closed',public.clinic_is_closed(cl->>'key',d,per.closed),
      'people',coalesce((select jsonb_agg(person)
        from private.clinic_people(per.assign->(cl->>'key'),cl,d)), '[]')
    ) order by ord) into boxes
    from jsonb_array_elements(clinics) with ordinality a(cl,ord)
    left join public.members m on m.id=cl->>'consultant'
    where cl->>'day'=wd and coalesce(cl->>'from','') <= d::text;
    days := days || jsonb_build_object('date',d,'clinics',coalesce(boxes,'[]'),
      'AM',fixed->>(wd||' AM'),'PM',fixed->>(wd||' PM'),
      'holiday',(select coalesce(nullif(h->>'label',''),'Holiday')
        from jsonb_array_elements(holidays) h where h->>'date'=d::text limit 1));
  end loop;
  return jsonb_build_object('days',days,'from',first_day,'to',last_day);
end $$;

revoke all on function private.clinic_people(jsonb,jsonb,date), private.clinic_grid(date,date)
  from public,anon,authenticated;

-- Preserve local page checks, sender defaults and grants. Build restricted
-- attachment overloads from the installed provider functions. The original
-- signatures (including all non-schedule calls) are untouched.
do $providers$
declare
  src text;
  prepared text;
begin
  src := pg_get_functiondef('public.email_send(text,text,text,text)'::regprocedure);
  prepared := replace(src,'p_html text)','p_html text, p_files jsonb)');
  prepared := replace(prepared,'''html'', p_html)', '''html'', p_html, ''attachments'', p_files)');
  if prepared not like '%p_files jsonb%' or prepared not like '%''attachments'', p_files%' then
    raise exception 'Unexpected email_send definition';
  end if;
  execute prepared;
  src := pg_get_functiondef('public.reminder_send_gmail(text,text,text)'::regprocedure);
  prepared := replace(src,'p_html text)','p_html text, p_files jsonb)');
  prepared := replace(prepared,'''html'', p_html)', '''html'', p_html, ''attachments'', p_files)');
  if prepared not like '%p_files jsonb%' or prepared not like '%''attachments'', p_files%' then
    raise exception 'Unexpected reminder_send_gmail definition';
  end if;
  execute prepared;
end $providers$;
revoke all on function public.email_send(text,text,text,text,jsonb),
  public.reminder_send_gmail(text,text,text,jsonb) from public,anon,authenticated;

-- Negative temporary request IDs keep renderer responses out of existing
-- delivery error tracking. Replace them with actual provider IDs at dispatch.
create table if not exists private.clinic_mail (
  id bigserial primary key, gmail boolean not null, recipient text not null,
  subject text not null, html text not null, render_id bigint,
  queued_at timestamptz not null default clock_timestamp()
);
alter table private.clinic_mail enable row level security;
revoke all on private.clinic_mail from public,anon,authenticated;

create or replace function private.queue_clinic_mail(gmail boolean, recipient text, subject text,
  html text, first_day date,last_day date) returns bigint
language plpgsql set search_path = public, pg_temp as $$
declare
  origin text;
  token text;
  rid bigint;
  job bigint;
  running boolean := false;
begin
  -- A disabled/missing scheduler must not silently strand new messages.
  if to_regclass('cron.job') is not null then
    select exists(select from cron.job where jobname='cap-clinic-pdf-mail' and active) into running;
  end if;
  if not running then
    raise warning 'Clinic PDF worker unavailable. Sending without attachment.';
    return case when gmail then public.reminder_send_gmail(recipient,subject,html)
      else public.email_send('schedule',recipient,subject,html) end;
  end if;
  begin
    select rtrim(btrim(decrypted_secret),'/') into origin from vault.decrypted_secrets where name='supabase_url';
    select btrim(decrypted_secret) into token from vault.decrypted_secrets where name='secret_key';
    if origin ~ '^https://[A-Za-z0-9.-]+\.supabase\.co$' and coalesce(token,'') <> '' then
      rid := net.http_post(url:=origin||'/functions/v1/schedule-pdf',
        headers:=jsonb_build_object('Content-Type','application/json','apikey',token),
        body:=private.clinic_grid(first_day,last_day),timeout_milliseconds:=20000);
    end if;
  exception when others then
    rid := null;
  end;
  insert into private.clinic_mail(gmail,recipient,subject,html,render_id)
    values(gmail,recipient,subject,html,rid) returning id into job;
  return -job;
end $$;

create or replace function private.dispatch_clinic_mail() returns void
language plpgsql set search_path = public, pg_temp as $$
declare
  j record;
  pdf text;
  files jsonb;
  rid bigint;
  failure text;
begin
  for j in
    select q.*,r.status_code,r.content from private.clinic_mail q
    left join net._http_response r on r.id=q.render_id
    where q.render_id is null or r.id is not null or q.queued_at < clock_timestamp()-interval '90 seconds'
    order by q.id limit 10 for update of q skip locked
  loop
    files := null;
    failure := null;
    rid := null;
    begin
      if j.status_code=200 then
        pdf := j.content::jsonb->>'content';
        if length(pdf) between 100 and 10000000 and pdf like 'JVBERi0%'
           and position('%%EOF'::bytea in decode(pdf,'base64')) > 0 then
          files := jsonb_build_array(jsonb_build_object('filename','clinic-schedule.pdf','content',pdf));
        end if;
      end if;
    exception when others then
      files := null;
    end;
    if files is null then failure := 'PDF rendering failed or timed out. No attachment.'; end if;
    begin
      if j.gmail then
        rid := case when files is null then public.reminder_send_gmail(j.recipient,j.subject,j.html)
          else public.reminder_send_gmail(j.recipient,j.subject,j.html,files) end;
      else
        rid := case when files is null then public.email_send('schedule',j.recipient,j.subject,j.html)
          else public.email_send('schedule',j.recipient,j.subject,j.html,files) end;
      end if;
    exception when others then
      failure := concat_ws(' ',failure,'Unable to queue provider request.');
    end;
    if j.gmail then
      update public.reminder_sent set request_id=rid,
        status=case when rid is null then 'failed' else 'sent' end,
        note=nullif(concat_ws(' ',note,failure),'')
        where kind='consultant_week' and request_id=-j.id;
    else
      update public.schedule_send_log set request_id=rid,
        status=case when rid is null then 'failed' else 'queued' end,note=failure
        where channel='email' and request_id=-j.id;
    end if;
    delete from private.clinic_mail where id=j.id;
  end loop;
end $$;

revoke all on function private.queue_clinic_mail(boolean,text,text,text,date,date),
  private.dispatch_clinic_mail() from public,anon,authenticated;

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
                                 || case when coalesce(e.reason, '') <> '' then ' | ' || e.reason else '' end
                            from public.clinic_edit_on(cl ->> 'key', d) e), 'Closed')));
        continue;
      end if;
      select coalesce(jsonb_agg(display_name), '[]'::jsonb) into people
        from private.clinic_people(per.assign -> (cl ->> 'key'), cl, d);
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
      html := html || '<p style="margin:0 0 4px">' || public.h((cl ->> 'half') || ' | ' || coalesce(cl ->> 'consultant', '')
                 || coalesce(nullif(' (' || (cl ->> 'label') || ')', ' ()'), '') || ': ' || coalesce(cl ->> 'note', 'Closed')) || '</p>';
    else
      txt := txt || '  ' || (cl ->> 'half') || '  ' || coalesce(cl ->> 'consultant', '') || coalesce(nullif(' (' || (cl ->> 'label') || ')', ' ()'), '')
                 || ': ' || coalesce((select string_agg(x, ', ') from jsonb_array_elements_text(cl -> 'people') x), '-') || E'\n';
      html := html || '<p style="margin:0 0 4px">' || public.h((cl ->> 'half') || ' | ' || coalesce(cl ->> 'consultant', '')
                 || coalesce(nullif(' (' || (cl ->> 'label') || ')', ' ()'), '') || ': '
                 || coalesce((select string_agg(x, ', ') from jsonb_array_elements_text(cl -> 'people') x), '-')) || '</p>';
    end if;
  end loop;
  return jsonb_build_object(
    'subject', 'Clinic schedule ' || to_char(p_from, 'DD Mon') || ' - ' || to_char(p_to, 'DD Mon YYYY') || case when p_scope = 'own' then ' | ' || name else '' end,
    'scope', p_scope, 'from', p_from, 'to', p_to, 'member', p_member, 'rows', rows,
    'text', case when rows = '[]'::jsonb then 'No clinics in this range.' else ltrim(txt, E'\n') end,
    'html', case when rows = '[]'::jsonb then '<p>No clinics in this range.</p>' else html end);
end $$;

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

        select coalesce(jsonb_agg(display_name), '[]'::jsonb) into people
        from private.clinic_people(per.assign -> (cl ->> 'key'), cl, d);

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

-- Retain installed active-page guards and test routing.
do $calls$
declare src text; before_call text; after_call text;
begin
  src := pg_get_functiondef('public.schedule_send(text,text,text,text,date,date)'::regprocedure);
  before_call := $q$rid := public.email_send('schedule', v_to, v_subject, public.email_wrap(v_html, v_site));$q$;
  after_call := $q$rid := private.queue_clinic_mail(false, v_to, v_subject, public.email_wrap(v_html, v_site), p_from, p_to);$q$;
  if position('private.queue_clinic_mail' in src) = 0 then
    if position(before_call in src) = 0 then raise exception 'Unexpected schedule_send(text,text,text,text,date,date) definition'; end if;
    execute replace(src,before_call,after_call);
  end if;
  src := pg_get_functiondef('public.reminder_deliver(text,text,text,date,text,text,text,text,text)'::regprocedure);
  before_call := $q$v_id := public.reminder_send_gmail(v_to, v_subject, public.email_wrap(v_html, v_site));$q$;
  after_call := $q$if p_kind = 'consultant_week' then
      v_id := private.queue_clinic_mail(true, v_to, v_subject, public.email_wrap(v_html, v_site), p_on, p_on + 4);
    else
      v_id := public.reminder_send_gmail(v_to, v_subject, public.email_wrap(v_html, v_site));
    end if;$q$;
  if position('private.queue_clinic_mail' in src) = 0 then
    if position(before_call in src) = 0 then raise exception 'Unexpected reminder_deliver(text,text,text,date,text,text,text,text,text) definition'; end if;
    execute replace(src,before_call,after_call);
  end if;
end $calls$;

do $job$
begin
  if to_regprocedure('cron.schedule(text,text,text)') is not null then
    perform cron.schedule('cap-clinic-pdf-mail','10 seconds','select private.dispatch_clinic_mail()');
  else
    raise warning 'Enable pg_cron and reapply before sending clinic emails.';
  end if;
end $job$;
commit;
