-- Manual presentation reminder for the department database.
-- Apply only with the owner's approval, on top of the current reminder functions.
-- Safe to run again. Does not send email, does not schedule cron, and does not
-- change config.reminders or reminder_test_mode(). Test mode stays as it is
-- (default on).
--
-- An admin can send a reminder by hand for one upcoming talk or course.
-- The browser sends the presentation id, the audience choices, the subject,
-- the message, a send id, and the test-mode value the form displayed.
-- The server resolves recipients. Email addresses and HTML from the client
-- are ignored.
--
-- Audience choices can be combined:
--   presenter, supervisor, residents, consultants, everyone
-- Everyone means active residents, fellows, consultants, rotating residents
-- and rotating fellows. Allied health and staff are left out.
-- Inactive members are left out, using member_active_on() for today in Riyadh.
-- People with no email are skipped and listed separately.
--
-- Test mode on: one [TEST] copy goes to the admin for the whole send, listing
-- who would have received it. Test mode off: one email per person, and only
-- while config.email.on is true. Mail goes through reminder_send_gmail
-- (Gmail SMTP). This file does not call Resend.
--
-- Live mode sends in small batches. Each call queues the next few unsent
-- people for that send id and returns how many remain. The first call stores
-- the recipient list, subject and message. Later calls use that stored copy.
-- Retrying the same send id continues with people not yet handled and does
-- not email anyone twice.
--
-- reminder_send_gmail only queues the request. The status function records
-- later HTTP errors and returns the counts for that send id.
--
-- Each send is logged as kind manual. The item is the send id, so a deliberate
-- second send of the same presentation later the same day still works.
-- Automatic 30-day and 14-day reminders keep their own kinds and are not blocked.
--
-- The daily presentation reminder job, when the owner schedules it, is
-- 0 3 * * * UTC, which is 06:00 Asia/Riyadh.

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
  check (kind in (
    'allied_week',
    'supervisor_30',
    'supervisor_14',
    'resident_30',
    'resident_14',
    'consultant_week',
    'manual'
  ));


create table if not exists public.manual_reminder_job (
  send_id    text primary key check (char_length(send_id) between 8 and 80),
  pres_id    text not null,
  subject    text not null,
  message    text not null,
  body_html  text not null,
  test_mode  boolean not null,
  people     jsonb not null,
  audience   jsonb,
  created_at timestamptz not null default now()
);

alter table public.manual_reminder_job add column if not exists audience jsonb;

alter table public.manual_reminder_job enable row level security;
revoke all on public.manual_reminder_job from public, anon, authenticated;

comment on table public.manual_reminder_job is
  'Frozen recipient list, subject and message for one manual reminder send. Written only by the admin send function.';


-- Turn a plain message into HTML. The text is escaped. Blank lines start a
-- new paragraph. Other line breaks become <br>.
create or replace function public.reminder_message_html(p_text text) returns text
language plpgsql immutable set search_path = public as $$
declare
  v text := replace(replace(coalesce(p_text, ''), E'\r\n', E'\n'), E'\r', E'\n');
  parts text[];
  para text;
  line text;
  inner_html text;
  html text := '';
begin
  parts := regexp_split_to_array(v, E'\n{2,}');
  foreach para in array parts loop
    inner_html := '';
    foreach line in array regexp_split_to_array(para, E'\n') loop
      if inner_html <> '' then
        inner_html := inner_html || '<br>';
      end if;
      inner_html := inner_html || public.h(line);
    end loop;
    if btrim(replace(inner_html, '<br>', '')) <> '' then
      html := html || '<p style="margin:0 0 14px">' || inner_html || '</p>';
    end if;
  end loop;
  return html;
end $$;


create or replace function public.reminder_manual_active(p_id text) returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce(public.member_active_on(p_id, public.riyadh_today()), false);
$$;


create or replace function public.reminder_manual_audience_ok(
  p_presenter boolean,
  p_supervisor boolean,
  p_residents boolean,
  p_consultants boolean,
  p_everyone boolean
) returns boolean
language sql immutable set search_path = public as $$
  select coalesce(p_presenter, false)
      or coalesce(p_supervisor, false)
      or coalesce(p_residents, false)
      or coalesce(p_consultants, false)
      or coalesce(p_everyone, false);
$$;


create or replace function public.reminder_manual_people(
  p_pres_id text,
  p_presenter boolean,
  p_supervisor boolean,
  p_residents boolean,
  p_consultants boolean,
  p_everyone boolean
) returns table (
  member_id text,
  member_name text,
  email text,
  skip_note text
)
language plpgsql stable security definer set search_path = public as $$
declare
  v_today date := public.riyadh_today();
  pr public.presentations%rowtype;
  presenter public.members%rowtype;
begin
  if char_length(btrim(coalesce(p_pres_id, ''))) not between 1 and 80 then
    raise exception 'Choose a presentation.';
  end if;
  if not public.reminder_manual_audience_ok(
    p_presenter, p_supervisor, p_residents, p_consultants, p_everyone
  ) then
    raise exception 'Choose who should receive the reminder.';
  end if;

  select * into pr from public.presentations where id = btrim(p_pres_id);
  if not found then
    raise exception 'That presentation is no longer on the list.';
  end if;
  if pr.kind not in ('talk', 'course') or pr.member_id is null then
    raise exception 'Choose a talk or course that has a presenter.';
  end if;
  if pr.date < v_today then
    raise exception 'Choose a presentation from today onward.';
  end if;

  select * into presenter from public.members where id = pr.member_id;

  return query
  with chosen as (
    select m.id, m.name, m.sort
      from public.members m
     where public.reminder_manual_active(m.id)
       and (
         (coalesce(p_everyone, false) and m.grp in ('resident', 'fellow', 'consultant', 'rotresident', 'rotfellow'))
         or (coalesce(p_residents, false) and m.grp = 'resident')
         or (coalesce(p_consultants, false) and m.grp = 'consultant')
         or (coalesce(p_presenter, false) and m.id = pr.member_id)
         or (
           coalesce(p_supervisor, false)
           and presenter.supervisor_id is not null
           and m.id = presenter.supervisor_id
         )
       )
  )
  select c.id,
         c.name,
         pe.email,
         case when coalesce(pe.email, '') = '' then 'no email address' else null end
    from chosen c
    left join lateral public.reminder_person_email(c.id) pe on true
   order by c.sort, c.name, c.id;
end $$;


create or replace function public.reminder_manual_counts(p_send_id text)
returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  v_sent integer := 0;
  v_skipped integer := 0;
  v_failed integer := 0;
  v_pending integer := 0;
  v_remaining integer := 0;
  v_total integer := 0;
  job public.manual_reminder_job%rowtype;
begin
  select count(*) filter (where status = 'sent'),
         count(*) filter (where status = 'skipped'),
         count(*) filter (where status = 'failed')
    into v_sent, v_skipped, v_failed
    from public.reminder_sent
   where kind = 'manual' and item = p_send_id;

  if to_regclass('net._http_response') is not null then
    select count(*) into v_pending
      from public.reminder_sent s
     where s.kind = 'manual'
       and s.item = p_send_id
       and s.status = 'sent'
       and s.request_id is not null
       and not exists (
         select 1 from net._http_response resp where resp.id = s.request_id
       );
  end if;

  select * into job from public.manual_reminder_job where send_id = p_send_id;
  if found then
    if job.test_mode then
      v_total := 1;
      if exists (
        select 1 from public.reminder_sent
         where kind = 'manual' and item = p_send_id and target = 'admin'
      ) then
        v_remaining := 0;
      else
        v_remaining := 1;
      end if;
    else
      select count(*) into v_total
        from jsonb_array_elements(job.people) p
       where coalesce(p ->> 'skip', '') = '';
      select count(*) into v_remaining
        from jsonb_array_elements(job.people) p
       where coalesce(p ->> 'skip', '') = ''
         and not exists (
           select 1 from public.reminder_sent s
            where s.kind = 'manual'
              and s.item = p_send_id
              and s.target = p ->> 'id'
         );
    end if;
  end if;

  return jsonb_build_object(
    'sent', v_sent,
    'skipped', v_skipped,
    'failed', v_failed,
    'pending', v_pending,
    'remaining', v_remaining,
    'total', v_total,
    'handled', greatest(v_total - v_remaining, 0),
    'done', v_remaining = 0
  );
end $$;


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


create or replace function public.admin_manual_reminder_status(p_send_id text)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_send text := btrim(coalesce(p_send_id, ''));
  counts jsonb;
  job public.manual_reminder_job%rowtype;
begin
  if auth.uid() is null or public.app_role() is distinct from 'admin' then
    raise exception 'Only the admin can send a presentation reminder.' using errcode = '42501';
  end if;
  if v_send !~ '^[A-Za-z0-9._-]{8,80}$' then
    raise exception 'The send could not be started. Close the form and try again.';
  end if;

  perform public.reminder_record_http_errors();
  counts := public.reminder_manual_counts(v_send);
  select * into job from public.manual_reminder_job where send_id = v_send;
  return counts || jsonb_build_object(
    'testMode', case when found then job.test_mode else public.reminder_test_mode() end,
    'stored', found
  );
end $$;


revoke all on function public.reminder_message_html(text) from public, anon, authenticated;
revoke all on function public.reminder_manual_active(text) from public, anon, authenticated;
revoke all on function public.reminder_manual_audience_ok(boolean, boolean, boolean, boolean, boolean) from public, anon, authenticated;
revoke all on function public.reminder_manual_people(text, boolean, boolean, boolean, boolean, boolean) from public, anon, authenticated;
revoke all on function public.reminder_manual_counts(text) from public, anon, authenticated;

revoke all on function public.admin_manual_reminder_preview(text, boolean, boolean, boolean, boolean, boolean) from public, anon, authenticated;
revoke all on function public.admin_manual_reminder_send(text, text, boolean, boolean, boolean, boolean, boolean, text, text, boolean) from public, anon, authenticated;
revoke all on function public.admin_manual_reminder_status(text) from public, anon, authenticated;

grant execute on function public.admin_manual_reminder_preview(text, boolean, boolean, boolean, boolean, boolean) to authenticated;
grant execute on function public.admin_manual_reminder_send(text, text, boolean, boolean, boolean, boolean, boolean, text, text, boolean) to authenticated;
grant execute on function public.admin_manual_reminder_status(text) to authenticated;

comment on function public.admin_manual_reminder_preview(text, boolean, boolean, boolean, boolean, boolean) is
  'Admin preview of a manual presentation reminder. Resolves recipients on the server. Does not send email.';

comment on function public.admin_manual_reminder_send(text, text, boolean, boolean, boolean, boolean, boolean, text, text, boolean) is
  'Admin send of one batch of a manual presentation reminder. The first call stores the recipients, subject and message. Later calls use that stored copy. Test mode sends one admin copy.';

comment on function public.admin_manual_reminder_status(text) is
  'Admin status for one manual reminder send. Records later mail errors and returns queued, skipped, failed and still-waiting counts.';

commit;
