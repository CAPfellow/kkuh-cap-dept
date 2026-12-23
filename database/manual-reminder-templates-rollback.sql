-- Rolls back database/manual-reminder-templates.sql.
-- Apply only with the owner's approval. Safe to run again.
-- Restores the previous preview and send functions.
-- Does not send email and does not change config.reminders, config.email, or test mode.
-- Saved email templates in config are left in place.

begin;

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
    if r.skip_note is null then
      recs := recs || jsonb_build_array(jsonb_build_object('id', r.member_id, 'name', r.member_name));
      n := n + 1;
    else
      skips := skips || jsonb_build_array(jsonb_build_object(
        'id', r.member_id, 'name', r.member_name, 'reason', r.skip_note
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
    'skippedCount', skip_n
  );
end $$;


drop function if exists public.admin_manual_reminder_send(text, text, boolean, boolean, boolean, boolean, boolean, text, text);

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
  job public.manual_reminder_job%rowtype;
  person jsonb;
  r record;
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

    v_html := public.reminder_message_html(v_message);
    insert into public.manual_reminder_job (
      send_id, pres_id, subject, message, body_html, test_mode, people, audience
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
           )
      from (
        select coalesce(jsonb_agg(jsonb_build_object(
                 'id', p.member_id,
                 'name', p.member_name,
                 'email', p.email,
                 'skip', p.skip_note
               ) order by p.member_name, p.member_id), '[]'::jsonb) as people
          from public.reminder_manual_people(
            p_pres_id, p_presenter, p_supervisor, p_residents, p_consultants, p_everyone
          ) p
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
        if v_names <> '' then
          v_names := v_names || ', ';
        end if;
        v_names := v_names || coalesce(person ->> 'name', '');
      end if;
    end loop;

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
          '[TEST] ' || job.subject,
          public.email_wrap(
            '<p style="margin:0 0 14px;padding:8px 10px;background:#fbeac6;border-radius:8px"><b>Test mode.</b> This message would have gone to '
            || public.h(coalesce(nullif(v_names, ''), 'nobody'))
            || '.</p>' || job.body_html,
            v_site
          )
        );
        perform public.reminder_log(
          'manual', 'admin', v_send, v_today, nullif(v_names, ''), v_admin, 'sent',
          '[TEST] ' || job.subject, 'test mode', v_id
        );
      exception when others then
        perform public.reminder_log(
          'manual', 'admin', v_send, v_today, nullif(v_names, ''), v_admin, 'failed',
          '[TEST] ' || job.subject, left(sqlerrm, 500), null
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
    begin
      v_id := public.reminder_send_gmail(
        v_to, job.subject, public.email_wrap(job.body_html, v_site)
      );
      perform public.reminder_log(
        'manual', person ->> 'id', v_send, v_today, v_to, v_to, 'sent',
        job.subject, 'presentation ' || job.pres_id, v_id
      );
    exception when others then
      perform public.reminder_log(
        'manual', person ->> 'id', v_send, v_today, v_to, v_to, 'failed',
        job.subject, left(sqlerrm, 500), null
      );
    end;
    v_batch := v_batch + 1;
  end loop;

  counts := public.reminder_manual_counts(v_send);
  return counts || jsonb_build_object('testMode', false, 'already', false);
end $$;

revoke all on function public.admin_manual_reminder_preview(text, boolean, boolean, boolean, boolean, boolean) from public, anon, authenticated;
revoke all on function public.admin_manual_reminder_send(text, text, boolean, boolean, boolean, boolean, boolean, text, text, boolean) from public, anon, authenticated;
grant execute on function public.admin_manual_reminder_preview(text, boolean, boolean, boolean, boolean, boolean) to authenticated;
grant execute on function public.admin_manual_reminder_send(text, text, boolean, boolean, boolean, boolean, boolean, text, text, boolean) to authenticated;

comment on function public.admin_manual_reminder_preview(text, boolean, boolean, boolean, boolean, boolean) is
  'Admin preview of a manual presentation reminder. Resolves recipients on the server. Does not send email.';

comment on function public.admin_manual_reminder_send(text, text, boolean, boolean, boolean, boolean, boolean, text, text, boolean) is
  'Admin send of one batch of a manual presentation reminder. The first call stores the recipients, subject and message. Later calls use that stored copy. Test mode sends one admin copy.';

drop function if exists public.reminder_filled_subject(text, text, text, text, text, text);
drop function if exists public.reminder_fill_placeholders(text, text, text, text, text, text);
drop function if exists public.reminder_manual_role(text, text, text, text);
drop function if exists public.reminder_time_text(time);
drop function if exists public.reminder_date_text(date);
drop function if exists public.reminder_name_is_prof(text);
drop function if exists public.reminder_titled_name(text);

alter table public.manual_reminder_job drop column if exists fill_presenter;
alter table public.manual_reminder_job drop column if exists fill_date;
alter table public.manual_reminder_job drop column if exists fill_time;

commit;
