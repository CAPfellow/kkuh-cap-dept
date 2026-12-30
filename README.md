# KKUH CAP department site

Department site for the KKUH Child and Adolescent Psychiatry program. Staff use it for the clinic schedule, consultation calls, monthly CL counts, cases, leave, Monday activities, service visits, fellow tracking, people, rosters, approvals, accounts, and settings.

## Publish

Netlify publishes the `site` folder as static files. There is no build command. `netlify.toml` sets `publish = "site"`.

| Path | What it is |
|---|---|
| `site/config.js` | Supabase URL and anon key. The only place those values live. The department project ref is `odlrbcsfmqzzjtmcjvia`. |
| `database/dept/schema.sql` | One script for a **new** department database. It has not been run. |

Site links that build an address use `location.origin`. Unknown hashes and removed routes fall back to Home. This site does not forward visitors to another host.

## Kept

Pages: home, oncall, consults, clcounts, cases, leave, schedule, pres, svc, clinicnew, fellow, fellowleave, fellowconsult, fellowreport, fellowscreen, people, rosters, mine, approvals, accounts, settings.

Home "Waiting for you" only lists those pages. Home also reminds the assigned resident, from 7 days before through the presentation day (Riyadh date), when their talk or course still has no topic. Residents cannot write `presentations.topic` directly: they submit a topic for admin approval, the same as Monday activities. Settings keeps Department, clinics, sessions without clinics, turn orders (consultations and OPD new patients), holidays, export, and Reminder emails.

Roles in the account list: admin, resident, fellow, consultant, rotating resident, rotating fellow, chief resident, waiting, viewer, clinic coordinator, resident coordinator.

Rotators and the chief resident still see Clinic schedule and Monday activities. The clinic coordinator sees the schedule, Consultation Calls, and Monthly CL Counts. The resident coordinator sees the schedule, Monday activities, Consultation Calls, and Leave.

Allied health stays as a department-list and roster group. Clinic Schedule and Service visits still use that group. Coordinator roles and Group therapy stay.

Reminder emails stay, including Gmail SMTP, the `reminder-mail` edge function, and the Sunday 6 AM consultant weekly schedule email. The allied-health weekly summary is not scheduled on this site. An admin can also send a presentation reminder by hand from Monday activities.

## Service visit slots per clinic

For an existing department database, apply `database/2026-12-30-service-visits-slot-per-clinic.sql`. That drops `resident_service_visits_slot_uidx` and creates `resident_service_visits_slot_clinic_uidx` on `(visit_date, half, excused_clinic)` where `status <> 'cancelled'`. Two residents may share a date and half when they are excused from different clinics. One provider still cannot take two visits in the same date and half. Rollback: `database/2026-12-30-service-visits-slot-per-clinic-rollback.sql`. The rollback fails if two live visits already share a date and half.

## Service visit marks on the clinic schedule

For an existing department database, apply `database/2026-12-30-service-visit-clinic-highlight.sql`. That adds `public.service_visit_clinic_marks(date, date)`, which lets anyone who can read the clinic schedule tables see that a resident is away on a service visit. The function uses the same read checks as `periods`, `clinic_edits`, and the schedule config keys (`clinics`, `fixed`, `groupTherapy`, `rosters`). It does not open the Service visit page or the visit notes. Rollback: `database/2026-12-30-service-visit-clinic-highlight-rollback.sql`.

## Clinic email attachments and CL access

For an existing department database, apply `database/2026-12-28-clinic-coordinator-cl-access.sql` for Monthly CL Counts. Deploy both `schedule-pdf` (including the bundled font) and `reminder-mail` before applying `database/2026-12-28-clinic-schedule-email.sql` after the older mail migrations. Use the existing service credentials. Both functions check the service key.

The attachment worker `cap-clinic-pdf-mail` runs every ten seconds with pg_cron and pg_net. It only processes requested sends. The Sunday and presentation job schedules stay unchanged. Every clinic email, including an own-clinics message, includes the **whole department** clinic grid for the selected dates. Rendering failures are logged and delivery proceeds without a PDF. Before rollback, allow the outbox to drain.

Generate a placeholder sample from the repository root with `deno run --allow-read --allow-write supabase/functions/schedule-pdf/sample.ts /path/to/sample.pdf`. Preview it with `pdftoppm -singlefile -png /path/to/sample.pdf /path/to/sample`.

## Removed from this site

Pages: cl, reports, excuse, files, cosign, panel, nurse, refill, slots, inref, intake, waits, queries, places, slack, study, osce, results, soe-self-training, mcq, book-red, book-dsm, book-dulcan, qbank, mail, mylog, mytask, resources, trainees, rconfirm.

The Active pages panel, the AI assistant, and AI proposals are gone from the screen and from the store.

Roles dropped from the pickers and the role descriptions: personal assistant, trainee, allied health as an account role, clinic nursing. Allied health remains a department group.

Patient record numbers are not collected or shown. Cases, consultations, and fellow tracking use dates, initials, team, notes, counts, and status.

## Database

`database/dept/schema.sql` is the department schema. It has no AI tables or functions. The presentations storage bucket is included. Reminder **jobs are not scheduled** in this file. Delivery is the `reminder-mail` edge function, wired by `database/reminder-gmail-smtp.sql`. The Settings panel can still read `reminder_sent` once that table exists.

Identifier cleanup is two migrations, and neither has been applied to production. Run them in this order:

1. `database/remove-mrn-phase1-prep.sql` **before** this site is deployed. It drops the CHECK constraints on `fellow_consult.mrn3` and `fellow_report.mrn` so an empty default is valid for both the old and new clients, and strips identifier keys from `records.data` including nested objects. It leaves the Active pages config keys in place until the new client is live.
2. Merge and deploy this site.
3. `database/remove-mrn-phase2-drop.sql` **after** the deploy. It repeats the identifier-key strip so a row saved by an old browser tab between Phase 1 and deploy is also cleaned, drops `fellow_consult.mrn3` and `fellow_report.mrn`, and deletes leftover Active pages config rows.

Do not drop those columns before the new site is live, and do not deploy the new site before Phase 1. The rollback restores the two columns and their CHECK constraints as `NOT VALID`, so it still succeeds if new-client rows already have an empty default. Stripped JSON values are not recoverable.

### Day 5 copy

Copy these. Do **not** copy `auth.users` or `profiles` (people register again).

**Also copy `records` of type `cl`, and copy `config.clCountAdjust`.** The admin and clinic coordinator can add and edit approved CL cases, choose cover and adjust the totals. Other roles with the page see aggregate counts only. The page also reads hand adjustments from `config.clCountAdjust`. Both belong in the Day 5 copy. Without the `cl` rows the page can only show those adjustments and zeros for everything else.

**Also copy the config key `groupTherapy`.** Clinic Schedule stores every group therapy hold in that one value. There is no group therapy table to copy.

| What | Notes |
|---|---|
| `members` | Department list |
| `config` keys `settings`, `clinics`, `fixed`, `rosters`, `orders`, `access`, `clcover`, `fellowTrack`, `reminders`, `email`, `clCountAdjust`, `groupTherapy` | `clCountAdjust` is required (Monthly CL Counts). `groupTherapy` is required (Clinic Schedule holds). Group therapy has no table of its own; the rows are this config value. Do not copy Active pages keys. |
| `records` where `type` is `case`, `consult`, `clinicnew`, `leave`, `topic`, or `cl` | Include `cl` (Monthly CL Counts). Do not copy `report`, `excuse`, or `cosign`. After Phase 2, identifier keys are gone from `data`. |
| `oncall`, `periods`, `presentations`, `pres_swap_log`, `clinic_edits` | Schedule and Monday activities |
| `fellow_leave`, `fellow_consult`, `fellow_report` | Fellow tracking |
| `training_services`, `training_service_providers`, `provider_sessions`, `resident_service_visits` | Service visit |
| `reminder_sent`, `assigned_task` | Reminder log and home tasks |
| Storage bucket `presentations` | The two slide files |

Old `submitted_by` / `created_by` ids will not match the new accounts. Admins still see every row. "My submissions" only matches rows the new account sent.

## Notes

1. `database/dept/schema.sql` was not executed.
2. Reminder emails stay in Settings. Test mode stays on: `config.reminders.testMode` defaults to true, and `reminder_test_mode()` stays on unless that value is the string `false`. The cron jobs are not created by this schema. Presentation reminders go to the resident and to their supervisor 30 days and 14 days before a talk or course. Those two copies are logged separately as `supervisor_30` / `supervisor_14` and `resident_30` / `resident_14`. The email names the presenter and the date, and it does not include the topic. A 14-day reminder still sends if the 30-day attempt failed, was skipped, or never ran. Apply `database/supervisor-and-resident-presentation-reminders.sql` on an existing department database. The daily job `cap-supervisor-reminders` runs at `0 3 * * *` UTC, 6:00 in the morning Riyadh, when the owner schedules it. Leave it unscheduled until the owner opts in. The Sunday 06:00 Asia/Riyadh consultant clinic schedule (`cap-consultant-week`, `0 3 * * 0` UTC) is added by `database/consultant-weekly-schedule-email.sql` and is also left unscheduled until the owner opts in. The allied-health weekly summary is not scheduled on this site. An admin can send a presentation reminder by hand: apply `database/manual-presentation-reminder.sql` on an existing department database. That update adds admin-only preview, send and status functions. The browser sends the presentation, the audience, the subject, the message, a send id, and the test-mode value the form displayed. The server chooses the recipients and refuses the send if test mode has changed. Test mode sends one `[TEST]` copy to the admin. Live mode queues one email per person through Gmail SMTP, a few people at a time, and waits for those mail replies before the next batch. A later call with the same send id is refused if the presentation, audience, subject or message changed. After the last batch, the status function records later mail errors. A queued email is not described as delivered. If the site is updated before that database file is applied, Send reminder says the database update is not installed yet. Apply `database/manual-reminder-templates.sql` after that, before publishing the page that fills in each person's name. That update lets the server fill `[Name]` and `[Role]` for each recipient, and it returns a flag the new page checks. If the new page is published first, Send reminder refuses to send so a literal `[Name]` cannot go out. The previous page keeps working after the database update. Settings has an Email templates panel for the admin. Templates are stored in `config.reminderTemplates`. A missing or unreadable value falls back to the built-in email. Reminder delivery does not call Resend. `reminder_deliver` queues the `reminder-mail` edge function (`supabase/functions/reminder-mail`), which sends through Gmail SMTP (`smtp.gmail.com`, port 465, implicit TLS) using pinned `nodemailer@6.10.1`. Before that works, set the edge secrets `GMAIL_SMTP_APP_PASSWORD` (required), `GMAIL_SMTP_USER` (optional; defaults to capfellow2@gmail.com), and `GMAIL_SMTP_FROM_NAME` (optional; defaults to KKUH CAP Dept). Also set vault secrets `supabase_url` and `secret_key` so Postgres can call the function. Deploy with `supabase functions deploy reminder-mail --project-ref odlrbcsfmqzzjtmcjvia`, then run `database/reminder-gmail-smtp.sql`. Do not schedule the cron jobs as part of that step. Schedule send and service-visit mail still use `email_send` (Resend).
3. Group therapy stays on Clinic Schedule. `database/dept/schema.sql` already lets a schedule account read the `groupTherapy` config key (`config_key_open`), with the existing grants and the `config_read` policy.
4. Owner account protection for `mnas55589@gmail.com` is unchanged.
