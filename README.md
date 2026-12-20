# KKUH CAP department site

Department site for the KKUH Child and Adolescent Psychiatry program. Staff use it for the clinic schedule, consultation calls, monthly CL counts, cases, leave, Monday activities, service visits, fellow tracking, people, rosters, approvals, accounts, and settings.

This tree is the department cut of `dept-site` at commit `f4a8d8f2cf189032e3c6943a1765e385dd2fc9e4` in `mohammadalsalem/kkuh-cap-hub`. `main` there is still the full site for capsychiatry.org.

## Publish

Netlify publishes the `site` folder as static files. There is no build command. `netlify.toml` sets `publish = "site"`.

| Path | What it is |
|---|---|
| `site/config.js` | Supabase URL and anon key. The only place those values live. A TODO at the top names the department project ref `odlrbcsfmqzzjtmcjvia` for Day 5. |
| `database/dept/schema.sql` | One script for a **new** department database. It has not been run. |

Site links that build an address use `location.origin`.

## Kept

Pages: home, oncall, consults, clcounts, cases, leave, schedule, pres, svc, clinicnew, fellow, fellowleave, fellowconsult, fellowreport, fellowscreen, people, rosters, mine, approvals, accounts, settings.

Home “Waiting for you” only lists those pages. Settings keeps Department, clinics, sessions without clinics, turn orders (consultations and OPD new patients), holidays, export, and Reminder emails. The Active pages panel and the AI assistant / AI proposals panels are gone.

Roles in the account list: admin, resident, fellow, consultant, rotating resident, rotating fellow, chief resident, waiting, viewer, clinic coordinator, resident coordinator.

Rotators and the chief resident still see Clinic schedule and Monday activities. The clinic coordinator sees the schedule, Consultation Calls, and Monthly CL Counts. The resident coordinator sees the schedule, Monday activities, Consultation Calls, and Leave.

## Removed from this site

Pages: cl, reports, excuse, files, cosign, panel, nurse, refill, slots, inref, intake, waits, queries, places, slack, study, osce, results, soe-self-training, mcq, book-red, book-dsm, book-dulcan, qbank, mail, mylog, mytask, resources, trainees, rconfirm.

Public files: resources.html, family-directory, places.html, new-referral.html, refill.html, /qbank/, site/data/family-resources. The AI scripts, question-bank scripts, OSCE/SOE scripts, and QR script are not published. Group therapy stays: `site/group-therapy.js` loads from `site/index.html` after `schedule-leave.js` and before `clinic-edits.js`, and the Clinic Schedule page keeps the admin Group therapy button, clinic holds, and the clinic picker.

Roles dropped from the pickers and the role descriptions: personal assistant, trainee, allied health, clinic nursing.

`site/app.js` still contains unused functions for some removed screens. They are not in the menu, not in `PAGES`, and not in `PAGE_FN`, so a click or an old hash does not open them.

## Redirects

Only when the host is `kkuh-cap-hub.netlify.app`. Status **302** (`force`). A comment in `netlify.toml` and `site/_redirects` says this becomes **301 on Day 6**.

These paths go to the same path and query on `https://capsychiatry.org`:

- `/resources` and `/resources.html`
- `/family-directory` and `/family-directory.html`
- `/places` and `/places.html`
- `/new-referral` and `/new-referral.html`
- `/refill` and `/refill.html`
- `/osce` and `/osce/*`
- `/results` and `/results/*`
- `/soe-self-training` and `/soe-self-training/*`
- `/qbank` and `/qbank/*`
- `/data/family-resources` and `/data/family-resources/*`

In-app links the server never sees (`#refill`, `?page=places`, `#osce/station/…`) are sent to the same search and hash on capsychiatry.org by `site/dept-forward.js`, and again from the app when someone clicks a moved page. Other hosts, including localhost and a preview, are not redirected.

## Database

`database/dept/schema.sql` is derived from the hub `database/schema.sql` plus the email helpers, the case-to-OPD trigger, schedule send, `clinics_on` and `clinic_edits`, and service-visit send. It has no AI tables or functions. The presentations storage bucket is included. Reminder **jobs are not scheduled** in this file. Delivery is the `reminder-mail` edge function, wired by `database/reminder-gmail-smtp.sql`. The Settings panel can still read `reminder_sent` once that table exists.

### Day 5 copy

Copy these. Do **not** copy `auth.users` or `profiles` (people register again).

**Also copy `records` of type `cl`, and copy `config.clCountAdjust`.** Monthly CL Counts has its own **Add a CL case** button. That button writes a `records` row with `type` `cl`, and the page also reads hand adjustments from `config.clCountAdjust`. Both belong in the Day 5 copy. Without the `cl` rows the page can only show those adjustments and zeros for everything else.

**Also copy the config key `groupTherapy`.** Clinic Schedule stores every group therapy hold in that one value. There is no group therapy table to copy.

| What | Notes |
|---|---|
| `members` | Department list |
| `config` keys `settings`, `clinics`, `fixed`, `rosters`, `orders`, `access`, `clcover`, `fellowTrack`, `reminders`, `email`, `clCountAdjust`, `groupTherapy`, `pagesSplit` | `clCountAdjust` is required (Monthly CL Counts). `groupTherapy` is required (Clinic Schedule holds). Group therapy has no table of its own; the rows are this config value. Clear `activePages` and `activePagesMine` (`off: []`). Do not copy `slack`. |
| `records` where `type` is `case`, `consult`, `clinicnew`, `leave`, `topic`, or `cl` | Include `cl` (Add a CL case). Do not copy `report`, `excuse`, or `cosign`. |
| `oncall`, `periods`, `presentations`, `pres_swap_log`, `clinic_edits` | Schedule and Monday activities |
| `fellow_leave`, `fellow_consult`, `fellow_report` | Fellow tracking |
| `training_services`, `training_service_providers`, `provider_sessions`, `resident_service_visits` | Service visit |
| `reminder_sent`, `assigned_task` | Reminder log and home tasks |
| Storage bucket `presentations` | The two slide files |

Old `submitted_by` / `created_by` ids will not match the new accounts. Admins still see every row. “My submissions” only matches rows the new account sent.

## Check

The source branch was served locally and opened as admin (`dev/demo.html?as=admin`) for every kept page. Each page rendered. The menu ids were only kept pages (`mine` is hidden from admin, which is the existing rule: it is the resident’s own list; `#mine` as admin shows the “you can’t open” notice and no console error from the app). Settings showed Reminder emails and did not show Active pages, AI, or Medical reports Rotation. The role picker did not list personal assistant, trainee, allied health, or clinic nursing.

The only console 404 was the browser asking for `/favicon.ico`, which this site has never had. No request was made for a removed script.

`PAGES`, `NAV_GROUPS`, and `PAGE_FN` in `site/app.js` contain none of the removed page keys.

## Notes

1. `database/dept/schema.sql` was not executed. Some copied account functions still contain the old trainee / OSCE branch (`osce_examinees`). Choosing trainee is not offered on screen; calling that branch in SQL would fail because the table is not created. `app_page` still names some removed page keys. There is no table and no menu for them.
2. The copied role check still allows the strings allied, nurse, and trainee. The screen does not offer them. Personal assistant is not in the picker. Profiles are not copied.
3. Until Day 5, `site/config.js` still points at the current Supabase project. The department screen no longer selects the removed tables, so that load works on the full database and on the smaller one.
4. Reminder emails stay in Settings. Test mode stays on: `config.reminders.testMode` defaults to true, and `reminder_test_mode()` stays on unless that value is the string `false`. The cron jobs are not created by this schema. The Sunday 06:00 Asia/Riyadh consultant clinic schedule (`cap-consultant-week`, `0 3 * * 0` UTC) is added by `database/consultant-weekly-schedule-email.sql` and is also left unscheduled until the owner opts in. Reminder delivery does not call Resend. `reminder_deliver` queues the `reminder-mail` edge function (`supabase/functions/reminder-mail`), which sends through Gmail SMTP (`smtp.gmail.com`, port 465, implicit TLS) using pinned `nodemailer@6.10.1`. Before that works, set the edge secrets `GMAIL_SMTP_APP_PASSWORD` (required), `GMAIL_SMTP_USER` (optional; defaults to capfellow2@gmail.com), and `GMAIL_SMTP_FROM_NAME` (optional; defaults to KKUH CAP Dept). Also set vault secrets `supabase_url` and `secret_key` so Postgres can call the function. Deploy with `supabase functions deploy reminder-mail --project-ref odlrbcsfmqzzjtmcjvia`, then run `database/reminder-gmail-smtp.sql`. Do not schedule the cron jobs as part of that step. Schedule send and service-visit mail still use `email_send` (Resend).
5. The Active pages switch is ignored on this screen. If `config.activePages` is copied with pages turned off, the database can still hide those rows. Clear that list in the Day 5 copy.
6. Group therapy stays on Clinic Schedule. `database/dept/schema.sql` already lets a schedule account read the `groupTherapy` config key (`config_key_open`), with the existing grants and the `config_read` policy. The live migration adds no table and no column.
7. Dead functions for removed screens remain inside `site/app.js`. They are not wired to the menu or the router.
