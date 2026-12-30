'use strict';

// Service visit week grid: two residents in the same half, different clinics.
// Placeholder names only. Needs google-chrome on the PATH.

const assert = require('assert');
const { spawn } = require('child_process');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');

const site = path.join(__dirname, '..', 'site');
const demo = fs.mkdtempSync(path.join(os.tmpdir(), 'svc-slot-'));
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
    { id: 'r-b', name: 'Resident B', grp: 'resident', level: 'R3', sort: 11 },
    { id: 'p-one', name: 'Provider One', grp: 'allied', sort: 20 },
    { id: 'p-two', name: 'Provider Two', grp: 'allied', sort: 21 },
  ];
  const visits = [
    { id: 'v-a', memberId: 'r-a', serviceId: 'svc-a', providerId: 'p-one', date: '2026-12-30', half: 'AM', clinic: 'k1', status: 'planned', note: '' },
    { id: 'v-b', memberId: 'r-b', serviceId: 'svc-b', providerId: 'p-two', date: '2026-12-30', half: 'AM', clinic: 'k2', status: 'planned', note: '' },
  ];
  const S = {
    kind: 'local',
    me: { ready: true, role: 'admin', uid: 'u-admin', memberId: '', email: 'admin@example.invalid', accessAdd: [], accessRemove: [] },
    data: {
      members, pres: [], rec: [], subs: [], clinicEdits: [], oncall: [],
      accounts: [], names: [], keptNames: {}, assignedTasks: [], reminderLog: [], approvedLeave: [],
      periods: [{ id: 'p1', label: 'Pattern A', from: '2026-12-01', to: '', assign: { k1: ['r-a'], k2: ['r-b'] }, closed: [] }],
      svcMarks: [],
      svc: {
        services: [{ id: 'svc-a', name: 'Service A', active: true }, { id: 'svc-b', name: 'Service B', active: true }],
        providers: [{ serviceId: 'svc-a', memberId: 'p-one' }, { serviceId: 'svc-b', memberId: 'p-two' }],
        sessions: [
          { id: 's1', memberId: 'p-one', day: 'Wed', half: 'AM', note: '' },
          { id: 's2', memberId: 'p-two', day: 'Wed', half: 'AM', note: '' },
        ],
        visits,
        error: '',
      },
      cfg: {
        settings: { dept: 'CAP', hospital: 'KKUH', adminName: 'Admin' },
        rosters: { '2026-12': ['r-a', 'r-b'] },
        clinics: [
          { key: 'k1', day: 'Wed', half: 'AM', consultant: 'c-c', label: 'New' },
          { key: 'k2', day: 'Wed', half: 'AM', consultant: 'c-d', label: 'Follow-up' },
          { key: 'k3', day: 'Wed', half: 'AM', consultant: 'c-c', label: 'Review' },
        ],
      },
    },
    start(notify) { this.notify = notify; notify(); },
    reload() { return Promise.resolve(); },
    saveSvcVisit() { return Promise.resolve(); },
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
  const chrome = spawn('google-chrome', ['--headless=new', '--disable-gpu', '--no-sandbox', '--remote-debugging-port=9336', '--user-data-dir=' + path.join(demo, 'chrome'), 'about:blank'], { stdio: 'ignore' });
  try {
    let ready = false;
    for (let i = 0; i < 20 && !ready; i++) {
      await wait(250);
      try {
        await fetch('http://127.0.0.1:9336/json/version');
        ready = true;
      } catch (e) { /* chrome is still starting */ }
    }
    if (!ready) throw new Error('Chrome debugging port did not open');
    const created = await fetch('http://127.0.0.1:9336/json/new?about:blank', { method: 'PUT' }).then((r) => r.json());
    const ws = new WebSocket(created.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => { ws.addEventListener('open', resolve); ws.addEventListener('error', reject); });
    await cdp(ws, 'Page.enable');
    await cdp(ws, 'Runtime.enable');
    const errors = [];
    ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.method === 'Runtime.exceptionThrown') errors.push(JSON.stringify(msg.params.exceptionDetails));
    });

    await cdp(ws, 'Emulation.setDeviceMetricsOverride', { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
    await cdp(ws, 'Page.navigate', { url: 'http://127.0.0.1:' + port + '/index.html#svc' });
    await wait(1200);

    const grid = await evalExpr(ws, `(() => {
      const slot = [...document.querySelectorAll('#svc-grid .slot')].find((el) => el.innerText.indexOf('Resident A') >= 0);
      return {
        page: !!document.querySelector('#svc-grid'),
        names: slot ? [...slot.querySelectorAll('.svc-visit h3')].map((el) => el.childNodes[0].textContent.trim()) : [],
        add: !!(slot && [...slot.querySelectorAll('button')].some((b) => b.textContent.trim() === '+ Add')),
        text: slot ? slot.innerText : document.body.innerText.slice(0, 400),
      };
    })()`);
    assert.strictEqual(grid.page, true, 'service visit grid rendered');
    assert.ok(grid.names.includes('Resident A'), 'Resident A is in the morning slot');
    assert.ok(grid.names.includes('Resident B'), 'Resident B shares the morning slot from another clinic');
    assert.strictEqual(grid.add, true, 'Add stays available when the half already has a visit');
    await shot(ws, 'svc-slot-two-clinics-desktop.png');

    await evalExpr(ws, `document.querySelector('#svc-grid .slot button[data-do="add"][data-date="2026-12-30"][data-half="AM"]').click()`);
    await wait(400);
    await evalExpr(ws, `(() => {
      const form = document.getElementById('mform');
      form.elements.memberId.value = 'r-a';
      form.elements.memberId.dispatchEvent(new Event('change', { bubbles: true }));
      form.elements.serviceId.value = 'svc-a';
      form.elements.serviceId.dispatchEvent(new Event('change', { bubbles: true }));
      form.elements.providerId.value = 'p-two';
      form.elements.date.value = '2026-12-30';
      form.elements.date.dispatchEvent(new Event('change', { bubbles: true }));
      const am = form.querySelector('input[name="half"][value="AM"]');
      am.checked = true;
      am.dispatchEvent(new Event('change', { bubbles: true }));
      form.elements.clinic.value = 'k1';
      form.elements.clinic.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
    await wait(200);
    const sameClinic = await evalExpr(ws, `(document.getElementById('svc-warnings') || {}).innerText || ''`);
    assert.match(sameClinic, /This will not save/);
    assert.match(sameClinic, /Another resident is already excused from that clinic that morning/);

    await evalExpr(ws, `(() => {
      const form = document.getElementById('mform');
      form.elements.clinic.value = 'k3';
      form.elements.clinic.dispatchEvent(new Event('change', { bubbles: true }));
      form.elements.providerId.value = 'p-one';
      form.elements.providerId.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
    await wait(200);
    const sameProvider = await evalExpr(ws, `(document.getElementById('svc-warnings') || {}).innerText || ''`);
    assert.match(sameProvider, /This will not save/);
    assert.match(sameProvider, /Provider One already has a resident that morning/);

    await evalExpr(ws, `document.querySelector('#modal [data-act="close-modal"]').click()`);
    await wait(200);
    await evalExpr(ws, `document.querySelector('#svc-grid .svc-visit button[data-do="edit"][data-id="v-b"]').click()`);
    await wait(400);
    const editSelf = await evalExpr(ws, `(document.getElementById('svc-warnings') || {}).innerText || ''`);
    assert.doesNotMatch(editSelf, /This will not save/);

    await evalExpr(ws, `document.querySelector('#modal [data-act="close-modal"]').click()`);
    await wait(200);
    await cdp(ws, 'Emulation.setDeviceMetricsOverride', { width: 390, height: 900, deviceScaleFactor: 1, mobile: true });
    await cdp(ws, 'Page.navigate', { url: 'http://127.0.0.1:' + port + '/index.html?m=1#svc' });
    await wait(1200);
    const mobile = await evalExpr(ws, `(() => ({
      names: [...document.querySelectorAll('#svc-grid .svc-visit h3')].map((el) => el.childNodes[0].textContent.trim()),
      overflow: document.documentElement.scrollWidth > document.documentElement.clientWidth + 1,
    }))()`);
    assert.ok(mobile.names.includes('Resident A') && mobile.names.includes('Resident B'), 'both visits remain at 390 px');
    assert.strictEqual(mobile.overflow, false, 'service visit page does not overflow at 390 px');
    await shot(ws, 'svc-slot-two-clinics-390.png');

    assert.deepStrictEqual(errors, []);
    console.log('service visit slot browser ok');
  } finally {
    chrome.kill();
    server.close();
  }
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
