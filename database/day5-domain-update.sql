-- Day 5 domain update for the department database (project odlrbcsfmqzzjtmcjvia).
-- Do not run this on the capsychiatry.org project.
--
-- Applied schema 583bda6 already defaults these four functions to
-- https://kkuh-cap-hub.netlify.app. This file creates them again with that
-- same default, so a copy that still says https://capsychiatry.org is replaced.
-- Running the file again leaves that address as it is.
--
-- CREATE OR REPLACE keeps existing EXECUTE grants. This file does not grant.
-- The only revoke is the new reminder_send_gmail function. anon stays without
-- EXECUTE. authenticated keeps EXECUTE only on the functions that already had
-- it (schedule_send and service_visits_send).
-- reminder_deliver is replaced in place and stays non-executable. It sends
-- through reminder_send_gmail (Gmail SMTP via reminder-mail), not Resend.
-- digest_html stays non-executable. resend_key, email_send, and
-- handle_new_user are not replaced. email_send remains the Resend path for
-- schedule and service-visit mail. reminder_record_http_errors is replaced
-- so a failed send is recorded against reminder-mail. reminder_send_gmail is
-- revoked from public, anon, and authenticated. Both stay non-executable.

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
