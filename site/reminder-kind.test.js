'use strict';

const fs = require('fs');
const path = require('path');
const assert = require('assert');

const app = fs.readFileSync(path.join(__dirname, 'app.js'), 'utf8');

assert.match(app, /consultant_week:\s*'Consultant weekly clinics'/);
assert.match(app, /resident_30:\s*'Resident reminder, 30 days'/);
assert.match(app, /resident_14:\s*'Resident reminder, 14 days'/);
assert.match(app, /manual:\s*'Manual presentation reminder'/);
assert.match(app, /The consultant clinic schedule is sent on Sunday at 6:00 in the morning, Riyadh time/);
assert.match(app, /from that Sunday through Thursday/);
assert.match(app, /Presentation reminders are sent every day at 6:00 in the morning, Riyadh time/);
assert.match(app, /The allied-health weekly summary is not scheduled on this site/);
assert.doesNotMatch(app, /Presentation reminders are sent every day at 7:00/);
assert.doesNotMatch(app, /allied-health summary is sent on Sunday at 7:00/);
assert.match(app, /presentation reminders, a manual reminder, and the consultant clinic schedule go only to the admin sign-in email/);
assert.match(app, /to the resident and to their supervisor/);
assert.match(app, /Send reminder/);
assert.match(app, /homeTopicReminder/);
assert.match(app, /Add the topic of your presentation/);

const sql = fs.readFileSync(path.join(__dirname, '..', 'database', 'consultant-weekly-schedule-email.sql'));
for (const byte of sql) {
  assert.ok(byte < 128, 'migration SQL must be pure ASCII');
}
const rollback = fs.readFileSync(path.join(__dirname, '..', 'database', 'consultant-weekly-schedule-email-rollback.sql'));
for (const byte of rollback) {
  assert.ok(byte < 128, 'rollback SQL must be pure ASCII');
}

const migration = sql.toString('utf8');
assert.match(migration, /consultant_week/);
assert.match(migration, /send_consultant_week_summary/);
assert.match(migration, /0 3 \* \* 0/);
assert.match(migration, /-- select cron\.schedule\('cap-consultant-week'/);
assert.doesNotMatch(migration, /^select cron\.schedule\('cap-consultant-week'/m);

const residentSql = fs.readFileSync(path.join(__dirname, '..', 'database', 'supervisor-and-resident-presentation-reminders.sql'));
for (const byte of residentSql) {
  assert.ok(byte < 128, 'presentation reminder SQL must be pure ASCII');
}
const residentRollback = fs.readFileSync(path.join(__dirname, '..', 'database', 'supervisor-and-resident-presentation-reminders-rollback.sql'));
for (const byte of residentRollback) {
  assert.ok(byte < 128, 'presentation reminder rollback SQL must be pure ASCII');
}
const residentMigration = residentSql.toString('utf8');
assert.match(residentMigration, /resident_30/);
assert.match(residentMigration, /resident_14/);
assert.match(residentMigration, /send_supervisor_reminders/);
assert.match(residentMigration, /You are presenting on/);
assert.match(residentMigration, /is presenting on/);
assert.doesNotMatch(residentMigration, /Topic:/);
assert.match(residentMigration, /-- select cron\.schedule\('cap-supervisor-reminders'/);
assert.match(residentMigration, /0 3 \* \* \*/);
assert.doesNotMatch(residentMigration, /0 4 \* \* \*/);
assert.doesNotMatch(residentMigration, /^select cron\.schedule\('cap-supervisor-reminders'/m);

const manualSql = fs.readFileSync(path.join(__dirname, '..', 'database', 'manual-presentation-reminder.sql'));
for (const byte of manualSql) {
  assert.ok(byte < 128, 'manual reminder SQL must be pure ASCII');
}
const manualRollback = fs.readFileSync(path.join(__dirname, '..', 'database', 'manual-presentation-reminder-rollback.sql'));
for (const byte of manualRollback) {
  assert.ok(byte < 128, 'manual reminder rollback SQL must be pure ASCII');
}
const manualMigration = manualSql.toString('utf8');
assert.match(manualMigration, /admin_manual_reminder_send/);
assert.match(manualMigration, /admin_manual_reminder_preview/);
assert.match(manualMigration, /admin_manual_reminder_status/);
assert.match(manualMigration, /reminder_send_gmail/);
assert.match(manualMigration, /'manual'/);
assert.doesNotMatch(manualMigration, /statement_timeout/);
assert.doesNotMatch(manualMigration, /email_send/);
assert.doesNotMatch(manualMigration, /cron\.schedule/);

console.log('reminder kind and consultant week files ok');
