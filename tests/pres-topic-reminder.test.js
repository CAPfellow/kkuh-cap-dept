'use strict';

const assert = require('assert');
const path = require('path');

require(path.join(__dirname, '..', 'site', 'pres-topic-reminder.js'));

const lib = globalThis.PresTopicReminder;
const today = '2026-12-20';
const resident = { today, memberId: 'r-ok', role: 'resident' };

function pres(extra) {
  return Object.assign({
    id: 'p1',
    date: '2026-12-27',
    kind: 'talk',
    memberId: 'r-ok',
    topic: '',
  }, extra);
}

assert.strictEqual(lib.dueTopicReminders([pres({ date: '2026-12-28' })], resident).length, 0, '8 days away is hidden');
assert.strictEqual(lib.dueTopicReminders([pres({ date: '2026-12-27' })], resident).length, 1, '7 days away is shown');
assert.strictEqual(lib.dueTopicReminders([pres({ date: '2026-12-20' })], resident).length, 1, 'today is shown');
assert.strictEqual(lib.dueTopicReminders([pres({ date: '2026-12-19' })], resident).length, 0, 'yesterday is hidden');
assert.strictEqual(lib.dueTopicReminders([pres({ topic: 'Sleep in adolescents' })], resident).length, 0, 'non-blank topic is hidden');
assert.strictEqual(lib.dueTopicReminders([pres({ topic: '   ' })], resident).length, 1, 'whitespace topic is still blank');
assert.strictEqual(lib.dueTopicReminders([pres()], { today, memberId: 'r-other', role: 'resident' }).length, 0, 'different user is hidden');
assert.strictEqual(lib.dueTopicReminders([pres()], { today, memberId: 'r-ok', role: 'admin' }).length, 0, 'non-resident viewer is hidden');
assert.strictEqual(lib.dueTopicReminders([pres({ kind: 'meeting' })], resident).length, 0, 'meeting is hidden');
assert.strictEqual(lib.dueTopicReminders([pres({ kind: 'course', date: '2026-12-23' })], resident).length, 1, 'course in the window is shown');

console.log('presentation topic home reminder window ok');
