begin;
do $job$
begin
  if to_regclass('private.clinic_mail') is not null then
    lock table private.clinic_mail in access exclusive mode;
    if exists (select from private.clinic_mail) then
      raise exception 'Wait for pending clinic mail to drain before rollback.';
    end if;
  end if;
  if to_regclass('cron.job') is not null then
    perform cron.unschedule(jobid) from cron.job where jobname='cap-clinic-pdf-mail' and username=current_user;
  end if;
end $job$;
-- Retain installed active-page guards and test routing.
do $calls$
declare src text; before_call text; after_call text;
begin
  src := pg_get_functiondef('public.schedule_send(text,text,text,text,date,date)'::regprocedure);
  before_call := $q$rid := private.queue_clinic_mail(false, v_to, v_subject, public.email_wrap(v_html, v_site), p_from, p_to);$q$;
  after_call := $q$rid := public.email_send('schedule', v_to, v_subject, public.email_wrap(v_html, v_site));$q$;
  if position('private.queue_clinic_mail' in src) > 0 then
    if position(before_call in src) = 0 then raise exception 'Unexpected schedule_send(text,text,text,text,date,date) definition'; end if;
    execute replace(src,before_call,after_call);
  end if;
  src := pg_get_functiondef('public.reminder_deliver(text,text,text,date,text,text,text,text,text)'::regprocedure);
  before_call := $q$if p_kind = 'consultant_week' then
      v_id := private.queue_clinic_mail(true, v_to, v_subject, public.email_wrap(v_html, v_site), p_on, p_on + 4);
    else
      v_id := public.reminder_send_gmail(v_to, v_subject, public.email_wrap(v_html, v_site));
    end if;$q$;
  after_call := $q$v_id := public.reminder_send_gmail(v_to, v_subject, public.email_wrap(v_html, v_site));$q$;
  if position('private.queue_clinic_mail' in src) > 0 then
    if position(before_call in src) = 0 then raise exception 'Unexpected reminder_deliver(text,text,text,date,text,text,text,text,text) definition'; end if;
    execute replace(src,before_call,after_call);
  end if;
end $calls$;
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

drop function if exists private.dispatch_clinic_mail(), private.queue_clinic_mail(boolean,text,text,text,date,date),
  private.clinic_grid(date,date), private.clinic_people(jsonb,jsonb,date),
  public.email_send(text,text,text,text,jsonb), public.reminder_send_gmail(text,text,text,jsonb);
drop table if exists private.clinic_mail;
commit;
