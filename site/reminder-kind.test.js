'use strict';

const fs = require('fs');
const path = require('path');
const assert = require('assert');

const app = fs.readFileSync(path.join(__dirname, 'app.js'), 'utf8');

assert.match(app, /consultant_week:\s*'Consultant weekly clinics'/);
assert.match(app, /The consultant clinic schedule is sent on Sunday at 6:00 in the morning, Riyadh time/);
assert.match(app, /from that Sunday through Thursday/);
assert.match(app, /consultant clinic schedule go only to the admin sign-in email/);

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

console.log('reminder kind and consultant week files ok');
