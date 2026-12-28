'use strict';

// Monthly CL Counts in a real browser with a fake store.
// The clinic coordinator gets the admin's page: case list, Add a CL case,
// Edit on a case, Choose and Edit numbers. The resident coordinator, a
// resident and a coordinator whose page is closed do not.
// Placeholder names only. Needs google-chrome on the PATH.

const assert = require('assert');
const { spawn } = require('child_process');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');

const site = path.join(__dirname, '..', 'site');
const demo = fs.mkdtempSync(path.join(os.tmpdir(), 'cl-counts-'));
for (const name of fs.readdirSync(site)) {
  fs.copyFileSync(path.join(site, name), path.join(demo, name));
}
fs.writeFileSync(path.join(demo, 'config.js'), 'window.APP_CONFIG = { supabaseUrl: "", supabaseAnonKey: "" };\n');
fs.writeFileSync(path.join(demo, 'store-supabase.js'), `(() => {
  const q = new URLSearchParams(location.search);
  const role = q.get('as') || 'admin';
  const people = {
    admin: { uid: 'u-admin', memberId: null },
    cliniccoord: { uid: 'u-coord', memberId: 'st-a' },
    rescoord: { uid: 'u-rescoord', memberId: 'st-b' },
    resident: { uid: 'u-res', memberId: 'r-a' },
  };
  const me = people[role] || people.admin;
  const members = [
    { id: 'c-c', name: 'Dr. C', short: 'Dr. C', grp: 'consultant', level: 'Consultant', sort: 1 },
    { id: 'c-d', name: 'Dr. D', short: 'Dr. D', grp: 'consultant', level: 'Consultant', sort: 2 },
    { id: 'r-a', name: 'Resident A', grp: 'resident', level: 'R3', sort: 10 },
    { id: 'r-b', name: 'Resident B', grp: 'resident', level: 'R4', sort: 11 },
    { id: 'ah-p', name: 'Psychologist P', grp: 'allied', level: 'Psychologist', sort: 30 },
    { id: 'st-a', name: 'Coordinator A', grp: 'staff', sort: 40 },
    { id: 'st-b', name: 'Coordinator B', grp: 'staff', sort: 41 },
  ];
  const rec = [
    { id: 'cl-1', type: 'cl', status: 'approved', memberId: 'r-a', date: '2026-12-06', round: 'admission', origin: 'new', follow: 'active', age: '12', ward: 'Ward 7B', referral: 'Placeholder referral one', dx: 'Placeholder dx', meds: '', plan: 'Placeholder plan' },
    { id: 'cl-2', type: 'cl', status: 'approved', memberId: 'r-b', date: '2026-12-06', round: 'consultation', origin: 'new', follow: 'off', age: '9', ward: 'PICU', referral: 'Placeholder referral two' },
    { id: 'cl-3', type: 'cl', status: 'approved', memberId: 'r-a', date: '2026-12-14', round: 'consultation', origin: 'endorsed', follow: 'active', referral: 'Placeholder endorsed case' },
    { id: 'cl-old', type: 'cl', status: 'approved', memberId: 'r-b', date: '2026-11-20', round: 'admission', origin: 'new', referral: 'Placeholder last month' },
  ];
  const visible = role === 'admin' || role === 'cliniccoord' ? rec : [];
  window.__calls = [];
  const S = {
    kind: 'local',
    me: Object.assign({ ready: true, role, email: role + '@example.invalid', accessAdd: [], accessRemove: [] }, me,
      role === 'rescoord' ? { accessAdd: ['clcounts'] } : {},
      q.get('closed') ? { accessRemove: ['clcounts'] } : {}),
    data: {
      members, pres: [], rec: visible.slice(), subs: [], periods: [], clinicEdits: [], oncall: [],
      accounts: [], names: [], keptNames: {}, assignedTasks: [], reminderLog: [], approvedLeave: [],
      clCounts: { '2026-12': 2, '2026-11': 1 },
      clRoundCounts: { '2026-12': { admission: 1, consultation: 1, unspecified: 0 }, '2026-11': { admission: 1, consultation: 0, unspecified: 0 } },
      clRoundError: '',
      cfg: {
        settings: { dept: 'CAP', hospital: 'KKUH', adminName: 'Admin' },
        rosters: { '2026-11': ['r-a', 'r-b'], '2026-12': ['r-a', 'r-b'] },
        clinics: [],
        clcover: { '2026-12': { consultantId: 'c-c', psychologistId: '' } },
        clCountAdjust: {},
      },
    },
    start(notify) { this.notify = notify; notify(); },
    reload() { return Promise.resolve(); },
    async saveRecord(r) { window.__calls.push({ fn: 'saveRecord', r: JSON.parse(JSON.stringify(r)) }); },
    async submit(r) { window.__calls.push({ fn: 'submit', r: JSON.parse(JSON.stringify(r)) }); },
    async deleteRecord(id) { window.__calls.push({ fn: 'deleteRecord', id }); },
    async saveCfg(patch) {
      window.__calls.push({ fn: 'saveCfg', patch: JSON.parse(JSON.stringify(patch)) });
      Object.assign(this.data.cfg, patch);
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

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

const PAGE_STATE = `(() => {
  const main = document.querySelector('main') || document.body;
  const text = main.innerText;
  const acts = [...main.querySelectorAll('[data-act]')].map((b) => b.dataset.act + ':' + b.textContent.trim());
  return {
    text,
    acts,
    add: !!main.querySelector('[data-act="add"][data-type="cl"]'),
    choose: !!main.querySelector('[data-act="cl-cover"]'),
    numbers: !!main.querySelector('[data-act="cl-counts-edit"]'),
    edits: main.querySelectorAll('.cl-item [data-act="rec"]').length,
    items: main.querySelectorAll('.cl-item').length,
    dayPanels: [...main.querySelectorAll('.cl-cases > .panel > h2')].map((h) => h.textContent.trim()),
    hash: location.hash,
  };
})()`;

async function open(ws, port, query) {
  await cdp(ws, 'Page.navigate', { url: 'http://127.0.0.1:' + port + '/index.html?' + query + '#clcounts' });
  await wait(900);
  return evalExpr(ws, PAGE_STATE);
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
  const chrome = spawn('google-chrome', ['--headless=new', '--disable-gpu', '--no-sandbox', '--remote-debugging-port=9334', '--user-data-dir=' + path.join(demo, 'chrome'), 'about:blank'], { stdio: 'ignore' });
  try {
    await wait(900);
    const created = await fetch('http://127.0.0.1:9334/json/new?about:blank', { method: 'PUT' }).then((r) => r.json());
    const ws = new WebSocket(created.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => { ws.addEventListener('open', resolve); ws.addEventListener('error', reject); });
    await cdp(ws, 'Page.enable');
    await cdp(ws, 'Runtime.enable');
    const errors = [];
    ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.method === 'Runtime.exceptionThrown') errors.push(JSON.stringify(msg.params.exceptionDetails));
    });

    // ---------------------------------------------------------------- clinic coordinator
    let st = await open(ws, port, 'as=cliniccoord');
    assert.strictEqual(st.add, true, 'coordinator has Add a CL case');
    assert.strictEqual(st.choose, true, 'coordinator has Choose');
    assert.strictEqual(st.numbers, true, 'coordinator has Edit numbers');
    assert.strictEqual(st.items, 3, 'coordinator sees the three December CL cases');
    assert.strictEqual(st.edits, 3, 'each case row has Edit');
    assert.deepStrictEqual(st.dayPanels.map((t) => t.replace(/\s+/g, ' ')), ['Monday 14 Dec 2026 1 case', 'Sunday 6 Dec 2026 2 cases'], 'rows listed by date, newest first');
    assert.match(st.text, /Placeholder referral one/);
    assert.match(st.text, /Seen by Resident A/);
    assert.match(st.text, /1 endorsed from last month is listed below/);
    assert.doesNotMatch(st.text, /Placeholder last month/, 'November is not in the December list');

    // Edit on a case row: the admin form, saved directly (not sent for approval).
    await evalExpr(ws, `document.querySelector('.cl-item [data-act="rec"][data-id="cl-1"]').click()`);
    await wait(250);
    const form = await evalExpr(ws, `({
      title: document.getElementById('mt').textContent,
      submit: document.querySelector('#mform button[type=submit]').textContent,
      resident: !!document.querySelector('#mform select[name="memberId"]'),
      del: !!document.querySelector('#mform [data-act="rec-del"]'),
      intro: document.querySelector('#mform .small.muted') ? document.querySelector('#mform .small.muted').textContent : '',
    })`);
    assert.strictEqual(form.title, 'Edit CL case');
    assert.strictEqual(form.submit, 'Save');
    assert.strictEqual(form.resident, true, 'the Resident field is on the coordinator form');
    assert.strictEqual(form.del, true, 'Delete is on the coordinator form');
    assert.doesNotMatch(form.intro, /approval/);
    await evalExpr(ws, `(() => { const f = document.getElementById('f-referral'); f.value = 'Edited placeholder referral'; })()`);
    await evalExpr(ws, `document.querySelector('#mform button[type=submit]').click()`);
    await wait(300);
    let calls = await evalExpr(ws, 'window.__calls');
    assert.strictEqual(calls.length, 1);
    assert.strictEqual(calls[0].fn, 'saveRecord', 'edit is saved directly');
    assert.strictEqual(calls[0].r.id, 'cl-1');
    assert.strictEqual(calls[0].r.type, 'cl');
    assert.strictEqual(calls[0].r.memberId, 'r-a');
    assert.strictEqual(calls[0].r.referral, 'Edited placeholder referral');

    // Add a CL case.
    await evalExpr(ws, `window.__calls = []; document.querySelector('[data-act="add"][data-type="cl"]').click()`);
    await wait(250);
    const addForm = await evalExpr(ws, `({ title: document.getElementById('mt').textContent, submit: document.querySelector('#mform button[type=submit]').textContent })`);
    assert.strictEqual(addForm.title, 'Add a CL case');
    assert.strictEqual(addForm.submit, 'Save');
    await evalExpr(ws, `(() => {
      document.querySelector('#mform select[name="memberId"]').value = 'r-b';
      document.getElementById('f-date').value = '2026-12-20';
      document.querySelector('#mform input[name="round"][value="admission"]').checked = true;
      document.getElementById('f-referral').value = 'New placeholder referral';
      document.querySelector('#mform button[type=submit]').click();
    })()`);
    await wait(300);
    calls = await evalExpr(ws, 'window.__calls');
    assert.strictEqual(calls.length, 1);
    assert.strictEqual(calls[0].fn, 'saveRecord', 'a new CL case is saved directly');
    assert.strictEqual(calls[0].r.type, 'cl');
    assert.strictEqual(calls[0].r.memberId, 'r-b');
    assert.strictEqual(calls[0].r.round, 'admission');

    // Choose (covering consultant and psychologist).
    await evalExpr(ws, `window.__calls = []; document.querySelector('[data-act="cl-cover"]').click()`);
    await wait(250);
    await evalExpr(ws, `(() => {
      document.querySelector('#mform select[name="consultantId"]').value = 'c-d';
      document.querySelector('#mform select[name="psychologistId"]').value = 'ah-p';
      document.querySelector('#mform button[type=submit]').click();
    })()`);
    await wait(300);
    calls = await evalExpr(ws, 'window.__calls');
    assert.strictEqual(calls.length, 1);
    assert.strictEqual(calls[0].fn, 'saveCfg');
    assert.deepStrictEqual(calls[0].patch.clcover['2026-12'], { consultantId: 'c-d', psychologistId: 'ah-p' });

    // Edit numbers (config.clCountAdjust).
    await evalExpr(ws, `window.__calls = []; document.querySelector('[data-act="cl-counts-edit"]').click()`);
    await wait(250);
    await evalExpr(ws, `(() => {
      document.getElementById('f-admission').value = '5';
      document.querySelector('#mform button[type=submit]').click();
    })()`);
    await wait(300);
    calls = await evalExpr(ws, 'window.__calls');
    assert.strictEqual(calls.length, 1);
    assert.strictEqual(calls[0].fn, 'saveCfg');
    assert.deepStrictEqual(Object.keys(calls[0].patch), ['clCountAdjust']);
    assert.strictEqual(calls[0].patch.clCountAdjust['2026-12'].admission, 4, 'five shown minus one counted case');

    // ---------------------------------------------------------------- admin (unchanged controls)
    st = await open(ws, port, 'as=admin');
    assert.strictEqual(st.add && st.choose && st.numbers, true, 'admin keeps every control');
    assert.strictEqual(st.items, 3, 'admin sees the same case list');

    // ---------------------------------------------------------------- resident coordinator (unchanged)
    st = await open(ws, port, 'as=rescoord');
    assert.strictEqual(st.hash, '#clcounts', 'the page given by hand opens');
    assert.strictEqual(st.add || st.choose || st.numbers, false, 'resident coordinator has no CL controls');
    assert.strictEqual(st.items, 0, 'resident coordinator sees no case rows');
    assert.match(st.text, /Admission/);
    assert.doesNotMatch(st.text, /Placeholder referral/);

    // ---------------------------------------------------------------- resident (unchanged)
    st = await open(ws, port, 'as=resident');
    assert.strictEqual(st.add || st.choose || st.numbers, false, 'resident has no CL controls');
    assert.strictEqual(st.items, 0);

    // ---------------------------------------------------------------- coordinator with the page closed
    st = await open(ws, port, 'as=cliniccoord&closed=1');
    assert.strictEqual(st.items, 0, 'a closed page shows no case rows');
    assert.strictEqual(st.add || st.choose || st.numbers, false);
    assert.doesNotMatch(st.text, /Placeholder referral/);

    assert.deepStrictEqual(errors, [], 'no page errors');
    ws.close();
    console.log('monthly CL counts coordinator browser ok');
  } finally {
    chrome.kill();
    server.close();
  }
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
