'use strict';

const assert = require('assert');
const path = require('path');

require(path.join(__dirname, '..', 'site', 'manual-reminder.js'));

const lib = globalThis.ManualReminder;
const today = '2026-12-23';

const members = [
  { id: 'c-sup', name: 'Supervisor One', grp: 'consultant', email: 'supervisor.one@example.invalid', sort: 1 },
  { id: 'c-two', name: 'Consultant Two', grp: 'consultant', email: 'consultant.two@example.invalid', sort: 2 },
  { id: 'c-end', name: 'Consultant Ended', grp: 'consultant', email: 'ended@example.invalid', to: '2026-12-01', sort: 3 },
  { id: 'r-ok', name: 'Resident Ok', grp: 'resident', supervisorId: 'c-sup', email: 'resident.ok@example.invalid', sort: 10 },
  { id: 'r-nosup', name: 'Resident No Supervisor', grp: 'resident', email: 'resident.nosup@example.invalid', sort: 11 },
  { id: 'r-nomail', name: 'Resident No Mail', grp: 'resident', supervisorId: 'c-sup', email: '', sort: 12 },
  { id: 'r-left', name: 'Resident Left', grp: 'resident', supervisorId: 'c-sup', email: 'left@example.invalid', sort: 13 },
  { id: 'f-one', name: 'Fellow One', grp: 'fellow', supervisorId: 'c-sup', email: 'fellow.one@example.invalid', sort: 20 },
  { id: 'rr-one', name: 'Rotating Resident One', grp: 'rotresident', email: 'rot@example.invalid', from: '2026-12-01', to: '2026-12-31', sort: 30 },
  { id: 'ah-one', name: 'Allied One', grp: 'allied', email: 'allied@example.invalid', sort: 40 },
  { id: 'st-one', name: 'Staff One', grp: 'staff', email: 'staff@example.invalid', sort: 41 },
];

const pres = { id: 'p1', date: '2026-12-30', kind: 'talk', memberId: 'r-ok', topic: 'Hidden Topic', startTime: '11:00' };
const roster = { today, rosterIds: ['r-ok', 'r-nosup', 'r-nomail'], rosterMonthsExist: true };

assert.deepStrictEqual(
  lib.upcomingPresentations([
    { id: 'past', date: '2026-12-16', kind: 'talk', memberId: 'r-ok' },
    { id: 'meet', date: '2026-12-30', kind: 'meeting', memberId: 'r-ok' },
    { id: 'none', date: '2026-12-30', kind: 'talk', memberId: '' },
    { id: 'later', date: '2026-12-31', kind: 'course', memberId: 'f-one', startTime: '09:00' },
    pres,
    { id: 'today', date: today, kind: 'talk', memberId: 'r-ok', startTime: '08:00' },
  ], today).map((p) => p.id),
  ['today', 'p1', 'later'],
  'upcoming talks and courses with a presenter, nearest first'
);

const subject = lib.defaultSubject(pres, 'Resident Ok');
const message = lib.defaultMessage(pres, 'Resident Ok');
assert.strictEqual(subject, 'Reminder: Resident Ok is presenting on Wednesday 30 Dec 2026');
assert.match(message, /Resident Ok is presenting on Wednesday 30 Dec 2026 at 11:00/);
assert.doesNotMatch(message, /Hidden Topic/);
assert.doesNotMatch(message, /You are presenting/);
assert.match(message, /This is a reminder that/);

assert.strictEqual(lib.defaultsNeedRefresh(false), true, 'unchanged text can refresh');
assert.strictEqual(lib.defaultsNeedRefresh(true), false, 'edited text is kept');
assert.strictEqual(lib.fieldNeedsRefresh(false), true, 'an untouched field refreshes');
assert.strictEqual(lib.fieldNeedsRefresh(true), false, 'an edited field is kept');
assert.strictEqual(lib.staleTextNote(true, false), 'The text may still name the previous presentation.');
assert.strictEqual(lib.staleTextNote(false, true), 'The text may still name the previous presentation.');
assert.strictEqual(lib.staleTextNote(false, false), '');
assert.strictEqual(lib.previewIsCurrent(2, 2), true);
assert.strictEqual(lib.previewIsCurrent(1, 2), false, 'an older preview is ignored');
assert.strictEqual(lib.progressLabel(10, 28), 'Sending 10 of 28');
assert.strictEqual(
  lib.resultMessage({ sent: 12, skipped: 2, failed: 1, pending: 0, testMode: false }),
  'Reminder handed to Gmail for 12 people. 1 failed. 2 skipped.'
);
assert.strictEqual(
  lib.resultMessage({ sent: 1, skipped: 0, failed: 0, pending: 0, testMode: true }),
  'The test copy was handed to Gmail for the admin.'
);
assert.doesNotMatch(lib.resultMessage({ sent: 1, skipped: 0, failed: 0, pending: 0, testMode: false }), /skipped|failed/);
assert.match(lib.resultMessage({ sent: 10, skipped: 0, failed: 0, pending: 3 }), /still being sent/);
assert.match(lib.resultMessage({ sent: 10, skipped: 0, failed: 0, pending: 3 }), /Settings, Reminder emails/);
assert.doesNotMatch(lib.resultMessage({ sent: 10, skipped: 0, failed: 0, pending: 0 }), /delivered/i);
assert.strictEqual(lib.pendingWaitMs, 15000);
assert.strictEqual(lib.pendingPollMs, 1000);

const audience = lib.defaultAudience();
assert.deepStrictEqual(audience, {
  presenter: true, supervisor: false, residents: false, consultants: false, everyone: false,
});
assert.strictEqual(lib.audienceChosen(audience), true);
assert.strictEqual(lib.audienceChosen({ presenter: false, supervisor: false, residents: false, consultants: false, everyone: false }), false);

const presenterOnly = lib.resolveRecipients(Object.assign({ members, presentation: pres, audience }, roster));
assert.deepStrictEqual(presenterOnly.recipients.map((r) => r.name), ['Resident Ok']);

const withSupervisor = lib.resolveRecipients(Object.assign({
  members, presentation: pres, audience: { presenter: true, supervisor: true },
}, roster));
assert.deepStrictEqual(withSupervisor.recipients.map((r) => r.name), ['Supervisor One', 'Resident Ok']);

const residents = lib.resolveRecipients(Object.assign({
  members, presentation: pres, audience: { residents: true },
}, roster));
assert.deepStrictEqual(residents.recipients.map((r) => r.name), ['Resident Ok', 'Resident No Supervisor']);
assert.deepStrictEqual(residents.skipped.map((r) => r.name), ['Resident No Mail']);
assert.ok(!residents.recipients.concat(residents.skipped).some((r) => r.name === 'Resident Left'));

const consultants = lib.resolveRecipients(Object.assign({
  members, presentation: pres, audience: { consultants: true },
}, roster));
assert.ok(consultants.recipients.some((r) => r.name === 'Consultant Two'));
assert.ok(!consultants.recipients.some((r) => r.name === 'Consultant Ended'));

const everyone = lib.resolveRecipients(Object.assign({
  members, presentation: pres, audience: { everyone: true },
}, roster));
const everyoneNames = everyone.recipients.concat(everyone.skipped).map((r) => r.name);
assert.ok(everyoneNames.includes('Fellow One'));
assert.ok(everyoneNames.includes('Rotating Resident One'));
assert.ok(!everyoneNames.includes('Allied One'));
assert.ok(!everyoneNames.includes('Staff One'));
assert.ok(!everyoneNames.includes('Resident Left'));

const combined = lib.resolveRecipients(Object.assign({
  members, presentation: pres, audience: { presenter: true, residents: true },
}, roster));
assert.strictEqual(combined.recipients.filter((r) => r.name === 'Resident Ok').length, 1, 'presenter is listed once');

assert.strictEqual(lib.supervisorState(pres, members, today, roster.rosterIds, true).enabled, true);
assert.strictEqual(
  lib.supervisorState({ id: 'p2', memberId: 'r-nosup' }, members, today, roster.rosterIds, true).reason,
  'This presenter has no supervisor.'
);

assert.strictEqual(lib.sendButtonLabel(1, false), 'Send to 1 person');
assert.strictEqual(lib.sendButtonLabel(12, false), 'Send to 12 people');
assert.strictEqual(lib.sendButtonLabel(12, true), 'Send test copy to the admin');
assert.match(lib.missingRpcMessage({ message: 'Could not find the function public.admin_manual_reminder_send' }), /not installed yet/);

console.log('manual presentation reminder helpers ok');
