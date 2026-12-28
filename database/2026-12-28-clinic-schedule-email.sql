-- Deploy schedule-pdf and the updated reminder-mail before applying.
-- pg_cron runs the outbox after pg_net commits the rendering request.
begin;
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
