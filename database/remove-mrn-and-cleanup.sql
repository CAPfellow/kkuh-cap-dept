-- Department cleanup: strip patient identifier keys and drop unused columns.
-- Idempotent. Safe to run more than once.
-- Not applied to production by this change. Run only with the owner's approval.
-- Pure ASCII.

begin;

-- Strip identifier keys from every records.data object.
update public.records r
   set data = coalesce((
     select jsonb_object_agg(e.key, e.value)
       from jsonb_each(r.data) e
      where e.key !~* '(mrn|patient|national|iqama|file_no|file_num|hosp_id|medical_record)'
   ), '{}'::jsonb)
 where r.data is not null
   and jsonb_typeof(r.data) = 'object'
   and exists (
     select 1
       from jsonb_object_keys(r.data) k
      where k ~* '(mrn|patient|national|iqama|file_no|file_num|hosp_id|medical_record)'
   );

alter table if exists public.fellow_consult drop column if exists mrn3;
alter table if exists public.fellow_report drop column if exists mrn;

delete from public.config
 where key in ('activePages', 'activePagesMine', 'activePagesSplit', 'pagesSplit');

commit;
