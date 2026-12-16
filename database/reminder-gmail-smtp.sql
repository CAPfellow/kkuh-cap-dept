-- Reminder mail goes out through Gmail SMTP, via the reminder-mail edge function.
-- Apply on the department database only, after that function is deployed.
-- Safe to run again.
--
-- Running this file does not send email, does not schedule cron, and does not
-- change config.reminders or reminder_test_mode(). Test mode stays as it is
-- (default on). email_send is not replaced: schedule mail and service-visit
-- mail still use Resend.
--
-- Before the next reminder run, set:
--   Edge secrets: GMAIL_SMTP_APP_PASSWORD (required),
--                 GMAIL_SMTP_USER (optional),
--                 GMAIL_SMTP_FROM_NAME (optional)
--   Vault secrets: supabase_url (https://<project-ref>.supabase.co),
--                  secret_key (the project secret key, sent as the apikey header)

begin;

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

commit;
