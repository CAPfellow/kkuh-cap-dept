-- Rolls back database/account-deletion.sql.
-- Refuses to continue if a deleted account has already cleared a required link,
-- because putting NOT NULL back would drop or reject those kept rows.
-- Apply only with the owner's approval. Safe to run twice once it has succeeded.

begin;

do $guard$
begin
  if exists (select 1 from public.assigned_task where assignee_id is null)
     or exists (select 1 from public.fellow_leave where member_id is null)
     or exists (select 1 from public.fellow_consult where member_id is null)
     or exists (select 1 from public.fellow_report where member_id is null)
     or exists (select 1 from public.member_inbox where member_id is null)
     or exists (select 1 from public.provider_sessions where member_id is null)
     or exists (select 1 from public.training_service_providers where member_id is null) then
    raise exception 'Account deletion has already cleared a link. Rollback would reject those kept rows.';
  end if;
end
$guard$;

drop function if exists public.delete_account(uuid);

alter table public.assigned_task drop constraint if exists assigned_task_assignee_id_fkey;
alter table public.assigned_task
  add constraint assigned_task_assignee_id_fkey
  foreign key (assignee_id) references public.profiles (user_id) on delete cascade;
alter table public.assigned_task alter column assignee_id set not null;

alter table public.fellow_leave drop constraint if exists fellow_leave_member_id_fkey;
alter table public.fellow_leave
  add constraint fellow_leave_member_id_fkey
  foreign key (member_id) references public.members (id);
alter table public.fellow_leave alter column member_id set not null;

alter table public.fellow_consult drop constraint if exists fellow_consult_member_id_fkey;
alter table public.fellow_consult
  add constraint fellow_consult_member_id_fkey
  foreign key (member_id) references public.members (id);
alter table public.fellow_consult alter column member_id set not null;

alter table public.fellow_report drop constraint if exists fellow_report_member_id_fkey;
alter table public.fellow_report
  add constraint fellow_report_member_id_fkey
  foreign key (member_id) references public.members (id);
alter table public.fellow_report alter column member_id set not null;

alter table public.member_inbox drop constraint if exists member_inbox_member_id_fkey;
alter table public.member_inbox
  add constraint member_inbox_member_id_fkey
  foreign key (member_id) references public.members (id) on delete cascade;
alter table public.member_inbox alter column member_id set not null;

alter table public.provider_sessions drop constraint if exists provider_sessions_member_id_fkey;
alter table public.provider_sessions
  add constraint provider_sessions_member_id_fkey
  foreign key (member_id) references public.members (id) on delete cascade;
alter table public.provider_sessions alter column member_id set not null;

alter table public.training_service_providers drop constraint if exists training_service_providers_member_id_fkey;
drop index if exists public.training_service_providers_live_uidx;

do $pk$
declare def text;
begin
  select pg_get_constraintdef(oid) into def
    from pg_constraint
   where conrelid = 'public.training_service_providers'::regclass
     and contype = 'p';
  if def is not null and def like '%(id)%' then
    alter table public.training_service_providers drop constraint training_service_providers_pkey;
    alter table public.training_service_providers alter column member_id set not null;
    alter table public.training_service_providers
      add constraint training_service_providers_pkey primary key (service_id, member_id);
  end if;
end
$pk$;

alter table public.training_service_providers
  drop constraint if exists training_service_providers_member_id_fkey;
alter table public.training_service_providers
  add constraint training_service_providers_member_id_fkey
  foreign key (member_id) references public.members (id) on delete cascade;

alter table public.records drop column if exists member_name;
alter table public.records drop column if exists member_key;
alter table public.presentations drop column if exists member_name;
alter table public.presentations drop column if exists member_key;
alter table public.oncall drop column if exists member_name;
alter table public.oncall drop column if exists member_key;
alter table public.fellow_leave drop column if exists member_name;
alter table public.fellow_leave drop column if exists member_key;
alter table public.fellow_consult drop column if exists member_name;
alter table public.fellow_consult drop column if exists member_key;
alter table public.fellow_report drop column if exists member_name;
alter table public.fellow_report drop column if exists member_key;
alter table public.member_inbox drop column if exists member_name;
alter table public.member_inbox drop column if exists member_key;
alter table public.provider_sessions drop column if exists member_name;
alter table public.provider_sessions drop column if exists member_key;
alter table public.training_service_providers drop column if exists member_name;
alter table public.training_service_providers drop column if exists member_key;
alter table public.training_service_providers drop column if exists id;
alter table public.resident_service_visits drop column if exists member_key;
alter table public.resident_service_visits drop column if exists provider_name;
alter table public.resident_service_visits drop column if exists provider_key;
alter table public.schedule_send_log drop column if exists member_name;
alter table public.schedule_send_log drop column if exists member_key;
alter table public.assigned_task drop column if exists assignee_name;
alter table public.assigned_task drop column if exists assignee_key;
alter table public.clinic_edits drop column if exists created_by_name;

drop table if exists public.kept_names;

-- The task guard as it was before account deletion, without the deletion bypass.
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

commit;
