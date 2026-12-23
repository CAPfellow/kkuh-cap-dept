-- Manual reminder placeholders and per-person wording.
-- Apply only with the owner's approval, after database/manual-presentation-reminder.sql.
-- Safe to run again. Does not send email, does not schedule cron, and does not
-- change config.reminders, config.email, or reminder_test_mode().
--
-- The stored subject and message may still contain [Name] and [Role].
-- Those two are filled for each recipient. [Presenter], [Date] and [Time]
-- are filled too if they are still present. A name that begins with Dr. or Dr
-- loses that prefix. A name that begins with Prof. or Prof keeps that title,
-- and a Dr. written directly before the placeholder is dropped.
--
-- A job that started before this file still finishes with its stored HTML.
-- The current live page keeps working: text with no placeholders is sent as written.
--
-- The daily presentation reminder job, when the owner schedules it, is
-- 0 3 * * * UTC, which is 06:00 Asia/Riyadh.

begin;

alter table public.manual_reminder_job add column if not exists fill_presenter text;
alter table public.manual_reminder_job add column if not exists fill_date text;
alter table public.manual_reminder_job add column if not exists fill_time text;

create or replace function public.reminder_titled_name(p_name text) returns text
language plpgsql immutable set search_path = public as $$
declare
  v text := btrim(regexp_replace(coalesce(p_name, ''), '\s+', ' ', 'g'));
begin
  v := regexp_replace(v, '^(Dr\.\s*|Dr\s+)', '', 'i');
  return v;
end $$;

create or replace function public.reminder_name_is_prof(p_name text) returns boolean
language sql immutable set search_path = public as $$
  select public.reminder_titled_name(p_name) ~* '^(Prof\.\s*|Prof\s+|Prof\.?$)';
$$;

create or replace function public.reminder_date_text(p_date date) returns text
language sql immutable set search_path = public as $$
  select case when p_date is null then ''
    else trim(to_char(p_date, 'FMDay')) || ', ' || trim(to_char(p_date, 'FMDD')) || ' ' || trim(to_char(p_date, 'FMMonth')) || ' ' || trim(to_char(p_date, 'YYYY'))
  end;
$$;

create or replace function public.reminder_time_text(p_time time) returns text
language sql immutable set search_path = public as $$
  select case when p_time is null then ''
    else trim(to_char(p_time, 'FMHH12:MI AM'))
  end;
$$;

create or replace function public.reminder_manual_role(
  p_member_id text,
  p_grp text,
  p_presenter_id text,
  p_supervisor_id text
) returns text
language sql immutable set search_path = public as $$
  select case
    when p_member_id is not null and p_member_id = p_presenter_id then 'the presenter'
    when p_supervisor_id is not null and p_member_id = p_supervisor_id then 'the assigned supervisor for the presenter'
    when p_grp in ('resident', 'rotresident') then 'a resident in the department'
    when p_grp in ('fellow', 'rotfellow') then 'a fellow in the department'
    when p_grp = 'consultant' then 'a consultant in the department'
    else ''
  end;
$$;

-- One pass over the plain text. Replacement text is not scanned again.
create or replace function public.reminder_fill_placeholders(
  p_text text,
  p_name text,
  p_role text,
  p_presenter text,
  p_date text,
  p_time text
) returns text
language plpgsql immutable set search_path = public as $$
declare
  src text := coalesce(p_text, '');
  out text := '';
  i integer := 1;
  n integer;
  rest text;
  hit text[];
  key text;
  display text;
  is_prof boolean;
begin
  if coalesce(btrim(p_time), '') = '' then
    src := regexp_replace(src, ',\s*at\s*\[time\]', '', 'gi');
    src := regexp_replace(src, '\s+at\s*\[time\]', '', 'gi');
  end if;
  n := char_length(src);
  while i <= n loop
    rest := substr(src, i);
    hit := regexp_match(rest, '^(Dr\.?)(\s*)\[(name|presenter)\]', 'i');
    if hit is not null then
      key := lower(hit[3]);
      if key = 'name' then
        display := public.reminder_titled_name(p_name);
        is_prof := public.reminder_name_is_prof(p_name);
      else
        display := public.reminder_titled_name(p_presenter);
        is_prof := public.reminder_name_is_prof(p_presenter);
      end if;
      if is_prof then
        out := out || display;
      else
        out := out || hit[1] || hit[2] || display;
      end if;
      i := i + char_length(hit[1] || hit[2] || '[' || hit[3] || ']');
    else
      hit := regexp_match(rest, '^\[(name|role|presenter|date|time)\]', 'i');
      if hit is not null then
        key := lower(hit[1]);
        if key = 'name' then
          out := out || public.reminder_titled_name(p_name);
        elsif key = 'role' then
          out := out || coalesce(p_role, '');
        elsif key = 'presenter' then
          out := out || public.reminder_titled_name(p_presenter);
        elsif key = 'date' then
          out := out || coalesce(p_date, '');
        else
          out := out || coalesce(p_time, '');
        end if;
        i := i + char_length(hit[1]) + 2;
      else
        out := out || substr(src, i, 1);
        i := i + 1;
      end if;
    end if;
  end loop;
  return out;
end $$;

create or replace function public.reminder_filled_subject(
  p_text text,
  p_name text,
  p_role text,
  p_presenter text,
  p_date text,
  p_time text
) returns text
language sql immutable set search_path = public as $$
  select left(btrim(regexp_replace(
    public.reminder_fill_placeholders(p_text, p_name, p_role, p_presenter, p_date, p_time),
    E'[\r\n]+', ' ', 'g'
  )), 180);
$$;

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
  v_role text;
  v_grp text;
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
    select m.grp into v_grp from public.members m where m.id = r.member_id;
    v_role := public.reminder_manual_role(r.member_id, v_grp, pr.member_id, presenter.supervisor_id);
    if r.skip_note is null then
      recs := recs || jsonb_build_array(jsonb_build_object('id', r.member_id, 'name', r.member_name, 'role', v_role));
      n := n + 1;
    else
      skips := skips || jsonb_build_array(jsonb_build_object(
        'id', r.member_id, 'name', r.member_name, 'reason', r.skip_note, 'role', v_role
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
    'skippedCount', skip_n,
    'supportsPlaceholders', true
  );
end $$;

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
  v_legacy boolean := false;
  v_presenter text;
  v_date text;
  v_time text;
  v_filled_subject text;
  v_filled_message text;
  v_first_name text := '';
  job public.manual_reminder_job%rowtype;
  person jsonb;
  pr public.presentations%rowtype;
  presenter public.members%rowtype;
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

    select * into pr from public.presentations where id = btrim(p_pres_id);
    if not found then
      raise exception 'That presentation is no longer on the list.';
    end if;
    select * into presenter from public.members where id = pr.member_id;
    v_presenter := coalesce(presenter.name, '');
    v_date := public.reminder_date_text(pr.date);
    v_time := public.reminder_time_text(pr.start_time);

    v_html := public.reminder_message_html(v_message);
    insert into public.manual_reminder_job (
      send_id, pres_id, subject, message, body_html, test_mode, people, audience,
      fill_presenter, fill_date, fill_time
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
           ),
           v_presenter,
           v_date,
           v_time
      from (
        select coalesce(jsonb_agg(jsonb_build_object(
                 'id', p.member_id,
                 'name', p.member_name,
                 'email', p.email,
                 'skip', p.skip_note,
                 'role', public.reminder_manual_role(
                   p.member_id, m.grp, pr.member_id, presenter.supervisor_id
                 )
               ) order by p.member_name, p.member_id), '[]'::jsonb) as people
          from public.reminder_manual_people(
            p_pres_id, p_presenter, p_supervisor, p_residents, p_consultants, p_everyone
          ) p
          join public.members m on m.id = p.member_id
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

  if jsonb_typeof(job.people) = 'array'
     and jsonb_array_length(job.people) > 0
     and not (job.people -> 0 ? 'role') then
    v_legacy := true;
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
        if v_first_name = '' then
          v_first_name := coalesce(person ->> 'name', '');
          if not v_legacy then
            v_filled_subject := public.reminder_filled_subject(
              job.subject, person ->> 'name', person ->> 'role',
              job.fill_presenter, job.fill_date, job.fill_time
            );
            v_filled_message := public.reminder_fill_placeholders(
              job.message, person ->> 'name', person ->> 'role',
              job.fill_presenter, job.fill_date, job.fill_time
            );
            v_html := public.reminder_message_html(v_filled_message);
          end if;
        end if;
        if v_names <> '' then
          v_names := v_names || ', ';
        end if;
        v_names := v_names || coalesce(person ->> 'name', '');
      end if;
    end loop;

    if v_legacy then
      v_filled_subject := job.subject;
      v_html := job.body_html;
    elsif v_filled_subject is null then
      select value into person
        from jsonb_array_elements(job.people)
       limit 1;
      v_filled_subject := public.reminder_filled_subject(
        job.subject,
        coalesce(person ->> 'name', ''),
        coalesce(person ->> 'role', ''),
        job.fill_presenter, job.fill_date, job.fill_time
      );
      v_filled_message := public.reminder_fill_placeholders(
        job.message,
        coalesce(person ->> 'name', ''),
        coalesce(person ->> 'role', ''),
        job.fill_presenter, job.fill_date, job.fill_time
      );
      v_html := public.reminder_message_html(v_filled_message);
    end if;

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
          '[TEST] ' || v_filled_subject,
          public.email_wrap(
            '<p style="margin:0 0 14px;padding:8px 10px;background:#fbeac6;border-radius:8px"><b>Test mode.</b> '
            || case when v_legacy or v_first_name = '' then ''
                    else 'This copy shows the email for ' || public.h(v_first_name) || '. ' end
            || 'This message would have gone to '
            || public.h(coalesce(nullif(v_names, ''), 'nobody'))
            || '.</p>' || v_html,
            v_site
          )
        );
        perform public.reminder_log(
          'manual', 'admin', v_send, v_today, nullif(v_names, ''), v_admin, 'sent',
          '[TEST] ' || v_filled_subject, 'test mode', v_id
        );
      exception when others then
        perform public.reminder_log(
          'manual', 'admin', v_send, v_today, nullif(v_names, ''), v_admin, 'failed',
          '[TEST] ' || v_filled_subject, left(sqlerrm, 500), null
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
    if v_legacy then
      v_filled_subject := job.subject;
      v_html := job.body_html;
    else
      v_filled_subject := public.reminder_filled_subject(
        job.subject, person ->> 'name', person ->> 'role',
        job.fill_presenter, job.fill_date, job.fill_time
      );
      v_filled_message := public.reminder_fill_placeholders(
        job.message, person ->> 'name', person ->> 'role',
        job.fill_presenter, job.fill_date, job.fill_time
      );
      v_html := public.reminder_message_html(v_filled_message);
    end if;
    begin
      v_id := public.reminder_send_gmail(
        v_to, v_filled_subject, public.email_wrap(v_html, v_site)
      );
      perform public.reminder_log(
        'manual', person ->> 'id', v_send, v_today, v_to, v_to, 'sent',
        v_filled_subject, 'presentation ' || job.pres_id, v_id
      );
    exception when others then
      perform public.reminder_log(
        'manual', person ->> 'id', v_send, v_today, v_to, v_to, 'failed',
        v_filled_subject, left(sqlerrm, 500), null
      );
    end;
    v_batch := v_batch + 1;
  end loop;

  counts := public.reminder_manual_counts(v_send);
  return counts || jsonb_build_object('testMode', false, 'already', false);
end $$;

revoke all on function public.reminder_titled_name(text) from public, anon, authenticated;
revoke all on function public.reminder_name_is_prof(text) from public, anon, authenticated;
revoke all on function public.reminder_date_text(date) from public, anon, authenticated;
revoke all on function public.reminder_time_text(time) from public, anon, authenticated;
revoke all on function public.reminder_manual_role(text, text, text, text) from public, anon, authenticated;
revoke all on function public.reminder_fill_placeholders(text, text, text, text, text, text) from public, anon, authenticated;
revoke all on function public.reminder_filled_subject(text, text, text, text, text, text) from public, anon, authenticated;

revoke all on function public.admin_manual_reminder_preview(text, boolean, boolean, boolean, boolean, boolean) from public, anon, authenticated;
revoke all on function public.admin_manual_reminder_send(text, text, boolean, boolean, boolean, boolean, boolean, text, text, boolean) from public, anon, authenticated;

grant execute on function public.admin_manual_reminder_preview(text, boolean, boolean, boolean, boolean, boolean) to authenticated;
grant execute on function public.admin_manual_reminder_send(text, text, boolean, boolean, boolean, boolean, boolean, text, text, boolean) to authenticated;

comment on function public.admin_manual_reminder_preview(text, boolean, boolean, boolean, boolean, boolean) is
  'Admin preview of a manual presentation reminder. Resolves recipients and each person''s role wording. Does not send email.';

comment on function public.admin_manual_reminder_send(text, text, boolean, boolean, boolean, boolean, boolean, text, text, boolean) is
  'Admin send of one batch of a manual presentation reminder. Fills Name and Role for each person. A job started before placeholders still finishes with its stored HTML.';

commit;
