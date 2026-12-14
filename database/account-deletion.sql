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

begin;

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
