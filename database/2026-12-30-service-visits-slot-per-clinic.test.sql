-- Local test for database/2026-12-30-service-visits-slot-per-clinic.sql and its rollback.
-- Run from the repository root against an empty scratch database, for example:
--   psql -d svc_slot_test -f database/2026-12-30-service-visits-slot-per-clinic.test.sql
-- Placeholder names only. Does not send mail. Pure ASCII.
-- Starts from the old slot index, applies the migration twice, checks the
-- new uniqueness rules, rolls back twice, and applies the migration again.

\set ON_ERROR_STOP on
\set QUIET on

drop table if exists public.resident_service_visits;
drop table if exists public.training_services;
drop table if exists public.members;

create table public.members (
  id text primary key,
  name text not null
);

create table public.training_services (
  id text primary key,
  name text not null
);

create table public.resident_service_visits (
  id uuid primary key default gen_random_uuid(),
  member_id text references public.members (id) on delete set null,
  service_id text not null references public.training_services (id),
  provider_id text references public.members (id) on delete set null,
  visit_date date not null,
  half text not null check (half in ('AM', 'PM')),
  excused_clinic text not null,
  status text not null default 'planned' check (status in ('planned', 'done', 'cancelled'))
);

create unique index resident_service_visits_provider_slot_uidx
  on public.resident_service_visits (provider_id, visit_date, half) where status <> 'cancelled';

create unique index resident_service_visits_slot_uidx
  on public.resident_service_visits (visit_date, half) where status <> 'cancelled';

insert into public.members (id, name) values
  ('r-a', 'Resident A'),
  ('r-b', 'Resident B'),
  ('p-one', 'Provider One'),
  ('p-two', 'Provider Two');

insert into public.training_services (id, name) values
  ('svc-a', 'Service A'),
  ('svc-b', 'Service B');

\i database/2026-12-30-service-visits-slot-per-clinic.sql
\i database/2026-12-30-service-visits-slot-per-clinic.sql

do $idx$
begin
  if to_regclass('public.resident_service_visits_slot_uidx') is not null then
    raise exception 'old slot index is still present';
  end if;
  if to_regclass('public.resident_service_visits_slot_clinic_uidx') is null then
    raise exception 'clinic slot index is missing';
  end if;
  if to_regclass('public.resident_service_visits_provider_slot_uidx') is null then
    raise exception 'provider slot index is missing';
  end if;
end
$idx$;

insert into public.resident_service_visits
  (id, member_id, service_id, provider_id, visit_date, half, excused_clinic, status)
values
  ('20000000-0000-4000-8000-000000000001', 'r-a', 'svc-a', 'p-one', '2026-12-30', 'AM', 'k1', 'planned');

-- Same half, different clinic: allowed.
insert into public.resident_service_visits
  (id, member_id, service_id, provider_id, visit_date, half, excused_clinic, status)
values
  ('20000000-0000-4000-8000-000000000002', 'r-b', 'svc-b', 'p-two', '2026-12-30', 'AM', 'k2', 'planned');

-- Same half and same clinic: blocked.
do $same_clinic$
begin
  insert into public.resident_service_visits
    (id, member_id, service_id, provider_id, visit_date, half, excused_clinic, status)
  values
    ('20000000-0000-4000-8000-000000000003', 'r-b', 'svc-a', 'p-two', '2026-12-30', 'AM', 'k1', 'planned');
  raise exception 'same clinic slot should have been blocked';
exception
  when unique_violation then
    null;
end
$same_clinic$;

-- Same provider and same half: blocked.
do $same_provider$
begin
  insert into public.resident_service_visits
    (id, member_id, service_id, provider_id, visit_date, half, excused_clinic, status)
  values
    ('20000000-0000-4000-8000-000000000004', 'r-b', 'svc-a', 'p-one', '2026-12-30', 'AM', 'k3', 'planned');
  raise exception 'same provider slot should have been blocked';
exception
  when unique_violation then
    null;
end
$same_provider$;

-- A cancelled visit does not occupy the clinic slot.
insert into public.resident_service_visits
  (id, member_id, service_id, provider_id, visit_date, half, excused_clinic, status)
values
  ('20000000-0000-4000-8000-000000000005', 'r-b', 'svc-a', 'p-two', '2026-12-30', 'PM', 'k1', 'cancelled');

insert into public.resident_service_visits
  (id, member_id, service_id, provider_id, visit_date, half, excused_clinic, status)
values
  ('20000000-0000-4000-8000-000000000006', 'r-a', 'svc-b', 'p-one', '2026-12-30', 'PM', 'k1', 'planned');

delete from public.resident_service_visits
 where id in (
   '20000000-0000-4000-8000-000000000002',
   '20000000-0000-4000-8000-000000000006'
 );

\i database/2026-12-30-service-visits-slot-per-clinic-rollback.sql
\i database/2026-12-30-service-visits-slot-per-clinic-rollback.sql

do $old$
begin
  if to_regclass('public.resident_service_visits_slot_clinic_uidx') is not null then
    raise exception 'clinic slot index is still present after rollback';
  end if;
  if to_regclass('public.resident_service_visits_slot_uidx') is null then
    raise exception 'old slot index is missing after rollback';
  end if;
end
$old$;

\i database/2026-12-30-service-visits-slot-per-clinic.sql

do $again$
begin
  if to_regclass('public.resident_service_visits_slot_uidx') is not null then
    raise exception 'old slot index returned after reapply';
  end if;
  if to_regclass('public.resident_service_visits_slot_clinic_uidx') is null then
    raise exception 'clinic slot index is missing after reapply';
  end if;
end
$again$;

select 'service visit slot per clinic sql ok' as result;
