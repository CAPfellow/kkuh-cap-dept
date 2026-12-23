'use strict';

const assert = require('assert');
const { spawn } = require('child_process');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');

const site = path.join(__dirname, '..', 'site');
const demo = fs.mkdtempSync(path.join(os.tmpdir(), 'manual-reminder-'));
for (const name of fs.readdirSync(site)) {
  fs.copyFileSync(path.join(site, name), path.join(demo, name));
}
fs.writeFileSync(path.join(demo, 'config.js'), 'window.APP_CONFIG = { supabaseUrl: "", supabaseAnonKey: "" };\n');
fs.writeFileSync(path.join(demo, 'store-supabase.js'), `(() => {
  const members = [
    { id: 'c-sup', name: 'Amina Saleh', grp: 'consultant', email: 'amina@example.invalid', sort: 1 },
    { id: 'r-lina', name: 'Lina Haddad', grp: 'resident', supervisorId: 'c-sup', email: 'lina@example.invalid', sort: 10 },
    { id: 'r-samir', name: 'Samir Qureshi', grp: 'resident', supervisorId: 'c-sup', email: 'samir@example.invalid', sort: 11 },
    { id: 'f-noor', name: 'Noor Rahman', grp: 'fellow', email: 'noor@example.invalid', sort: 20 },
    { id: 'c-two', name: 'Omar Nasser', grp: 'consultant', email: 'omar@example.invalid', sort: 2 },
    { id: 'rr-maya', name: 'Maya Farouk', grp: 'rotresident', email: 'maya@example.invalid', from: '2026-12-01', to: '2026-12-31', sort: 30 },
  ];
  const pres = [
    { id: 'p-today', date: '2026-12-23', kind: 'talk', memberId: 'r-lina', topic: 'Sleep', startTime: '11:00', endTime: '12:00' },
    { id: 'p-course', date: '2026-12-28', kind: 'course', memberId: 'f-noor', topic: '', startTime: '09:00', endTime: '12:00' },
  ];
  const jobs = {};
  window.__manualCalls = [];
  window.__manualFailNext = false;
  window.__manualPending = 0;
  const S = {
    kind: 'local',
    me: { ready: true, role: 'admin', uid: 'demo-admin', email: 'admin@example.invalid' },
    data: {
      members, pres, rec: [], subs: [], periods: [], clinicEdits: [], oncall: [],
      accounts: [], names: [], keptNames: {}, assignedTasks: [], reminderLog: [],
      cfg: { settings: { dept: 'CAP', hospital: 'KKUH', adminName: 'Admin' }, reminders: { testMode: false }, rosters: { '2026-12': ['r-lina', 'r-samir'] }, clinics: [] },
    },
    start(notify) { notify(); },
    async manualReminderPreview(a) {
      const lib = window.ManualReminder;
      const presentation = pres.find((p) => p.id === a.presId);
      const out = lib.resolveRecipients({ members, presentation, audience: a, today: '2026-12-23', rosterIds: ['r-lina', 'r-samir'], rosterMonthsExist: true });
      out.testMode = false;
      out.supportsPlaceholders = true;
      return out;
    },
    async manualReminderSend(a) {
      window.__manualCalls.push(JSON.parse(JSON.stringify(a)));
      await new Promise((r) => setTimeout(r, 300));
      const job = jobs[a.sendId] || (jobs[a.sendId] = { args: a, handled: 0, total: 6 });
      if (job.args.presId !== a.presId || job.args.subject !== a.subject || job.args.message !== a.message || !!job.args.everyone !== !!a.everyone) {
        throw new Error('This send already started with a different presentation, audience or message. Continue that send, or start a new reminder.');
      }
      if (window.__manualFailNext) {
        window.__manualFailNext = false;
        throw new Error('The batch could not be sent.');
      }
      job.handled = Math.min(job.total, job.handled + 5);
      window.__manualPending = 1;
      return { remaining: job.total - job.handled, handled: job.handled, total: job.total, sent: job.handled, skipped: 0, failed: 0, pending: 1, stored: true };
    },
    async manualReminderStatus(sendId) {
      const job = jobs[sendId];
      if (window.__manualPending > 0) window.__manualPending -= 1;
      return {
        sent: job ? job.handled : 0,
        skipped: 0,
        failed: 0,
        pending: window.__manualPending,
        remaining: job ? job.total - job.handled : 0,
        handled: job ? job.handled : 0,
        total: job ? job.total : 0,
        stored: !!job,
        testMode: false,
      };
    },
  };
  window.DeptApp.start(S);
})();
`);

function listen(server) {
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server.address().port)));
}

async function cdp(ws, method, params = {}) {
  const id = (cdp.n = (cdp.n || 0) + 1);
  ws.send(JSON.stringify({ id, method, params }));
  return new Promise((resolve, reject) => {
    const onMsg = (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.id === id) {
        ws.removeEventListener('message', onMsg);
        if (msg.error) reject(new Error(JSON.stringify(msg.error)));
        else resolve(msg.result);
      }
    };
    ws.addEventListener('message', onMsg);
  });
}

async function evalExpr(ws, expression) {
  const result = await cdp(ws, 'Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
  if (result.exceptionDetails) throw new Error(JSON.stringify(result.exceptionDetails));
  return result.result.value;
}

(async () => {
  const server = http.createServer((req, res) => {
    const file = path.join(demo, req.url === '/' ? 'index.html' : req.url.split('?')[0]);
    fs.readFile(file, (err, data) => {
      if (err) { res.writeHead(404); res.end('missing'); return; }
      res.writeHead(200); res.end(data);
    });
  });
  const port = await listen(server);
  const chrome = spawn('google-chrome', ['--headless=new', '--disable-gpu', '--no-sandbox', '--remote-debugging-port=9333', '--user-data-dir=' + path.join(demo, 'chrome'), 'about:blank'], { stdio: 'ignore' });
  await new Promise((r) => setTimeout(r, 800));
  const created = await fetch('http://127.0.0.1:9333/json/new?about:blank', { method: 'PUT' }).then((r) => r.json());
  const ws = new WebSocket(created.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { ws.addEventListener('open', resolve); ws.addEventListener('error', reject); });
  await cdp(ws, 'Page.enable');
  await cdp(ws, 'Runtime.enable');
  await cdp(ws, 'Page.navigate', { url: 'http://127.0.0.1:' + port + '/index.html#pres' });
  await new Promise((r) => setTimeout(r, 800));
  await evalExpr(ws, 'window.ManualReminder.pendingWaitMs = 2500; window.ManualReminder.pendingPollMs = 200;');

  await evalExpr(ws, `document.querySelector('[data-act="pres-remind"]').click()`);
  await new Promise((r) => setTimeout(r, 400));
  await evalExpr(ws, `(() => {
    const message = document.getElementById('f-message');
    message.value = 'Discarded preview text [Typo].';
    message.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  await new Promise((r) => setTimeout(r, 100));
  const beforeReset = await evalExpr(ws, `({
    preview: document.getElementById('mr-preview').innerText,
    typo: document.getElementById('mr-typo').hidden ? '' : document.getElementById('mr-typo').innerText,
  })`);
  assert.match(beforeReset.preview, /Discarded preview text/);
  assert.match(beforeReset.typo, /\[Typo\]/);
  await evalExpr(ws, `document.querySelector('[data-act="pres-remind-reset"]').click()`);
  const afterReset = await evalExpr(ws, `({
    message: document.getElementById('f-message').value,
    preview: document.getElementById('mr-preview').innerText,
    typoHidden: document.getElementById('mr-typo').hidden,
  })`);
  assert.doesNotMatch(afterReset.message, /Discarded preview text/);
  assert.doesNotMatch(afterReset.preview, /Discarded preview text/);
  assert.match(afterReset.preview, /Preview for/);
  assert.strictEqual(afterReset.typoHidden, true, 'reset cleared the placeholder warning');
  await evalExpr(ws, `document.querySelector('[data-act="close-modal"]').click()`);
  await new Promise((r) => setTimeout(r, 200));

  await evalExpr(ws, `document.querySelector('[data-act="pres-remind"]').click()`);
  await new Promise((r) => setTimeout(r, 400));
  await evalExpr(ws, `document.querySelector('input[name="everyone"]').click()`);
  await new Promise((r) => setTimeout(r, 400));

  // Closing is refused while the send is running, so a reopen cannot start a new id.
  await evalExpr(ws, `document.querySelector('#mform button[type=submit]').click()`);
  await new Promise((r) => setTimeout(r, 150));
  const keep = await evalExpr(ws, 'document.getElementById("mr-keep").innerText');
  assert.match(keep, /Keep this window open/);
  await evalExpr(ws, `document.querySelector('[data-act="close-modal"]').click()`);
  const stillOpen = await evalExpr(ws, '!document.getElementById("modal").hidden && !!document.getElementById("f-message")');
  assert.strictEqual(stillOpen, true, 'form stayed open while sending');
  await evalExpr(ws, `document.querySelector('[data-act="pres-remind"]').click()`);
  const callsDuring = await evalExpr(ws, 'window.__manualCalls.length');
  assert.ok(callsDuring >= 1);

  // Wait for the first send to finish.
  const started = Date.now();
  while (Date.now() - started < 12000) {
    const hidden = await evalExpr(ws, 'document.getElementById("modal").hidden');
    if (hidden) break;
    await new Promise((r) => setTimeout(r, 200));
  }
  const ids = await evalExpr(ws, 'window.__manualCalls.map((c) => c.sendId)');
  assert.ok(ids.length >= 2, 'send loop made more than one batch');
  assert.ok(ids.every((id) => id === ids[0]), 'every batch used the send id captured at the start');

  // Failed batch locks the form. Continue uses the original request.
  await evalExpr(ws, `window.__manualCalls = []; window.__manualFailNext = true; document.querySelector('[data-act="pres-remind"]').click()`);
  await new Promise((r) => setTimeout(r, 400));
  await evalExpr(ws, `document.querySelector('input[name="everyone"]').click()`);
  await new Promise((r) => setTimeout(r, 300));
  await evalExpr(ws, `document.querySelector('#mform button[type=submit]').click()`);
  await new Promise((r) => setTimeout(r, 800));
  const locked = await evalExpr(ws, `({
    subjectDisabled: document.getElementById('f-subject').disabled,
    submit: document.querySelector('#mform button[type=submit]').textContent,
    newer: !!document.querySelector('[data-act="pres-remind-new"]'),
    sendId: window.__manualCalls[0] && window.__manualCalls[0].sendId,
  })`);
  assert.strictEqual(locked.subjectDisabled, true, 'form locked after a partial failure');
  assert.strictEqual(locked.submit, 'Continue sending');
  assert.strictEqual(locked.newer, true);
  await evalExpr(ws, `document.querySelector('#mform button[type=submit]').click()`);
  const resumeStart = Date.now();
  while (Date.now() - resumeStart < 12000) {
    const hidden = await evalExpr(ws, 'document.getElementById("modal").hidden');
    if (hidden) break;
    await new Promise((r) => setTimeout(r, 200));
  }
  const resumeIds = await evalExpr(ws, 'window.__manualCalls.map((c) => c.sendId)');
  assert.ok(resumeIds.length >= 2);
  assert.ok(resumeIds.every((id) => id === locked.sendId), 'continue used the same send id');

  // Pending that never clears still lets the loop finish after the time limit.
  await evalExpr(ws, `window.__manualCalls = []; window.ManualReminder.pendingWaitMs = 600; window.DeptApp && null`);
  await evalExpr(ws, `document.querySelector('[data-act="pres-remind"]').click()`);
  await new Promise((r) => setTimeout(r, 400));
  await evalExpr(ws, `window.__manualPending = 99`);
  const before = Date.now();
  await evalExpr(ws, `document.querySelector('#mform button[type=submit]').click()`);
  const limitStart = Date.now();
  while (Date.now() - limitStart < 8000) {
    const hidden = await evalExpr(ws, 'document.getElementById("modal").hidden');
    if (hidden) break;
    await new Promise((r) => setTimeout(r, 200));
  }
  assert.ok(Date.now() - before >= 500, 'loop waited on pending');
  const finished = await evalExpr(ws, 'document.getElementById("modal").hidden');
  assert.strictEqual(finished, true, 'send finished after the pending time limit');

  ws.close();
  chrome.kill();
  server.close();
  console.log('manual reminder browser send loop ok');
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
