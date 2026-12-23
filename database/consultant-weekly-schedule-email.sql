-- Weekly consultant clinic-schedule email for the department database.
-- Apply only with the owner's approval, on top of the current reminder functions.
-- Safe to run again. Does not send email, does not schedule cron, and does not
-- change config.reminders or reminder_test_mode(). Test mode stays as it is
-- (default on).
--
-- Each Sunday this job would email every active consultant their own clinics
-- for that Sunday-Thursday week. On Sunday at 06:00 Asia/Riyadh the week is
-- today through Thursday, not the following week.
--
-- Content is the clinic schedule only: clinic half and label, assigned people,
-- clinic closures, and holidays. On-call, CL cover, Monday activities, group
-- therapy, and assigned tasks are left out.
--
-- A consultant with no clinics that week is skipped. A closed clinic still
-- appears, with the closure note. A consultant with clinics and no email is
-- logged as skipped ("no email address").
--
-- The cron job is not created here. After review, the owner may run:
--   select cron.schedule('cap-consultant-week', '0 3 * * 0', $$select public.send_consultant_week_summary();$$);
-- 0 3 * * 0 UTC is Sunday 06:00 Asia/Riyadh.

begin;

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
  check (kind in ('allied_week', 'supervisor_30', 'supervisor_14', 'resident_30', 'resident_14', 'consultant_week', 'manual'));


-- Sunday of the week that contains p_day. On a Sunday this is p_day itself.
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

commit;

-- Opt-in. Do not run this as part of the migration.
-- Sunday 06:00 Asia/Riyadh is 03:00 UTC.
-- select cron.schedule('cap-consultant-week', '0 3 * * 0', $$select public.send_consultant_week_summary();$$);
