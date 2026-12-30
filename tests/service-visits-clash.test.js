'use strict';

// Clash rules for resident service visits. Placeholder names only.

const assert = require('assert');
const fs = require('fs');
const path = require('path');

require(path.join(__dirname, '..', 'site', 'service-visits.js'));

const lib = globalThis.ServiceVisits;
const ctx = { name: (id) => ({ 'r-a': 'Resident A', 'r-b': 'Resident B', 'p-one': 'Provider One', 'p-two': 'Provider Two' }[id] || id) };

const visit = (extra) => Object.assign({
  id: 'v-new',
  memberId: 'r-b',
  serviceId: 'svc-b',
  providerId: 'p-two',
  date: '2026-12-30',
  half: 'AM',
  clinic: 'k2',
  status: 'planned',
}, extra);

const existing = [
  visit({ id: 'v-a', memberId: 'r-a', serviceId: 'svc-a', providerId: 'p-one', clinic: 'k1' }),
];

assert.strictEqual(
  lib.clashes(visit({ clinic: 'k2', providerId: 'p-two' }), existing, ctx),
  '',
  'same half but a different clinic is allowed'
);

assert.strictEqual(
  lib.clashes(visit({ clinic: 'k1', providerId: 'p-two' }), existing, ctx),
  'Another resident is already excused from that clinic that morning.',
  'same half and the same clinic is blocked'
);

assert.strictEqual(
  lib.clashes(visit({ clinic: 'k2', providerId: 'p-one' }), existing, ctx),
  'Provider One already has a resident that morning.',
  'same provider and the same half is blocked'
);

assert.strictEqual(
  lib.clashes(visit({ id: 'v-a', memberId: 'r-a', serviceId: 'svc-a', providerId: 'p-one', clinic: 'k1' }), existing, ctx),
  '',
  'editing a visit does not clash with itself'
);

assert.strictEqual(
  lib.clashes(visit({ clinic: 'k1', providerId: 'p-two' }), [visit({ id: 'v-a', memberId: 'r-a', serviceId: 'svc-a', providerId: 'p-one', clinic: 'k1', status: 'cancelled' })], ctx),
  '',
  'a cancelled visit does not occupy the clinic slot'
);

assert.strictEqual(
  lib.clashes(visit({ half: 'PM', clinic: 'k1', providerId: 'p-one' }), existing, ctx),
  '',
  'the other half of the same day is free'
);

assert.strictEqual(
  lib.errorText({ code: '23505', message: 'duplicate key value violates unique constraint "resident_service_visits_slot_clinic_uidx"' }, { half: 'PM' }),
  'Another resident is already excused from that clinic that afternoon.'
);

assert.strictEqual(
  lib.errorText({ code: '23505', message: 'duplicate key value violates unique constraint "resident_service_visits_provider_slot_uidx"' }, { half: 'AM' }),
  'That provider already has a resident that morning.'
);

const src = fs.readFileSync(path.join(__dirname, '..', 'site', 'service-visits.js'), 'utf8');
assert.match(src, /clashes\(visit, sv\.visits, ctx\)/);
assert.match(src, /clashes\(cur, sv\.visits, ctx\)/);
assert.match(src, /This will not save/);
assert.doesNotMatch(src, /Another resident is already excused that \$\{half\}/);

const schema = fs.readFileSync(path.join(__dirname, '..', 'database', 'dept', 'schema.sql'), 'utf8');
assert.match(schema, /resident_service_visits_slot_clinic_uidx/);
assert.match(schema, /\(visit_date, half, excused_clinic\) where status <> 'cancelled'/);
assert.doesNotMatch(schema, /create unique index if not exists resident_service_visits_slot_uidx/);

const migration = fs.readFileSync(path.join(__dirname, '..', 'database', '2026-12-30-service-visits-slot-per-clinic.sql'));
const rollback = fs.readFileSync(path.join(__dirname, '..', 'database', '2026-12-30-service-visits-slot-per-clinic-rollback.sql'));
for (const byte of migration) assert.ok(byte < 128, 'migration SQL must be pure ASCII');
for (const byte of rollback) assert.ok(byte < 128, 'rollback SQL must be pure ASCII');
assert.match(migration.toString('utf8'), /drop index if exists public\.resident_service_visits_slot_uidx/);
assert.match(migration.toString('utf8'), /resident_service_visits_slot_clinic_uidx/);
assert.match(rollback.toString('utf8'), /resident_service_visits_slot_uidx/);

console.log('service visit clash rules ok');
