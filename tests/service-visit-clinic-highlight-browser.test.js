'use strict';

// Clinic schedule highlight for a resident away on a service visit.
// A resident account without the Service visit page still sees the mark.
// Placeholder names only. Needs google-chrome on the PATH.

const assert = require('assert');
const { spawn } = require('child_process');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');

const site = path.join(__dirname, '..', 'site');
const demo = fs.mkdtempSync(path.join(os.tmpdir(), 'svc-highlight-'));
const artifacts = '/opt/cursor/artifacts';
for (const name of fs.readdirSync(site)) {
  fs.copyFileSync(path.join(site, name), path.join(demo, name));
}
fs.writeFileSync(path.join(demo, 'config.js'), 'window.APP_CONFIG = { supabaseUrl: "", supabaseAnonKey: "" };\n');
fs.writeFileSync(path.join(demo, 'store-supabase.js'), `(() => {
  const members = [
    { id: 'c-c', name: 'Dr. C', short: 'Dr. C', grp: 'consultant', level: 'Consultant', sort: 1 },
    { id: 'c-d', name: 'Dr. D', short: 'Dr. D', grp: 'consultant', level: 'Consultant', sort: 2 },
    { id: 'r-a', name: 'Resident A', grp: 'resident', level: 'R3', sort: 10 },
    { id: 'r-b', name: 'Resident B', grp: 'resident', level: 'R4', sort: 11 },
    { id: 'r-c', name: 'Resident C', grp: 'resident', level: 'R3', sort: 12 },
  ];
  const S = {
    kind: 'local',
    me: { ready: true, role: 'resident', uid: 'u-res', memberId: 'r-b', email: 'resident.b@example.invalid', accessAdd: [], accessRemove: [] },
    data: {
      members, pres: [], rec: [], subs: [], clinicEdits: [], oncall: [],
      accounts: [], names: [], keptNames: {}, assignedTasks: [], reminderLog: [], approvedLeave: [],
      periods: [{ id: 'p1', label: 'Pattern A', from: '2026-12-01', to: '', assign: { k1: ['r-a', 'r-b'], k2: ['r-c'] }, closed: [] }],
      svcMarks: [
        { date: '2026-12-30', half: 'AM', memberId: 'r-a', clinic: 'k1', serviceId: 'svc-a' },
      ],
      svc: { services: [], providers: [], sessions: [], visits: [], error: '' },
      cfg: {
        settings: { dept: 'CAP', hospital: 'KKUH', adminName: 'Admin' },
        rosters: { '2026-12': ['r-a', 'r-b', 'r-c'] },
        clinics: [
          { key: 'k1', day: 'Wed', half: 'AM', consultant: 'c-c', label: 'New' },
          { key: 'k2', day: 'Wed', half: 'AM', consultant: 'c-d', label: 'Follow-up' },
        ],
      },
    },
    start(notify) { this.notify = notify; notify(); },
    reload() { return Promise.resolve(); },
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
  const marks = [...document.querySelectorAll('li.on-svc')].map((li) => ({
    name: (li.querySelector('.pname') || {}).textContent || '',
    tag: !!(li.querySelector('.svc-tag') && li.querySelector('.svc-tag').textContent === 'Service visit'),
    clinic: (li.closest('.clinic') && li.closest('.clinic').innerText) || '',
  }));
  const names = [...document.querySelectorAll('.clinic li .pname')].map((el) => el.textContent.trim());
  return {
    marks,
    names,
    legend: (document.querySelector('.legend') || {}).innerText || '',
    home: !!document.querySelector('.home-clinics'),
    schedule: !!document.querySelector('.sched-page'),
    overflow: document.documentElement.scrollWidth > document.documentElement.clientWidth + 1,
  };
})()`;

async function open(ws, port, hash, width) {
  await cdp(ws, 'Emulation.setDeviceMetricsOverride', {
    width, height: 900, deviceScaleFactor: 1, mobile: width <= 390,
  });
  await cdp(ws, 'Page.navigate', { url: 'http://127.0.0.1:' + port + '/index.html#' + hash });
  await wait(900);
  if (hash === 'home') {
    await evalExpr(ws, `document.querySelectorAll('.home-clinics details.roster-fold').forEach((d) => { d.open = true; })`);
    await wait(100);
  }
  await evalExpr(ws, `(() => { const el = document.querySelector('li.on-svc'); if (el) el.scrollIntoView({ block: 'center' }); })()`);
  await wait(100);
  return evalExpr(ws, PAGE_STATE);
}

async function shot(ws, name) {
  try { fs.mkdirSync(artifacts, { recursive: true }); } catch (e) { /* artifacts folder may be absent */ }
  const pic = await cdp(ws, 'Page.captureScreenshot', { format: 'png' });
  const dest = path.join(fs.existsSync(artifacts) ? artifacts : demo, name);
  fs.writeFileSync(dest, Buffer.from(pic.data, 'base64'));
  return dest;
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
  const chrome = spawn('google-chrome', ['--headless=new', '--disable-gpu', '--no-sandbox', '--remote-debugging-port=9335', '--user-data-dir=' + path.join(demo, 'chrome'), 'about:blank'], { stdio: 'ignore' });
  try {
    await wait(900);
    const created = await fetch('http://127.0.0.1:9335/json/new?about:blank', { method: 'PUT' }).then((r) => r.json());
    const ws = new WebSocket(created.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => { ws.addEventListener('open', resolve); ws.addEventListener('error', reject); });
    await cdp(ws, 'Page.enable');
    await cdp(ws, 'Runtime.enable');
    const errors = [];
    ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.method === 'Runtime.exceptionThrown') errors.push(JSON.stringify(msg.params.exceptionDetails));
    });

    let st = await open(ws, port, 'schedule', 1280);
    assert.strictEqual(st.schedule, true, 'schedule page rendered');
    assert.match(st.legend, /Service visit \(resident away\)/);
    assert.strictEqual(st.marks.length, 1, 'one resident highlighted on the schedule');
    assert.strictEqual(st.marks[0].name, 'Resident A');
    assert.strictEqual(st.marks[0].tag, true);
    assert.match(st.marks[0].clinic, /Dr\. C/);
    assert.ok(st.names.includes('Resident B'), 'Resident B stays on the clinic list');
    assert.ok(!st.marks.some((m) => m.name === 'Resident B'), 'Resident B is not marked');
    assert.ok(!st.marks.some((m) => m.name === 'Resident C'), 'the other clinic is not marked');
    await shot(ws, 'svc-highlight-schedule-desktop.png');

    st = await open(ws, port, 'schedule', 390);
    assert.strictEqual(st.marks.length, 1, 'highlight remains at 390 px');
    assert.strictEqual(st.marks[0].name, 'Resident A');
    assert.strictEqual(st.overflow, false, 'schedule does not overflow at 390 px');
    await shot(ws, 'svc-highlight-schedule-390.png');

    st = await open(ws, port, 'home', 1280);
    assert.strictEqual(st.home, true, 'home clinic grid rendered');
    assert.strictEqual(st.marks.length, 1, 'home grid highlights the same resident');
    assert.strictEqual(st.marks[0].name, 'Resident A');
    await shot(ws, 'svc-highlight-home-desktop.png');

    st = await open(ws, port, 'home', 390);
    assert.strictEqual(st.marks.length, 1, 'home highlight remains at 390 px');
    assert.strictEqual(st.overflow, false, 'home does not overflow at 390 px');
    await shot(ws, 'svc-highlight-home-390.png');

    assert.deepStrictEqual(errors, []);
    console.log('service visit clinic highlight browser ok');
  } finally {
    chrome.kill();
    server.close();
  }
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
