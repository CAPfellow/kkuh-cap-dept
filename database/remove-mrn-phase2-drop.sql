-- Phase 2 drop for the department identifier cleanup.
-- Run AFTER the site change is deployed. The new client no longer reads or writes
-- fellow_consult.mrn3 or fellow_report.mrn.
-- Repeats the identifier-key strip so a row saved by an old browser tab between
-- Phase 1 and deploy is also cleaned. Then drops the two fellow columns and the
-- leftover Active pages config keys.
-- Idempotent. Safe to run more than once.
-- Not applied to production by this change. Run only with the owner's approval.
-- Pure ASCII.

begin;

set local lock_timeout = '3s';

create or replace function pg_temp.strip_patient_keys(j jsonb) returns jsonb
language plpgsql
immutable
as $$
declare
  result jsonb;
  k text;
  v jsonb;
begin
  if j is null then
    return j;
  end if;
  if jsonb_typeof(j) = 'object' then
    result := '{}'::jsonb;
    for k, v in select e.key, e.value from jsonb_each(j) e
    loop
      if k !~* '(mrn|patient|national|iqama|file_no|file_num|hosp_id|medical_record)' then
        result := result || jsonb_build_object(k, pg_temp.strip_patient_keys(v));
      end if;
    end loop;
    return result;
  end if;
  if jsonb_typeof(j) = 'array' then
    select coalesce(jsonb_agg(pg_temp.strip_patient_keys(e.val)), '[]'::jsonb)
      into result
      from jsonb_array_elements(j) as e(val);
    return result;
  end if;
  return j;
end;
$$;

update public.records r
   set data = pg_temp.strip_patient_keys(r.data)
 where r.data is not null
   and r.data is distinct from pg_temp.strip_patient_keys(r.data);

alter table if exists public.fellow_consult drop column if exists mrn3;
alter table if exists public.fellow_report drop column if exists mrn;

delete from public.config
 where key in ('activePages', 'activePagesMine', 'activePagesSplit', 'pagesSplit');

commit;
