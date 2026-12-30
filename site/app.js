/* KKUH CAP Hub — shared application code.
   The Supabase store calls DeptApp.start(store) once it is defined. */
(function () {
  'use strict';

  // ================================================================ utilities
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const uuid = () => (window.crypto && crypto.randomUUID) ? crypto.randomUUID()
    : 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => { const r = Math.random() * 16 | 0; return (c === 'x' ? r : (r & 3 | 8)).toString(16); });
  const pad = (n) => String(n).padStart(2, '0');
  const isoOf = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const parseD = (s) => { const [y, m, d] = String(s).split('-').map(Number); return new Date(y, (m || 1) - 1, d || 1); };
  const addDays = (s, n) => { const d = parseD(s); d.setDate(d.getDate() + n); return isoOf(d); };
  const todayISO = () => isoOf(new Date());
  const DOW = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const DOWL = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  const MONTHN = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  const dowOf = (s) => parseD(s).getDay();
  const monthOf = (s) => String(s || '').slice(0, 7);
  const mStart = (m) => m + '-01';
  const mEnd = (m) => { const [y, mo] = m.split('-').map(Number); return isoOf(new Date(y, mo, 0)); };
  const addMonth = (m, n) => { const [y, mo] = m.split('-').map(Number); const d = new Date(y, mo - 1 + n, 1); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}`; };
  const fmtMonth = (m) => { if (!m) return ''; const [y, mo] = m.split('-').map(Number); return `${MONTHN[mo - 1]} ${y}`; };
  const isISODate = (s) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !isNaN(parseD(s)) && isoOf(parseD(s)) === s;
  const fmtD = (s) => {
    if (s == null || s === '') return '';
    if (!isISODate(s)) return '—';
    return `${DOW[dowOf(s)]} ${s.slice(8, 10)}/${s.slice(5, 7)}`;
  };
  const fmtDY = (s) => {
    if (s == null || s === '') return '';
    if (!isISODate(s)) return '—';
    return `${fmtD(s)}/${s.slice(0, 4)}`;
  };
  const MONS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const fmtLong = (s) => {
    if (!isISODate(s)) return fmtDY(s);
    return `${DOWL[dowOf(s)]} ${Number(s.slice(8, 10))} ${MONS[Number(s.slice(5, 7)) - 1]} ${s.slice(0, 4)}`;
  };
  const fmtStamp = (iso) => { if (!iso) return ''; const d = new Date(iso); if (isNaN(d)) return ''; return `${pad(d.getDate())}/${pad(d.getMonth() + 1)} ${pad(d.getHours())}:${pad(d.getMinutes())}`; };
  const isWork = (s) => { const w = dowOf(s); return w !== 5 && w !== 6; };
  const daysBetween = (a, b) => {
    const out = [];
    if (!isISODate(a) || !isISODate(b) || a > b) return out;
    let s = a;
    while (s <= b && out.length < 3700) {
      out.push(s);
      const next = addDays(s, 1);
      if (!next || next <= s) break;
      s = next;
    }
    return out;
  };
  const workdays = (a, b) => (isISODate(a) && isISODate(b) && a <= b) ? daysBetween(a, b).filter(isWork).length : 0;
  const sundayOf = (s) => addDays(s, -dowOf(s));
  const byKey = (k) => (a, b) => String(a[k] || '').localeCompare(String(b[k] || ''));
  const LS = {
    get(k) { try { return localStorage.getItem('kkuhcap.' + k); } catch { return null; } },
    set(k, v) { try { localStorage.setItem('kkuhcap.' + k, v); } catch { /* storage blocked */ } },
  };

  // ================================================================ state
  let S = null; // store
  let D = { members: [], cfg: {}, periods: [], clinicEdits: [], oncall: [], pres: [], rec: [], subs: [] };
  let ME = { ready: false, role: 'none' };
  let MI = {};
  const PAGES = ['home', 'oncall', 'consults', 'clcounts', 'cases', 'leave', 'schedule', 'pres', 'svc', 'clinicnew',
    'fellow', 'fellowleave', 'fellowconsult', 'fellowreport', 'fellowscreen',
    'people', 'rosters', 'mine', 'approvals', 'accounts', 'settings'];
  const UI = { page: 'home', month: null, clinic: null, week: null, q: '', schedEdit: false, schedMember: '', auth: 'signin', profiles: {}, profLoading: {}, menu: false, navGroup: null, rosterOpen: {}, inboxOpen: false, denied: '', access: false, accessOpen: false, accessEdit: false, accessTab: 'all', accessDraft: null, accessError: '', accessSaving: false, accessDrawn: false };

  const cfg = () => D.cfg || {};
  const ST = () => cfg().settings || {};
  const adminName = () => ST().adminName || 'the admin';
  const isAdmin = () => ME.role === 'admin';
  const canSubmit = () => isAdmin() || (ME.role === 'resident' && !!ME.memberId);
  const KEPT_ROLES = ['admin', 'resident', 'fellow', 'consultant', 'viewer', 'rotresident', 'rotfellow', 'cliniccoord', 'rescoord', 'chief', 'pending'];
  const KEPT_RECORD_TYPES = ['case', 'cl', 'consult', 'clinicnew', 'leave', 'topic'];
  const KEPT_CONFIG_KEYS = ['settings', 'clinics', 'fixed', 'rosters', 'orders', 'access', 'clcover', 'fellowTrack', 'reminders', 'email', 'clCountAdjust', 'groupTherapy', 'reminderTemplates'];

  // Account roles. Consultants and fellows read the department pages and change nothing.
  // Rotators see the clinic schedule and the Monday activities only.
  const ROLE_LABEL = { admin: 'Admin', resident: 'Resident', fellow: 'Fellow', consultant: 'Consultant', viewer: 'Viewer', rotresident: 'Rotating resident', rotfellow: 'Rotating fellow', cliniccoord: 'Clinic coordinator', rescoord: 'Resident coordinator', chief: 'Chief resident', pending: 'Waiting' };
  const ROLE_OPTS = [['pending', 'Waiting'], ['resident', 'Resident'], ['fellow', 'Fellow'], ['consultant', 'Consultant'],
    ['rotresident', 'Rotating resident'], ['rotfellow', 'Rotating fellow'],
    ['cliniccoord', 'Clinic coordinator'], ['rescoord', 'Resident coordinator'], ['chief', 'Chief resident'], ['viewer', 'Viewer'], ['admin', 'Admin']];
  const NEEDS_NAME = ['resident', 'fellow', 'consultant', 'cliniccoord', 'rescoord', 'chief'];
  // These roles never receive the full clinical list. Only pages this site still has.
  const LIMITED = {
    rotresident: ['home', 'schedule', 'pres'],
    rotfellow: ['home', 'schedule', 'pres'],
    cliniccoord: ['home', 'schedule', 'oncall', 'clcounts'],
    rescoord: ['home', 'schedule', 'pres', 'oncall', 'leave'],
    chief: ['home', 'schedule', 'pres'],
  };
  const isRotator = () => ME.role === 'rotresident' || ME.role === 'rotfellow';
  const ADMIN_PAGES = ['approvals', 'accounts', 'settings'];
  // The role's usual pages, plus any pages given to this account, minus any taken away.
  function accountPages(role, memberId, add, remove) {
    const member = MI[memberId];
    const saved = role !== 'admin' && member && Array.isArray(member.pages);
    let base;
    if (saved) {
      base = ['home'].concat(member.pages.filter((id) => ADMIN_PAGES.indexOf(id) < 0 && id !== 'svc'));
    } else base = pagesOpenTo(role, memberId);
    const hide = remove || [];
    const extra = add || [];
    const ids = base.filter((id) => hide.indexOf(id) < 0);
    extra.forEach((id) => {
      if (role !== 'admin' && ADMIN_PAGES.indexOf(id) >= 0) return;
      if (ids.indexOf(id) < 0 && hide.indexOf(id) < 0) ids.push(id);
    });
    if (role && role !== 'pending' && ids.indexOf('home') < 0) ids.unshift('home');
    return ids.filter((id) => PAGES.indexOf(id) >= 0);
  }
  function pageAdded(page) {
    const add = ME.accessAdd || [];
    const rem = ME.accessRemove || [];
    return add.indexOf(page) >= 0 && rem.indexOf(page) < 0;
  }
  const PA = () => window.PageAccess;
  function grantKey(page) {
    return PA() ? PA().grantKey(page) : page;
  }
  function meRecord() {
    return {
      user_id: ME.uid || '',
      role: ME.role,
      member_id: ME.memberId || '',
      email: ME.email || '',
      access_add: ME.accessAdd || [],
      access_remove: ME.accessRemove || [],
      locked: ME.role === 'locked',
    };
  }
  // The grant stored for this account, before a lock.
  // This is what Save compares, and what admin_set_access treats as already open.
  function durableOpen(a, page) {
    if (!a || !a.role || a.role === 'pending') return false;
    page = grantKey(page);
    const add = a.access_add || [];
    const rem = a.access_remove || [];
    if (page === 'home') return true;
    if (rem.indexOf(page) >= 0) return false;
    if (add.indexOf(page) >= 0 && !(a.role !== 'admin' && ADMIN_PAGES.indexOf(page) >= 0)) return true;
    const member = a.member_id ? MI[a.member_id] : null;
    const pages = a.role !== 'admin' && member && Array.isArray(member.pages) ? member.pages : null;
    if (pages && ADMIN_PAGES.indexOf(page) >= 0) return false;
    const roleHas = pages ? false : accountPages(a.role, a.member_id, [], []).indexOf(page) >= 0;
    return PA().grantHeld(a.role, pages, page, roleHas);
  }
  function pageOpen(a, page) {
    if (!a || a.locked || a.role === 'locked' || a.role === 'pending' || a.role === 'signedout' || a.role === 'none') return false;
    return durableOpen(a, page);
  }
  function menuOpen(a, page) {
    return pageOpen(a, page);
  }
  const canSee = (page) => menuOpen(meRecord(), page);

  const TYPES = {
    case: { label: 'New case', page: 'cases' },
    cl: { label: 'CL case', page: 'clcounts' },
    consult: { label: 'Consultation', page: 'consults' },
    clinicnew: { label: 'Clinic new patient', page: 'clinicnew' },
    leave: { label: 'Leave', page: 'leave' },
    topic: { label: 'Presentation topic', page: 'pres' },
  };
  const GROUPS = [
    ['consultant', 'Consultants'],
    ['fellow', 'CAP fellows'],
    ['resident', 'Psychiatry residents'],
    ['rotfellow', 'Rotator fellows'],
    ['rotresident', 'Rotator residents'],
    ['allied', 'Allied health'],
    ['staff', 'Coordinators'],
  ];
  const PRES_KINDS = [['talk', 'Presentation'], ['course', 'Crash course'], ['meeting', 'Department meeting'], ['none', 'No activity']];
  const presKind = (k) => (PRES_KINDS.find((x) => x[0] === k) || [k, k])[1];
  const hasSpeaker = (p) => p.kind === 'talk' || p.kind === 'course';
  const timeRange = (p) => (p.startTime ? `${p.startTime}${p.endTime ? ' – ' + p.endTime : ''}` : '');
  const LEAVE_TYPES = ['Annual', 'Emergency', 'Sick', 'Educational / conference', 'Other'];

  // ================================================================ members
  function rebuildIndex() { MI = {}; (D.members || []).forEach((m) => { MI[m.id] = m; }); }
  const mname = (id) => (MI[id] && MI[id].name) || (D.keptNames && D.keptNames[id]) || (id ? 'Unknown' : '—');
  const firstName = (n) => String(n || '').split(' ')[0];
  const consultantShort = (id) => (MI[id] && (MI[id].short || MI[id].name)) || '—';
  function gcls(m) {
    if (!m) return 'g-r3';
    if (m.grp === 'consultant') return 'g-c';
    if (m.grp === 'fellow') return 'g-f';
    if (m.grp === 'rotfellow') return 'g-rf';
    if (m.grp === 'rotresident') return 'g-rr';
    if (m.grp === 'allied') return 'g-ah';
    if (m.grp === 'staff') return 'g-st';
    return m.level === 'R4' ? 'g-r4' : 'g-r3';
  }
  const GRP_ORDER = { fellow: 0, resident: 1, rotfellow: 2, rotresident: 3, allied: 4, staff: 5, consultant: 6 };
  function sortMembers(ids) {
    return ids.slice().filter((id) => MI[id]).sort((a, b) => {
      const A = MI[a], B = MI[b];
      return (GRP_ORDER[A.grp] ?? 9) - (GRP_ORDER[B.grp] ?? 9) || (B.level === 'R4') - (A.level === 'R4') || (A.sort ?? 99) - (B.sort ?? 99) || A.name.localeCompare(B.name);
    });
  }
  const whoHTML = (id, strong) => {
    const m = MI[id];
    if (!m) return '<span class="muted">—</span>';
    return `<span class="who"><span class="dot ${gcls(m)}" aria-hidden="true"></span>${strong ? '<b>' : ''}${esc(m.name)}${strong ? '</b>' : ''}${m.level ? ` <small>${esc(m.level)}</small>` : ''}</span>`;
  };
  function phoneHTML(p) {
    if (!p) return '<span class="muted">—</span>';
    const digits = String(p).replace(/\D/g, '');
    return `<span class="phone"><span class="mono">${esc(p)}</span><button type="button" class="icon-btn" data-act="copy" data-text="${esc(p)}">Copy</button><a class="small" href="tel:+${digits}">Call</a><a class="small" href="https://wa.me/${digits}" target="_blank" rel="noopener">WhatsApp</a></span>`;
  }
  const legendHTML = () => `<div class="legend"><span><i class="dot g-f"></i>CAP fellow</span><span><i class="dot g-r3"></i>R3</span><span><i class="dot g-r4"></i>R4</span><span><i class="dot g-rf"></i>Rotator fellow</span><span><i class="dot g-rr"></i>Rotator resident</span><span class="sup-key"><span class="star">★</span>Supervisee of this consultant</span><span class="leave-key"><span class="leave-tag">On leave</span>Approved leave that day</span><span class="svc-key"><span class="leave-tag svc-tag">Service visit</span>Service visit (resident away)</span><span class="hold-key"><span class="hold-sample" aria-hidden="true">Aa</span>On hold for group therapy</span></div>`;

  // ================================================================ months & rosters
  const monthsList = () => Object.keys(cfg().rosters || {}).sort();
  const rosterOf = (m) => ((cfg().rosters || {})[m] || []).filter((id) => MI[id]);
  const prevMonthOf = (m) => { const ms = monthsList(); const i = ms.indexOf(m); return i > 0 ? ms[i - 1] : null; };
  function defaultMonth() {
    const ms = monthsList();
    const t = monthOf(todayISO());
    if (!ms.length) return t;
    if (ms.includes(t)) return t;
    return t < ms[0] ? ms[0] : ms[ms.length - 1];
  }
  function activeOn(id, date) {
    const m = MI[id];
    if (!m) return false;
    if (m.grp === 'resident') return monthsList().length ? rosterOf(monthOf(date)).includes(id) : true;
    if (m.from && date < m.from) return false;
    if (m.to && date > m.to) return false;
    return true;
  }
  function scheduleFocusId() {
    if (UI.page !== 'schedule' || !isAdmin() || !UI.schedMember || !MI[UI.schedMember]) return '';
    return UI.schedMember;
  }
  // Residents follow the monthly roster. Everyone else follows With us from / until.
  function rotationEnded(m, today) {
    if (!m) return false;
    const day = today || todayISO();
    if (m.grp === 'resident' && monthsList().length) {
      const months = monthsList().filter((x) => rosterOf(x).includes(m.id));
      if (months.length) return months[months.length - 1] < monthOf(day);
    }
    return !!(m.to && m.to < day);
  }
  // Empty `to` means the span keeps going. A resident is included only in roster months.
  function memberSpanOverlaps(id, from, to) {
    const m = MI[id];
    if (!m || !from) return false;
    const end = to || '9999-12-31';
    if (from > end) return false;
    if (m.grp === 'resident' && monthsList().length) {
      const months = monthsList().filter((x) => rosterOf(x).includes(id));
      if (!months.length) return false;
      const startM = monthOf(from);
      const endM = monthOf(end);
      return months.some((x) => x >= startM && x <= endM);
    }
    const start = m.from || '0001-01-01';
    const stop = m.to || '9999-12-31';
    return start <= end && from <= stop;
  }
  const residentsAll = () => sortMembers((D.members || []).filter((m) => m.grp === 'resident').map((m) => m.id));

  // ================================================================ clinics & schedule
  const clinicsList = () => cfg().clinics || [];
  const clinicOf = (k) => clinicsList().find((c) => c.key === k);
  // A clinic may have a start date (c.from, YYYY-MM-DD). Before it, the clinic is hidden and not checked.
  const clinicRuns = (c, d) => !c || !c.from || !d || d >= c.from;
  const clinicLabel = (c) => c ? `${consultantShort(c.consultant)}${c.label ? ' (' + c.label + ')' : ''} · ${c.day} ${c.half}` : '';
  const clinicLabelKey = (k) => clinicOf(k) ? clinicLabel(clinicOf(k)) : (k || '');
  const clinicSlots = (c) => {
    if (!c || !c.trackNew) return 0;
    const n = Number(c.newSlots);
    if (n >= 1) return n;
    return c.label === 'New' ? 2 : 1;
  };
  const periods = () => (D.periods || []).slice().sort(byKey('from'));
  function periodFor(date) {
    const ps = periods().filter((p) => p.from && p.from <= date);
    if (!ps.length) return null;
    const covering = ps.filter((p) => !p.to || date <= p.to);
    const pick = covering.length ? covering : ps;
    return pick[pick.length - 1];
  }
  const holidayOn = (d) => (ST().holidays || []).find((h) => h.date === d);
  // The weekly pattern is the regular schedule. A dated change covers its own dates only.
  function clinicFace(key, date, period) {
    const p = period || periodFor(date);
    const base = !!(p && (p.closed || []).includes(key));
    const span = typeof ClinicEdits !== 'undefined' ? ClinicEdits.covering(D.clinicEdits, key, date) : null;
    const closed = span ? span.state === 'closed' : base;
    let title = 'Closed this week';
    let reason = '';
    let openNote = '';
    if (span && span.state === 'closed') {
      title = span.to ? ('Closed through ' + fmtDY(span.to)) : 'Closed until further notice';
      reason = span.reason || '';
    } else if (span && span.state === 'open') {
      openNote = span.to ? ('Open through ' + fmtDY(span.to)) : 'Open until further notice';
    }
    return { closed, title, reason, openNote, span, period: p };
  }
  const clinicIsClosed = (key, date, period) => clinicFace(key, date, period).closed;
  function clinicDates(key, m) {
    const c = clinicOf(key);
    if (!c) return [];
    const wd = DOW.indexOf(c.day);
    return daysBetween(mStart(m), mEnd(m)).filter((d) => dowOf(d) === wd && clinicRuns(c, d)).map((d) => {
      const p = periodFor(d);
      const span = typeof ClinicEdits !== 'undefined' ? ClinicEdits.covering(D.clinicEdits, key, d) : null;
      const closed = span ? span.state === 'closed' : !!(p && (p.closed || []).includes(key));
      return { date: d, closed, period: p, holiday: holidayOn(d), span };
    });
  }
  function clinicResidents(key, m) {
    const set = new Set();
    clinicDates(key, m).forEach(({ date, period }) => {
      ((period && period.assign && period.assign[key]) || []).forEach((id) => {
        const person = MI[id];
        if (!person || !activeOn(id, date)) return;
        const ordered = (((cfg().orders || {}).clinic || {})[key] || []);
        if (leftOut('clinic', key, id)) return;
        if (person.grp === 'resident' || ordered.indexOf(id) >= 0) set.add(id);
      });
    });
    (D.rec || []).forEach((r) => { if (r.type === 'clinicnew' && r.clinic === key && monthOf(r.date) === m && MI[r.memberId] && !leftOut('clinic', key, r.memberId)) set.add(r.memberId); });
    const ord = (((cfg().orders || {}).clinic || {})[key] || []).filter((id) => set.has(id));
    sortMembers([...set]).forEach((id) => { if (!ord.includes(id)) ord.push(id); });
    return ord;
  }
  function defaultWeek() {
    const t = todayISO();
    const w = dowOf(t);
    return w >= 5 ? addDays(t, 7 - w) : sundayOf(t);
  }
  function nextMonday() {
    const t = todayISO();
    return addDays(t, (1 - dowOf(t) + 7) % 7);
  }

  // ================================================================ records & turns
  const recs = (type) => (D.rec || []).filter((r) => r.type === type);
  const subsOf = (type, status) => (D.subs || []).filter((s) => s.type === type && (!status || s.status === status));
  const pendingAll = () => (D.subs || []).filter((s) => s.status === 'pending' && KEPT_RECORD_TYPES.indexOf(s.type) >= 0);
  function leftOut(kind, key, id) {
    const out = ((cfg().orders || {}).out) || {};
    const list = kind === 'clinic' ? (((out.clinic || {})[key]) || []) : (out[key] || []);
    return list.indexOf(id) >= 0;
  }
  function activeInMonth(id, m) {
    const end = mEnd(m);
    for (let d = mStart(m); d <= end; d = addDays(d, 1)) {
      if (isWork(d) && activeOn(id, d)) return true;
    }
    return false;
  }
  function orderFor(type, m) {
    const ro = rosterOf(m);
    const ordered = (((cfg().orders || {})[type]) || []).filter((id) => MI[id]);
    const pool = ro.slice();
    ordered.forEach((id) => { if (pool.indexOf(id) < 0 && activeInMonth(id, m)) pool.push(id); });
    const base = ordered.filter((id) => pool.indexOf(id) >= 0 && !leftOut('list', type, id));
    sortMembers(pool).forEach((id) => { if (!base.includes(id) && !leftOut('list', type, id)) base.push(id); });
    return base;
  }
  function turnInfo(m, ids, prevIds, match, extra) {
    const rel = (D.rec || []).filter(match).concat(extra || []);
    const rows = ids.map((id, i) => {
      let prev = 0, cur = 0;
      rel.forEach((r) => {
        if (r.memberId !== id) return;
        const rm = monthOf(r.date);
        if (rm < m) prev += 1; else if (rm === m) cur += 1;
      });
      const cont = !prevIds || prevIds.includes(id);
      return { id, i, prev, cur, total: prev + cur, cont };
    });
    const cp = rows.filter((r) => r.cont).map((r) => r.prev);
    const base = cp.length ? Math.min(...cp) : 0;
    rows.forEach((r) => { r.score = (r.cont ? r.prev : base) + r.cur; });
    const next = rows.slice().sort((a, b) => a.score - b.score || a.i - b.i);
    return { rows, next, nextId: next.length ? next[0].id : null };
  }
  function turnFor(type, m) {
    const pm = prevMonthOf(m);
    return turnInfo(m, orderFor(type, m), pm ? orderFor(type, pm) : null, (r) => r.type === type, null);
  }
  function turnClinic(key, m) {
    const pm = prevMonthOf(m);
    return turnInfo(m, clinicResidents(key, m), pm ? clinicResidents(key, pm) : null,
      (r) => r.type === 'clinicnew' && r.clinic === key && r.saw === 'Yes');
  }
  function leaveSplit(id, m) {
    let prev = 0, cur = 0;
    const s = mStart(m), e = mEnd(m), before = addDays(s, -1);
    recs('leave').forEach((r) => {
      if (r.memberId !== id || !r.from || !r.to) return;
      if (r.from <= before) prev += workdays(r.from, r.to < before ? r.to : before);
      const a = r.from > s ? r.from : s, b = r.to < e ? r.to : e;
      if (a <= b) cur += workdays(a, b);
    });
    return { prev, cur, total: prev + cur };
  }
  function countSplit(type, id, m) {
    let prev = 0, cur = 0;
    recs(type).forEach((r) => { if (r.memberId !== id) return; const rm = monthOf(r.date); if (rm < m) prev += 1; else if (rm === m) cur += 1; });
    return { prev, cur, total: prev + cur };
  }
  function cleanDates(v) {
    return [...new Set([].concat(v || []).map((d) => String(d || '').trim()).filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)))].sort();
  }
  function caseDates(r) {
    if (!r) return [];
    return cleanDates([].concat(r.dates || [], r.date || []));
  }
  function consultantsForResident(memberId, from, to) {
    const ids = new Set();
    if (!memberId || !from || !to || to < from) return [];
    const days = daysBetween(from, to);
    if (!days.length || days.length > 400) return [];
    const seen = new Set();
    days.forEach((d) => {
      if (!activeOn(memberId, d)) return;
      const p = periodFor(d);
      if (!p) return;
      const mark = p.id + '|' + monthOf(d);
      if (seen.has(mark)) return;
      seen.add(mark);
      clinicsList().forEach((c) => {
        if (!c.consultant || clinicIsClosed(c.key, d, p) || !clinicRuns(c, d)) return;
        if (((p.assign || {})[c.key] || []).includes(memberId)) ids.add(c.consultant);
      });
    });
    return [...ids];
  }
  // Approved resident leave, plus fellow leave. fellowLeave is the fellow-leave
  // table (open with the fellow pages). approvedLeave is the schedule list,
  // which already includes fellow leave for anyone who can open Clinic schedule,
  // and does not include the leave type or the notes. A person on leave is
  // skipped for that date and is not named in "who is next".
  function onLeave(id, d) {
    const hit = (rows) => (rows || []).some((r) => r && r.memberId === id && r.from <= d && d <= r.to);
    return hit(recs('leave')) || hit(D.fellowLeave) || hit(D.approvedLeave);
  }
  const oncallSorted = () => (D.oncall || []).slice().sort(byKey('from'));
  const presSorted = () => (D.pres || []).slice()
    .sort((a, b) => String(a.date || '').localeCompare(String(b.date || '')) || String(a.startTime || '').localeCompare(String(b.startTime || '')));
  const ownsPres = (p) => !!(ME.memberId && p.memberId && p.memberId === ME.memberId);
  const canEditSlides = (p) => isAdmin() || ownsPres(p);

  // ================================================================ small HTML pieces
  function accessButtonHtml() {
    if (!isAdmin() || !S || !S.setAccess) return '';
    const open = UI.accessOpen ? 'true' : 'false';
    return btn('access-open', 'Access', `aria-expanded="${open}"`, 'sm ghost');
  }
  function accessAccounts() {
    return (D.accounts || []).filter((a) => a && a.role && a.role !== 'pending' && a.user_id);
  }
  function accountLabel(a) {
    const m = a.member_id && MI[a.member_id];
    if (m && m.name) return m.name;
    return a.email || 'Account';
  }
  function accessPeople(cat) {
    return accessAccounts().filter((a) => PA().inCategory(a.role, cat)).sort((a, b) => categoryRank(a.role) - categoryRank(b.role) || accountLabel(a).localeCompare(accountLabel(b)));
  }
  function categoryRank(role) {
    const cats = PA().CATS;
    for (let i = 0; i < cats.length; i++) if (cats[i][2] && cats[i][2].indexOf(role) >= 0) return i;
    return cats.length;
  }
  function accessViewOpen(a, page) {
    return menuOpen(a, page);
  }
  function accessEditable(a, page) {
    if (!a || a.locked || a.role === 'pending' || KEPT_ROLES.indexOf(a.role) < 0) return false;
    const key = grantKey(page);
    if (a.user_id === ME.uid && key === 'accounts') return false;
    return true;
  }
  function accessMarkHtml(page) {
    const label = PA().lockLabel(page);
    const note = PA().lockNote(page);
    return `<p class="small" style="margin:8px 0 0"><span class="pill info">${esc(label)}</span> ${esc(note)}</p>`;
  }
  function accessWhoHtml(page) {
    const cats = PA().CATS.filter((c) => c[0] !== 'all');
    const blocks = cats.map(([id, label]) => {
      const names = accessPeople(id).filter((a) => accessViewOpen(a, page));
      if (!names.length) return '';
      return `<div class="small" style="margin-top:8px"><b>${esc(label)}</b></div><div class="chipline" style="margin-top:4px">${names.map((a) => `<span class="entry">${esc(accountLabel(a))}</span>`).join('')}</div>`;
    }).join('');
    if (!blocks) return `<p class="muted" style="margin:8px 0 0">${esc(PA().lockEmpty(page))}</p>`;
    return blocks;
  }
  function accessEditHtml(page) {
    const key = grantKey(page);
    const cats = PA().CATS;
    const tabs = `<div class="access-tabs" role="tablist">${cats.map(([id, label]) => btn('access-tab', label, `data-tab="${esc(id)}" role="tab" aria-selected="${UI.accessTab === id ? 'true' : 'false'}"`, UI.accessTab === id ? 'sm primary' : 'sm ghost')).join('')}</div>`;
    const people = accessPeople(UI.accessTab || 'all');
    const rows = people.length ? people.map((a) => {
      const editable = accessEditable(a, page);
      const on = editable ? !!(UI.accessDraft && UI.accessDraft[a.user_id]) : accessViewOpen(a, page);
      const locked = !!a.locked;
      const dis = !editable || UI.accessSaving ? 'disabled' : '';
      return `<label class="access-row"><input type="checkbox" data-change="access-tick" data-uid="${esc(a.user_id)}" ${on ? 'checked' : ''} ${dis}><span>${esc(accountLabel(a))}${locked ? ' <span class="muted">(locked)</span>' : ''}${a.user_id === ME.uid ? ' <span class="pill info">you</span>' : ''}</span></label>`;
    }).join('') : '<p class="muted" style="margin:8px 0 0">No accounts in this group.</p>';
    const pending = (D.accounts || []).filter((a) => a.role === 'pending').length;
    const note = pending ? `<p class="small muted" style="margin:8px 0 0">Accounts that are still waiting are not listed. Give them a role on the Accounts page first.</p>` : '';
    const err = UI.accessError ? `<div class="note bad">${esc(UI.accessError)}</div>` : '';
    const canSave = accessAccounts().some((a) => accessEditable(a, page));
    const save = canSave ? btn('access-save', UI.accessSaving ? 'Saving…' : 'Save', UI.accessSaving ? 'disabled' : '', 'primary') : '';
    return `${tabs}${rows}${note}${err}<div class="row" style="margin-top:10px">${save}${btn('access-cancel', 'Cancel', UI.accessSaving ? 'disabled' : '', 'ghost')}</div>`;
  }
  function accessStripHtml() {
    if (UI.accessDrawn || !UI.accessOpen || !isAdmin() || !S || !S.setAccess) return '';
    UI.accessDrawn = true;
    const page = UI.page;
    if (ADMIN_PAGES.indexOf(page) >= 0) {
      return `<section class="panel access-panel" id="access-panel"><h2>Who can open this page</h2><p style="margin:0">Admin only.</p>${accessMarkHtml(page)}</section>`;
    }
    let body = accessWhoHtml(page);
    if (page === 'home') {
      body += '<p class="small" style="margin:8px 0 0">Home stays open.</p>';
    } else if (UI.accessEdit) {
      body = accessEditHtml(page);
    }
    const edit = page === 'home' ? '' : btn('access-edit', 'Edit', '', 'sm');
    return `<section class="panel access-panel" id="access-panel"><h2>Who can open this page ${page === 'home' || UI.accessEdit ? '' : edit}</h2>${accessMarkHtml(page)}${body}</section>`;
  }
  const head = (title, sub, tools) => {
    const access = accessButtonHtml();
      const toolHtml = [access, tools || ''].filter(Boolean).join('');
    const panel = accessStripHtml();
    const grp = UI.page === 'home' ? '' : crumbOf(UI.page);
    const crumb = grp ? `<div class="crumb">${esc(grp)}</div>` : '';
    return `<div class="head"><div>${crumb}<h1>${esc(title)}</h1>${sub ? `<p>${sub}</p>` : ''}</div>${toolHtml ? `<div class="tools">${toolHtml}</div>` : ''}</div>${panel}`;
  };
  // Sub-page cards for the three reorganised groups. Each page shows the others in its group.
  const RELATED_GROUPS = [
    [
      ['oncall', 'Consultation Calls', 'Who receives the consultation calls this week.'],
      ['consults', 'New Consultation Rotation', 'Who is next for a new consultation.'],
      ['clcounts', 'Monthly CL Counts', 'Admission and consultation counts for the month.'],
    ],
    [
      ['cases', 'Log book for new cases', 'New cases each resident has already seen.'],
      ['leave', 'Leave days', 'Leave taken this month, by resident.'],
    ],
    [
      ['schedule', 'Clinic Schedule', 'Who is in clinic this week.'],
      ['pres', 'Monday activities', 'The Monday academic programme.'],
      ['svc', 'Service visit', 'Allied-health sessions for R3 residents.'],
      ['clinicnew', 'OPD new pt Rotation', 'Who sees the next new clinic patient.'],
    ],
  ];
  function relatedBar(page) {
    const group = RELATED_GROUPS.find((items) => items.some((it) => it[0] === page));
    if (!group) return '';
    const items = group.filter(([id]) => id === page || canSee(id));
    if (items.length < 2) return '';
    const li = items.map(([id, label, text]) => (id === page
      ? `<li><span class="rel is-here" aria-current="page"><b>${esc(label)}</b><small>${esc(text)}</small><span class="rel-here">You are here</span></span></li>`
      : `<li><button type="button" class="rel" data-act="go" data-page="${id}"><b>${esc(label)}</b><small>${esc(text)}</small></button></li>`)).join('');
    return `<nav class="related" aria-label="Related pages"><ul>${li}</ul></nav>`;
  }
  const pageLabel = (id) => {
    for (const [, items] of NAV_GROUPS) { const hit = items.find((it) => it[0] === id); if (hit) return hit[1]; }
    return id === 'home' ? 'Home' : id;
  };
  const pill = (s) => `<span class="pill ${esc(s)}">${{ pending: 'Pending approval', approved: 'Approved', rejected: 'Not approved' }[s] || esc(s)}</span>`;
  const emptyBox = (title, text) => `<div class="empty"><b>${esc(title)}</b>${text ? esc(text) : ''}</div>`;
  const btn = (act, label, extra = '', cls = '') => `<button type="button" class="btn ${cls}" data-act="${act}" ${extra}>${label}</button>`;
  function monthPicker(opts) {
    const ms = monthsList();
    if (!ms.length) return '';
    const i = ms.indexOf(UI.month);
    const ghost = opts && opts.seg ? '' : ' ghost';
    const prev = `<button type="button" class="btn sm${ghost}" data-act="month" data-dir="-1" ${i <= 0 ? 'disabled' : ''} aria-label="Previous month">‹</button>`;
    const next = `<button type="button" class="btn sm${ghost}" data-act="month" data-dir="1" ${i >= ms.length - 1 ? 'disabled' : ''} aria-label="Next month">›</button>`;
    const select = `<label class="sr" for="mpick">Month</label><select id="mpick" class="inp" data-change="month">${ms.map((m) => `<option value="${m}" ${m === UI.month ? 'selected' : ''}>${esc(fmtMonth(m))}</option>`).join('')}</select>`;
    if (opts && opts.seg) return `<div class="seg month-seg">${prev}${select}${next}</div>`;
    return `<div class="row">${prev}${select}${next}</div>`;
  }
  // slots = how many people are expected at once (a new-patient clinic takes 2, a hybrid one 1)
  function turnBox(t, label, when, slots) {
    if (!t.next.length) return `<div class="turnbox"><span class="lbl">${esc(label)}</span><span class="muted">No residents listed for this month.</span></div>`;
    const n = Math.max(1, Number(slots) || 1);
    const firsts = t.next.slice(0, n).map((x) => `<span class="first">${esc(mname(x.id))}</span>`).join('');
    const rest = t.next.slice(n, n + 2).map((x) => `<span class="then">then ${esc(mname(x.id))}</span>`).join('');
    return `<div class="turnbox" role="status"><span class="lbl">${esc(label)}${when ? ` <span class="small">(${esc(when)})</span>` : ''} ➜</span>${firsts}${rest}</div>`;
  }
  function accessNotes() {
    const out = [];
    if (ME.error) out.push(`<div class="note bad">Live updates stopped (${esc(ME.error)}). Reload the page to reconnect.</div>`);
    if (ME.role === 'resident' && !ME.memberId) out.push(`<div class="note warn">Your account isn't connected to a name in the department list yet. Ask ${esc(adminName())} to connect it.</div>`);
    return out.join('');
  }

  // ================================================================ shell
  const NAV_GROUPS = [
    ['CL', [
      ['oncall', 'Consultation Calls'],
      ['consults', 'New Consultation Rotation'],
      ['clcounts', 'Monthly CL Counts'],
    ]],
    ['Residents Tracking', [
      ['cases', 'Log book for new cases'],
      ['leave', 'Leave days'],
    ]],
    ['Schedule', [
      ['schedule', 'Clinic Schedule'], ['pres', 'Monday activities'], ['svc', 'Service visit'],
      ['clinicnew', 'OPD new pt Rotation'],
    ]],
    ['Fellow Tracking', [
      ['fellow', 'Overview'],
      ['fellowleave', 'Leave tracking'],
      ['fellowconsult', 'Consultation rotation'],
      ['fellowreport', 'Medical report rotation'],
      ['fellowscreen', 'Screening clinic'],
    ]],
    ['Department', [
      ['people', 'Department'], ['rosters', 'Monthly rosters'], ['mine', 'My submissions', 'member'],
    ]],
    ['Admin', [
      ['approvals', 'Approvals', 'admin'],
      ['accounts', 'Accounts', 'admin'], ['settings', 'Settings', 'admin'],
    ]],
  ];
  function groupOf(page) {
    const hit = NAV_GROUPS.find(([, items]) => items.some((it) => it[0] === page));
    return hit ? hit[0] : '';
  }
  function crumbOf(page) {
    for (let g = 0; g < NAV_GROUPS.length; g++) {
      const subs = NAV_GROUPS[g][2];
      if (subs) {
        for (let s = 0; s < subs.length; s++) {
          if (subs[s][1].indexOf(page) >= 0) return NAV_GROUPS[g][0] + ' · ' + subs[s][0];
        }
      }
    }
    return groupOf(page);
  }
  function navAllowed(item) {
    const [id, , need] = item;
    if (!canSee(id)) return false;
    if (need === 'admin' && !isAdmin()) return false;
    if (need === 'member' && !(ME.role === 'resident' && ME.memberId) && !pageAdded(id)) return false;
    return true;
  }
  function shell(body) {
    const pend = isAdmin() ? pendingAll().length : 0;
    const myPend = !isAdmin() ? (D.subs || []).filter((s) => s.status === 'pending' && KEPT_RECORD_TYPES.indexOf(s.type) >= 0).length : 0;
    const assignedDue = (typeof assignedForMe === 'function') ? assignedForMe().length : 0;
    const countFor = (id) => (id === 'approvals' && pend) || (id === 'mine' && myPend) || (id === 'home' && (pendingTasks().length + clinicNotices().length + assignedDue)) || 0;
    const pageBtn = (id, label) => {
      const text = label;
      const count = countFor(id);
      const badge = count ? `<span class="badge">${count}</span>` : '';
      return `<button type="button" class="page" data-act="go" data-page="${id}" ${UI.page === id ? 'aria-current="page"' : ''}>${esc(text)}${badge}</button>`;
    };
    const open = UI.navGroup == null ? groupOf(UI.page) : UI.navGroup;
    const groups = NAV_GROUPS.map((group) => {
      const name = group[0];
      const items = group[1];
      const subs = group[2];
      const shown = items.filter(navAllowed);
      if (!shown.length) return '';
      const on = open === name;
      const n = shown.reduce((sum, [id]) => sum + (countFor(id) || 0), 0);
      const badge = n ? `<span class="badge">${n}</span>` : '';
      const here = items.some((it) => it[0] === UI.page) ? ' aria-current="true"' : '';
      let inner;
      if (subs) {
        inner = subs.map(([subName, ids]) => {
          const rows = ids.map((id) => items.find((it) => it[0] === id)).filter((it) => it && navAllowed(it));
          if (!rows.length) return '';
          return `<div class="subhead">${esc(subName)}</div>${rows.map(([id, label]) => pageBtn(id, label)).join('')}`;
        }).join('');
      } else inner = shown.map(([id, label]) => pageBtn(id, label)).join('');
      return `<button type="button" class="grp" data-act="nav-group" data-group="${esc(name)}" aria-expanded="${on ? 'true' : 'false'}"${here}>${esc(name)}${badge}</button><div class="sub ${on ? 'open' : ''}">${inner}</div>`;
    }).join('');
    const who = ME.memberId ? mname(ME.memberId) : (ME.name || ME.email || '');
    const role = ROLE_LABEL[ME.role] || '';
    const out = S.kind === 'supabase' && ME.role !== 'signedout' ? '<button type="button" data-act="delete-own">Delete account</button><button type="button" data-act="signout">Sign out</button>' : '';
    const scrim = UI.menu ? '<button type="button" class="nav-scrim" data-act="menu-close" aria-label="Close the menu"></button>' : '';
    const homeBtn = pageBtn('home', 'Home');
    return `<div class="app-frame"><button type="button" class="skip-link" data-act="skip-main">Skip to the page content</button>${scrim}<nav class="rail ${UI.menu ? 'open' : ''}" aria-label="Sections"><div class="rail-in">${homeBtn}${groups}</div></nav><div class="main-col"><header class="top"><div class="top-in"><button type="button" class="menu-btn" data-act="menu" aria-expanded="${UI.menu ? 'true' : 'false'}">Menu</button><div class="brand"><b>${esc(ST().dept || 'Department')}</b><span>${esc(ST().hospital || '')}</span></div><div class="me">${who ? `<span class="small">${esc(who)}</span>` : ''}${role ? `<span class="role">${role}</span>` : ''}${out}</div></div></header><main id="main" tabindex="-1">${body}</main></div></div>`;
  }

  // ================================================================ render
  function markQuietRefresh() {
    if (S && S.setQuietRefresh) S.setQuietRefresh(false);
  }
  function render() {
    if (!S) return;
    UI.accessDrawn = false;
    window.__kkuhRenders = (window.__kkuhRenders || 0) + 1;
    D = S.data || D; ME = S.me || ME;
    if (UI.page !== 'pres' && document.getElementById('pres-print')) presPrintClear();
    rebuildIndex();
    const root = document.getElementById('app');
    const background = !!(S && S.paintBackground);
    if (S) S.paintBackground = false;
    const mainBefore = document.getElementById('main');
    const railBefore = root.querySelector('.rail');
    const railScroll = railBefore ? railBefore.scrollTop : 0;
    const keptScroll = background ? { y: window.scrollY, x: window.scrollX, main: mainBefore ? mainBefore.scrollTop : 0 } : null;
    const keptFields = [];
    if (background) {
      root.querySelectorAll('input, textarea').forEach((el) => {
        if (!el.id) return;
        const type = (el.type || 'text').toLowerCase();
        if (el.tagName === 'TEXTAREA' || type === 'text' || type === 'search' || type === 'email' || type === 'tel' || type === 'url' || type === 'number' || type === 'password') {
          keptFields.push({ id: el.id, value: el.value, start: el.selectionStart, end: el.selectionEnd });
        }
      });
    }
    const act = document.activeElement;
    const keep = act && act.id && root.contains(act) ? { id: act.id, s: act.selectionStart, e: act.selectionEnd } : null;
    let html;
    if (!ME.ready) html = '<div class="skeleton" role="status" aria-live="polite" aria-busy="true">Loading the department hub…</div>';
    else if (ME.role === 'none') html = noAccessView();
    else if (ME.role === 'signedout') html = authView();
    else if (ME.role === 'pending') html = pendingView();
    else if (ME.role === 'locked') html = lockedView();
    else {
      ensureDefaults();
      let body;
      try { body = PAGE_FN[UI.page] ? PAGE_FN[UI.page]() : pageHome(); } catch (e) { console.error(e); body = `<div class="note bad" role="alert"><b>Something went wrong.</b> This section could not be shown: ${esc(e.message)}</div>`; }
      html = shell(body);
    }
    // A background refresh that would draw the same review page leaves the DOM alone,
    // so an open card, an unsaved comment and the scroll position stay as they are.
    if (html !== lastHtml || !background) root.innerHTML = html;
    lastHtml = html;
    if (background && keptScroll) {
      const main = document.getElementById('main');
      if (main) main.scrollTop = keptScroll.main;
      keptFields.forEach((field) => {
        const el = document.getElementById(field.id);
        if (!el) return;
        el.value = field.value;
        try { if (field.start != null) el.setSelectionRange(field.start, field.end); } catch { /* not a text input */ }
      });
    }
    // The field is still the same node, so focusing it again would cancel an Arabic IME composition.
    if (keep) {
      const el = document.getElementById(keep.id);
      if (el) { el.focus({ preventScroll: true }); try { if (keep.s != null) el.setSelectionRange(keep.s, keep.e); } catch { /* not a text input */ } }
    }
    if (background && keptScroll) {
      const main = document.getElementById('main');
      if (main) main.scrollTop = keptScroll.main;
      window.scrollTo(keptScroll.x, keptScroll.y);
    }
    const rail = root.querySelector('.rail');
    if (rail) rail.scrollTop = railScroll;
    applyMenuFocus();
    focusRouteItem();
    markQuietRefresh();
  }
  // A link may point at one item: #approvals?item=<id>. Once the page shows
  // it, the item is marked; it is scrolled into view and focused once per link.
  // Later renders (data refreshes) keep the mark without moving the page.
  let routeItemDone = '';
  function focusRouteItem() {
    const h = String(location.hash || '');
    const m = h.match(/[?&]item=([A-Za-z0-9_.:-]{1,80})/);
    if (!m || !ME.ready || !S || !S.data) return;
    const id = m[1];
    const hit = document.querySelector(`[data-item~="${id}"]`) || document.querySelector(`[data-id="${id}"]`);
    if (!hit) return;
    const box = hit.closest('.item, tr, .card, .entry') || hit;
    document.querySelectorAll('.is-route-item').forEach((x) => { if (x !== box) x.classList.remove('is-route-item'); });
    box.classList.add('is-route-item');
    if (!box.hasAttribute('tabindex')) box.setAttribute('tabindex', '-1');
    const first = h !== routeItemDone;
    routeItemDone = h;
    if (!first && document.activeElement && document.activeElement !== document.body) return;
    if (first) { try { box.scrollIntoView({ block: 'center' }); } catch { /* old browser */ } }
    try { box.focus({ preventScroll: true }); } catch { /* not focusable */ }
  }
  let rq = 0;
  let lastHtml = '';
  let menuFocus = '';
  function phoneMenu() {
    return !!(window.matchMedia && window.matchMedia('(max-width: 860px)').matches);
  }
  function shutMenu() {
    if (!UI.menu) return;
    UI.menu = false;
    if (phoneMenu()) menuFocus = 'close';
  }
  function menuOpenTarget() {
    const current = document.querySelector('.rail button.page[aria-current="page"]');
    if (current) {
      const sub = current.closest('.sub');
      if (!sub || sub.classList.contains('open')) return current;
    }
    return document.querySelector('.rail button.page');
  }
  function applyMenuFocus() {
    if (!menuFocus || !phoneMenu()) { menuFocus = ''; return; }
    const want = menuFocus;
    menuFocus = '';
    const target = want === 'open' ? menuOpenTarget() : document.querySelector('.menu-btn');
    if (target && target.focus) target.focus({ preventScroll: true });
  }
  function scheduleRender() { if (rq) return; rq = requestAnimationFrame(() => { rq = 0; render(); }); }
  function ensureDefaults() {
    if (PAGES.indexOf(UI.page) < 0) UI.page = 'home';
    // My submissions is the resident's own list. An admin, or anyone else, goes home with no warning.
    if (UI.page === 'mine' && !(ME.role === 'resident' && ME.memberId) && !pageAdded('mine')) {
      UI.page = 'home';
      try {
        const raw = (location.hash || '').replace(/^#\/?/, '').split('?')[0].split('/')[0];
        if (raw === 'mine') history.replaceState(null, '', location.pathname + location.search + '#home');
      } catch { /* ignore */ }
    }
    const askedFirst = UI.page;
    const ms = monthsList();
    if (!UI.month || (ms.length && !ms.includes(UI.month))) UI.month = defaultMonth();
    const tracked = clinicsList().filter((c) => c.trackNew);
    if (!UI.clinic || !tracked.find((c) => c.key === UI.clinic)) UI.clinic = tracked[0] ? tracked[0].key : null;
    if (!UI.week) UI.week = defaultWeek();
    ensureVisibleSvcMarks();
    if (['approvals', 'accounts', 'settings'].includes(UI.page) && !isAdmin()) UI.page = 'home';
    const asked = UI.page;
    const accessWait = !ME.ready;
    if (!accessWait && !canSee(UI.page)) UI.page = 'home';
    if (UI.page === 'home' && askedFirst !== 'home' && ME.ready && PAGES.includes(askedFirst)) UI.denied = askedFirst;
  }

  // ================================================================ pages
  function assignedLib() {
    if (!window.AssignedTask) throw new Error('The assigned task script did not load.');
    return window.AssignedTask;
  }
  function svcModule() {
    if (!window.ServiceVisits) throw new Error('The service visits script did not load.');
    return window.ServiceVisits;
  }
  // site/service-visits.js draws the Service visits page with these helpers.
  const svcHost = () => ({ D, ME, MI, UI, S, esc, uuid, DOW, DOWL, head, btn, emptyBox, F, openModal, closeModal, confirmBox, render, run, isAdmin, canSee, activeOn, periodFor, holidayOn, clinicsList, clinicOf, clinicLabel, consultantShort, mname, sortMembers, defaultWeek, todayISO, addDays, dowOf, sundayOf, fmtD, fmtDY, closedOn: clinicIsClosed, related: relatedBar('svc') });
  function fellowModule() {
    if (!window.FellowTracking) throw new Error('The fellow tracking script did not load.');
    return window.FellowTracking;
  }
  const fellowHost = () => ({ D, ME, MI, UI, S, esc, uuid, head, btn, emptyBox, F, openModal, closeModal, confirmBox, render, run, isAdmin, canSee, mname, whoHTML, sortMembers, todayISO, holidayOn, fmtD, fmtDY, fmtMonth, toast });
  const ssHost = () => ({ D, ME, S, esc, openModal, render, run, isAdmin, activeOn, todayISO, addDays });
  const scHost = () => ({ D, MI, UI, S, esc, openModal, isAdmin, activeOn, periodFor, holidayOn, clinicsList, todayISO, closedOn: clinicIsClosed });
  function assignedForMe() {
    if (!ME || !ME.uid || !window.AssignedTask) return [];
    const today = assignedLib().riyadhToday();
    return (D.assignedTasks || []).filter((t) => t.assigneeId === ME.uid && assignedLib().visibleOnHome(t, today));
  }
  function accountOptionLabel(a) {
    const person = a.member_id && MI[a.member_id] ? MI[a.member_id].name : '';
    const role = ROLE_LABEL[a.role] || (a.role === 'pending' ? 'Waiting' : (a.role || 'Account'));
    return (a.email || 'Account') + (person ? ' · ' + person : '') + ' · ' + role;
  }
  function assignedHomeSection() {
    const today = assignedLib().riyadhToday();
    const mine = assignedForMe();
    if (!mine.length) return '';
    const rows = mine.map((t) => {
      const mark = assignedLib().badge(t, today);
      const done = t.status === 'open' ? btn('assigned-done', 'Done', `data-id="${esc(t.id)}"`, 'sm ok') : '';
      return `<div class="item"><div class="main"><div><b>${esc(t.title)}</b> <span class="pill ${mark.cls}">${esc(mark.label)}</span></div><div class="small">From ${esc(fmtDY(t.visibleFrom))}</div>${t.details ? `<div class="small">${esc(t.details)}</div>` : ''}</div><div class="side">${done}</div></div>`;
    }).join('');
    return `<section class="panel"><h2>Tasks for you <span class="muted">${mine.length}</span></h2><div class="list">${rows}</div></section>`;
  }
  function assignedAdminSection() {
    if (!isAdmin()) return '';
    const today = assignedLib().riyadhToday();
    const rows = (D.assignedTasks || []).slice().sort((a, b) => String(a.visibleFrom).localeCompare(String(b.visibleFrom)) || String(a.title).localeCompare(String(b.title)));
    let html = `<section class="panel"><h2>Assigned to accounts <span class="muted">${rows.length}</span></h2><div class="row">${btn('assigned-add', 'Assign a task', '', 'primary')}</div>`;
    if (D.assignedError) html += `<div class="note bad">${esc(D.assignedError)}</div>`;
    if (!rows.length) html += '<p class="muted">No assignments yet. The account sees the task on the home page from the date you choose. It stays until you verify their done mark, or you mark it done yourself.</p>';
    else html += `<div class="list">${rows.map((t) => {
      const mark = assignedLib().badge(t, today);
      const who = (D.accounts || []).find((a) => a.user_id === t.assigneeId);
      const verify = t.status === 'awaiting_admin_verification' ? btn('assigned-verify', 'Verify done', `data-id="${esc(t.id)}"`, 'sm ok') : '';
      const complete = t.status !== 'done' ? btn('assigned-complete', 'Mark done', `data-id="${esc(t.id)}"`, 'sm') : '';
      const back = t.status !== 'open' ? btn('assigned-return', 'Reopen', `data-id="${esc(t.id)}"`, 'sm ghost') : '';
      return `<div class="item"><div class="main"><div><b>${esc(t.title)}</b> <span class="pill ${mark.cls}">${esc(mark.label)}</span></div><div class="small">${esc(who ? accountOptionLabel(who) : 'Account')}</div><div class="small">From ${esc(fmtDY(t.visibleFrom))}</div>${t.details ? `<div class="small">${esc(t.details)}</div>` : ''}</div><div class="side">${verify}${complete}${back}${btn('assigned-edit', 'Edit', `data-id="${esc(t.id)}"`, 'sm ghost')}</div></div>`;
    }).join('')}</div>`;
    return html + '</section>';
  }
  function openAssignedTask(row) {
    if (!isAdmin()) return;
    const accounts = (D.accounts || []).filter((a) => a.user_id).slice()
      .sort((a, b) => String(a.email || '').localeCompare(String(b.email || '')));
    const opts = accounts.map((a) => [a.user_id, accountOptionLabel(a)]);
    const current = row ? accounts.find((a) => a.user_id === row.assigneeId) : null;
    openModal(row ? 'Edit assignment' : 'Assign a task', [
      row ? `<p class="small">Assigned to ${esc(current ? accountOptionLabel(current) : 'Account')}. The account stays the same.</p>` : F.select('assigneeId', 'Account', opts, '', { req: true, blank: 'Choose an account' }),
      F.text('title', 'Title', row ? row.title : '', { req: true }),
      F.area('details', 'Details', row ? row.details : ''),
      F.date('visibleFrom', 'Show on their home page from', row ? row.visibleFrom : assignedLib().riyadhToday(), { req: true }),
    ].join(''), {
      intro: 'The date is a Riyadh calendar day. Before that day, only you can see the task.',
      submitLabel: row ? 'Save' : 'Assign',
      onSubmit: async (v) => {
        const title = String(v.title || '').trim();
        const details = String(v.details || '').trim();
        if (!title || title.length > 120) throw new Error('Write a title, up to 120 characters.');
        if (details.length > 2000) throw new Error('Details are too long.');
        if (!/^\d{4}-\d{2}-\d{2}$/.test(v.visibleFrom || '')) throw new Error('Choose the date.');
        if (row) {
          await S.updateAssignedTask(row.id, { title, details, visibleFrom: v.visibleFrom });
          return 'Saved';
        }
        if (!opts.some(([id]) => id === v.assigneeId)) throw new Error('Choose an existing account.');
        await S.saveAssignedTask({ assigneeId: v.assigneeId, title, details, visibleFrom: v.visibleFrom });
        return 'Assigned';
      },
    });
  }
  function homeTopicReminder() {
    const lib = window.PresTopicReminder;
    if (!lib || !ME.memberId) return '';
    const today = presToday();
    const due = lib.dueTopicReminders(D.pres, { today, memberId: ME.memberId, role: ME.role });
    if (!due.length) return '';
    const pending = subsOf('topic', 'pending');
    const rows = due.map((p) => {
      const wait = pending.find((s) => s.presId === p.id);
      const when = p.date === today ? 'today' : fmtLong(p.date);
      const detail = wait
        ? `You are presenting ${when}. Your topic is waiting for ${adminName()}'s approval.`
        : `You are presenting ${when}. Add the topic of your presentation.`;
      const add = !wait && canSubmit() && ownsPres(p) && p.date >= today
        ? btn('topic', 'Add my topic', `data-id="${esc(p.id)}"`, 'sm primary')
        : '';
      const open = canSee('pres') ? btn('go', 'Monday activities', 'data-page="pres"', 'sm') : '';
      return `<div class="item warn"><div class="main"><div><b>${esc(presKind(p.kind))}</b> · ${esc(fmtLong(p.date))}</div><div class="small">${esc(detail)}</div></div><div class="side">${add}${open}</div></div>`;
    }).join('');
    return `<section class="panel"><h2>Presentation topic ${countPill(due.length)}</h2><div class="note warn" role="status">Your upcoming presentation still has no topic. Add it here so the programme can show it.</div><div class="list" style="margin-top:10px">${rows}</div></section>`;
  }
  function pendingTasks() {
    const items = [];
    if (isAdmin()) {
      const n = pendingAll().length;
      if (n) items.push({ page: 'approvals', label: 'Approvals', detail: `${n} update${n === 1 ? '' : 's'} waiting` });
    }
    return items.filter((t) => PAGES.indexOf(t.page) >= 0);
  }
  function clinicNotices() {
    if (ME.role !== 'consultant' || !ME.memberId) return [];
    const today = todayISO();
    const items = [];
    subsOf('leave', 'pending').concat(recs('leave')).forEach((r) => {
      if (!r.from || !r.to || r.to < r.from) return;
      if (r.status !== 'pending' && r.to < today) return;
      if (!consultantsForResident(r.memberId, r.from, r.to).includes(ME.memberId)) return;
      const when = r.from === r.to ? fmtDY(r.from) : `${fmtDY(r.from)} – ${fmtDY(r.to)}`;
      items.push({
        page: 'leave',
        label: r.status === 'pending' ? 'Leave requested' : 'On leave',
        detail: `${mname(r.memberId)} · ${when}`,
      });
    });
    return items.filter((t) => PAGES.indexOf(t.page) >= 0);
  }
  // What the button will do, in a word, so the inbox says where each row leads.
  const TASK_ACTION = { approvals: 'Review', leave: 'Open' };
  const HOME_INBOX_SHOWN = 8;
  function homeTask(t) {
    const act = TASK_ACTION[t.page] || 'Open';
    return `<button type="button" class="item task" data-act="go" data-page="${esc(t.page)}"><span class="main task-line"><b>${esc(t.label)}</b><span class="small">${esc(t.detail)}</span></span><span class="task-go">${esc(act)}<span class="chev" aria-hidden="true"> ›</span></span></button>`;
  }
  function inboxList(tasks) {
    if (tasks.length <= HOME_INBOX_SHOWN) return `<div class="list joined">${tasks.map(homeTask).join('')}</div>`;
    const rest = tasks.slice(HOME_INBOX_SHOWN);
    return `<div class="list joined">${tasks.slice(0, HOME_INBOX_SHOWN).map(homeTask).join('')}</div><details class="inbox-more"${UI.inboxOpen ? ' open' : ''} data-keep="inbox"><summary><span class="more-closed">Show ${rest.length} more</span><span class="more-open">Show fewer</span></summary><div class="list joined">${rest.map(homeTask).join('')}</div></details>`;
  }
  function countPill(n) {
    return `<span class="pill ${n ? 'pending' : 'neutral'}">${n}</span>`;
  }
  function pageHome() {
    const t = todayISO();
    const out = [];
    const hiName = ME.memberId ? firstName(mname(ME.memberId)) : (isAdmin() && ST().adminName ? firstName(ST().adminName) : '');
    out.push(head(`Hello${hiName ? ', ' + hiName : ''}`, esc(fmtLong(t))));
    out.push(accessNotes());
    if (UI.denied) out.push(`<div class="note warn" role="alert"><b>You can’t open ${esc(pageLabel(UI.denied))}.</b> Your account doesn’t include that page. ${isAdmin() ? '' : `Ask ${esc(adminName())} if you need it.`}</div>`);
    if (!(D.members || []).length && !periods().length) {
      out.push(assignedHomeSection());
      out.push(homeTopicReminder());
      out.push(emptyBox('Nothing here yet', isAdmin() ? 'Start on the Department page: add consultants, fellows and residents, then the monthly rosters and the clinic schedule.' : 'The admin has not added the department data yet.'));
      return out.join('');
    }
    out.push(assignedHomeSection());
    out.push(homeTopicReminder());
    if (window.ScheduleSend) out.push(ScheduleSend.inboxPanel(ssHost()));
    const tasks = pendingTasks();
    const notices = clinicNotices();
    out.push(`<section class="panel"><h2>Waiting for you ${countPill(tasks.length)}</h2>${tasks.length ? inboxList(tasks) : '<p class="muted" style="margin:0">Nothing is waiting for you.</p>'}</section>`);
    out.push(homeGlance(t));
    if (notices.length) out.push(`<section class="panel"><h2>For your clinics ${countPill(notices.length)}</h2><div class="list joined">${notices.map(homeTask).join('')}</div></section>`);
    if (canSee('schedule')) out.push(todayClinicsPanel(t));
    return out.join('');
  }
  function trouble(message) {
    return `<div class="note bad" role="alert">${esc(message)} ${btn('reload', 'Try again', '', 'sm ghost')}</div>`;
  }
  const awayOn = (id, d) => !!(window.ScheduleLeave && ScheduleLeave.onDate(D.approvedLeave, id, d));
  function svcMarksList() {
    if (Array.isArray(D.svcMarks) && D.svcMarks.length) return D.svcMarks;
    return ((D.svc && D.svc.visits) || []).filter((v) => v.status !== 'cancelled').map((v) => ({
      date: v.date, half: v.half, memberId: v.memberId, clinic: v.clinic, serviceId: v.serviceId,
    }));
  }
  function onServiceVisit(id, d, half, clinicKey) {
    return svcMarksList().some((v) => v.memberId === id && v.date === d && v.half === half && v.clinic === clinicKey);
  }
  function ensureVisibleSvcMarks() {
    if (!S || typeof S.ensureSvcMarks !== 'function' || !canSee('schedule')) return;
    const wk = UI.week || defaultWeek();
    const homeDay = nextWorkday(todayISO());
    const from = wk < sundayOf(homeDay) ? wk : sundayOf(homeDay);
    const weekEnd = addDays(wk, 4);
    const to = weekEnd > homeDay ? weekEnd : homeDay;
    S.ensureSvcMarks(from, to);
  }
  const nextWorkday = (t) => { let d = t; for (let i = 0; i < 7 && !isWork(d); i++) d = addDays(d, 1); return d; };
  // One clinic day in numbers: how many clinics run, how many are closed, and the headcounts.
  function clinicDayStats(d) {
    const p = periodFor(d);
    const day = DOW[dowOf(d)];
    const out = { running: 0, closed: 0, scheduled: 0, away: 0 };
    clinicsList().filter((c) => c.day === day && clinicRuns(c, d)).forEach((c) => {
      if (clinicIsClosed(c.key, d, p)) { out.closed += 1; return; }
      out.running += 1;
      const ids = ((p && p.assign && p.assign[c.key]) || []).filter((id) => activeOn(id, d));
      out.scheduled += ids.length;
      out.away += ids.filter((id) => awayOn(id, d)).length;
    });
    return out;
  }
  function myNextClinic(t) {
    if (!ME.memberId) return null;
    let d = t;
    for (let i = 0; i < 42; i++, d = addDays(d, 1)) {
      if (!isWork(d) || awayOn(ME.memberId, d) || onLeave(ME.memberId, d)) continue;
      const p = periodFor(d);
      const day = DOW[dowOf(d)];
      const hit = clinicsList().filter((c) => c.day === day && clinicRuns(c, d) && !clinicIsClosed(c.key, d, p)
        && (c.consultant === ME.memberId || (((p && p.assign && p.assign[c.key]) || []).includes(ME.memberId) && activeOn(ME.memberId, d))));
      if (hit.length) return { date: d, clinics: hit };
    }
    return null;
  }
  function myNextCall(t) {
    if (!ME.memberId) return null;
    return oncallSorted().find((w) => w.memberId === ME.memberId && w.to >= t) || null;
  }
  function glanceCard(title, body, link) {
    return `<section class="glance-card" aria-label="${esc(title)}"><h3>${esc(title)}</h3>${body}${link || ''}</section>`;
  }
  function homeGlance(t) {
    const cards = [];
    if (canSee('pres')) {
      const today = presToday();
      const ups = presSorted().filter((p) => String(p.date) >= today && p.kind !== 'none');
      let body;
      if (!ups.length) body = '<p class="muted">Nothing is scheduled.</p>';
      else {
        const first = ups[0];
        const same = ups.filter((p) => p.date === first.date);
        const lines = same.slice(0, 2).map((p) => {
          const tr = timeRange(p);
          const who = hasSpeaker(p) && p.memberId ? ` · ${esc(mname(p.memberId))}` : '';
          return `<p class="glance-line"><b>${esc(presKind(p.kind))}</b>${tr ? ` · ${esc(tr)}` : ''}${who}</p>${hasSpeaker(p) ? `<p class="small">${p.topic ? esc(p.topic) : '<span class="muted">Topic not set yet</span>'}</p>` : ''}`;
        }).join('');
        body = `<p class="glance-date">${esc(fmtLong(first.date))}${first.date === today ? ' <span class="pill turn">today</span>' : ''}</p>${lines}${same.length > 2 ? `<p class="small muted">+${same.length - 2} more that day</p>` : ''}<p class="small muted">Riyadh time</p>`;
      }
      cards.push(glanceCard('Next Monday activity', body, btn('go', 'Monday activities', 'data-page="pres"', 'sm')));
    }
    if (canSee('schedule')) {
      if (ME.memberId) {
        const mine = myNextClinic(t);
        const call = canSee('oncall') ? myNextCall(t) : null;
        let body = mine
          ? `<p class="glance-date">${esc(fmtLong(mine.date))}${mine.date === t ? ' <span class="pill turn">today</span>' : ''}</p>${mine.clinics.map((c) => `<p class="glance-line"><b>${esc(consultantShort(c.consultant))}${c.label ? ' · ' + esc(c.label) : ''}</b> · ${c.half === 'AM' ? 'Morning' : 'Afternoon'}${c.consultant === ME.memberId ? ' · supervising' : ''}</p>`).join('')}`
          : '<p class="muted">No clinic is assigned to you in the next six weeks.</p>';
        if (call) body += `<p class="small"><b>Consultation Calls:</b> ${esc(fmtD(call.from))} – ${esc(fmtD(call.to))}${call.from <= t ? ' (this week)' : ''}</p>`;
        cards.push(glanceCard('My next assignment', body, btn('go', 'Full week', 'data-page="schedule"', 'sm')));
      }
      const d = nextWorkday(t);
      const st = clinicDayStats(d);
      const h = holidayOn(d);
      const body = !st.running && !st.closed
        ? `<p class="glance-date">${esc(fmtLong(d))}</p><p class="muted">${h ? esc(h.label) : 'No clinic is scheduled.'}</p>`
        : `<p class="glance-date">${esc(fmtLong(d))}${d === t ? ' <span class="pill turn">today</span>' : ''}</p><p class="glance-line"><b>${st.running} clinic${st.running === 1 ? '' : 's'} running</b>${st.closed ? ` · ${st.closed} closed` : ''}</p><p class="small">${st.scheduled} scheduled · ${st.away} on leave · <b>${st.scheduled - st.away} available</b></p>${h ? `<p class="small muted">${esc(h.label)}</p>` : ''}`;
      cards.push(glanceCard(d === t ? 'Clinics today' : 'Next clinic day', body, btn('go', 'Full week', 'data-page="schedule"', 'sm')));
    }
    return cards.length ? `<div class="glance" role="group" aria-label="At a glance">${cards.join('')}</div>` : '';
  }
  function todayClinicsPanel(t) {
    const d = nextWorkday(t);
    const label = d === t ? 'Today' : DOWL[dowOf(d)];
    const slots = ['AM', 'PM'].map((half) => `<div><div class="half-label">${half === 'AM' ? 'Morning' : 'Afternoon'}</div>${slotInner(d, half, true)}</div>`).join('');
    return `<section class="panel home-clinics"><h2>${label}'s clinics <span class="muted">${esc(fmtLong(d))}${holidayOn(d) ? ' · ' + esc(holidayOn(d).label) : ''}</span>${btn('go', 'Full week', 'data-page="schedule"', 'sm')}</h2><div class="grid2">${slots}</div></section>`;
  }
  function mySubsPanel(limit) {
    const mine = (D.subs || []).filter((s) => KEPT_RECORD_TYPES.indexOf(s.type) >= 0).slice().sort((a, b) => String(b.at).localeCompare(String(a.at)));
    const list = limit ? mine.slice(0, limit) : mine;
    return `<section class="panel"><h2>My submissions <span class="muted">${mine.filter((s) => s.status === 'pending').length} pending</span>${limit && mine.length > limit ? btn('go', 'See all', 'data-page="mine"', 'sm ghost') : ''}</h2>${list.length ? `<div class="list">${list.map(subItem).join('')}</div>` : emptyBox('Nothing sent yet', 'Use the buttons above or the section pages to log your work.')}</section>`;
  }
  function subSummary(s) {
    const when = (v) => esc(fmtDY(v));
    switch (s.type) {
      case 'case': {
        const dates = caseDates(s);
        const shown = dates.length ? dates.map((d) => esc(fmtDY(d))).join(', ') : esc(fmtDY(s.date));
        const who = s.initials || 'Patient';
        const c = clinicOf(s.clinic);
        const toNew = s.status === 'pending' && c && c.trackNew && s.date && DOW[dowOf(s.date)] === c.day;
        return `${esc(who)}${shown ? ' · ' + shown : ''}${s.clinic ? ' · ' + esc(clinicLabelKey(s.clinic)) : ''}${toNew ? ' · <span class="muted">Approving also adds it to OPD new pt Rotation</span>' : ''}`;
      }
      case 'cl': return `${when(s.date)} · ${esc(clRoundLabel(s))} · ${s.origin === 'endorsed' ? 'Endorsed' : 'New'}${s.ward ? ' · ' + esc(s.ward) : ''} · ${esc(s.referral || '')}`;
      case 'consult': {
        const who = s.initials || 'Patient';
        const team = s.team === 'primary' ? ' · Primary team' : s.team === 'consult' ? ' · Consultation team' : '';
        return `${when(s.date)} · ${esc(who)}${esc(team)}`;
      }
      case 'clinicnew': return `${esc(clinicLabelKey(s.clinic))} · ${when(s.date)} · saw a new patient: <b>${esc(s.saw)}</b>`;
      case 'leave': return `${when(s.from)} – ${when(s.to)} · ${workdays(s.from, s.to)} working day${workdays(s.from, s.to) === 1 ? '' : 's'} · ${esc(s.leaveType || '')}${s.notes ? ' · ' + esc(s.notes) : ''}`;
      case 'topic': { const p = (D.pres || []).find((x) => x.id === s.presId); return `${p ? when(p.date) : ''} · “${esc(s.topic)}”`; }
      default: return '';
    }
  }
  function subItem(s) {
    return `<div class="item"><div class="main"><div><b>${esc(TYPES[s.type] ? TYPES[s.type].label : s.type)}</b> · ${subSummary(s)}</div><div class="small muted">Sent ${esc(fmtStamp(s.at))}${s.note ? ` · Note from ${esc(adminName())}: ${esc(s.note)}` : ''}</div></div><div class="side">${pill(s.status)}${s.status === 'pending' ? btn('cancel-sub', 'Withdraw', `data-id="${esc(s.id)}"`, 'sm ghost') : ''}</div></div>`;
  }
  function pageMine() {
    return head('My submissions', 'Everything you sent and whether it was approved.', canSubmit() ? btn('add', 'Log something', 'data-type="pick"', 'primary') : '') + mySubsPanel(0);
  }

  // ---------------------------------------------------------------- clinic schedule
  function slotInner(d, half, compact) {
    const day = DOW[dowOf(d)];
    const fx = (cfg().fixed || {})[`${day} ${half}`];
    const cl = clinicsList().filter((c) => c.day === day && c.half === half && clinicRuns(c, d));
    if (!cl.length) return `<div class="muted small">${esc(fx || 'No clinic')}</div>`;
    const p = periodFor(d);
    return `<div class="home-clinic-grid">${cl.map((c) => clinicBox(c, d, p, compact)).join('')}</div>`;
  }
  function therapyRows() {
    if (!window.GroupTherapy) return [];
    return GroupTherapy.rows(cfg().groupTherapy, {
      name: (id) => (MI[id] && MI[id].name) || '',
      clinic: (key) => (clinicOf(key) ? clinicLabel(clinicOf(key)) : ''),
    });
  }
  const GT_GRPS = ['resident', 'fellow', 'rotresident', 'rotfellow'];
  function clinicBox(c, d, p, compact) {
    const face = clinicFace(c.key, d, p);
    const closed = face.closed;
    let ids = sortMembers(((p && p.assign && p.assign[c.key]) || []).filter((id) => activeOn(id, d)));
    const focus = scheduleFocusId();
    if (focus && ids.indexOf(focus) < 0) return '';
    if (focus) ids = ids.filter((id) => id === focus);
    const edit = isAdmin() && UI.schedEdit && p ? `<button type="button" class="icon-btn" data-act="edit-assign" data-period="${esc(p.id)}" data-clinic="${esc(c.key)}">Edit</button>` : '';
    const datesBtn = isAdmin() && UI.schedEdit ? `<button type="button" class="icon-btn" data-act="clinic-span" data-clinic="${esc(c.key)}" data-date="${esc(d)}">Dates</button>` : '';
    const why = closed && face.reason ? `<div class="closed-why" dir="auto">${esc(face.reason)}</div>` : '';
    const openNote = !closed && face.openNote ? `<div class="small open-note" dir="auto">${esc(face.openNote)}</div>` : '';
    const nRes = ids.filter((id) => MI[id].grp === 'resident').length;
    const holds = therapyRows();
    const items = ids.map((id) => {
      const m = MI[id];
      const sup = m.supervisorId && m.supervisorId === c.consultant;
      const away = window.ScheduleLeave && ScheduleLeave.onDate(D.approvedLeave, id, d);
      const visit = onServiceVisit(id, d, c.half, c.key);
      const hold = window.GroupTherapy && GroupTherapy.onDate(holds, id, c.key, d);
      const star = sup ? '<span class="star" aria-hidden="true">★</span><span class="sr"> (supervisee of this consultant)</span>' : '';
      const tag = away ? '<span class="leave-tag">On leave</span>' : '';
      const visitTag = visit ? '<span class="leave-tag svc-tag">Service visit</span>' : '';
      const holdSr = hold ? '<span class="sr"> (on hold for group therapy)</span>' : '';
      return `<li class="${sup ? 'sup' : ''}${away ? ' on-leave' : ''}${visit ? ' on-svc' : ''}${hold ? ' on-hold' : ''}"><span class="dot ${gcls(m)}" aria-hidden="true"></span><span class="pname">${sup ? '<b>' : ''}${esc(m.name)}${sup ? '</b>' : ''}</span>${star}${tag}${visitTag}${holdSr}<small class="lvl">${esc(m.level || '')}</small></li>`;
    }).join('');
    const type = c.label ? `<span class="ctype">${esc(c.label)}</span>` : '';
    if (compact) {
      const away = ids.filter((id) => window.ScheduleLeave && ScheduleLeave.onDate(D.approvedLeave, id, d)).length;
      const key = `${c.key}|${d}`;
      const fold = ids.length
        ? `<details class="roster-fold"${UI.rosterOpen[key] ? ' open' : ''} data-keep="roster" data-key="${esc(key)}"><summary><span class="fold-count"><b>${ids.length} scheduled</b> · ${away} on leave · <b>${ids.length - away} available</b></span><span class="fold-hint small">${nRes} resident${nRes === 1 ? '' : 's'}</span></summary><ul>${items}</ul></details>`
        : '<div class="muted small">No one assigned</div>';
      if (closed) return `<div class="clinic is-closed compact"><h3><span class="ccode">${esc(consultantShort(c.consultant))}</span>${type}<span class="pill rejected closed-badge">${esc(face.title)}</span></h3>${why}</div>`;
      return `<div class="clinic"><h3><span class="ccode">${esc(consultantShort(c.consultant))}</span>${type}</h3>${openNote}${fold}</div>`;
    }
    const body = closed ? `<div class="closed">${esc(face.title)}</div>${why}` : (ids.length ? `<ul>${items}</ul><div class="count">${nRes} resident${nRes === 1 ? '' : 's'} · ${ids.length} total</div>` : '<div class="muted small">No one assigned</div>') + openNote;
    return `<div class="clinic ${closed ? 'is-closed' : ''}"><h3><span class="ccode">${esc(consultantShort(c.consultant))}</span>${type}${datesBtn}${edit}</h3>${body}</div>`;
  }
  function scheduleMemberSelect() {
    if (!isAdmin()) return '';
    const ids = sortMembers((D.members || []).filter((m) => ['fellow', 'resident', 'rotfellow', 'rotresident'].indexOf(m.grp) >= 0).map((m) => m.id));
    const cur = scheduleFocusId();
    const opts = ['<option value="">All members</option>'].concat(ids.map((id) => `<option value="${esc(id)}"${id === cur ? ' selected' : ''}>${esc(MI[id].name)}${MI[id].level ? ' (' + esc(MI[id].level) + ')' : ''}</option>`));
    return `<label class="sched-who">Show <select data-change="sched-member" aria-label="Show the schedule for one member">${opts.join('')}</select></label>`;
  }
  function pageSchedule() {
    const wk = UI.week || defaultWeek();
    const days = [0, 1, 2, 3, 4].map((i) => addDays(wk, i));
    const end = days[4];
    const weekLabel = window.ScheduleLeave && ScheduleLeave.weekTitle ? ScheduleLeave.weekTitle(wk, end) : `${fmtDY(wk)} – ${fmtD(end)}`;
    const access = accessButtonHtml().replace(' class="btn sm ghost"', ' class="btn"');
    const printBtn = '<button type="button" class="btn" data-act="print-week">Print week</button>';
    const edit = isAdmin() ? btn('sched-edit', UI.schedEdit ? 'Done editing' : 'Edit schedule', '', 'primary') : '';
    const send = window.ScheduleSend ? ScheduleSend.button(ssHost()) : '';
    const check = window.ScheduleCheck ? ScheduleCheck.button(scHost()) : '';
    const therapy = isAdmin() && window.GroupTherapy ? btn('group-therapy', 'Group therapy', '') : '';
    const who = scheduleMemberSelect();
    const tools = [who, access, printBtn, send, check, therapy, edit].filter(Boolean).join('');
    const nav = `<div class="week-nav" role="group" aria-label="Week"><button type="button" class="btn" data-act="week" data-dir="-7">‹ Previous</button><button type="button" class="btn" data-act="week" data-dir="0">This week</button><button type="button" class="btn" data-act="week" data-dir="7">Next ›</button></div>`;
    const panel = accessStripHtml();
    const focusName = scheduleFocusId() ? MI[scheduleFocusId()].name : '';
    let html = `<div class="sched-page"><div class="head sched-head"><div class="sched-title"><div class="crumb">${esc(groupOf('schedule'))}</div><h1>Clinic Schedule</h1><p>Week of ${esc(weekLabel)}${focusName ? `. Showing ${esc(focusName)} only` : ''}</p></div><div class="tools">${tools}</div>${nav}</div>${panel}${relatedBar('schedule')}`;
    const leaveNote = window.ScheduleLeave ? ScheduleLeave.noteHtml(D.approvedLeave, days[0], days[4], esc) : '';
    if (leaveNote) html += leaveNote;
    const spanNote = spanWeekNote(days);
    if (spanNote) html += spanNote;
    const holdNote = window.GroupTherapy ? GroupTherapy.noteHtml(therapyRows(), days[0], days[4], esc) : '';
    if (holdNote) html += holdNote;
    if (!periods().length) {
      html += emptyBox('No clinic schedule yet', isAdmin() ? 'Choose Edit schedule, then add a weekly pattern.' : 'The admin has not added the clinic schedule yet.');
    } else {
      html += legendHTML();
      html += '<p class="print-key">Levels: F1 fellow · R3/R4 residents · R5 rotator · ★ supervisee of this consultant · boxed “ON LEAVE” = approved leave that day · boxed “SERVICE VISIT” = resident away on a service visit · ringed name = on hold for group therapy</p>';
      html += `<div class="sched"><div class="colh"></div><div class="colh">Morning</div><div class="colh">Afternoon</div>${days.map((d) => {
        const h = holidayOn(d);
        const dateLabel = window.ScheduleLeave && ScheduleLeave.dayText ? ScheduleLeave.dayText(d) : `${d.slice(8, 10)}/${d.slice(5, 7)}`;
        const halves = ['AM', 'PM'].map((half) => {
          const day = DOW[dowOf(d)];
          const cl = clinicsList().filter((c) => c.day === day && c.half === half && clinicRuns(c, d));
          const lab = half === 'AM' ? 'Morning' : 'Afternoon';
          if (!cl.length) return `<div class="fixed" data-half="${lab}">${esc((cfg().fixed || {})[`${day} ${half}`] || '—')}</div>`;
          const p = periodFor(d);
          const boxes = cl.map((c) => clinicBox(c, d, p)).join('');
          if (scheduleFocusId() && !boxes) return `<div class="slot" data-half="${lab}"><div class="muted small">Not in clinic</div></div>`;
          return `<div class="slot" data-half="${lab}">${boxes}</div>`;
        }).join('');
        return `<div class="sched-day"><div class="dayh">${DOWL[dowOf(d)]}<small>${esc(dateLabel)}</small>${h ? `<span class="holi">${esc(h.label)}</span>` : ''}</div>${halves}</div>`;
      }).join('')}</div>`;
    }
    if (isAdmin() && UI.schedEdit) html += editsPanel() + patternsPanel();
    html += alliedPanel();
    html += '</div>';
    return html;
  }
  function alliedPanel() {
    const list = sortMembers((D.members || []).filter((m) => m.grp === 'allied').map((m) => m.id)).map((id) => MI[id]);
    if (!list.length) return '';
    return `<section class="panel allied-panel"><h2>Allied health <span class="muted">${list.length}</span></h2><div class="tw"><table class="t allied-table"><thead><tr><th>Name</th><th>When and where</th></tr></thead><tbody>${list.map((m) => `<tr><td>${whoHTML(m.id)}</td><td class="small">${m.notes ? esc(m.notes) : '<span class="muted">—</span>'}</td></tr>`).join('')}</tbody></table></div></section>`;
  }
  function patternsPanel() {
    const ps = periods();
    return `<section class="panel"><h2>Weekly patterns <span class="muted">the regular schedule, repeating every week until the next pattern starts</span>${btn('period-new', 'New pattern', '', 'sm primary')}</h2>${ps.length ? `<div class="tw"><table class="t"><thead><tr><th>Pattern</th><th>From</th><th>To</th><th>Closed clinics</th><th></th></tr></thead><tbody>${ps.map((p) => `<tr><td><b>${esc(p.label || '')}</b>${p.note ? `<div class="small muted">${esc(p.note)}</div>` : ''}</td><td class="num">${esc(fmtDY(p.from))}</td><td class="num">${p.to ? esc(fmtDY(p.to)) : '<span class="muted">until the next pattern</span>'}</td><td>${(p.closed || []).map((k) => esc(clinicLabelKey(k))).join('<br>') || '<span class="muted">—</span>'}</td><td class="acts">${btn('period-edit', 'Edit', `data-id="${esc(p.id)}"`, 'sm ghost')}${btn('period-week', 'Show', `data-from="${esc(p.from)}"`, 'sm ghost')}${btn('period-del', 'Delete', `data-id="${esc(p.id)}"`, 'sm danger')}</td></tr>`).join('')}</tbody></table></div>` : emptyBox('No patterns yet', 'Add the first weekly pattern.')}<p class="small muted" style="margin:10px 0 0">To change who is in a clinic, use Edit on the clinic box above. That stays with the pattern. To close or open a clinic for certain dates, use Dates on the clinic, or Add a change. Residents only show in the weeks of months they are listed in (Monthly rosters); rotators only between their start and end dates.</p></section>`;
  }
  function spanWhen(row) {
    if (!row) return '';
    if (!row.to) return fmtDY(row.from) + ' onward';
    return fmtDY(row.from) + ' – ' + fmtDY(row.to);
  }
  function spanWeekNote(days) {
    if (typeof ClinicEdits === 'undefined' || !days || !days.length) return '';
    const seen = {};
    const rows = [];
    days.forEach((d) => {
      const day = DOW[dowOf(d)];
      clinicsList().filter((c) => c.day === day && clinicRuns(c, d)).forEach((c) => {
        const span = ClinicEdits.covering(D.clinicEdits, c.key, d);
        if (!span || seen[span.id]) return;
        seen[span.id] = true;
        rows.push(span);
      });
    });
    if (!rows.length) return '';
    const items = rows.map((s) => {
      const word = s.state === 'open' ? 'Open' : 'Closed';
      const why = s.reason ? `<span dir="auto"> · ${esc(s.reason)}</span>` : '';
      return `<li><b>${word}</b> · ${esc(clinicLabelKey(s.clinicKey))} · <span dir="ltr">${esc(spanWhen(s))}</span>${why}</li>`;
    }).join('');
    return `<div class="note"><b>Dated changes this week</b><ul class="edit-week">${items}</ul></div>`;
  }
  function spanRow(row, today) {
    const word = row.state === 'open' ? 'Open' : 'Closed';
    const pillCls = row.state === 'open' ? 'approved' : 'rejected';
    const live = typeof ClinicEdits !== 'undefined' && ClinicEdits.active(row, today);
    const end = live ? btn('clinic-span-end', 'End now', `data-id="${esc(row.id)}"`, 'sm') : '';
    const why = row.reason ? `<div class="small" dir="auto">${esc(row.reason)}</div>` : '';
    const by = row.createdByName ? `<div class="small">Saved by ${esc(row.createdByName)}</div>` : '';
    return `<div class="item"><div class="main"><div><b>${esc(clinicLabelKey(row.clinicKey))}</b> <span class="pill ${pillCls}">${word}</span></div><div class="small" dir="ltr">${esc(spanWhen(row))}</div>${why}${by}</div><div class="side">${end}${btn('clinic-span-edit', 'Edit', `data-id="${esc(row.id)}"`, 'sm ghost')}${btn('clinic-span-del', 'Delete', `data-id="${esc(row.id)}"`, 'sm danger')}</div></div>`;
  }
  function editsPanel() {
    const today = presToday();
    const rows = (D.clinicEdits || []).slice().sort((a, b) => String(a.from).localeCompare(String(b.from)) || String(a.clinicKey).localeCompare(String(b.clinicKey)));
    const active = [];
    const upcoming = [];
    const earlier = [];
    rows.forEach((row) => {
      if (typeof ClinicEdits === 'undefined') { upcoming.push(row); return; }
      if (ClinicEdits.active(row, today)) active.push(row);
      else if (ClinicEdits.upcoming(row, today)) upcoming.push(row);
      else earlier.push(row);
    });
    const block = (title, list) => list.length ? `<h3 class="small">${esc(title)}</h3><div class="list">${list.map((row) => spanRow(row, today)).join('')}</div>` : '';
    const past = earlier.length ? `<details class="inbox-more"><summary><span class="more-closed">Earlier changes (${earlier.length})</span><span class="more-open">Hide earlier changes</span></summary><div class="list">${earlier.map((row) => spanRow(row, today)).join('')}</div></details>` : '';
    const empty = !rows.length ? '<p class="muted" style="margin:0">No dated changes. The weekly pattern is the whole schedule.</p>' : '';
    return `<section class="panel"><h2>Dated changes <span class="muted">on top of the weekly pattern</span>${btn('clinic-span-add', 'Add a change', '', 'sm primary')}</h2><p class="small muted" style="margin:0 0 10px">A change applies from its start date through its end date. After that, the clinic goes back to the regular pattern. No end date keeps it from the start date onward. End now stops it before today. Delete removes it altogether.</p>${empty}${block('Active', active)}${block('Upcoming', upcoming)}${past}</section>`;
  }
  function gtPeople() {
    return sortMembers((D.members || []).filter((m) => GT_GRPS.indexOf(m.grp) >= 0).map((m) => m.id));
  }
  function clinicsForMember(id, from, to) {
    const allowed = {};
    if (window.GroupTherapy) GroupTherapy.assignedClinics(D.periods, id, from || '', to || '', todayISO()).forEach((key) => { allowed[key] = true; });
    return clinicsList().filter((c) => allowed[c.key]);
  }
  function gtClinicOpts(memberId, selected, from, to) {
    const assigned = clinicsForMember(memberId, from, to);
    const known = {};
    assigned.forEach((c) => { known[c.key] = true; });
    if (!assigned.length && !(selected && clinicOf(selected))) return '<option value="">Not on a clinic schedule yet</option>';
    let html = '<option value="">Choose the clinic on hold…</option>' + assigned.map((c) => `<option value="${esc(c.key)}" ${c.key === selected ? 'selected' : ''}>${esc(clinicLabel(c))}</option>`).join('');
    if (selected && !known[selected] && clinicOf(selected)) {
      html += `<option value="${esc(selected)}" selected>${esc(clinicLabel(clinicOf(selected)) + ' (not on their schedule)')}</option>`;
    }
    return html;
  }
  function gtPersonRow(id, on, clinic, from, to) {
    const name = (MI[id] && MI[id].name) || 'Someone who left';
    const level = MI[id] && MI[id].level ? ' (' + MI[id].level + ')' : '';
    return `<label class="gt-person"><input type="checkbox" name="gt_on" value="${esc(id)}" data-change="gt-person" ${on ? 'checked' : ''}><span dir="auto">${esc(name + level)}</span><select name="gt_clinic_${esc(id)}" data-saved="${esc(clinic || '')}" data-change="gt-clinic" aria-label="Clinic on hold for ${esc(name)}" ${on ? '' : 'disabled'}>${gtClinicOpts(id, clinic || '', from, to)}</select></label>`;
  }
  function refreshClinicPickers() {
    const fromEl = document.getElementById('f-from');
    const toEl = document.getElementById('f-to');
    if (!fromEl || !toEl) return;
    const from = fromEl.value || '';
    const to = toEl.value || '';
    document.querySelectorAll('#mform .gt-person select').forEach((sel) => {
      const row = sel.closest ? sel.closest('.gt-person') : null;
      const box = row && row.querySelector('input[name="gt_on"]');
      const id = box ? box.value : '';
      const touched = sel.getAttribute('data-touched') === '1';
      const saved = sel.getAttribute('data-saved') || '';
      const current = sel.value;
      const show = GroupTherapy.pickerValue(current, saved, touched);
      const wasDisabled = sel.disabled;
      sel.innerHTML = gtClinicOpts(id, show, from, to);
      sel.value = show;
      sel.disabled = wasDisabled;
    });
  }
  function syncGroupDuration(el) {
    if (!el || !window.GroupTherapy) return;
    const weeksEl = document.getElementById('f-weeks');
    const fromEl = document.getElementById('f-from');
    const toEl = document.getElementById('f-to');
    if (!weeksEl || !fromEl || !toEl) return;
    if (el === fromEl || el === toEl) {
      weeksEl.value = '';
      refreshClinicPickers();
      return;
    }
    const raw = String(weeksEl.value || '').trim();
    if (!raw) { refreshClinicPickers(); return; }
    const start = fromEl.value || todayISO();
    const span = GroupTherapy.resolveDuration({ weeks: raw, from: start, to: '' }, todayISO());
    if (span.error || !span.weeks) return;
    if (!fromEl.value) fromEl.value = span.from;
    toEl.value = span.to;
    refreshClinicPickers();
  }
  function openGroupTherapy(entry) {
    if (!isAdmin() || !window.GroupTherapy) return;
    const people = gtPeople();
    const extra = [];
    if (entry) (entry.members || []).forEach((m) => { if (people.indexOf(m.memberId) < 0 && extra.indexOf(m.memberId) < 0) extra.push(m.memberId); });
    const ids = people.concat(extra);
    if (!ids.length) {
      openModal('Group therapy', '<p style="margin:0">Add residents or fellows on the Department page first.</p>', {});
      return;
    }
    if (!clinicsList().length) {
      openModal('Group therapy', '<p style="margin:0">Add a clinic on the schedule first.</p>', {});
      return;
    }
    const picked = {};
    if (entry) (entry.members || []).forEach((m) => { picked[m.memberId] = m.clinic; });
    const spanFrom = entry ? (entry.from || '') : '';
    const spanTo = entry ? (entry.to || '') : '';
    const rows = ids.map((id) => gtPersonRow(id, Object.prototype.hasOwnProperty.call(picked, id), picked[id] || '', spanFrom, spanTo)).join('');
    const editing = !!entry;
    openModal(editing ? 'Edit group therapy' : 'Group therapy', [
      '<p class="small muted" style="margin:0">Leave the weeks and both dates empty to keep this going until you remove it. Typing a number of weeks fills the end date (7 days for each week, counting the start date; with no start date, the weeks begin today). Typing a start or end date clears the weeks.</p>',
      `<div class="fgrid">${F.text('weeks', 'Number of weeks (optional)', editing && entry.weeks ? entry.weeks : '', { type: 'number', min: 1, max: 52, inputmode: 'numeric', input: 'gt-span', change: 'gt-span' })}${F.date('from', 'Start date (optional)', editing ? (entry.from || '') : '', { change: 'gt-span' })}${F.date('to', 'End date (optional)', editing ? (entry.to || '') : '', { change: 'gt-span' })}</div>`,
      `<fieldset class="field" style="border:0;padding:0;margin:0"><legend class="lab" style="font-size:13px;font-weight:700;margin-bottom:4px">Residents and fellows</legend><p class="small muted" style="margin:0 0 8px">Tick each person, then choose a clinic they are already on. The ring only shows in that clinic.</p><div class="gt-people">${rows}</div></fieldset>`,
    ].join(''), {
      wide: true,
      submitLabel: editing ? 'Save' : 'Add',
      extra: editing ? `<button type="button" class="btn danger" data-act="gt-delete" data-id="${esc(entry.id)}">Remove group</button>` : '',
      onSubmit: async (v) => {
        const allowed = {};
        ids.forEach((id) => { allowed[id] = true; });
        const names = {};
        ids.forEach((id) => { names[id] = (MI[id] && MI[id].name) || 'this person'; });
        const existing = clinicsList().map((c) => c.key);
        const built = GroupTherapy.entryFromForm(v, todayISO(), editing ? entry.id : ('gt-' + uuid().slice(0, 8)), names);
        if (built.error) throw new Error(built.error);
        if (built.members.some((m) => !allowed[m.memberId])) throw new Error('Choose a resident or a fellow.');
        const bad = built.members.map((m) => {
          const savedClinic = picked[m.memberId] || '';
          const keys = clinicsForMember(m.memberId, built.from, built.to).map((c) => c.key);
          return { m: m, why: GroupTherapy.clinicChoice(keys, m.clinic, savedClinic, existing) };
        }).filter((row) => row.why !== 'ok');
        if (bad.length) {
          const row = bad[0];
          const who = names[row.m.memberId] || 'this person';
          if (row.why === 'unassigned') throw new Error('Choose a clinic that person is assigned to.');
          throw new Error('Choose a clinic for ' + who + '.');
        }
        const list = GroupTherapy.clean(cfg().groupTherapy).filter((e) => e.id !== built.id);
        list.push(built);
        await S.saveCfg({ groupTherapy: list });
        return editing ? 'Group therapy saved' : 'Group therapy added';
      },
    });
  }
  function openGroupList() {
    if (!isAdmin() || !window.GroupTherapy) return;
    const entries = GroupTherapy.clean(cfg().groupTherapy);
    if (!entries.length) { openGroupTherapy(null); return; }
    const body = entries.map((e) => {
      const when = GroupTherapy.spanText(e.from, e.to);
      const people = e.members.map((m) => {
        const who = (MI[m.memberId] && MI[m.memberId].name) || 'Someone who left';
        const where = clinicOf(m.clinic) ? clinicLabel(clinicOf(m.clinic)) : 'A removed clinic';
        return `<div class="row" style="justify-content:space-between;gap:8px"><span dir="auto"><b>${esc(who)}</b> · ${esc(where)}</span>${btn('gt-drop-member', 'Remove', `data-id="${esc(e.id)}" data-member="${esc(m.memberId)}"`, 'sm ghost')}</div>`;
      }).join('');
      const weeks = e.weeks ? ` <span class="small muted">${esc(String(e.weeks))} ${e.weeks === 1 ? 'week' : 'weeks'}</span>` : '';
      return `<div class="item"><div class="main"><div><b>${esc(when)}</b>${weeks}</div><div class="stack" style="margin-top:6px">${people}</div></div><div class="side">${btn('gt-edit', 'Edit', `data-id="${esc(e.id)}"`, 'sm')}${btn('gt-delete', 'Remove group', `data-id="${esc(e.id)}"`, 'sm danger')}</div></div>`;
    }).join('');
    openModal('Group therapy', `<div class="list">${body}</div>`, {
      wide: true,
      extra: btn('gt-add', 'Add a group', '', 'primary'),
    });
  }

  // ---------------------------------------------------------------- new cases
  function pageCases() {
    const m = UI.month;
    const ids = sortMembers(rosterOf(m));
    const all = recs('case');
    const pend = subsOf('case', 'pending');
    const tools = monthPicker() + (canSubmit() ? btn('add', 'Log a new case', 'data-type="case"', 'primary') : '');
    let html = head('Log book for new cases', '', tools) + relatedBar('cases');
    if (!ids.length) return html + emptyBox('No residents listed for this month', isAdmin() ? 'Add them on Monthly rosters.' : '');
    const chipText = (r) => {
      const dates = caseDates(r);
      const when = dates.length ? dates.map(fmtD).join(', ') : fmtD(r.date);
      const who = r.initials || '—';
      return `${who}${when ? ' · ' + when : ''}${r.clinic ? ' · ' + clinicLabelKey(r.clinic) : ''}`;
    };
    const rows = ids.map((id) => {
      const sp = countSplit('case', id, m);
      const mine = all.filter((r) => r.memberId === id && monthOf(r.date) === m).sort(byKey('date'));
      const pp = pend.filter((s) => s.memberId === id && monthOf(s.date) === m);
      const chips = mine.map((r) => {
        const text = esc(chipText(r));
        return isAdmin()
          ? `<button type="button" class="entry" data-act="rec" data-id="${esc(r.id)}">${text} <span class="small">Edit</span></button>`
          : `<span class="entry">${text}</span>`;
      }).join('') + pp.map((s) => `<span class="entry pending">${esc(chipText(s))} <span class="small">pending</span></span>`).join('');
      return `<tr><td>${whoHTML(id)}</td><td class="n">${sp.prev}</td><td class="n"><b>${sp.cur}</b></td><td class="tot">${sp.total}</td><td><div class="chipline">${chips || '<span class="muted small">None yet</span>'}</div></td></tr>`;
    }).join('');
    html += `<div class="tw"><table class="t"><thead><tr><th>Resident</th><th class="c">From previous months</th><th class="c">This month</th><th class="c">Total so far</th><th>Log</th></tr></thead><tbody>${rows}</tbody></table></div>`;
    return html;
  }

  const clIsNew = (r) => (r.origin || 'new') !== 'endorsed';
  const clBrief = (r) => {
    const rows = [['Referral', r.referral], ['Working diagnosis', r.dx], ['Medications', r.meds], ['Plan', r.plan]].filter(([, v]) => v);
    if (!rows.length) return '';
    return `<dl class="cl-brief">${rows.map(([l, v]) => `<dt>${esc(l)}</dt><dd>${esc(v)}</dd>`).join('')}</dl>`;
  };
  // One CL case in the month list. No patient identifiers are collected.
  function clItem(r) {
    const line = [r.age ? `${esc(r.age)} y` : '', r.ward ? esc(r.ward) : ''].filter(Boolean).join(' · ');
    const follow = r.follow === 'off' ? '<span class="pill rejected">Signed off</span>' : '<span class="pill approved">Still with us</span>';
    const origin = clIsNew(r) ? '<span class="pill neutral">New</span>' : '<span class="pill outline">Endorsed</span>';
    const round = `<span class="pill outline">${esc(clRoundLabel(r))}</span>`;
    const edit = canAddClCase() ? btn('rec', 'Edit', `data-id="${esc(r.id)}"`, 'sm') : '';
    const seen = r.memberId ? mname(r.memberId) : '—';
    return `<div class="item cl-item ${r.follow === 'off' ? 'follow-off' : 'follow-on'}"><div class="main"><div class="cl-line"><b>${line || 'CL case'}</b>${edit}</div><div class="row cl-tags">${follow} ${origin} ${round}</div>${clBrief(r)}<div class="small muted">Seen by ${esc(seen)}</div></div></div>`;
  }
  // The month's approved CL cases, newest round date first.
  function clCaseList(m) {
    const done = recs('cl').filter((r) => monthOf(r.date) === m);
    const dates = [...new Set(done.map((r) => r.date))].sort().reverse();
    if (!dates.length) return emptyBox('No CL cases this month', canAddClCase() ? 'Choose “Add a CL case” after the round.' : 'Nothing has been added for this month yet.');
    return `<div class="cl-cases">${dates.map((d) => {
      const items = done.filter((r) => r.date === d).map(clItem);
      return `<section class="panel"><h2>${esc(fmtLong(d))} <span class="pill neutral">${items.length} case${items.length === 1 ? '' : 's'}</span></h2><div class="list">${items.join('')}</div></section>`;
    }).join('')}</div>`;
  }
  function clRound(r) {
    return r && (r.round === 'admission' || r.round === 'consultation') ? r.round : '';
  }
  function clRoundLabel(r) {
    const kind = clRound(r);
    return kind === 'admission' ? 'Admission' : kind === 'consultation' ? 'Consultation' : 'Unspecified';
  }
  function clMonthPanel(m, counts, endN) {
    const cover = ((cfg().clcover || {})[m]) || {};
    const cons = cover.consultantId ? mname(cover.consultantId) : 'not chosen yet';
    const psy = cover.psychologistId ? mname(cover.psychologistId) : 'not chosen yet';
    const edit = clFullAccess() ? btn('cl-cover', 'Choose', '', 'sm') : '';
    const numbers = clFullAccess() && counts && !counts.failed && counts.admission != null ? btn('cl-counts-edit', 'Edit numbers', '', 'sm ghost') : '';
    const endorsed = endN ? ` ${endN} endorsed from last month ${endN === 1 ? 'is' : 'are'} listed below and not included in these numbers.` : '';
    const box = (label, n) => `<div class="stat"><div class="label">${esc(label)}</div><div class="num">${esc(n)}</div></div>`;
    const note = (text) => `<p class="small muted" style="margin:6px 0 0">${text}</p>`;
    const hand = counts && counts.manual
      ? note(`Set by hand. Counted from cases: Admission ${esc(counts.rawAdmission)}, Consultation ${esc(counts.rawConsultation)}. Reset puts the cases back. No case was added or removed.`)
      : '';
    const split = counts && counts.failed
      ? `${box('New this month', counts.total || 0)}${note('The combined total is still available. Admission and consultation are not, until the count is installed.')}`
      : counts && counts.admission != null
      ? `<div class="stat-row">${box('Admission', counts.admission)}${box('Consultation', counts.consultation)}</div>${note(`Approved new rounds this month. Unspecified: ${esc(counts.unspecified)}. Older entries stay unspecified until someone chooses.${endorsed}`)}${hand}`
      : `${box('New this month', counts && counts.total != null ? counts.total : 0)}${note('Approved new rounds. Admission and consultation are counted on the full list.')}`;
    const who = `<div class="cl-cover"><div class="cl-cover-h"><b>Covering the CL service</b>${edit}</div><dl><dt>Consultant</dt><dd>${esc(cons)}</dd><dt>Psychologist</dt><dd>${esc(psy)}</dd></dl></div>`;
    const editRow = numbers ? `<div class="row">${numbers}</div>` : '';
    return `<section class="panel"><h2>This month</h2>${editRow}<div class="cl-month"><div>${split}</div>${who}</div></section>`;
  }
  // The admin and the clinic coordinator get the whole Monthly CL Counts page:
  // the case list for the month, Add a CL case, Edit on a case, Choose and
  // Edit numbers. The database opens CL case rows to the clinic coordinator
  // only while that page is open on the account.
  function clFullAccess() {
    return isAdmin() || (ME.role === 'cliniccoord' && canSee('clcounts'));
  }
  // Everyone else, including the resident coordinator, sees the aggregate
  // month totals. Case rows stay closed to them.
  function clSummaryOnly() {
    return !clFullAccess();
  }
  // Shown number = approved new cases + the admin's adjustment for that month.
  function clMonthCounts(m) {
    let raw;
    let endN = 0;
    if (clSummaryOnly()) {
      if (D.clRoundError) return { counts: { total: Number((D.clCounts || {})[m] || 0), failed: true }, endN: 0, error: D.clRoundError };
      const row = (D.clRoundCounts || {})[m] || { admission: 0, consultation: 0, unspecified: 0 };
      raw = { admission: row.admission || 0, consultation: row.consultation || 0, unspecified: row.unspecified || 0 };
    } else {
      const done = recs('cl').filter((r) => monthOf(r.date) === m);
      const fresh = done.filter(clIsNew);
      endN = done.filter((r) => !clIsNew(r)).length;
      raw = {
        admission: fresh.filter((r) => clRound(r) === 'admission').length,
        consultation: fresh.filter((r) => clRound(r) === 'consultation').length,
        unspecified: fresh.filter((r) => !clRound(r)).length,
      };
    }
    const adjust = ((cfg().clCountAdjust || {})[m]) || {};
    const shown = PA() ? PA().clShown(raw, adjust) : raw;
    return { counts: shown, endN, error: '' };
  }
  // The admin and the clinic coordinator add, edit and delete CL case rows.
  // Residents, the resident coordinator and every other role cannot.
  function canAddClCase() {
    return clFullAccess();
  }
  function openClCover() {
    if (!clFullAccess()) return;
    const cur = ((cfg().clcover || {})[UI.month]) || {};
    const cons = sortMembers((D.members || []).filter((x) => x.grp === 'consultant').map((x) => x.id)).map((id) => [id, MI[id].name]);
    let psychIds = (D.members || []).filter((x) => x.grp === 'allied' && /psycholog/i.test(`${x.level} ${x.specialty}`)).map((x) => x.id);
    if (!psychIds.length) psychIds = (D.members || []).filter((x) => x.grp === 'allied').map((x) => x.id);
    const psych = sortMembers(psychIds).map((id) => [id, `${MI[id].name} (${MI[id].level || 'Allied health'})`]);
    openModal(`Covering in ${fmtMonth(UI.month)}`, [
      F.select('consultantId', 'Consultant covering the whole month', cons, cur.consultantId || '', { blank: 'Not chosen' }),
      F.select('psychologistId', 'Psychologist', psych, cur.psychologistId || '', { blank: 'Not chosen' }),
    ].join(''), {
      submitLabel: 'Save',
      onSubmit: async (v) => {
        const all = Object.assign({}, cfg().clcover || {});
        all[UI.month] = { consultantId: v.consultantId || '', psychologistId: v.psychologistId || '' };
        await S.saveCfg({ clcover: all });
        return 'Saved';
      },
    });
  }
  function clAdjustMap() {
    const raw = cfg().clCountAdjust;
    return raw && typeof raw === 'object' ? Object.assign({}, raw) : {};
  }
  async function saveClAdjust(month, admission, consultation) {
    const all = clAdjustMap();
    if (!admission && !consultation) delete all[month];
    else all[month] = { admission, consultation };
    await S.saveCfg({ clCountAdjust: all });
  }
  function openClCounts() {
    if (!clFullAccess() || !PA()) return;
    const pack = clMonthCounts(UI.month);
    const c = pack.counts || {};
    if (c.failed || c.admission == null) return;
    openModal(`Numbers for ${fmtMonth(UI.month)}`, [
      F.text('admission', 'Admission', c.admission, { type: 'number', min: '0', max: '100000' }),
      F.text('consultation', 'Consultation', c.consultation, { type: 'number', min: '0', max: '100000' }),
    ].join(''), {
      intro: 'This sets the number for this month on Monthly CL Counts. It does not add or remove a case.',
      submitLabel: 'Save numbers',
      extra: c.manual ? '<button type="button" class="btn ghost" data-act="cl-counts-reset">Reset to the cases</button>' : '',
      onSubmit: async (v) => {
        const dA = PA().clKeptDelta(c.admission, c.rawAdmission, c.deltaAdmission, v.admission);
        const dC = PA().clKeptDelta(c.consultation, c.rawConsultation, c.deltaConsultation, v.consultation);
        if (dA == null || dC == null) throw new Error('Write a whole number for each, from 0 up.');
        if (dA === c.deltaAdmission && dC === c.deltaConsultation) return 'No change to save';
        await saveClAdjust(UI.month, dA, dC);
        return dA || dC ? 'Numbers saved' : 'Back to the counted cases';
      },
    });
  }
  function pageCLCounts() {
    const m = UI.month;
    const tools = monthPicker({ seg: true }) + (canAddClCase() ? btn('add', 'Add a CL case', 'data-type="cl"', 'primary') : '');
    let html = head('Monthly CL Counts', '', tools) + relatedBar('clcounts');
    const pack = clMonthCounts(m);
    if (pack.error) html += `<div class="note bad">${esc(pack.error)}</div>`;
    if (clSummaryOnly()) {
      // The totals view has no case list, so it does not mention endorsed rows "listed below".
      html += clMonthPanel(m, pack.counts, 0);
      return html;
    }
    html += clMonthPanel(m, pack.counts, pack.endN);
    html += clCaseList(m);
    return html;
  }

  // ---------------------------------------------------------------- consultations
  function availableTurn(t, m) {
    const today = todayISO();
    if (monthOf(today) !== m) return t;
    const next = t.next.filter((r) => !onLeave(r.id, today));
    return Object.assign({}, t, { next, nextId: next.length ? next[0].id : null });
  }
  function pageTurns(type) {
    const m = UI.month;
    const t = availableTurn(turnFor(type, m), m);
    const today = todayISO();
    const all = recs(type);
    const pend = subsOf(type, 'pending');
    const tools = monthPicker() + (canSubmit() ? btn('add', isAdmin() ? 'Add consultation' : 'I took a consultation', 'data-type="consult"', 'primary') : '');
    let html = head('New Consultation Rotation', '', tools) + relatedBar('consults');
    html += turnBox(t, 'Next eligible', 'a suggestion from the rotation, not an assignment');
    if (!t.rows.length) return html + emptyBox('No residents listed for this month', '');
    const rows = t.rows.map((r) => {
      const mine = all.filter((x) => x.memberId === r.id && monthOf(x.date) === m).sort(byKey('date'));
      const pp = pend.filter((s) => s.memberId === r.id && monthOf(s.date) === m);
      const chipInner = (x, pending) => {
        const who = x.initials || '—';
        const team = x.team === 'primary' ? 'Primary' : x.team === 'consult' ? 'Consult' : '';
        return `<span class="small muted">${esc(fmtD(x.date))}</span><span>${esc(who)}</span>${team ? `<span class="small">${esc(team)}</span>` : ''}${pending ? '<span class="small">pending</span>' : (isAdmin() ? '<span class="small">Edit</span>' : '')}`;
      };
      const chips = mine.map((x) => (isAdmin() ? `<button type="button" class="entry" data-act="rec" data-id="${esc(x.id)}">${chipInner(x, false)}</button>` : `<span class="entry">${chipInner(x, false)}</span>`)).join('')
        + pp.map((s) => `<span class="entry pending">${chipInner(s, true)}</span>`).join('');
      return `<tr class="${r.id === t.nextId ? 'is-next' : ''}"><td class="n">${r.i + 1}</td><td>${whoHTML(r.id, r.id === t.nextId)}${r.id === t.nextId ? ' <span class="pill turn">next</span>' : ''}${!r.cont ? ' <span class="pill info">new this month</span>' : ''}${monthOf(today) === m && onLeave(r.id, today) ? ' <span class="pill pending">on leave today</span>' : ''}</td><td class="n">${r.prev}</td><td class="n"><b>${r.cur}</b></td><td class="tot">${r.total}</td><td><div class="chipline">${chips || '<span class="muted small">—</span>'}</div></td></tr>`;
    }).join('');
    html += `<div class="tw"><table class="t"><thead><tr><th class="c">Order</th><th>Resident</th><th class="c">From previous months</th><th class="c">This month</th><th class="c">Total so far</th><th>This month</th></tr></thead><tbody>${rows}</tbody></table></div>`;
    return html;
  }

  function inClinicDay(key, id, date) {
    const p = periodFor(date);
    return !!(p && ((p.assign || {})[key] || []).includes(id) && activeOn(id, date));
  }
  // Past clinic days in this month where the resident was in the clinic and nobody answered.
  function blankClinicCells(key, month) {
    const today = todayISO();
    const rows = turnClinic(key, month).rows;
    const dates = clinicDates(key, month);
    const have = new Set(recs('clinicnew').filter((r) => r.clinic === key).map((r) => r.memberId + '|' + r.date));
    const pend = new Set(subsOf('clinicnew', 'pending').filter((r) => r.clinic === key).map((r) => r.memberId + '|' + r.date));
    const out = [];
    rows.forEach((r) => {
      dates.forEach((d) => {
        if (d.closed || d.date >= today) return;
        const p = periodFor(d.date);
        const inClinic = p && ((p.assign || {})[key] || []).includes(r.id) && activeOn(r.id, d.date);
        if (!inClinic) return;
        const k = r.id + '|' + d.date;
        if (have.has(k) || pend.has(k)) return;
        out.push({ memberId: r.id, clinic: key, date: d.date });
      });
    });
    return out;
  }

  // ---------------------------------------------------------------- clinic new patients
  function pageClinicNew() {
    const m = UI.month;
    const tracked = clinicsList().filter((c) => c.trackNew);
    if (!tracked.length) return head('OPD new pt Rotation', '') + relatedBar('clinicnew') + emptyBox('No clinics set up for new-patient tracking', isAdmin() ? 'Turn on “Track new patients” for a clinic in Settings.' : '');
    const key = UI.clinic;
    const c = clinicOf(key);
    const dates = clinicDates(key, m);
    const tAll = turnClinic(key, m);
    const today = todayISO();
    const inClinic = (id, d) => { const pp = periodFor(d); return !!(pp && ((pp.assign || {})[key] || []).includes(id) && activeOn(id, d)); };
    const upcoming = dates.find((d) => !d.closed && d.date >= today);
    const nextList = upcoming ? tAll.next.filter((r) => inClinic(r.id, upcoming.date) && !onLeave(r.id, upcoming.date)) : tAll.next;
    const t = Object.assign({}, tAll, { next: nextList, nextId: nextList.length ? nextList[0].id : null });
    const recsHere = recs('clinicnew').filter((r) => r.clinic === key);
    const pend = subsOf('clinicnew', 'pending').filter((s) => s.clinic === key);
    const picker = `<label class="sr" for="cpick">Clinic</label><select id="cpick" class="inp" data-change="clinic">${tracked.map((x) => `<option value="${esc(x.key)}" ${x.key === key ? 'selected' : ''}>${esc(clinicLabel(x))}</option>`).join('')}</select>`;
    const blanks = isAdmin() ? blankClinicCells(key, m).length : 0;
    const fill = blanks ? btn('clinic-fill-no', `Mark ${blanks} unanswered as No`, `data-key="${esc(key)}" data-month="${esc(m)}"`) : '';
    let html = head('OPD new pt Rotation', '', picker + monthPicker() + fill) + relatedBar('clinicnew');
    const slots = clinicSlots(c);
    html += turnBox(t, slots > 1 ? `Next ${slots} new patients` : 'Next new patient', upcoming ? fmtD(upcoming.date) : '', slots);
    if (!t.rows.length) return html + emptyBox('No residents in this clinic this month', isAdmin() ? 'Assign residents to this clinic on the Clinic Schedule page.' : '');
    const headCells = dates.map((d) => {
      const shut = d.closed ? (d.span && d.span.state === 'closed' ? (d.span.to ? `closed through ${fmtD(d.span.to)}` : 'closed until further notice') : 'closed') : '';
      const extra = `${shut ? `<div class="closed">${esc(shut)}</div>` : ''}${d.holiday ? `<div class="closed">${esc(d.holiday.label.split(' (')[0])}</div>` : ''}`;
      if (!isAdmin() || d.closed || d.date > today) return `<th class="c">${esc(fmtD(d.date))}${extra}</th>`;
      return `<th class="c"><button type="button" class="day" data-act="clinic-day" data-date="${esc(d.date)}">${esc(fmtD(d.date))}</button>${extra}</th>`;
    }).join('');
    const rows = t.rows.map((r) => {
      const cells = dates.map((d) => {
        if (d.closed) return '<td class="cell"><span class="muted">—</span></td>';
        const rec = recsHere.find((x) => x.memberId === r.id && x.date === d.date);
        const p = pend.find((x) => x.memberId === r.id && x.date === d.date);
        const mine = ME.memberId === r.id;
        const there = inClinic(r.id, d.date);
        const can = (isAdmin() || (mine && canSubmit())) && (there || rec);
        let inner;
        if (rec) inner = `<span class="${rec.saw === 'Yes' ? 'yes' : 'no'}">${esc(rec.saw)}</span>`;
        else if (p) inner = `<span class="pend">${esc(p.saw)}?</span>`;
        else if (!there) inner = '<span class="muted" title="Not in this clinic that day">—</span>';
        else inner = can ? '<span>+</span>' : '<span class="muted">·</span>';
        if (can && !p && !(rec && !isAdmin())) return `<td class="cell"><button type="button" data-act="cell" data-member="${esc(r.id)}" data-date="${esc(d.date)}" aria-label="${esc(mname(r.id))} ${esc(fmtD(d.date))}">${inner}</button></td>`;
        return `<td class="cell">${inner}</td>`;
      }).join('');
      const isNext = t.next.slice(0, slots).some((x) => x.id === r.id);
      return `<tr class="${isNext ? 'is-next' : ''}"><td class="n">${r.i + 1}</td><td>${whoHTML(r.id, isNext)}${!r.cont ? ' <span class="pill info">new</span>' : ''}</td><td class="n">${r.prev}</td><td class="n"><b>${r.cur}</b></td><td class="tot">${r.total}</td>${cells}</tr>`;
    }).join('');
    html += `<div class="tw"><table class="t"><thead><tr><th class="c">Order</th><th>Resident</th><th class="c">Previous months</th><th class="c">This month</th><th class="c">Total</th>${headCells}</tr></thead><tbody>${rows}</tbody></table></div>`;
    html += isAdmin() ? '<p class="small muted">Click a date to mark that clinic. Mark unanswered as No fills past days that nobody answered, and leaves Yes, No, and anything still waiting as they are.</p>' : '';
    return html;
  }

  // ---------------------------------------------------------------- consult call
  function pageOncall() {
    const t = todayISO();
    const ws = oncallSorted();
    const tools = isAdmin() ? btn('oncall-add', 'Add week', '', 'primary') : '';
    let html = head('Consultation Calls', '', tools) + relatedBar('oncall');
    if (!ws.length) return html + emptyBox('No weeks yet', isAdmin() ? 'Add the first week.' : '');
    let cur = '';
    const rows = ws.map((w) => {
      const mth = monthOf(w.from);
      const sub = mth !== cur ? `<tr class="sub"><td colspan="${isAdmin() ? 6 : 5}">${esc(fmtMonth(mth))}</td></tr>` : '';
      cur = mth;
      const now = w.from <= t && t <= w.to;
      const m = MI[w.memberId];
      return `${sub}<tr class="${now ? 'now' : ''}"><td class="num">${esc(fmtDY(w.from))} – ${esc(fmtD(w.to))}${now ? ' <span class="pill turn">this week</span>' : ''}</td><td>${whoHTML(w.memberId, now)}</td><td>${phoneHTML(m && m.phone)}</td><td class="small muted">${esc(w.note || '')}</td><td class="small">${ME.memberId && w.memberId === ME.memberId ? '<span class="pill info">you</span>' : ''}</td>${isAdmin() ? `<td class="acts">${btn('oncall-edit', 'Edit', `data-id="${esc(w.id)}"`, 'sm ghost')}${btn('oncall-del', 'Delete', `data-id="${esc(w.id)}"`, 'sm danger')}</td>` : ''}</tr>`;
    }).join('');
    html += `<div class="tw"><table class="t"><thead><tr><th>Week</th><th>On call</th><th>Phone</th><th>Notes</th><th></th>${isAdmin() ? '<th></th>' : ''}</tr></thead><tbody>${rows}</tbody></table></div>`;
    const counts = {};
    ws.forEach((w) => { counts[w.memberId] = (counts[w.memberId] || 0) + 1; });
    html += `<section class="panel"><h2>Weeks per person</h2><div class="chipline">${sortMembers(Object.keys(counts)).map((id) => `<span class="entry">${esc(mname(id))} <b class="num">${counts[id]}</b></span>`).join('')}</div></section>`;
    return html;
  }

  // ---------------------------------------------------------------- Monday activities
  function slidesCell(p) {
    const can = canEditSlides(p) && !!S.uploadPresFile;
    if (p.filePath) {
      const open = `<button type="button" class="entry" data-act="pres-file-open" data-id="${esc(p.id)}">${esc(p.fileName || 'Open the slides')}</button>`;
      const edit = can ? btn('pres-file', 'Replace', `data-id="${esc(p.id)}"`, 'sm ghost') + btn('pres-file-del', 'Remove', `data-id="${esc(p.id)}"`, 'sm ghost') : '';
      return `<div class="chipline">${open}${edit}</div>`;
    }
    return can ? btn('pres-file', 'Upload slides', `data-id="${esc(p.id)}"`, 'sm') : '<span class="muted">—</span>';
  }
  // The department works in Riyadh time, so "today" and every printed time use it.
  const RIYADH = 'Asia/Riyadh';
  function presToday() {
    try {
      const f = new Intl.DateTimeFormat('en-CA', { timeZone: RIYADH, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
      if (isISODate(f)) return f;
    } catch { /* fall back to the device date */ }
    return todayISO();
  }
  function presStamp() {
    try {
      const parts = {};
      new Intl.DateTimeFormat('en-GB', { timeZone: RIYADH, weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
        .formatToParts(new Date()).forEach((x) => { parts[x.type] = x.value; });
      return `${parts.weekday} ${parts.day} ${parts.month} ${parts.year}, ${parts.hour}:${parts.minute}`;
    } catch { return ''; }
  }
  const mondayOnOrAfter = (d) => addDays(d, (1 - dowOf(d) + 7) % 7);
  const PRES_VIEWS = [['upcoming', 'Upcoming'], ['past', 'Past'], ['all', 'All']];
  const presView = () => (PRES_VIEWS.some((v) => v[0] === UI.presView) ? UI.presView : 'upcoming');
  const presInView = (p, view, today) => view === 'all' || (view === 'past' ? String(p.date) < today : String(p.date) >= today);
  const presVisible = () => { const t = presToday(); const v = presView(); return presSorted().filter((p) => presInView(p, v, t)); };
  // The next day, today or later, that holds a real activity (a "No activity" record does not count).
  function presNextDate(from) {
    const hit = presSorted().find((p) => String(p.date) >= from && p.kind !== 'none');
    return hit ? hit.date : '';
  }
  function presMonths() {
    const set = new Set((D.pres || []).map((p) => monthOf(p.date)).filter(Boolean));
    set.add(monthOf(presToday()));
    return [...set].sort();
  }
  // What the print sheet holds. One function decides it, for the dialog preview and for the sheet.
  function presPick(sel) {
    const today = presToday();
    const all = presSorted();
    const out = { list: [], title: '', sessions: [], empty: '', multi: false };
    const day = (d) => all.filter((p) => p.date === d);
    if (sel.scope === 'screen') {
      const v = presView();
      out.list = presVisible();
      out.title = { upcoming: `Upcoming activities, from ${fmtLong(today)}`, past: `Past activities, before ${fmtLong(today)}`, all: 'All activities' }[v];
      out.empty = v === 'upcoming' ? 'No activity is scheduled from today on.' : (v === 'past' ? 'No activity is dated before today.' : 'No activity has been added yet.');
      out.multi = true;
    } else if (sel.scope === 'month') {
      const m = /^\d{4}-\d{2}$/.test(sel.month || '') ? sel.month : '';
      out.title = m ? fmtMonth(m) : '';
      out.list = m ? all.filter((p) => monthOf(p.date) === m) : [];
      out.empty = m ? `Nothing is scheduled in ${fmtMonth(m)}.` : 'Choose a month.';
      out.multi = true;
    } else if (sel.scope === 'range') {
      if (!isISODate(sel.from) || !isISODate(sel.to)) out.empty = 'Choose a start date and an end date.';
      else if (sel.to < sel.from) out.empty = 'The end date is before the start date.';
      else {
        out.list = all.filter((p) => p.date >= sel.from && p.date <= sel.to);
        out.title = `${fmtLong(sel.from)} to ${fmtLong(sel.to)}`;
        out.empty = `Nothing is scheduled from ${fmtLong(sel.from)} to ${fmtLong(sel.to)}.`;
      }
      out.multi = true;
    } else {
      const d = sel.scope === 'next' ? presNextDate(today) : sel.date;
      if (!isISODate(d)) out.empty = sel.scope === 'next' ? 'No upcoming Monday has an activity yet. Pick a date, a month or a range instead.' : 'Choose a date.';
      else {
        out.title = fmtLong(d);
        out.sessions = day(d);
        out.list = out.sessions;
        out.empty = `Nothing is scheduled on ${fmtLong(d)}.`;
        if (sel.session && out.sessions.length > 1) {
          const one = out.sessions.find((p) => p.id === sel.session);
          if (one) out.list = [one];
        }
      }
    }
    return out;
  }
  const presPrintTime = (p) => (p.startTime ? `${p.startTime}${p.endTime ? ' – ' + p.endTime : ''}` : '—');
  function presPrintWho(p) {
    const m = hasSpeaker(p) && p.memberId ? MI[p.memberId] : null;
    return m && m.name ? `${m.name}${m.level ? ` (${m.level})` : ''}` : '—';
  }
  function presPrintHtml(pick, oneDay) {
    const cols = 6;
    let curM = '';
    const rows = pick.list.map((p) => {
      let pre = '';
      const mth = monthOf(p.date);
      if (!oneDay && mth !== curM) { pre = `<tr class="pp-month"><td colspan="${cols}">${esc(fmtMonth(mth))}</td></tr>`; curM = mth; }
      const none = p.kind === 'none';
      const note = p.note ? esc(p.note) : '';
      const status = none ? `<b>No activity</b>${note ? ' · ' + note : ''}` : (note || '—');
      return `${pre}<tr class="${none ? 'pp-none' : ''}"><td class="pp-date">${esc(fmtLong(p.date))}</td><td class="pp-time">${esc(presPrintTime(p))}</td><td>${esc(presKind(p.kind))}</td><td>${p.topic ? esc(p.topic) : '—'}</td><td>${esc(presPrintWho(p))}</td><td>${status}</td></tr>`;
    }).join('');
    const n = pick.list.length;
    const count = `${n} ${n === 1 ? 'session' : 'sessions'}${oneDay && pick.sessions.length > n ? ` (1 of ${pick.sessions.length} that day)` : ''}`;
    return `<header class="pp-head"><div class="pp-brand">KKUH CAP</div><h1>Monday activities</h1><p class="pp-period">${esc(pick.title)} · ${esc(count)}</p><p class="pp-meta">All times are Asia/Riyadh (UTC+3). Printed ${esc(presStamp())}.</p></header>`
      + `<table class="pp-table"><thead><tr><th>Date</th><th>Time</th><th>Activity</th><th>Topic</th><th>Presenter</th><th>Venue / note</th></tr></thead><tbody>${rows}</tbody></table>`
      + '<p class="pp-foot">A dash means nothing is recorded. “No activity” marks a Monday recorded as having none. Slides and attachments are not included.</p>';
  }
  function presPrintClear() {
    const el = document.getElementById('pres-print');
    if (el) el.remove();
    document.body.classList.remove('printing-pres');
    if (UI.presPrintTitle != null) { document.title = UI.presPrintTitle; UI.presPrintTitle = null; }
  }
  function presPrintNow(pick, oneDay) {
    presPrintClear();
    const el = document.createElement('div');
    el.id = 'pres-print';
    el.className = 'pres-print';
    el.innerHTML = presPrintHtml(pick, oneDay);
    document.body.appendChild(el);
    document.body.classList.add('printing-pres');
    UI.presPrintTitle = document.title;
    const first = pick.list[0] ? pick.list[0].date : '';
    document.title = `KKUH CAP Monday activities ${first}${pick.list.length > 1 && pick.list[pick.list.length - 1].date !== first ? ' to ' + pick.list[pick.list.length - 1].date : ''}`;
    window.print();
  }
  function presPrintForm() {
    const form = document.getElementById('mform');
    if (!form) return null;
    const v = formValues(form);
    return { scope: v.scope || 'next', date: v.date || '', month: v.month || '', from: v.from || '', to: v.to || '', session: v.session || '' };
  }
  function paintPresPrint() {
    const sel = presPrintForm();
    if (!sel) return;
    const pick = presPick(sel);
    const oneDay = sel.scope === 'next' || sel.scope === 'monday';
    const pickAll = presPick(Object.assign({}, sel, { session: '' }));
    const sessField = document.getElementById('pp-session-field');
    const sessSel = document.getElementById('f-session');
    if (sessField && sessSel) {
      const many = oneDay && pickAll.sessions.length > 1;
      sessField.hidden = !many;
      const want = many ? sel.session : '';
      sessSel.innerHTML = `<option value="">All ${pickAll.sessions.length} sessions</option>` + pickAll.sessions.map((p) => `<option value="${esc(p.id)}" ${p.id === want ? 'selected' : ''}>${esc(`${presPrintTime(p)} · ${presKind(p.kind)}${p.topic ? ' · ' + p.topic : ''}`)}</option>`).join('');
    }
    const note = document.getElementById('pp-preview');
    const submit = document.querySelector('#mform button[type=submit]');
    if (!note) return;
    if (!pick.list.length) {
      note.className = 'note warn';
      note.textContent = `Nothing to print. ${pick.empty}`;
    } else {
      note.className = 'note';
      const n = pick.list.length;
      note.textContent = `You will print: ${pick.title} · ${n} ${n === 1 ? 'session' : 'sessions'} · Riyadh time, A4.`;
    }
    if (submit) submit.disabled = !pick.list.length;
  }
  function openPresPrint() {
    const t = presToday();
    const next = presNextDate(t);
    const defScope = next ? 'next' : 'screen';
    const months = presMonths();
    const defMonth = next ? monthOf(next) : monthOf(t);
    const radio = (v, label, extra = '') => `<div class="pp-opt"><label><input type="radio" name="scope" value="${v}" data-change="pres-print-preview" ${defScope === v ? 'checked' : ''}>${label}</label>${extra}</div>`;
    const view = PRES_VIEWS.find((x) => x[0] === presView())[1];
    openModal('Print / Save as PDF', [
      '<fieldset class="pp-scope" style="border:0;padding:0;margin:0"><legend class="lab" style="font-size:13px;font-weight:700;margin-bottom:4px">What to print</legend>'
        + radio('next', `Next Monday with an activity${next ? ` <span class="muted">(${esc(fmtLong(next))})</span>` : ' <span class="muted">(none yet)</span>'}`)
        + radio('monday', 'A selected Monday', `<input class="inp" id="f-date" name="date" type="date" value="${esc(next || mondayOnOrAfter(t))}" aria-label="Date" data-change="pres-print-preview">`)
        + radio('month', 'A selected month', `<select class="inp" id="f-month" name="month" aria-label="Month" data-change="pres-print-preview">${months.map((m) => `<option value="${m}" ${m === defMonth ? 'selected' : ''}>${esc(fmtMonth(m))}</option>`).join('')}</select>`)
        + radio('range', 'A date range', `<span class="pp-range"><input class="inp" id="f-from" name="from" type="date" value="${esc(next || mondayOnOrAfter(t))}" aria-label="From" data-change="pres-print-preview"><span aria-hidden="true">to</span><input class="inp" id="f-to" name="to" type="date" value="${esc(addDays(next || mondayOnOrAfter(t), 28))}" aria-label="To" data-change="pres-print-preview"></span>`)
        + radio('screen', `The list on screen <span class="muted">(${esc(view)})</span>`)
        + '</fieldset>',
      '<div class="field" id="pp-session-field" hidden><label for="f-session">Which sessions that day</label><select id="f-session" name="session" data-change="pres-print-preview"></select></div>',
      '<p class="note" id="pp-preview"></p>',
      '<p class="small muted" style="margin:0">The sheet shows date, time (Riyadh), activity, topic, presenter and any venue or note. It leaves out slides, attachment links and controls.</p>',
    ].join(''), {
      wide: true,
      submitLabel: 'Print / Save as PDF',
      onSubmit: async () => {
        const sel = presPrintForm();
        const pick = presPick(sel);
        if (!pick.list.length) throw new Error(pick.empty);
        presPrintNow(pick, sel.scope === 'next' || sel.scope === 'monday');
      },
    });
    paintPresPrint();
  }
  // One labelled Actions menu per row (admin only). It opens in place, so the table never clips it.
  function presActions(p) {
    if (!isAdmin()) return '';
    const swapAct = S && S.swapPres ? btn('pres-swap', 'Swap', `data-id="${esc(p.id)}"`, 'sm ghost') : '';
    const label = `Actions for ${presKind(p.kind)} on ${fmtLong(p.date)}`;
    return `<details class="acts-menu"><summary class="btn sm ghost" aria-label="${esc(label)}">Actions</summary><div class="menu-list">${btn('pres-edit', 'Edit', `data-id="${esc(p.id)}"`, 'sm ghost')}${swapAct}${btn('pres-del', 'Delete', `data-id="${esc(p.id)}"`, 'sm danger')}</div></details>`;
  }
  function manualLib() {
    if (!window.ManualReminder) throw new Error('The reminder form script did not load.');
    return window.ManualReminder;
  }
  function manualUpcoming() {
    return manualLib().upcomingPresentations(D.pres || [], presToday());
  }
  function manualRosterIds() {
    return rosterOf(monthOf(presToday()));
  }
  function readManualAudience(form) {
    const on = (name) => !!(form && form.querySelector(`input[name="${name}"]`) && form.querySelector(`input[name="${name}"]`).checked);
    return {
      presenter: on('presenter'),
      supervisor: on('supervisor'),
      residents: on('residents'),
      consultants: on('consultants'),
      everyone: on('everyone'),
    };
  }
  function localManualPreview(pres, audience) {
    const lib = manualLib();
    return lib.resolveRecipients({
      members: D.members || [],
      presentation: pres,
      audience,
      today: presToday(),
      rosterIds: manualRosterIds(),
      rosterMonthsExist: monthsList().length > 0,
    });
  }
  function manualPeopleHtml(preview) {
    const rec = (preview && preview.recipients) || [];
    const skip = (preview && preview.skipped) || [];
    const names = rec.length
      ? `<ul class="manual-people">${rec.map((r) => `<li>${esc(r.name)}</li>`).join('')}</ul>`
      : '<p class="small muted" style="margin:0">Nobody with an email is in this choice.</p>';
    const skipped = skip.length
      ? `<p class="small manual-skip"><b>Skipped, no email:</b> ${skip.map((r) => esc(r.name)).join(', ')}</p>`
      : '';
    return `<p style="margin:0"><b>${rec.length}</b> ${rec.length === 1 ? 'person' : 'people'} will receive this.</p>${names}${skipped}`;
  }
  function manualTemplateBook() {
    return manualLib().readTemplates(cfg().reminderTemplates);
  }
  function chosenManualTemplate() {
    const lib = manualLib();
    const book = manualTemplateBook();
    const form = document.getElementById('mform');
    const picked = form && form.templateId ? form.templateId.value : (UI.manualReminder && UI.manualReminder.templateId);
    return lib.templateById(book, picked || book.defaultId);
  }
  function fillManualDefaults(pres) {
    const lib = manualLib();
    const name = pres && pres.memberId ? mname(pres.memberId) : '';
    const template = chosenManualTemplate();
    const subject = document.getElementById('f-subject');
    const message = document.getElementById('f-message');
    if (subject) subject.value = lib.defaultSubject(pres, name, template);
    if (message) message.value = lib.defaultMessage(pres, name, template);
    if (UI.manualReminder) {
      UI.manualReminder.editedSubject = false;
      UI.manualReminder.editedMessage = false;
      UI.manualReminder.templateId = template.id;
    }
  }
  function refreshManualField(pres, field) {
    const lib = manualLib();
    const name = pres && pres.memberId ? mname(pres.memberId) : '';
    const template = chosenManualTemplate();
    if (field === 'subject') {
      const subject = document.getElementById('f-subject');
      if (subject) subject.value = lib.defaultSubject(pres, name, template);
      if (UI.manualReminder) UI.manualReminder.editedSubject = false;
    }
    if (field === 'message') {
      const message = document.getElementById('f-message');
      if (message) message.value = lib.defaultMessage(pres, name, template);
      if (UI.manualReminder) UI.manualReminder.editedMessage = false;
    }
  }
  function paintManualCopyPreview(preview) {
    const lib = manualLib();
    const form = document.getElementById('mform');
    const box = document.getElementById('mr-preview');
    const warn = document.getElementById('mr-typo');
    if (!form) return;
    const subject = form.subject ? form.subject.value : '';
    const message = form.message ? form.message.value : '';
    const unknown = lib.unknownPlaceholders(subject + '\n' + message);
    if (warn) {
      warn.hidden = !unknown.length;
      warn.textContent = unknown.length
        ? 'This text has bracketed words that are not placeholders: ' + unknown.join(', ') + '. They will be sent as written.'
        : '';
    }
    if (!box) return;
    const rec = preview && preview.recipients && preview.recipients[0];
    if (!rec) {
      box.hidden = true;
      box.textContent = '';
      return;
    }
    const presId = form.presId ? form.presId.value : '';
    const pres = (D.pres || []).find((p) => p.id === presId) || null;
    const presenterName = pres && pres.memberId ? mname(pres.memberId) : '';
    const presenter = (D.members || []).find((m) => m.id === (pres && pres.memberId));
    const role = rec.role || lib.roleWording(
      (D.members || []).find((m) => m.id === rec.id) || rec,
      pres && pres.memberId,
      presenter && presenter.supervisorId
    );
    const values = {
      name: rec.name,
      role: role,
      presenter: presenterName,
      date: lib.reminderDate(pres && pres.date),
      time: lib.reminderTime(pres && pres.startTime),
    };
    const filledSubject = lib.fillReminderText(subject, values);
    const filledMessage = lib.fillReminderText(message, values);
    box.hidden = false;
    box.innerHTML = `<p class="small" style="margin:0 0 6px"><b>Preview for ${esc(rec.name)}</b></p><p class="small" style="margin:0 0 6px">${esc(filledSubject)}</p><div class="manual-preview-body">${esc(filledMessage).replace(/\n/g, '<br>')}</div>`;
  }
  function paintManualStaleNote() {
    const note = document.getElementById('mr-stale');
    if (!note || !UI.manualReminder) return;
    const text = manualLib().staleTextNote(UI.manualReminder.editedSubject, UI.manualReminder.editedMessage, UI.manualReminder.staleReason);
    const show = !!(UI.manualReminder.staleText && text);
    note.hidden = !show;
    note.textContent = show ? text : '';
  }
  function resetManualReminderText() {
    const form = document.getElementById('mform');
    if (!form || !UI.manualReminder) return;
    const pres = (D.pres || []).find((p) => p.id === (form.presId && form.presId.value));
    fillManualDefaults(pres);
    UI.manualReminder.staleText = false;
    UI.manualReminder.staleReason = '';
    paintManualStaleNote();
    paintManualCopyPreview(UI.manualReminder.lastPreview);
  }
  function markManualReminderEdited(el) {
    if (!UI.manualReminder || !el) return;
    if (el.name === 'subject') UI.manualReminder.editedSubject = true;
    if (el.name === 'message') UI.manualReminder.editedMessage = true;
  }
  async function paintManualReminder() {
    const form = document.getElementById('mform');
    if (!form || !UI.manualReminder) return;
    const lib = manualLib();
    const presId = form.presId ? form.presId.value : '';
    const pres = (D.pres || []).find((p) => p.id === presId) || null;
    const templateId = form.templateId ? form.templateId.value : (UI.manualReminder.templateId || '');
    const presChanged = UI.manualReminder.presId !== presId;
    const templateChanged = !!(templateId && UI.manualReminder.templateId !== templateId);
    if (presChanged || templateChanged) {
      UI.manualReminder.presId = presId;
      if (templateId) UI.manualReminder.templateId = templateId;
      const kept = !!(UI.manualReminder.editedSubject || UI.manualReminder.editedMessage);
      if (lib.fieldNeedsRefresh(UI.manualReminder.editedSubject)) refreshManualField(pres, 'subject');
      if (lib.fieldNeedsRefresh(UI.manualReminder.editedMessage)) refreshManualField(pres, 'message');
      UI.manualReminder.staleText = kept;
      UI.manualReminder.staleReason = kept ? (presChanged ? 'presentation' : 'template') : '';
    }
    paintManualStaleNote();
    const supervisor = lib.supervisorState(pres, D.members || [], presToday(), manualRosterIds(), monthsList().length > 0);
    const box = form.querySelector('input[name="supervisor"]');
    const reason = document.getElementById('mr-sup-reason');
    if (box) {
      box.disabled = !supervisor.enabled;
      if (!supervisor.enabled) box.checked = false;
    }
    if (reason) reason.textContent = supervisor.enabled ? '' : supervisor.reason;
    const audience = readManualAudience(form);
    const seq = (UI.manualReminder.previewSeq || 0) + 1;
    UI.manualReminder.previewSeq = seq;
    UI.manualReminder.previewLoading = true;
    UI.manualReminder.previewError = '';
    const submitNow = form.querySelector('button[type=submit]');
    if (submitNow) submitNow.disabled = true;
    let preview = localManualPreview(pres, audience);
    let note = '';
    let previewOk = false;
    if (S && S.manualReminderPreview && pres && lib.audienceChosen(audience)) {
      try {
        const remote = await S.manualReminderPreview(Object.assign({ presId }, audience));
        if (!lib.previewIsCurrent(seq, UI.manualReminder.previewSeq)) return;
        if (remote && Array.isArray(remote.recipients)) {
          preview = remote;
          const oldDb = lib.oldDatabaseMessage(remote);
          if (oldDb) {
            note = oldDb;
            previewOk = false;
          } else {
            previewOk = true;
          }
          UI.manualReminder.testMode = !!remote.testMode;
        }
      } catch (err) {
        if (!lib.previewIsCurrent(seq, UI.manualReminder.previewSeq)) return;
        note = lib.missingRpcMessage(err) || 'The recipient list could not be loaded. Try again.';
      }
    } else if (!lib.previewIsCurrent(seq, UI.manualReminder.previewSeq)) {
      return;
    }
    UI.manualReminder.previewLoading = false;
    UI.manualReminder.previewError = note;
    UI.manualReminder.lastPreview = previewOk ? preview : null;
    const people = document.getElementById('mr-people');
    if (people) people.innerHTML = previewOk || !note ? manualPeopleHtml(preview) : '';
    const testNote = document.getElementById('mr-test');
    if (testNote) {
      const testOn = UI.manualReminder.testMode === true;
      testNote.hidden = !testOn;
      testNote.textContent = testOn
        ? 'Test mode is on. Only the admin receives a [TEST] copy. Nobody else is emailed.'
        : '';
    }
    const missing = document.getElementById('mr-missing');
    if (missing) {
      missing.hidden = !note;
      missing.textContent = note;
    }
    const submit = form.querySelector('button[type=submit]');
    if (submit) {
      const testOn = UI.manualReminder.testMode === true;
      submit.textContent = lib.sendButtonLabel(preview.count || 0, testOn);
      submit.disabled = UI.manualReminder.previewLoading || !!note || !previewOk
        || !pres || !lib.audienceChosen(audience) || !((preview.count || 0) > 0);
    }
    paintManualCopyPreview(previewOk ? preview : null);
  }
  function sleepMs(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }
  async function waitForManualMail(sendId, submit) {
    const lib = manualLib();
    const started = Date.now();
    let status = await S.manualReminderStatus(sendId);
    while ((Number(status && status.pending) || 0) > 0 && Date.now() - started < lib.pendingWaitMs) {
      if (submit) submit.textContent = lib.progressLabel(status.handled || 0, status.total || 0);
      await sleepMs(lib.pendingPollMs);
      status = await S.manualReminderStatus(sendId);
    }
    return status;
  }
  function setManualReminderLocked(locked) {
    const form = document.getElementById('mform');
    if (!form) return;
    form.querySelectorAll('select, input, textarea').forEach((el) => { el.disabled = !!locked; });
    const reset = document.querySelector('[data-act="pres-remind-reset"]');
    if (reset) reset.disabled = !!locked;
    const cancel = form.querySelector('[data-act="close-modal"]');
    if (cancel) cancel.disabled = !!locked;
  }
  function showManualKeepOpen(on) {
    const note = document.getElementById('mr-keep');
    if (!note) return;
    note.hidden = !on;
    note.textContent = on ? 'Keep this window open until it finishes.' : '';
  }
  function startNewManualReminder() {
    if (manualSendRunning()) return;
    const presId = UI.manualReminder && UI.manualReminder.presId;
    UI.manualSendRun = null;
    openManualReminder(presId || '');
  }
  async function runManualReminderSend(args, state) {
    const lib = manualLib();
    const form = document.getElementById('mform');
    const submit = form && form.querySelector('button[type=submit]');
    UI.manualSendRun = { running: true, sendId: args.sendId, args, state };
    state.sending = true;
    setManualReminderLocked(true);
    showManualKeepOpen(true);
    try {
      let result = null;
      do {
        result = await S.manualReminderSend(args);
        if (submit) submit.textContent = lib.progressLabel(result.handled || 0, result.total || 0);
        await waitForManualMail(args.sendId, submit);
      } while ((Number(result && result.remaining) || 0) > 0);
      const status = await waitForManualMail(args.sendId, submit);
      UI.manualSendRun = { running: false, sendId: args.sendId, args, state, partial: false };
      state.sending = false;
      return lib.resultMessage(status);
    } catch (err) {
      state.sending = false;
      let stored = false;
      try {
        const status = await S.manualReminderStatus(args.sendId);
        stored = !!(status && status.stored);
      } catch { stored = false; }
      UI.manualSendRun = { running: false, sendId: args.sendId, args, state, partial: stored };
      showManualKeepOpen(false);
      if (stored) {
        state.locked = true;
        state.continueArgs = args;
        setManualReminderLocked(true);
        const cancel = document.querySelector('#mform [data-act="close-modal"]');
        if (cancel) cancel.disabled = false;
        if (submit) {
          submit.disabled = false;
          submit.textContent = 'Continue sending';
        }
        const extra = document.querySelector('#mform .actions');
        if (extra && !document.querySelector('[data-act="pres-remind-new"]')) {
          extra.insertAdjacentHTML('afterbegin', '<button type="button" class="btn ghost" data-act="pres-remind-new">Start a new reminder</button>');
        }
      } else {
        setManualReminderLocked(false);
      }
      const missing = lib.missingRpcMessage(err);
      throw new Error(missing || friendly(err));
    }
  }
  function openManualReminder(presId) {
    if (!isAdmin()) return;
    if (manualSendRunning()) {
      toast('A reminder is already being sent. Keep this window open until it finishes.', true);
      return;
    }
    const lib = manualLib();
    const list = manualUpcoming();
    if (!list.length) { toast('There is no upcoming talk or course to remind people about.', true); return; }
    const chosen = list.find((p) => p.id === presId) || list[0];
    UI.manualReminder = {
      presId: chosen.id,
      sendId: uuid(),
      editedSubject: false,
      editedMessage: false,
      templateId: manualTemplateBook().defaultId,
      sending: false,
      previewSeq: 0,
      previewLoading: true,
      testMode: null,
      staleText: false,
      staleReason: '',
    };
    const name = mname(chosen.memberId);
    const book = manualTemplateBook();
    const template = lib.templateById(book, book.defaultId);
    const audience = lib.defaultAudience();
    const checks = [
      ['presenter', 'Presenter', audience.presenter],
      ['supervisor', 'Their supervisor', audience.supervisor],
      ['residents', 'All residents', audience.residents],
      ['consultants', 'All consultants', audience.consultants],
      ['everyone', 'Everyone', audience.everyone],
    ].map(([id, label, on]) => `<label><input type="checkbox" name="${id}" value="1" data-change="pres-remind" ${on ? 'checked' : ''}>${esc(label)}</label>`).join('');
    openModal('Send reminder', [
      F.select('presId', 'Presentation', list.map((p) => [p.id, lib.presentationLabel(p, mname)]), chosen.id, { req: true, change: 'pres-remind' }),
      book.templates.length > 1 ? F.select('templateId', 'Email template', book.templates.map((t) => [t.id, t.name]), template.id, { change: 'pres-remind' }) : '',
      `<fieldset class="field" style="border:0;padding:0;margin:0"><legend class="lab" style="font-size:13px;font-weight:700;margin-bottom:4px">Send to</legend><div class="manual-audience">${checks}<p class="small muted" id="mr-sup-reason" style="margin:0"></p></div></fieldset>`,
      '<div id="mr-people"></div>',
      '<p class="note warn" id="mr-test" hidden></p>',
      '<p class="note warn" id="mr-missing" hidden></p>',
      '<p class="note warn manual-stale" id="mr-stale" hidden></p>',
      '<p class="note warn" id="mr-typo" hidden></p>',
      '<p class="note warn" id="mr-keep" hidden></p>',
      F.text('subject', 'Subject', lib.defaultSubject(chosen, name, template), { req: true, maxlength: 180, input: 'pres-remind-text' }),
      `<div class="field"><label for="f-message">Message</label><textarea id="f-message" name="message" class="manual-message" rows="12" required data-input="pres-remind-text">${esc(lib.defaultMessage(chosen, name, template))}</textarea><span class="hint">[Name] and [Role] are filled in for each person. You can change the text or add to it.</span></div>`,
      '<div class="manual-preview" id="mr-preview" hidden></div>',
    ].join(''), {
      wide: true,
      intro: 'Choose the presentation, who should receive it, and edit the message if you need to.',
      submitLabel: 'Send reminder',
      extra: '<button type="button" class="btn ghost" data-act="pres-remind-reset">Reset to default</button>',
      onSubmit: async () => {
        const state = UI.manualReminder;
        if (!state || state.sending || manualSendRunning()) throw new Error('This reminder is already being sent.');
        if (state.locked && state.continueArgs) return runManualReminderSend(state.continueArgs, state);
        if (state.previewLoading || state.previewError) throw new Error('Wait for the recipient list before sending.');
        if (state.testMode == null) throw new Error('Wait for the recipient list before sending.');
        if (state.previewError) throw new Error(state.previewError);
        const form = document.getElementById('mform');
        const v = formValues(form);
        const audienceNow = readManualAudience(form);
        if (!v.presId) throw new Error('Choose a presentation.');
        if (!lib.audienceChosen(audienceNow)) throw new Error('Choose who should receive the reminder.');
        if (!v.subject) throw new Error('Write a subject.');
        if (!v.message) throw new Error('Write a message.');
        if (!S || !S.manualReminderSend || !S.manualReminderStatus) throw new Error('The send reminder database update is not installed yet. Ask for that update before sending.');
        const args = {
          presId: v.presId,
          sendId: state.sendId,
          subject: v.subject,
          message: v.message,
          testMode: state.testMode === true,
          presenter: audienceNow.presenter,
          supervisor: audienceNow.supervisor,
          residents: audienceNow.residents,
          consultants: audienceNow.consultants,
          everyone: audienceNow.everyone,
        };
        return runManualReminderSend(args, state);
      },
    });
    paintManualReminder();
  }
  function pagePres() {
    const all = presSorted();
    const t = presToday();
    const view = presView();
    const ps = presVisible();
    const swapBtn = isAdmin() && S && S.swapPres && all.length > 1 ? btn('pres-swap', 'Swap two activities', '') : '';
    const printBtn = all.length ? btn('pres-print', 'Print / Save as PDF', '', isAdmin() ? '' : 'primary') : '';
    const remindBtn = isAdmin() ? btn('pres-remind', 'Send reminder', '') : '';
    const tools = `${printBtn}${swapBtn}${remindBtn}${isAdmin() ? btn('pres-add', 'Add an activity', '', 'primary') : ''}`;
    let html = head('Monday activities', '', tools) + relatedBar('pres');
    if (!all.length) return html + emptyBox('Nothing scheduled yet', isAdmin() ? 'Add the first activity.' : '');
    const counts0 = { upcoming: all.filter((p) => presInView(p, 'upcoming', t)).length, past: all.filter((p) => presInView(p, 'past', t)).length, all: all.length };
    const seg = `<div class="seg" role="group" aria-label="Which activities to show">${PRES_VIEWS.map(([k, label]) => `<button type="button" class="btn" data-act="pres-view" data-view="${k}" aria-pressed="${k === view}">${esc(label)} <span class="num">${counts0[k]}</span></button>`).join('')}</div>`;
    const jump = `<div class="row pres-jump"><span class="small muted">Jump to</span>${btn('pres-jump', 'Today', 'data-to="today"', 'sm')}${btn('pres-jump', 'Next Monday', 'data-to="next"', 'sm')}</div>`;
    html += `<div class="pres-bar">${seg}${jump}</div>`;
    if (!ps.length) {
      const msg = view === 'upcoming' ? ['No upcoming activities', 'Nothing is scheduled from today on. Choose Past or All to see earlier ones.'] : ['No past activities', 'Nothing is dated before today. Choose Upcoming or All.'];
      html += emptyBox(msg[0], msg[1]);
    } else {
      const topics = subsOf('topic', 'pending');
      let curM = '', curD = '';
      const rows = ps.map((p) => {
        const mth = monthOf(p.date);
        let pre = '';
        if (mth !== curM) { pre = `<tr class="sub"><td colspan="7">${esc(fmtMonth(mth))}</td></tr>`; curM = mth; curD = ''; }
        const rep = p.date === curD;
        const dateCell = `<td class="num pres-date${rep ? ' rep' : ''}" data-label="Date"><span>${esc(fmtDY(p.date))}</span></td>`;
        curD = p.date;
        const tr = timeRange(p);
        const timeCell = `<td class="num" data-label="Time">${tr ? esc(tr) : '<span class="muted">—</span>'}</td>`;
        const menu = presActions(p);
        if (!hasSpeaker(p)) {
          return `${pre}<tr class="meeting" data-date="${esc(p.date)}">${dateCell}${timeCell}<td colspan="3" data-label="Activity">${esc(presKind(p.kind))}${p.note ? ` — ${esc(p.note)}` : ''}</td><td class="pres-nofile"></td><td class="acts pres-acts">${menu}</td></tr>`;
        }
        const m = MI[p.memberId];
        const pendT = topics.find((s) => s.presId === p.id);
        const mine = ownsPres(p);
        const supv = m && m.grp === 'resident' && m.supervisorId ? `<div class="small muted">Supervisor: ${esc(mname(m.supervisorId))}</div>` : '';
        const topicCell = `${p.topic ? esc(p.topic) : '<span class="muted">Not set yet</span>'}${pendT ? `<div class="small"><span class="pill pending">New topic waiting: ${esc(pendT.topic)}</span></div>` : ''}${p.note ? `<div class="small muted">${esc(p.note)}</div>` : ''}`;
        const residentAct = mine && canSubmit() && !isAdmin() && !pendT && p.date >= t ? btn('topic', p.topic ? 'Change topic' : 'Add my topic', `data-id="${esc(p.id)}"`, 'sm') : '';
        const remindAct = isAdmin() && p.date >= t && p.memberId ? btn('pres-remind', 'Send reminder', `data-id="${esc(p.id)}"`, 'sm') : '';
        return `${pre}<tr class="${mine ? 'now' : ''}" data-date="${esc(p.date)}">${dateCell}${timeCell}<td data-label="Activity">${esc(presKind(p.kind))}</td><td data-label="Presenter">${whoHTML(p.memberId, true)}${supv}</td><td data-label="Topic">${topicCell}</td><td data-label="Slides">${slidesCell(p)}</td><td class="acts pres-acts">${remindAct}${residentAct}${menu}</td></tr>`;
      }).join('');
      html += `<div class="tw"><table class="t pres-t"><thead><tr><th>Date</th><th>Time</th><th>Activity</th><th>Presenter</th><th>Topic</th><th>Slides</th><th><span class="sr">Actions</span></th></tr></thead><tbody>${rows}</tbody></table></div>`;
    }
    const counts = {};
    all.forEach((p) => { if (hasSpeaker(p) && p.memberId) counts[p.memberId] = (counts[p.memberId] || 0) + 1; });
    if (!isRotator()) html += `<section class="panel"><h2>Activities per person</h2><div class="chipline">${sortMembers(Object.keys(counts)).map((id) => `<span class="entry">${esc(mname(id))} <b class="num">${counts[id]}</b></span>`).join('')}</div><p class="small muted" style="margin:10px 0 0">Counts all activities, past and upcoming. Supervisor comes from the Department page (the clinic-schedule supervisor).</p></section>`;
    return html;
  }

  // ---------------------------------------------------------------- leave
  function pageLeave() {
    const m = UI.month;
    const ids = sortMembers(rosterOf(m));
    const max = Number(ST().leaveMax || 2), rare = Number(ST().leaveRare || 3);
    const tools = monthPicker() + (canSubmit() ? btn('add', isAdmin() ? 'Add leave' : 'Request leave', 'data-type="leave"', 'primary') : '');
    let html = head('Leave days', '', tools) + relatedBar('leave');
    const approved = recs('leave');
    const pend = subsOf('leave', 'pending');
    // totals
    html += `<section class="panel"><h2>Total leave days</h2>${ids.length ? `<div class="tw"><table class="t"><thead><tr><th>Resident</th><th class="c">From previous months</th><th class="c">This month</th><th class="c">Total so far</th></tr></thead><tbody>${ids.map((id) => { const sp = leaveSplit(id, m); return `<tr><td>${whoHTML(id)}</td><td class="n">${sp.prev}</td><td class="n"><b>${sp.cur}</b></td><td class="tot">${sp.total}</td></tr>`; }).join('')}</tbody></table></div>` : emptyBox('No residents listed for this month', '')}</section>`;
    // calendar
    const s = mStart(m), e = mEnd(m);
    let cal = DOW.slice(0, 5).map((d) => `<div class="dh">${d}</div>`).join('');
    for (let wk = sundayOf(s); wk <= e; wk = addDays(wk, 7)) {
      for (let i = 0; i < 5; i++) {
        const d = addDays(wk, i);
        if (monthOf(d) !== m) { cal += '<div class="d out"></div>'; continue; }
        const on = approved.filter((r) => r.from <= d && d <= r.to && rosterOf(m).includes(r.memberId));
        const pn = pend.filter((r) => r.from <= d && d <= r.to).length;
        const n = on.length;
        const cls = n >= rare + 1 ? 'lv4' : (n >= rare ? 'lv3' : '');
        const names = on.map((r) => firstName(mname(r.memberId))).join(', ');
        cal += `<div class="d ${cls}" title="${esc(names)}"><span class="dt">${d.slice(8, 10)}/${d.slice(5, 7)}${holidayOn(d) ? ' · holiday' : ''}</span><span class="ct">${n || ''}</span>${n ? `<span class="small">${esc(names)}</span>` : ''}${pn ? `<span class="pd">+${pn} pending</span>` : ''}</div>`;
      }
    }
    html += `<section class="panel"><h2>Residents on leave each working day <span class="muted">orange = ${rare} (rare exception) · red = more than ${rare}</span></h2><div class="cal">${cal}</div></section>`;
    // list
    const inMonth = (r) => r.from <= e && r.to >= s;
    const list = approved.filter(inMonth).map((r) => ({ ...r, status: 'approved' })).concat(pend.filter(inMonth)).sort(byKey('from'));
    html += `<section class="panel"><h2>Leave in ${esc(fmtMonth(m))}</h2>${list.length ? `<div class="list">${list.map((r) => `<div class="item"><div class="main"><div>${whoHTML(r.memberId)} · <span class="num">${esc(fmtDY(r.from))} – ${esc(fmtDY(r.to))}</span></div><div class="small muted">${workdays(r.from, r.to)} working day${workdays(r.from, r.to) === 1 ? '' : 's'} in total · ${esc(r.leaveType || '')}${r.notes ? ' · ' + esc(r.notes) : ''}</div></div><div class="side">${pill(r.status)}${isAdmin() && r.status === 'approved' ? btn('rec', 'Edit', `data-id="${esc(r.id)}"`, 'sm ghost') : ''}</div></div>`).join('')}</div>` : emptyBox('No leave this month', '')}</section>`;
    return html;
  }


  // ---------------------------------------------------------------- department members
  function accountOfMember(id) { return (D.accounts || []).find((a) => a.member_id === id); }
  function memberNameCell(m) {
    const acct = accountOfMember(m.id);
    const lock = acct && acct.locked ? ' <span class="pill rejected">Locked</span>' : '';
    const mail = m.email ? `<div class="small muted">${esc(m.email)}</div>` : '';
    const name = isAdmin()
      ? `<button type="button" class="who-btn" data-act="member-access" data-id="${esc(m.id)}" title="Pages this person can open">${whoHTML(m.id)}</button>`
      : whoHTML(m.id);
    return name + lock + mail;
  }
  function memberActs(m) {
    if (!isAdmin()) return '';
    const acct = accountOfMember(m.id);
    const lock = acct && acct.user_id !== ME.uid ? btn('member-lock', acct.locked ? 'Unlock' : 'Lock', `data-id="${esc(m.id)}" data-lock="${acct.locked ? '0' : '1'}"`, 'sm ghost') : '';
    return `<td class="acts">${btn('member-edit', 'Edit', `data-id="${esc(m.id)}"`, 'sm ghost')}${btn('member-del', 'Delete', `data-id="${esc(m.id)}"`, 'sm danger')}${lock}</td>`;
  }
  function groupTitle(g, label) {
    if (!isAdmin()) return esc(label);
    if (g === 'allied') return esc(label);
    const role = g === 'staff' ? 'cliniccoord' : g;
    return `<button type="button" class="as-title" data-act="access-default" data-grp="${esc(g)}" data-role="${esc(role)}">${esc(label)}</button>`;
  }
  function pagePeople() {
    const q = UI.q.trim().toLowerCase();
    const tools = `<label class="sr" for="psearch">Search</label><input id="psearch" class="inp" type="search" placeholder="Search names" value="${esc(UI.q)}" data-input="q">${isAdmin() ? btn('member-add', 'Add a person', '', 'primary') : ''}`;
    let html = head('Department', isAdmin() ? 'Add or delete a person here. Click a name to change the pages that person can open. Click a group title to change the usual pages for that group. Lock an account when their time with us is finished.' : 'Consultants, fellows, residents, rotators, allied health and coordinators.', tools);
    const match = (m) => !q || [m.name, m.level, m.specialty, m.phone, m.email].join(' ').toLowerCase().includes(q);
    GROUPS.forEach(([g, label]) => {
      const list = sortMembers((D.members || []).filter((m) => m.grp === g && match(m)).map((m) => m.id)).map((id) => MI[id]);
      if (!list.length && !isAdmin()) return;
      let cols, row;
      if (g === 'consultant') { cols = ['Name', 'Phone']; row = (m) => [memberNameCell(m), phoneHTML(m.phone)]; }
      else if (g === 'fellow') { cols = ['Name', 'Level', 'Phone']; row = (m) => [memberNameCell(m), esc(m.level || ''), phoneHTML(m.phone)]; }
      else if (g === 'resident') { cols = ['Name', 'Level', 'Phone', 'Supervisor', 'With us']; row = (m) => [memberNameCell(m) + (m.notes ? `<div class="small muted">${esc(m.notes)}</div>` : ''), esc(m.level || ''), phoneHTML(m.phone), m.supervisorId ? esc(mname(m.supervisorId)) : '<span class="muted">Not assigned yet</span>', esc(withUs(m))]; }
      else if (g === 'allied') { cols = ['Name', 'Role', 'When and where']; row = (m) => [memberNameCell(m), esc(m.specialty || m.level || ''), m.notes ? esc(m.notes) : '<span class="muted">—</span>']; }
      else if (g === 'staff') { cols = ['Name', 'Role']; row = (m) => [memberNameCell(m), esc(m.level || m.specialty || '')]; }
      else { cols = ['Name', 'Level', 'Specialty', 'Dates', 'Phone']; row = (m) => [memberNameCell(m) + (m.notes ? `<div class="small muted">${esc(m.notes)}</div>` : ''), esc(m.level || ''), m.specialty ? esc(m.specialty) : '<span class="muted">—</span>', esc(dateRange(m.from, m.to)), phoneHTML(m.phone)]; }
      const memberTable = (rows) => `<div class="tw"><table class="t"><thead><tr>${cols.map((c) => `<th>${c}</th>`).join('')}${isAdmin() ? '<th></th>' : ''}</tr></thead><tbody>${rows.map((m) => `<tr>${row(m).map((c) => `<td>${c}</td>`).join('')}${memberActs(m)}</tr>`).join('')}</tbody></table></div>`;
      const current = list.filter((m) => !rotationEnded(m));
      const ended = list.filter((m) => rotationEnded(m));
      if (!current.length && !ended.length) {
        html += `<section class="panel"><h2>${groupTitle(g, label)} <span class="muted">0</span></h2>${emptyBox('No one in this group', '')}</section>`;
        return;
      }
      const endedBlock = ended.length ? `<details class="ended-rot"${q ? ' open' : ''}><summary>Rotation ended <span class="muted">${ended.length}</span></summary>${memberTable(ended)}</details>` : '';
      html += `<section class="panel"><h2>${groupTitle(g, label)} <span class="muted">${current.length}</span></h2>${current.length ? memberTable(current) : '<p class="muted">No one currently in this group.</p>'}${endedBlock}</section>`;
    });
    if (!(D.members || []).length && !isAdmin()) html += emptyBox('No members yet', '');
    return html;
  }
  function withUs(m) {
    const ms = monthsList().filter((x) => rosterOf(x).includes(m.id));
    if (!ms.length) return dateRange(m.from, m.to) || '—';
    return ms.length === 1 ? fmtMonth(ms[0]) : `${fmtMonth(ms[0]).slice(0, 3)} ${ms[0].slice(0, 4)} – ${fmtMonth(ms[ms.length - 1]).slice(0, 3)} ${ms[ms.length - 1].slice(0, 4)}`;
  }
  const dateRange = (a, b) => (a || b) ? `${a ? fmtDY(a) : '…'} – ${b ? fmtDY(b) : '…'}` : '';
  function syncNewMemberForm() {
    const grp = (document.getElementById('f-grp') || {}).value || '';
    const staff = (document.getElementById('f-staffRole') || {}).value || '';
    const on = checklistPages(roleForGroup(grp, staff));
    document.querySelectorAll('#access-boxes input').forEach((box) => { box.checked = on.indexOf(box.value) >= 0; });
    const show = SCHEDULE_GRPS.indexOf(grp) >= 0;
    const clinics = document.getElementById('member-clinics');
    const turns = document.getElementById('member-turns');
    const staffBox = document.getElementById('member-staff');
    if (clinics) clinics.hidden = !show;
    if (turns) turns.hidden = !show;
    if (staffBox) staffBox.hidden = grp !== 'staff';
  }

  // ---------------------------------------------------------------- monthly rosters
  function pageRosters() {
    const ms = monthsList();
    const res = residentsAll();
    const tools = isAdmin() ? btn('month-add', 'Add next month', '', 'primary') : '';
    let html = head('Monthly rosters', 'Which psychiatry residents (R3 & R4) are with us each month. Every tracker lists the residents of that month.', tools);
    if (!res.length) return html + emptyBox('No psychiatry residents yet', isAdmin() ? 'Add them on the Department page first.' : '');
    if (!ms.length) return html + emptyBox('No months yet', isAdmin() ? 'Add the first month.' : '');
    const headCells = ms.map((m) => `<th class="c">${esc(fmtMonth(m).slice(0, 3))} ${m.slice(2, 4)}${isAdmin() ? `<div>${btn('month-del', 'Remove', `data-m="${m}"`, 'sm ghost')}</div>` : ''}</th>`).join('');
    const rows = res.map((id) => `<tr><td>${whoHTML(id)}</td>${ms.map((m) => {
      const on = rosterOf(m).includes(id);
      return `<td class="c">${isAdmin() ? `<input type="checkbox" aria-label="${esc(MI[id].name)} in ${esc(fmtMonth(m))}" data-change="roster" data-m="${m}" data-id="${esc(id)}" ${on ? 'checked' : ''}>` : (on ? '✓' : '<span class="muted">·</span>')}</td>`;
    }).join('')}</tr>`).join('');
    const totals = `<tr class="sub"><td>Residents</td>${ms.map((m) => `<td class="c">${rosterOf(m).length}</td>`).join('')}</tr>`;
    html += `<div class="tw"><table class="t"><thead><tr><th>Resident</th>${headCells}</tr></thead><tbody>${rows}${totals}</tbody></table></div>`;
    return html;
  }

  // ---------------------------------------------------------------- approvals
  function warningsFor(s) {
    const w = [];
    if (s.type === 'leave' && s.from && s.to) {
      const max = Number(ST().leaveMax || 2);
      const busy = daysBetween(s.from, s.to).filter(isWork).filter((d) => recs('leave').filter((r) => r.from <= d && d <= r.to && r.memberId !== s.memberId).length >= max);
      if (busy.length) w.push(`${max} or more residents are already on leave on ${busy.slice(0, 4).map(fmtD).join(', ')}${busy.length > 4 ? '…' : ''}`);
    }
    if (s.type === 'consult' && s.initials && recs('consult').some((r) => r.initials === s.initials && r.date === s.date && r.id !== s.id)) w.push('These initials are already recorded for this date');
    if (s.type === 'case' && s.initials && recs('case').some((r) => r.initials === s.initials && r.date === s.date && r.id !== s.id)) w.push('These initials are already recorded for this date');
    return w;
  }
  function pageApprovals() {
    const pend = pendingAll().sort(byKey('at'));
    const done = (D.subs || []).filter((s) => s.status !== 'pending' && KEPT_RECORD_TYPES.indexOf(s.type) >= 0).sort((a, b) => String(b.decidedAt || b.at).localeCompare(String(a.decidedAt || a.at))).slice(0, 25);
    const tools = pend.length > 1 ? btn('approve-all', `Approve all ${pend.length}`, '', 'ok') : '';
    let html = head('Approvals', 'Updates from residents wait here until you approve them. Approved items count straight away.', tools);
    html += `<section class="panel"><h2>Waiting <span class="muted">${pend.length}</span></h2>${pend.length ? `<div class="list">${pend.map((s) => {
      const w = warningsFor(s);
      return `<div class="item ${w.length ? 'warn' : ''}"><div class="main"><div><b>${esc(TYPES[s.type] ? TYPES[s.type].label : s.type)}</b> · ${whoHTML(s.memberId)}</div><div class="small">${subSummary(s)}</div><div class="small muted">Sent ${esc(fmtStamp(s.at))}</div>${w.map((x) => `<div class="small" style="color:var(--warn)">⚠ ${esc(x)}</div>`).join('')}</div><div class="side">${btn('approve', 'Approve', `data-id="${esc(s.id)}"`, 'ok sm')}${btn('reject', 'Not approve', `data-id="${esc(s.id)}"`, 'danger sm')}</div></div>`;
    }).join('')}</div>` : emptyBox('All caught up', 'New submissions appear here.')}</section>`;
    if (done.length) html += `<section class="panel"><h2>Recently decided</h2><div class="list">${done.map((s) => `<div class="item"><div class="main"><div><b>${esc(TYPES[s.type] ? TYPES[s.type].label : s.type)}</b> · ${whoHTML(s.memberId)}</div><div class="small">${subSummary(s)}</div>${s.note ? `<div class="small muted">Note: ${esc(s.note)}</div>` : ''}</div><div class="side">${pill(s.status)}</div></div>`).join('')}</div></section>`;
    return html;
  }
  // ---------------------------------------------------------------- accounts
  function pageTitle(id) {
    if (id === 'home') return 'Home';
    for (let g = 0; g < NAV_GROUPS.length; g++) {
      const hit = NAV_GROUPS[g][1].find((it) => it[0] === id);
      if (hit) return hit[1];
    }
    return id;
  }
  function savedRolePages(role) {
    const access = cfg().access;
    if (!access || !Object.prototype.hasOwnProperty.call(access, role)) return null;
    return Array.isArray(access[role]) ? access[role] : [];
  }
  function builtinPages(role, memberId) {
    if (!role || role === 'pending' || KEPT_ROLES.indexOf(role) < 0) return [];
    const ids = ['home'];
    const add = (id) => { if (PAGES.indexOf(id) >= 0 && !ids.includes(id)) ids.push(id); };
    if (LIMITED[role]) {
      LIMITED[role].forEach(add);
      return ids;
    }
    ['schedule', 'pres', 'oncall', 'clcounts', 'cases', 'leave', 'clinicnew', 'consults', 'people', 'rosters'].forEach(add);
    if (role === 'resident' && memberId) add('mine');
    if (role === 'admin') ['approvals', 'accounts', 'settings', 'svc', 'fellow', 'fellowleave', 'fellowconsult', 'fellowreport', 'fellowscreen'].forEach(add);
    return ids;
  }
  function pagesOpenTo(role, memberId) {
    if (!role || role === 'pending' || KEPT_ROLES.indexOf(role) < 0) return [];
    const custom = savedRolePages(role);
    if (!custom) return builtinPages(role, memberId);
    const ids = ['home'];
    const add = (id) => { if (id && ids.indexOf(id) < 0) ids.push(id); };
    custom.forEach((id) => {
      if (id === 'svc' && role !== 'admin') return;
      if (role !== 'admin' && ADMIN_PAGES.indexOf(id) >= 0) return;
      if (id === 'mine' && !(role === 'resident' && memberId)) return;
      add(id);
    });
    return ids;
  }
  function accessChange(role, memberId) {
    if (!role || role === 'pending' || KEPT_ROLES.indexOf(role) < 0) return ['No access yet. They only see a “who are you?” question.'];
    if (role === 'admin') return [
      'Approves or declines what residents send.',
      'Edits the schedule, the rosters, the department list, accounts and settings.',
    ];
    if (role === 'resident') return [
      'Sends cases, CL notes, consultations, clinic answers and leave. Each one stays pending until the admin approves it.',
    ];
    if (role === 'fellow') return [
      'Reads the department pages. Does not log resident counts.',
    ];
    if (role === 'consultant') return [
      'Reads the department pages.',
    ];
    if (role === 'rotresident' || role === 'rotfellow') return [
      'Sees the clinic week and Monday activities.',
      'Cannot open records, leave, or the consult-call roster.',
    ];
    if (role === 'cliniccoord') return [
      'Sees the clinic week and the consult call.',
      'Has the whole Monthly CL Counts page, and can add, edit and delete cases, choose cover and adjust the numbers.',
    ];
    if (role === 'chief') return [
      'Sees the clinic week and the Monday activities.',
      'Cannot open records or the rest of the department pages.',
    ];
    if (role === 'rescoord') return [
      'Sees the clinic week, Monday activities, the consult call, and approved leave.',
      'Cannot open case notes.',
    ];
    if (role === 'viewer') return [
      'Looks at the department pages. There is no Add, Accept, or Change.',
    ];
    return ['No access.'];
  }
  function accessTickRefused(a, id) {
    const key = grantKey(id);
    if (!a || a.role === 'pending') return true;
    if (id === 'home' || ADMIN_PAGES.indexOf(id) >= 0) return true;
    if (KEPT_ROLES.indexOf(a.role) < 0) return true;
    if (a.user_id === ME.uid && key === 'accounts') return true;
    return false;
  }
  function accessChip(a, id, open) {
    const title = esc(pageTitle(id));
    const tweaked = (a.access_add || []).indexOf(id) >= 0 || (a.access_remove || []).indexOf(id) >= 0;
    const mark = ` title="${esc(PA().lockLabel(id) + '. ' + PA().lockNote(id))}${tweaked ? ' Changed from the usual pages for this role.' : ''}"`;
    if (accessTickRefused(a, id)) return `<span class="entry"${mark}>${title}</span>`;
    const act = open ? 'Remove' : 'Add';
    const cls = open ? 'sm ghost' : 'sm';
    return `<span class="entry"${mark}>${title} ${btn('access-set', act, `data-uid="${esc(a.user_id)}" data-page="${esc(id)}" data-open="${open ? '0' : '1'}"`, cls)}</span>`;
  }
  function accessPanel() {
    const accts = (D.accounts || []).slice().sort((a, b) => String(a.email || '').localeCompare(String(b.email || '')));
    const linked = new Set(accts.map((a) => a.member_id).filter(Boolean));
    const bare = sortMembers((D.members || []).filter((m) => !linked.has(m.id)).map((m) => m.id));
    const known = ['home'];
    NAV_GROUPS.forEach(([, items]) => items.forEach((item) => { known.push(item[0]); }));
    const cards = accts.map((a) => {
      const open = accountPages(a.role, a.member_id, a.access_add, a.access_remove);
      const closed = known.filter((id) => open.indexOf(id) < 0);
      const closedEditable = closed.filter((id) => id !== 'home' && (a.role === 'admin' || ADMIN_PAGES.indexOf(id) < 0));
      const who = a.member_id ? mname(a.member_id) : (a.email || 'Account');
      const unlinked = NEEDS_NAME.includes(a.role) && !a.member_id ? '<div class="small">This account is not linked to a department name, so requests cannot reach them.</div>' : '';
      const closedTicks = closedEditable.filter((id) => !accessTickRefused(a, id));
      const pages = a.role === 'pending'
        ? '<div class="small" style="margin-top:6px">Give this account a role before changing pages.</div>'
        : `<div class="small" style="margin-top:8px"><b>Can open.</b></div><div class="chipline" style="margin-top:4px">${open.map((id) => accessChip(a, id, true)).join('')}</div>`
            + (closedTicks.length ? `<div class="small" style="margin-top:8px"><b>Closed.</b></div><div class="chipline" style="margin-top:4px">${closedTicks.map((id) => accessChip(a, id, false)).join('')}</div>` : '')
            + (a.role !== 'admin' ? '<div class="small muted" style="margin-top:6px">Approvals, Accounts and Settings stay with the admin role.</div>' : '');
      return `<div class="item"><div class="main"><div><b>${esc(who)}</b> <span class="pill info">${esc(ROLE_LABEL[a.role] || 'Waiting')}</span></div><div class="small muted">${esc(a.email || '')}</div>${unlinked}${pages}<div class="small" style="margin-top:8px"><b>Can change.</b> ${accessChange(a.role, a.member_id).map((line) => esc(line)).join(' ')}</div></div></div>`;
    }).join('');
    let html = `<section class="panel"><h2>What each account can do <span class="muted">${accts.length}</span></h2><p class="small muted" style="margin:0 0 8px">Press Add or Remove. This changes the menu for that account. It does not change the role. Locked in database closes the rows. A shared list stays while another open page still needs it. Admin only stays with the admin, and those pages have no Add or Remove. Home stays open. You cannot take Accounts off your own account.</p>${cards ? `<div class="list">${cards}</div>` : emptyBox('No accounts yet', '')}</section>`;
    if (bare.length) html += `<section class="panel"><h2>Names with no account <span class="muted">${bare.length}</span></h2><p class="small muted" style="margin:0 0 8px">They cannot sign in, so they have no access.</p><div class="chipline">${bare.map((id) => `<span class="entry">${esc(mname(id))}</span>`).join('')}</div></section>`;
    return html;
  }
  function accountDeleteBtn(a) {
    if (!a || !a.user_id || S.kind !== 'supabase') return '';
    const ownerMail = 'mnas55589@gmail.com';
    const theirs = String(a.email || '').toLowerCase() === ownerMail;
    const mine = a.user_id === ME.uid && String(ME.email || '').toLowerCase() === ownerMail;
    if (theirs && !mine) return '';
    if (KEPT_ROLES.indexOf(a.role) < 0 && a.user_id !== ME.uid) return '';
    return btn('delete-account', 'Delete account', `data-uid="${esc(a.user_id)}" data-who="${esc(a.email || 'this account')}"`, 'sm danger');
  }
  function openDeleteAccount(uid, who) {
    if (!uid) return;
    openModal('Delete this account', `<p style="margin:0">This deletes the sign-in for ${esc(who)}. It cannot be undone. The person stays on the department list. Past entries stay, with the name they had.</p>${F.text('confirm', 'Type DELETE to confirm', '', { req: true })}`, {
      submitLabel: 'Delete account',
      danger: true,
      onSubmit: async (v) => {
        if (String(v.confirm || '') !== 'DELETE') throw new Error('Type DELETE to confirm. Nothing was deleted.');
        await S.deleteAccount(uid);
        return uid === ME.uid ? 'Account deleted' : 'Account deleted';
      },
    });
  }
  function pageAccounts() {
    const accts = (D.accounts || []).slice().sort((a, b) => (a.role === 'pending' ? 0 : 1) - (b.role === 'pending' ? 0 : 1) || String(a.email).localeCompare(String(b.email)));
    const opts = sortMembers((D.members || []).map((m) => m.id));
    let html = head('Accounts', 'Everyone who created an account. New accounts wait as “Waiting” until you give them a role.', btn('access-toggle', UI.access ? 'Hide access' : 'Check access', '', 'primary'));
    if (UI.access) html += accessPanel();
    html += `<section class="panel"><h2>Roles</h2><div class="stack small"><div><b>Admin</b> — approves updates and edits schedules, rosters and the department list.</div><div><b>Resident</b> — psychiatry R3/R4. Logs their own cases, consultations, clinic new patients and leave. Each one waits for your approval.</div><div><b>Fellow</b> — reads the department pages. Give them their department name so fellow tracking can name them.</div><div><b>Consultant</b> — reads the department pages.</div><div><b>Rotating resident</b> and <b>Rotating fellow</b> — the clinic schedule and the Monday activities. Records and leave stay closed.</div><div><b>Clinic coordinator</b> — the clinic schedule, who is receiving the consultation calls, and full access to monthly CL cases, counts and cover.</div><div><b>Resident coordinator</b> — the clinic schedule, the Monday activities, the consultation-call weeks, and each resident’s leave days.</div><div><b>Chief resident</b> — the clinic schedule and the Monday activities.</div><div><b>Viewer</b> — anyone else who only needs to look.</div><div><b>Waiting</b> — a new account with no access yet.</div></div></section>`;
    html += accts.length ? `<div class="tw"><table class="t"><thead><tr><th>Email</th><th>Asked to be</th><th>Role</th><th>Department name</th><th></th></tr></thead><tbody>${accts.map((a) => {
      const shownRole = KEPT_ROLES.indexOf(a.role) >= 0 ? a.role : 'pending';
      const nameCell = `<select class="inp" id="mem-${esc(a.user_id)}" aria-label="Department name"><option value="">—</option>${opts.map((id) => `<option value="${esc(id)}" ${(a.member_id || a.requested_member) === id ? 'selected' : ''}>${esc(MI[id].name)}</option>`).join('')}</select>`;
      return `<tr><td class="small">${esc(a.email || '')}${a.user_id === ME.uid ? ' <span class="pill info">you</span>' : ''}</td><td class="small">${a.requested_member ? esc(mname(a.requested_member)) : '<span class="muted">—</span>'}</td><td><select class="inp" id="role-${esc(a.user_id)}" aria-label="Role">${ROLE_OPTS.map(([v, l]) => `<option value="${esc(v)}" ${shownRole === v ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select></td><td>${nameCell}</td><td class="acts">${btn('acct-save', 'Save', `data-uid="${esc(a.user_id)}"`, 'sm primary')}${accountDeleteBtn(a)}</td></tr>`;
    }).join('')}</tbody></table></div>` : emptyBox('No accounts yet', 'People appear here after they create an account on the sign-in page.');
    return html;
  }

  // ---------------------------------------------------------------- settings
  function reminderTestOn() {
    const row = cfg().reminders;
    if (!row || row.testMode == null) return true;
    return row.testMode !== false && String(row.testMode) !== 'false';
  }
  function reminderKindLabel(kind) {
    return {
      allied_week: 'Allied weekly summary',
      supervisor_30: 'Supervisor reminder, 30 days',
      supervisor_14: 'Supervisor reminder, 14 days',
      resident_30: 'Resident reminder, 30 days',
      resident_14: 'Resident reminder, 14 days',
      consultant_week: 'Consultant weekly clinics',
      manual: 'Manual presentation reminder',
    }[kind] || kind || '';
  }
  function reminderPanel() {
    const on = reminderTestOn();
    const rows = (D.reminderLog || []).slice().sort((a, b) => String(b.at || '').localeCompare(String(a.at || ''))).slice(0, 20);
    const status = on
      ? 'Test mode is on. The presentation reminders, a manual reminder, and the consultant clinic schedule go only to the admin sign-in email. The subject starts with [TEST], and the message names the person who would have received it.'
      : 'Test mode is off. Those emails go to the person they are for. They are sent only while the email switch is on.';
    const button = on
      ? btn('reminder-test', 'Turn test mode off', 'data-on="0"', 'sm')
      : btn('reminder-test', 'Turn test mode on', 'data-on="1"', 'sm primary');
    let log;
    if (D.reminderLogError) log = `<p class="small muted" style="margin:8px 0 0">${esc(D.reminderLogError)}</p>`;
    else if (!rows.length) log = '<p class="small muted" style="margin:8px 0 0">No reminder emails have been logged yet.</p>';
    else {
      log = `<div class="tw"><table class="t"><thead><tr><th>When</th><th>What</th><th>Status</th><th>Intended</th><th>Note</th></tr></thead><tbody>${rows.map((r) => `<tr><td class="num small">${esc(fmtStamp(r.at))}</td><td class="small">${esc(reminderKindLabel(r.kind))}</td><td class="small">${esc(r.status || '')}</td><td class="small">${esc(r.recipient || '—')}</td><td class="small">${esc(r.note || '')}</td></tr>`).join('')}</tbody></table></div>`;
    }
    return `<section class="panel"><h2>Reminder emails ${button}</h2><p style="margin:0">${status}</p><p class="small muted" style="margin:8px 0 0">The consultant clinic schedule is sent on Sunday at 6:00 in the morning, Riyadh time, and lists that week, from that Sunday through Thursday. The allied-health weekly summary is not scheduled on this site. Presentation reminders are sent every day at 6:00 in the morning, Riyadh time, 30 days and 14 days before a resident talk or course, to the resident and to their supervisor.</p>${log}</section>`;
  }
  function reminderTemplatesPanel() {
    const lib = manualLib();
    const book = lib.readTemplates(cfg().reminderTemplates);
    const rows = book.templates.map((t) => {
      const mark = t.id === book.defaultId ? ' <span class="pill">Default</span>' : '';
      const builtin = t.id === lib.BUILTIN_ID ? ' <span class="muted small">Built in</span>' : '';
      const make = t.id === book.defaultId ? '' : btn('tpl-default', 'Make default', `data-id="${esc(t.id)}"`, 'sm ghost');
      const del = t.id === lib.BUILTIN_ID ? '' : btn('tpl-del', 'Delete', `data-id="${esc(t.id)}"`, 'sm danger');
      return `<div class="item"><div class="main"><b>${esc(t.name)}</b>${mark}${builtin}<span class="small muted">${esc(t.subject)}</span></div><div class="side">${btn('tpl-edit', 'Edit', `data-id="${esc(t.id)}"`, 'sm ghost')}${make}${del}</div></div>`;
    }).join('');
    const note = book.malformed ? '<p class="note warn">The saved templates could not be read. The built-in email is being used.</p>' : '';
    return `<section class="panel"><h2>Email templates ${btn('tpl-add', 'Add', '', 'sm primary')}</h2><p class="small muted" style="margin:0 0 8px">These are the emails Send reminder can start from. The built-in email works even when nothing is saved.</p>${note}<div class="list">${rows}</div></section>`;
  }
  function openTemplateEditor(id) {
    const lib = manualLib();
    const book = lib.readTemplates(cfg().reminderTemplates);
    const existing = id ? lib.templateById(book, id) : null;
    const draft = existing || { id: '', name: '', subject: lib.BUILTIN_SUBJECT, message: lib.BUILTIN_MESSAGE };
    const tokens = [
      ['[Name]', 'the person receiving the email'],
      ['[Role]', 'why that person is receiving it'],
      ['[Presenter]', 'the presenter'],
      ['[Date]', 'the presentation date'],
      ['[Time]', 'the start time'],
    ];
    const buttons = tokens.map(([token, label]) => `<button type="button" class="btn sm ghost" data-act="tpl-insert" data-token="${esc(token)}">${esc(token)}</button> <span class="small muted">${esc(label)}</span>`).join('<br>');
    openModal(existing ? 'Edit email template' : 'Add email template', [
      F.text('tplName', 'Name', draft.name, { req: true, maxlength: 80 }),
      F.text('tplSubject', 'Subject', draft.subject, { req: true, maxlength: 180 }),
      `<div class="field"><label for="f-tplMessage">Message</label><textarea id="f-tplMessage" name="tplMessage" class="manual-message" rows="12" required>${esc(draft.message)}</textarea></div>`,
      `<div class="field"><span class="lab">Placeholders</span><p class="small muted" style="margin:0">These are filled in when the email is sent. [Name] and [Role] change for each person.</p><div class="manual-tokens">${buttons}</div></div>`,
    ].join(''), {
      wide: true,
      submitLabel: 'Save',
      extra: '<button type="button" class="btn ghost" data-act="tpl-restore">Restore the original text</button>',
      onSubmit: async (v) => {
        const latest = lib.readTemplates(cfg().reminderTemplates);
        const problem = lib.validateTemplateDraft({ name: v.tplName, subject: v.tplSubject, message: v.tplMessage }, latest, existing ? existing.id : '');
        if (problem) throw new Error(problem);
        const next = { templates: latest.templates.slice(), defaultId: latest.defaultId };
        const saved = {
          id: existing ? existing.id : ('tpl-' + uuid().replace(/-/g, '').slice(0, 12)),
          name: String(v.tplName || '').trim(),
          subject: String(v.tplSubject || '').replace(/[\r\n]+/g, ' ').trim(),
          message: String(v.tplMessage || '').replace(/\r\n/g, '\n'),
          builtin: !!(existing && existing.id === lib.BUILTIN_ID),
        };
        const at = next.templates.findIndex((row) => row.id === saved.id);
        if (at >= 0) next.templates[at] = saved;
        else next.templates.push(saved);
        await S.saveCfg({ reminderTemplates: lib.packTemplates(next) });
        return 'Template saved';
      },
    });
    UI.templateEditor = { id: existing ? existing.id : '', original: existing && existing.id === lib.BUILTIN_ID ? lib.builtinTemplate() : draft };
  }
  function pageSettings() {
    const st = ST();
    let html = head('Settings', 'Clinics, turn orders, holidays and exports.');
    html += `<section class="panel"><h2>Department <span class="muted">shown in the top bar</span>${btn('settings-edit', 'Edit', '', 'sm ghost')}</h2><dl class="kv"><dt>Department</dt><dd>${esc(st.dept || '')}</dd><dt>Hospital</dt><dd>${esc(st.hospital || '')}</dd><dt>Admin name</dt><dd>${esc(st.adminName || '')}</dd><dt>Leave rule</dt><dd>No more than ${esc(st.leaveMax || 2)} at the same time (${esc(st.leaveRare || 3)} in rare situations)</dd></dl></section>`;
    html += reminderPanel();
    html += reminderTemplatesPanel();
    const cl = clinicsList();
    html += `<section class="panel"><h2>Clinics ${btn('clinic-add', 'Add clinic', '', 'sm primary')}</h2>${cl.length ? `<div class="tw"><table class="t"><thead><tr><th>Day</th><th>Session</th><th>Consultant</th><th>Type</th><th>Starts</th><th class="c">Track new patients</th><th class="c">New patients each time</th><th></th></tr></thead><tbody>${cl.map((c) => `<tr><td>${esc(c.day)}</td><td>${esc(c.half)}</td><td>${esc(mname(c.consultant))}</td><td>${esc(c.label || '—')}</td><td>${c.from ? esc(fmtDY(c.from)) : '—'}</td><td class="c">${c.trackNew ? 'Yes' : '—'}</td><td class="c">${c.trackNew ? esc(clinicSlots(c)) : '—'}</td><td class="acts">${btn('clinic-edit', 'Edit', `data-key="${esc(c.key)}"`, 'sm ghost')}${btn('clinic-del', 'Delete', `data-key="${esc(c.key)}"`, 'sm danger')}</td></tr>`).join('')}</tbody></table></div>` : emptyBox('No clinics yet', '')}</section>`;
    const fx = cfg().fixed || {};
    html += `<section class="panel"><h2>Sessions without clinics ${btn('fixed-edit', 'Edit', '', 'sm ghost')}</h2><dl class="kv">${Object.keys(fx).map((k) => `<dt>${esc(k)}</dt><dd>${esc(fx[k])}</dd>`).join('') || '<dt>—</dt><dd class="muted">None</dd>'}</dl></section>`;
    const ords = [['consult', 'New Consultation Rotation']].concat(cl.filter((c) => c.trackNew).map((c) => [`clinic:${c.key}`, `OPD new pt · ${clinicLabel(c)}`]));
    html += `<section class="panel"><h2>Turn orders <span class="muted">who is first when everyone has the same count</span></h2><div class="grid2">${ords.map(([k, lab]) => {
      const ids = orderList(k);
      return `<div class="stack"><div class="row"><b>${esc(lab)}</b>${btn('order-shuffle', 'Shuffle', `data-key="${esc(k)}"`, 'sm ghost')}</div><ol class="small" style="margin:0;padding-left:22px">${ids.map((id, i) => `<li><span class="row" style="gap:4px">${esc(mname(id))}<button type="button" class="icon-btn" data-act="order-move" data-key="${esc(k)}" data-i="${i}" data-dir="-1" aria-label="Move up" ${i === 0 ? 'disabled' : ''}>↑</button><button type="button" class="icon-btn" data-act="order-move" data-key="${esc(k)}" data-i="${i}" data-dir="1" aria-label="Move down" ${i === ids.length - 1 ? 'disabled' : ''}>↓</button></span></li>`).join('')}</ol></div>`;
    }).join('')}</div></section>`;
    const hol = (st.holidays || []).slice().sort(byKey('date'));
    html += `<section class="panel"><h2>Holidays ${btn('holiday-add', 'Add holiday', '', 'sm primary')}</h2>${hol.length ? `<div class="list">${hol.map((h, i) => `<div class="item"><div class="main"><b class="num">${esc(fmtDY(h.date))}</b><span class="small">${esc(h.label)}</span></div><div class="side">${btn('holiday-del', 'Delete', `data-date="${esc(h.date)}"`, 'sm danger')}</div></div>`).join('')}</div>` : emptyBox('No holidays', '')}</section>`;
    html += `<section class="panel"><h2>Export</h2><div class="row">${btn('export-csv', 'All approved records (CSV)')}${btn('export-json', 'Full backup (JSON)')}</div><p class="small muted" style="margin:10px 0 0">The CSV opens in Excel: one row per case, consultation, clinic answer, leave or Monday topic.</p></section>`;
    return html;
  }
  function orderList(k) {
    const o = cfg().orders || {};
    if (k.startsWith('clinic:')) {
      const key = k.slice(7);
      const cur = ((o.clinic || {})[key] || []).filter((id) => MI[id]);
      const assigned = new Set();
      periods().forEach((p) => ((p.assign || {})[key] || []).forEach((id) => { if (MI[id] && MI[id].grp === 'resident') assigned.add(id); }));
      sortMembers([...assigned]).forEach((id) => { if (!cur.includes(id)) cur.push(id); });
      return cur.filter((id) => !leftOut('clinic', key, id));
    }
    const cur = (o[k] || []).filter((id) => MI[id]);
    residentsAll().forEach((id) => { if (!cur.includes(id)) cur.push(id); });
    return cur.filter((id) => !leftOut('list', k, id));
  }
  function setOrder(k, ids) {
    const o = JSON.parse(JSON.stringify(cfg().orders || {}));
    if (k.startsWith('clinic:')) { o.clinic = o.clinic || {}; o.clinic[k.slice(7)] = ids; } else o[k] = ids;
    return S.saveCfg({ orders: o });
  }

  // ---------------------------------------------------------------- signed-out, waiting, no access (Supabase / Claude)
  function authView() {
    const mode = UI.auth;
    const title = { signin: 'Sign in', signup: 'Create your account', forgot: 'Reset your password', recovery: 'Choose a new password' }[mode];
    const fields = {
      signin: `${fld('email', 'Email', 'email', 'username')}${fld('password', 'Password', 'password', 'current-password')}`,
      signup: `${fld('email', 'Email', 'email', 'username')}${fld('password', 'Password (at least 8 characters)', 'password', 'new-password')}`,
      forgot: fld('email', 'Email', 'email', 'username'),
      recovery: fld('password', 'New password (at least 8 characters)', 'password', 'new-password'),
    }[mode];
    const action = { signin: 'Sign in', signup: 'Create account', forgot: 'Send reset link', recovery: 'Save password' }[mode];
    const alt = mode === 'signin' ? '<button type="button" class="linkbtn" data-act="auth-mode" data-mode="signup">Create an account</button><button type="button" class="linkbtn" data-act="auth-mode" data-mode="forgot">Forgot password?</button>' : '<button type="button" class="linkbtn" data-act="auth-mode" data-mode="signin">Back to sign in</button>';
    return `<div class="center"><form class="card" data-form="auth"><div><div class="eyebrow">${esc(ST().hospital || 'Department hub')}</div><h1>${title}</h1></div>${mode === 'signup' ? '<p class="small muted" style="margin:0">After you create your account, the admin gives you access.</p>' : ''}${fields}<div class="err" id="autherr" hidden></div><button class="btn primary" type="submit">${action}</button><div class="alt">${alt}</div></form></div>`;
  }
  const fld = (n, l, type, auto) => `<div class="field"><label for="a-${n}">${esc(l)}</label><input id="a-${n}" name="${n}" type="${type}" autocomplete="${auto}" required ${type === 'password' ? 'minlength="8"' : ''}></div>`;
  function lockedView() {
    return `<div class="center"><div class="card"><div><div class="eyebrow">Signed in as ${esc(ME.email || '')}</div><h1>This account is locked</h1></div><p style="margin:0">The hub is closed for this account. Ask ${esc(adminName())} if you still need it.</p><div class="row">${btn('delete-own', 'Delete account', '', 'danger')}${btn('signout', 'Sign out', '', 'ghost')}</div></div></div>`;
  }
  function pendingView() {
    const names = (D.names || []).filter((n) => n.grp !== 'consultant');
    const asked = ME.requested ? (D.names || []).find((n) => n.id === ME.requested) : null;
    const askedLine = asked ? `You asked to be connected as <b>${esc(asked.name)}</b>.` : 'Tell them who you are:';
    return `<div class="center"><div class="card"><div><div class="eyebrow">Signed in as ${esc(ME.email || '')}</div><h1>Waiting for access</h1></div><p style="margin:0">The admin will give your account access. ${askedLine}</p><form class="row" data-form="request"><label class="sr" for="reqpick">Your name</label><select class="inp" id="reqpick" name="memberId" required><option value="">Choose…</option>${names.map((n) => `<option value="${esc(n.id)}" ${ME.requested === n.id ? 'selected' : ''}>${esc(n.name)}${n.level ? ' (' + esc(n.level) + ')' : ''}</option>`).join('')}</select><button class="btn primary" type="submit">${asked ? 'Update' : 'Send'}</button></form><div class="row">${btn('reload', 'Check again', '', 'ghost')}${btn('delete-own', 'Delete account', '', 'danger')}${btn('signout', 'Sign out', '', 'ghost')}</div></div></div>`;
  }
  function noAccessView() {
    const r = ME.reason;
    const msg = {
      config: 'This website is not connected to its database yet. Put your Supabase project URL and anon key in config.js (see the setup guide).',
    }[r] || 'This page could not connect to its data. Reload to try again.';
    return `<div class="center"><div class="card"><h1>Can't open the department hub</h1><p style="margin:0">${esc(msg)}</p></div></div>`;
  }


  const PAGE_FN = {
    home: pageHome, schedule: pageSchedule, cases: pageCases, clcounts: pageCLCounts, clinicnew: pageClinicNew,
    consults: () => pageTurns('consult'), oncall: pageOncall, pres: pagePres,
    leave: pageLeave, people: pagePeople, rosters: pageRosters, mine: pageMine,
    approvals: pageApprovals, accounts: pageAccounts, settings: pageSettings,
    svc: () => svcModule().page(svcHost()),
    fellow: () => fellowModule().page(fellowHost(), 'fellow'),
    fellowleave: () => fellowModule().page(fellowHost(), 'fellowleave'),
    fellowconsult: () => fellowModule().page(fellowHost(), 'fellowconsult'),
    fellowreport: () => fellowModule().page(fellowHost(), 'fellowreport'),
    fellowscreen: () => fellowModule().page(fellowHost(), 'fellowscreen'),
  };

  // ================================================================ modal & forms
  const F = {
    text: (n, l, v, o = {}) => `<div class="field"><label for="f-${n}">${esc(l)}</label><input id="f-${n}" name="${n}" type="${o.type || 'text'}" value="${esc(v == null ? '' : v)}" ${o.req ? 'required' : ''} ${o.ph ? `placeholder="${esc(o.ph)}"` : ''} ${o.mono ? 'class="mono"' : ''} autocomplete="${o.auto || 'off'}" ${o.inputmode ? `inputmode="${o.inputmode}"` : ''} ${o.min ? `min="${o.min}"` : ''} ${o.max ? `max="${o.max}"` : ''} ${/^[0-9]+$/.test(String(o.maxlength || '')) ? `maxlength="${o.maxlength}"` : ''} ${o.change ? `data-change="${esc(o.change)}"` : ''} ${o.input ? `data-input="${esc(o.input)}"` : ''}>${o.hint ? `<span class="hint">${esc(o.hint)}</span>` : ''}</div>`,
    date: (n, l, v, o = {}) => F.text(n, l, v, Object.assign({}, o, { type: 'date' })),
    area: (n, l, v, o = {}) => `<div class="field"><label for="f-${n}">${esc(l)}</label><textarea id="f-${n}" name="${n}" ${o.req ? 'required' : ''} ${o.ph ? `placeholder="${esc(o.ph)}"` : ''} ${/^[0-9]+$/.test(String(o.maxlength || '')) ? `maxlength="${o.maxlength}"` : ''}>${esc(v || '')}</textarea>${o.hint ? `<span class="hint">${esc(o.hint)}</span>` : ''}</div>`,
    select: (n, l, opts, v, o = {}) => `<div class="field"><label for="f-${n}">${esc(l)}</label><select id="f-${n}" name="${n}" ${o.req ? 'required' : ''} ${o.change ? `data-change="${esc(o.change)}"` : ''}>${o.blank != null ? `<option value="">${esc(o.blank)}</option>` : ''}${opts.map(([val, lab]) => `<option value="${esc(val)}" ${String(val) === String(v == null ? '' : v) ? 'selected' : ''}>${esc(lab)}</option>`).join('')}</select>${o.hint ? `<span class="hint">${esc(o.hint)}</span>` : ''}</div>`,
    radios: (n, l, opts, v, o = {}) => `<fieldset class="field" style="border:0;padding:0;margin:0"><legend class="lab" style="font-size:13px;font-weight:700;margin-bottom:4px">${esc(l)}</legend><div class="choices">${opts.map(([val, lab], i) => `<label><input type="radio" name="${n}" value="${esc(val)}" ${String(val) === String(v == null ? '' : v) ? 'checked' : ''} ${o.req && i === 0 ? 'required' : ''}>${esc(lab)}</label>`).join('')}</div></fieldset>`,
    file: (n, l, o = {}) => `<div class="field"><label for="f-${n}">${esc(l)}</label><input id="f-${n}" name="${n}" type="file" ${o.accept ? `accept="${esc(o.accept)}"` : ''}>${o.hint ? `<span class="hint">${esc(o.hint)}</span>` : ''}</div>`,
    check: (n, l, on) => `<label class="row" style="gap:8px;font-weight:400"><input type="checkbox" name="${n}" value="1" ${on ? 'checked' : ''}>${esc(l)}</label>`,
    hidden: (n, v) => `<input type="hidden" name="${n}" value="${esc(v)}">`,
  };
  let modalCtx = null;
  let reopenGroups = false;
  function openModal(title, body, opts = {}) {
    const el = document.getElementById('modal');
    modalCtx = opts;
    const intro = opts.introHtml ? `<p class="small muted" style="margin:0">${opts.introHtml}</p>` : (opts.intro ? `<p class="small muted" style="margin:0">${esc(opts.intro)}</p>` : '');
    el.innerHTML = `<div class="scrim" data-act="close-modal"></div><div class="modal ${opts.wide ? 'wide' : ''}" role="dialog" aria-modal="true" aria-labelledby="mt"><form id="mform" method="dialog"><h2 id="mt">${esc(title)}</h2>${intro}<div class="stack">${body}</div><div class="err" id="merr" hidden></div><div class="actions">${opts.extra || ''}<button type="button" class="btn ghost" data-act="close-modal">Cancel</button>${opts.onSubmit ? `<button class="btn ${opts.danger ? 'danger' : 'primary'}" type="submit">${esc(opts.submitLabel || 'Save')}</button>` : ''}</div></form></div>`;
    el.hidden = false;
    const first = el.querySelector('input:not([type=hidden]):not([type=checkbox]):not([type=radio]), select, textarea');
    if (first) setTimeout(() => first.focus(), 0);
  }
  function closeModal() { const el = document.getElementById('modal'); el.hidden = true; el.innerHTML = ''; modalCtx = null; }
  function confirmBox(title, text, label, fn, doneMsg) {
    const msg = doneMsg || ({ Delete: 'Deleted', Remove: 'Removed', Disconnect: 'Disconnected' }[label]) || 'Done';
    openModal(title, `<p style="margin:0">${text}</p>`, { submitLabel: label, danger: label !== 'Approve all', onSubmit: async () => { await fn(); return msg; } });
  }
  function formValues(form) {
    const fd = new FormData(form);
    const v = {};
    for (const [k, val] of fd.entries()) { if (k in v) v[k] = [].concat(v[k], val); else v[k] = typeof val === 'string' ? val.trim() : val; }
    return v;
  }

  const residentOpts = () => residentsAll().map((id) => [id, `${MI[id].name} (${MI[id].level || ''})`]);
  // The admin saves straight away. So does the clinic coordinator for a CL case.
  const savesDirect = (type) => isAdmin() || (type === 'cl' && canAddClCase());
  async function saveEntry(type, payload, existingId) {
    if (savesDirect(type)) {
      await S.saveRecord(Object.assign({ id: existingId || uuid(), type }, payload));
      return existingId ? 'Saved' : 'Added';
    }
    await S.submit(Object.assign({ id: uuid(), type }, payload, { memberId: ME.memberId }));
    return `Sent to ${adminName()} for approval`;
  }
  function memberField(type, rec, defId) {
    if (!savesDirect(type)) return '';
    return F.select('memberId', 'Resident', residentOpts(), rec ? rec.memberId : (defId || ''), { req: true, blank: 'Choose…' });
  }
  function delButton(rec) { return rec && savesDirect(rec.type) ? `<button type="button" class="btn danger" data-act="rec-del" data-id="${esc(rec.id)}">Delete</button>` : ''; }

  function okPhone(p) { return !p || /^[0-9+() ./-]{7,24}$/.test(p); }
  function openEntryForm(type, rec, ctx = {}) {
    if (!canSubmit() && !(type === 'cl' && canAddClCase())) { toast('Your account cannot submit yet.', true); return; }
    const today = todayISO();
    const editing = !!rec;
    const sendLabel = savesDirect(type) ? 'Save' : 'Send for approval';
    const intro = savesDirect(type) ? '' : `This waits for ${adminName()}'s approval.`;
    if (type === 'pick') {
      const types = ['case', 'cl', 'consult', 'clinicnew', 'leave'].filter((t) => t === 'cl' ? canAddClCase() : canSee(TYPES[t].page));
      openModal('Log something', types.length ? `<div class="row">${types.map((t) => btn('add', esc(TYPES[t].label), `data-type="${t}"`)).join('')}</div>` : '<p class="muted">Nothing on your account can be logged from here.</p>', {});
      return;
    }
    if (type === 'cl' && !canAddClCase()) { toast('Only the admin or the clinic coordinator can add a CL case.', true); return; }
    if (TYPES[type] && !isAdmin() && !canSee(TYPES[type].page)) { toast('That page is closed on your account.', true); return; }
    if (type === 'case') {
      const dates = rec ? caseDates(rec) : [today];
      const dateFields = `<div id="case-dates">${dates.map((d, i) => `<div class="field"><label for="f-dates-${i}">${i ? 'Another date' : 'Date seen'}</label><input id="f-dates-${i}" name="dates" type="date" value="${esc(d)}" ${i === 0 ? 'required' : ''}></div>`).join('')}</div>${btn('case-date', 'Add another date', '', 'sm ghost')}`;
      openModal(editing ? 'Edit new case' : 'Log a new case', [
        memberField(type, rec),
        F.text('initials', 'Patient initials', rec ? (rec.initials || '') : '', { req: true, ph: 'e.g. A.M.' }),
        F.select('clinic', 'Clinic', clinicsList().map((c) => [c.key, clinicLabel(c)]), rec ? rec.clinic : '', { req: true, blank: 'Choose…' }),
        dateFields,
        F.area('notes', 'Notes (optional)', rec ? rec.notes : ''),
      ].join(''), {
        intro: editing ? 'This updates the approved log.' : intro,
        submitLabel: sendLabel,
        extra: delButton(rec),
        onSubmit: (v) => {
          const seen = cleanDates(v.dates);
          if (!v.initials) throw new Error('Write the patient initials.');
          if (v.initials && v.initials.length > 20) throw new Error('Use initials only, not the full name.');
          if (!v.clinic) throw new Error('Choose the clinic.');
          if (!seen.length) throw new Error('Add the date the patient was seen.');
          const payload = { memberId: v.memberId, initials: v.initials, clinic: v.clinic, date: seen[0], dates: seen, notes: v.notes || '' };
          return saveEntry('case', payload, rec && rec.id);
        },
      });
      return;
    }
    if (type === 'cl') {
      openModal(editing ? 'Edit CL case' : 'Add a CL case', [
        memberField(type, rec),
        F.date('date', 'Round date', rec ? rec.date : today, { req: true }),
        F.radios('round', 'Admission or consultation', [['admission', 'Admission'], ['consultation', 'Consultation']], clRound(rec), { req: !rec || !!clRound(rec) }),
        F.radios('origin', 'Is this a new round?', [['new', 'New this month'], ['endorsed', 'Endorsed from last month']], rec && rec.origin === 'endorsed' ? 'endorsed' : 'new', { req: true }),
        F.radios('follow', 'Follow-up', [['active', 'Still with us'], ['off', 'Signed off']], rec && rec.follow === 'off' ? 'off' : 'active', { req: true }),
        `<div class="fgrid">${F.text('age', 'Age (years)', rec ? rec.age : '', { inputmode: 'numeric' })}${F.text('ward', 'Referring ward or unit', rec ? rec.ward : '', { ph: 'e.g. PICU, Ward 7B, ER' })}</div>`,
        F.area('referral', 'Reason for referral', rec ? rec.referral : '', { req: true, ph: 'Why the team asked us to see the patient' }),
        `<div class="fgrid">${F.text('dx', 'Working diagnosis', rec ? rec.dx : '')}${F.text('meds', 'Medications', rec ? rec.meds : '')}</div>`,
        F.area('plan', 'Plan / recommendations', rec ? rec.plan : ''),
      ].join(''), { intro: `No patient names or dates of birth, please. ${intro}`, submitLabel: sendLabel, extra: delButton(rec), onSubmit: (v) => {
        if (!v.referral) throw new Error('Write the reason for referral.');
        const round = v.round === 'admission' || v.round === 'consultation' ? v.round : '';
        if ((!rec || clRound(rec)) && !round) throw new Error('Choose Admission or Consultation.');
        const payload = { memberId: v.memberId, date: v.date, age: v.age || '', ward: v.ward || '', referral: v.referral, dx: v.dx || '', meds: v.meds || '', plan: v.plan || '', origin: v.origin === 'endorsed' ? 'endorsed' : 'new', follow: v.follow === 'off' ? 'off' : 'active' };
        if (round) payload.round = round;
        return saveEntry('cl', payload, rec && rec.id);
      } });
      return;
    }
    if (type === 'consult') {
      const t = availableTurn(turnFor(type, UI.month || defaultMonth()), UI.month || defaultMonth());
      openModal(editing ? 'Edit consultation' : (isAdmin() ? 'Add consultation' : 'I took a consultation'), [
        memberField(type, rec, t.nextId),
        F.text('initials', 'Patient initials', rec ? (rec.initials || '') : '', { req: true, ph: 'e.g. A.M.' }),
        F.radios('team', 'Our team', [['primary', 'Primary team'], ['consult', 'Consultation team']], rec ? (rec.team || '') : '', { req: true }),
        F.date('date', 'Date', rec ? rec.date : today, { req: true }),
        F.area('notes', 'Notes (optional)', rec ? rec.notes : ''),
      ].join(''), { introHtml: (isAdmin() && !editing ? `Next in turn: <b>${esc(mname(t.nextId))}</b>. ` : '') + esc(intro), submitLabel: sendLabel, extra: delButton(rec), onSubmit: (v) => {
        const initials = String(v.initials || '').trim();
        if (!initials || initials.length > 20) throw new Error('Write the patient initials.');
        if (v.team !== 'primary' && v.team !== 'consult') throw new Error('Choose primary team or consultation team.');
        const payload = { memberId: v.memberId, date: v.date, initials, team: v.team, notes: v.notes || '' };
        return saveEntry('consult', payload, rec && rec.id);
      } });
      return;
    }
    if (type === 'clinicnew') {
      const tracked = clinicsList().filter((c) => c.trackNew);
      openModal(editing ? 'Edit clinic answer' : 'Did you see a new patient?', [
        ctx.memberId && isAdmin() ? F.hidden('memberId', ctx.memberId) + `<div><b>${esc(mname(ctx.memberId))}</b></div>` : memberField(type, rec),
        F.select('clinic', 'Clinic', tracked.map((c) => [c.key, clinicLabel(c)]), rec ? rec.clinic : (ctx.clinic || UI.clinic), { req: true }),
        F.date('date', 'Clinic date', rec ? rec.date : (ctx.date || today), { req: true }),
        F.radios('saw', 'Saw a new patient?', [['Yes', 'Yes'], ['No', 'No']], rec ? rec.saw : 'Yes', { req: true }),
      ].join(''), { intro, submitLabel: sendLabel, extra: delButton(rec), onSubmit: (v) => {
        const c = clinicOf(v.clinic);
        if (c && DOW[dowOf(v.date)] !== c.day) throw new Error(`That clinic runs on ${c.day}. Pick a ${c.day} date.`);
        return saveEntry('clinicnew', { memberId: v.memberId, clinic: v.clinic, date: v.date, saw: v.saw }, rec && rec.id);
      } });
      return;
    }
    if (type === 'leave') {
      openModal(editing ? 'Edit leave' : (isAdmin() ? 'Add leave' : 'Request leave'), [
        memberField(type, rec),
        `<div class="fgrid">${F.date('from', 'From', rec ? rec.from : today, { req: true })}${F.date('to', 'To (last day of leave)', rec ? rec.to : today, { req: true })}</div>`,
        F.select('leaveType', 'Type of leave', LEAVE_TYPES.map((x) => [x, x]), rec ? rec.leaveType : 'Annual', { req: true }),
        F.area('notes', 'Notes / who covers (optional)', rec ? rec.notes : ''),
      ].join(''), { intro: `Working days (Sun–Thu) are counted automatically. ${isAdmin() ? '' : 'Each consultant this resident is assigned with in clinic sees the dates on their home page. '}${intro}`, submitLabel: sendLabel, extra: delButton(rec), onSubmit: (v) => {
        if (v.to < v.from) throw new Error('The last day is before the first day.');
        return saveEntry('leave', { memberId: v.memberId, from: v.from, to: v.to, leaveType: v.leaveType, notes: v.notes || '' }, rec && rec.id);
      } });
    }
  }

  function assignWeek() { return UI.week || sundayOf(todayISO()); }
  function readAssignSpan(form) {
    const week = assignWeek();
    const mode = form && form.querySelector('input[name="span"]:checked') ? form.querySelector('input[name="span"]:checked').value : 'onward';
    if (mode === 'period') {
      const fromEl = form.querySelector('#f-from');
      const toEl = form.querySelector('#f-to');
      return { mode, from: fromEl ? fromEl.value : '', to: toEl ? toEl.value : '' };
    }
    return { mode: 'onward', from: week, to: '' };
  }
  function assignChecksHtml(span, checked) {
    const groups = [['fellow', 'CAP fellows'], ['resident', 'Psychiatry residents'], ['rotfellow', 'Rotator fellows'], ['rotresident', 'Rotator residents']];
    const html = groups.map(([g, lab]) => {
      const ids = sortMembers((D.members || []).filter((m) => m.grp === g && memberSpanOverlaps(m.id, span.from, span.to)).map((m) => m.id));
      if (!ids.length) return '';
      return `<div class="grp">${esc(lab)}</div>${ids.map((id) => `<label><input type="checkbox" name="ids" value="${esc(id)}" ${checked.has(id) ? 'checked' : ''}><span class="dot ${gcls(MI[id])}"></span>${esc(MI[id].name)} <small class="muted">${esc(MI[id].level || '')}</small></label>`).join('')}`;
    }).join('');
    return html || '<p class="muted" style="margin:0">No one is with the department in these dates.</p>';
  }
  function paintAssignPeople() {
    const form = document.getElementById('mform');
    const box = document.getElementById('assign-people');
    if (!form || !box) return;
    const span = readAssignSpan(form);
    const dates = document.getElementById('assign-dates');
    if (dates) dates.hidden = span.mode !== 'period';
    const checked = new Set([].concat(formValues(form).ids || []));
    if (!span.from || (span.mode === 'period' && (!span.from || !span.to))) {
      box.innerHTML = '<p class="muted" style="margin:0">Choose the start and end dates.</p>';
      return;
    }
    if (span.to && span.to < span.from) {
      box.innerHTML = '<p class="muted" style="margin:0">The end date is before the start date.</p>';
      return;
    }
    box.innerHTML = assignChecksHtml(span, checked);
  }
  async function saveAssignSpan(clinicKey, ids, closedOn, from, to) {
    const end = to || '';
    const base = periodFor(from);
    const same = periods().filter((p) => p.from === from && (p.to || '') === end);
    const target = same.length ? same[same.length - 1] : null;
    const src = target || base || { assign: {}, closed: [], note: '' };
    const assign = JSON.parse(JSON.stringify(src.assign || {}));
    assign[clinicKey] = ids;
    let closed = (src.closed || []).filter((k) => k !== clinicKey);
    if (closedOn) closed = closed.concat([clinicKey]);
    if (target) {
      await S.savePeriod(Object.assign({}, target, { assign, closed }));
      return;
    }
    await S.savePeriod({
      id: 'p-' + uuid().slice(0, 8),
      label: end ? `${fmtDY(from)} – ${fmtDY(end)}` : `From ${fmtDY(from)}`,
      from,
      to: end,
      note: (base && base.note) || '',
      assign,
      closed,
    });
  }
  function openAssign(periodId, key) {
    const p = (D.periods || []).find((x) => x.id === periodId);
    const c = clinicOf(key);
    if (!p || !c) return;
    const week = assignWeek();
    const weekEnd = addDays(week, 4);
    const span = { mode: 'onward', from: week, to: '' };
    const cur = new Set(((p.assign || {})[key] || []).filter((id) => memberSpanOverlaps(id, span.from, span.to)));
    openModal(`${consultantShort(c.consultant)}${c.label ? ' (' + c.label + ')' : ''} · ${c.day} ${c.half}`, [
      '<fieldset class="field" style="border:0;padding:0;margin:0"><legend class="lab" style="font-size:13px;font-weight:700;margin-bottom:4px">Apply this edit</legend><div class="choices">',
      '<label><input type="radio" name="span" value="onward" data-change="assign-span" checked> From this week onward</label>',
      '<label><input type="radio" name="span" value="period" data-change="assign-span"> A specific period</label>',
      '</div></fieldset>',
      `<div id="assign-dates" hidden><div class="fgrid">${F.date('from', 'From', week, { change: 'assign-span' })}${F.date('to', 'To', weekEnd, { change: 'assign-span' })}</div></div>`,
      `<div class="checks" id="assign-people">${assignChecksHtml(span, cur)}</div>`,
      F.check('closed', 'Closed in the regular weekly pattern', (p.closed || []).includes(key)),
    ].join(''), {
      wide: true,
      submitLabel: 'Save clinic',
      intro: 'From this week onward starts on Sunday of the week on screen and has no end date. A specific period applies only between the two dates. Weeks before that keep the pattern already there. A later pattern still takes over after its own start date. Names are limited to people whose time with us overlaps those dates.',
      onSubmit: async (v) => {
        const chosen = readAssignSpan(document.getElementById('mform'));
        if (chosen.mode === 'period') {
          if (!chosen.from || !chosen.to) throw new Error('Choose the start and end dates.');
          if (chosen.to < chosen.from) throw new Error('The end date is before the start date.');
        }
        const ids = [].concat(v.ids || []).filter((id) => memberSpanOverlaps(id, chosen.from, chosen.to));
        await saveAssignSpan(key, ids, !!v.closed, chosen.from, chosen.to);
        return chosen.to ? 'Saved for those dates' : 'Saved from this week onward';
      },
    });
  }
  function openClinicSpan(existing, preset) {
    if (!isAdmin()) return;
    const clinics = clinicsList().map((c) => [c.key, clinicLabel(c)]);
    if (!clinics.length) { toast('Add a clinic in Settings first.', true); return; }
    const row = existing || {};
    const clinicKey = row.clinicKey || (preset && preset.clinic) || '';
    const from = row.from || (preset && preset.date) || UI.week || todayISO();
    const knownClosed = clinicKey && from ? clinicIsClosed(clinicKey, from) : false;
    const state = row.state || (knownClosed ? 'open' : 'closed');
    openModal(row.id ? 'Edit this change' : 'Close or open a clinic', [
      F.select('clinic', 'Clinic', clinics, clinicKey, { req: true }),
      `<div class="fgrid">${F.date('from', 'Starts', from, { req: true })}${F.date('to', 'Ends', row.to || '', { hint: 'The last day this change applies. Required unless you tick No end date.' })}</div>`,
      F.check('openEnd', 'No end date', !!(row.id && !row.to)),
      F.radios('state', 'For these dates the clinic is', [['closed', 'Closed'], ['open', 'Open']], state, { req: true }),
      F.area('reason', 'Reason (optional)', row.reason || '', { maxlength: 200, hint: 'Shown on the schedule while the clinic is closed. 200 characters at most.' }),
    ].join(''), {
      intro: 'The weekly pattern stays as it is. After the end date, this clinic goes back to that pattern. Tick No end date to keep this from the start date onward.',
      submitLabel: 'Save',
      onSubmit: (v) => saveClinicSpan(row.id, v),
    });
  }
  async function saveClinicSpan(id, v) {
    if (!isAdmin()) throw new Error('Only the admin can change the schedule.');
    if (!S.saveClinicEdit) throw new Error('Saving dated changes is not switched on yet.');
    const clinicKey = v.clinic;
    if (!clinicOf(clinicKey)) throw new Error('Choose a clinic.');
    if (!v.from) throw new Error('Choose a start date.');
    const to = v.openEnd ? '' : (v.to || '');
    if (!v.openEnd && !to) throw new Error('Choose an end date, or tick No end date.');
    if (to && to < v.from) throw new Error('The end date is before the start date.');
    if (v.state !== 'closed' && v.state !== 'open') throw new Error('Choose closed or open.');
    const reason = String(v.reason || '').trim();
    if (reason.length > 200) throw new Error('The reason can be at most 200 characters.');
    const row = { id: id || uuid(), clinicKey, from: v.from, to, state: v.state, reason };
    if (typeof ClinicEdits !== 'undefined' && ClinicEdits.overlaps(D.clinicEdits, row)) {
      throw new Error('Those dates overlap another change for this clinic. Edit that one, or pick different dates.');
    }
    await S.saveClinicEdit(row);
    return row.state === 'closed' ? 'Clinic closed for those dates' : 'Clinic open for those dates';
  }
  function endClinicSpan(row) {
    if (!isAdmin() || !row) return;
    const today = presToday();
    if (row.to && row.to < today) return;
    confirmBox('End this change now?', `${esc(clinicLabelKey(row.clinicKey))} follows the regular weekly pattern from today.`, 'End now', async () => {
      if (row.from >= today) await S.deleteClinicEdit(row.id);
      else await S.saveClinicEdit(Object.assign({}, row, { to: addDays(today, -1) }));
    }, 'The regular schedule shows from today');
  }
  function openPeriod(p) {
    const editing = !!p;
    const from = editing ? p.from : UI.week || defaultWeek();
    const copyOpts = periods().map((x) => [x.id, `${x.label || 'Pattern'} (${fmtDY(x.from)})`]);
    const src = periodFor(from);
    openModal(editing ? 'Edit pattern' : 'New weekly pattern', [
      F.text('label', 'Name', editing ? p.label : `Pattern from ${fmtD(from)}`, { req: true }),
      `<div class="fgrid">${F.date('from', 'Starts', from, { req: true })}${F.date('to', 'Ends (optional)', editing ? p.to : '', { hint: 'Leave empty to keep it until the next pattern.' })}</div>`,
      editing ? '' : F.select('copy', 'Start from a copy of', copyOpts, src ? src.id : '', { blank: 'An empty schedule' }),
      F.area('note', 'Note shown above the schedule (optional)', editing ? p.note : ''),
    ].join(''), {
      submitLabel: editing ? 'Save' : 'Create pattern',
      onSubmit: async (v) => {
        if (v.to && v.to < v.from) throw new Error('The end date is before the start date.');
        if (editing) { await S.savePeriod(Object.assign({}, p, { label: v.label, from: v.from, to: v.to || '', note: v.note || '' })); return 'Pattern saved'; }
        const base = (D.periods || []).find((x) => x.id === v.copy);
        await S.savePeriod({ id: 'p-' + uuid().slice(0, 8), label: v.label, from: v.from, to: v.to || '', note: v.note || '', assign: base ? JSON.parse(JSON.stringify(base.assign || {})) : {}, closed: base ? (base.closed || []).slice() : [] });
        UI.week = sundayOf(v.from);
        return 'Pattern created';
      },
    });
  }
  const SCHEDULE_GRPS = ['resident', 'fellow', 'rotresident', 'rotfellow'];
  const ADD_HALVES = [
    ['sun_am', 'Sun', 'AM', 'Sunday morning'], ['sun_pm', 'Sun', 'PM', 'Sunday afternoon'],
    ['tue_am', 'Tue', 'AM', 'Tuesday morning'], ['tue_pm', 'Tue', 'PM', 'Tuesday afternoon'],
    ['wed_am', 'Wed', 'AM', 'Wednesday morning'], ['wed_pm', 'Wed', 'PM', 'Wednesday afternoon'],
  ];
  const STAFF_ROLES = [['cliniccoord', 'Clinic coordinator'], ['rescoord', 'Resident coordinator'], ['chief', 'Chief resident']];
  function roleForGroup(grp, staffRole) {
    if (grp === 'staff') return staffRole || 'cliniccoord';
    return { consultant: 'consultant', fellow: 'fellow', resident: 'resident', rotfellow: 'rotfellow', rotresident: 'rotresident' }[grp] || 'viewer';
  }
  function grantablePages() {
    const out = [];
    NAV_GROUPS.forEach(([, items]) => items.forEach(([id, label, need]) => {
      if (need === 'admin' || ADMIN_PAGES.indexOf(id) >= 0) return;
      if (id === 'svc') return;
      out.push([id, label]);
    }));
    return out;
  }
  // The Department name editor. Same pages as the role checklist, plus Service visits.
  // Service visits stays off the role default and off Add a person. A tick here is
  // saved with admin_set_access, which is the grant app_page already reads.
  function personAccessPages() {
    const out = [];
    NAV_GROUPS.forEach(([, items]) => items.forEach(([id, label, need]) => {
      if (need === 'admin' || ADMIN_PAGES.indexOf(id) >= 0) return;
      out.push([id, label]);
    }));
    return out;
  }
  function roleGuess(m) {
    if (!m) return 'viewer';
    if (m.grp !== 'staff') return roleForGroup(m.grp);
    const level = String(m.level || '').toLowerCase();
    if (level.indexOf('chief') >= 0) return 'chief';
    if (level.indexOf('resident') >= 0) return 'rescoord';
    return 'cliniccoord';
  }
  function samePageIds(a, b) {
    if (!a || !b || a.length !== b.length) return false;
    return a.every((id) => b.indexOf(id) >= 0);
  }
  function personPageOn(m, id) {
    if (id === 'svc') return false;
    if (Array.isArray(m.pages)) {
      if (m.pages.indexOf(id) >= 0) return true;
      return false;
    }
    return checklistPages(roleGuess(m)).indexOf(id) >= 0;
  }
  function openMemberAccess(m) {
    if (!isAdmin() || !m) return;
    const acct = accountOfMember(m.id);
    if (acct && KEPT_ROLES.indexOf(acct.role) < 0) {
      openModal(m.name, '<p style="margin:0">Give this account a role on the Accounts page before changing pages.</p>', {});
      return;
    }
    if (acct && acct.role === 'pending') {
      openModal(m.name, '<p style="margin:0">Give this account a role on the Accounts page before changing pages.</p>', {});
      return;
    }
    const linked = !!(acct && acct.user_id && acct.role);
    const boxes = personAccessPages().map(([id, label]) => {
      const adminKeeps = linked && acct.role === 'admin' && id === 'svc';
      const svcLocked = !linked && id === 'svc';
      const on = adminKeeps || (linked ? !!durableOpen(acct, id) : personPageOn(m, id));
      const dis = (adminKeeps || svcLocked) ? ' disabled' : '';
      const beside = svcLocked ? ' <span class="muted">Service visit needs an account: link one on the Accounts page, then tick it here.</span>' : '';
      return `<label><input type="checkbox" name="pages" value="${esc(id)}"${on ? ' checked' : ''}${dis}>${esc(label)}${beside}</label>`;
    }).join('');
    const note = linked
      ? 'Home stays open. This changes the menu for this account. It does not change the role. Service visit is not one of the usual pages. Tick it to open it for this person, or clear it to close it.'
      : 'This name has no account yet. The list is saved on the name.';
    const adminNote = linked && acct.role === 'admin' ? '<p class="small muted" style="margin:0">The admin always keeps Service visit.</p>' : '';
    openModal('Pages for ' + m.name, `<div class="checks" id="member-access">${boxes}</div>${adminNote}`, {
      wide: true,
      intro: note,
      submitLabel: 'Save',
      onSubmit: (v) => savePersonAccess(m.id, [].concat(v.pages || [])),
    });
  }
  async function savePersonAccess(memberId, pageIds) {
    if (!isAdmin()) throw new Error('Only the admin can change access.');
    const m = MI[memberId];
    if (!m) throw new Error('That person is no longer on the list.');
    const allowed = personAccessPages().map(([id]) => id);
    const want = [];
    [].concat(pageIds || []).forEach((id) => {
      if (!id || want.indexOf(id) >= 0) return;
      if (allowed.indexOf(id) < 0) throw new Error('That page cannot be changed here.');
      want.push(id);
    });
    const acct = accountOfMember(m.id);
    if (acct && KEPT_ROLES.indexOf(acct.role) < 0) throw new Error('Give this account a role on the Accounts page first.');
    if (acct && acct.role === 'pending') throw new Error('Give this account a role on the Accounts page first.');
    if (acct && acct.user_id && acct.role) {
      if (!S.setAccess) throw new Error('Access cannot be saved from here.');
      const jobs = [];
      personAccessPages().forEach(([id, label]) => {
        if (acct.role === 'admin' && id === 'svc') return;
        const open = want.indexOf(id) >= 0;
        if (open !== !!durableOpen(acct, id)) jobs.push({ id, label, open });
      });
      if (!jobs.length) return 'No change to save';
      const saved = [];
      for (let i = 0; i < jobs.length; i++) {
        try {
          await S.setAccess(acct.user_id, jobs[i].id, jobs[i].open);
          saved.push(jobs[i].label);
        } catch (err) {
          const done = saved.length ? `Saved ${saved.join(', ')}. ` : '';
          let message = (err && err.message) || 'Could not save.';
          if (jobs[i].id === 'clcounts' && /unknown page/i.test(message)) message = 'Monthly CL Counts is not its own page in the database yet. Apply the schema update, then save this tick.';
          throw new Error(`${done}Not saved for ${jobs[i].label}: ${message}`);
        }
      }
      return 'Access saved';
    }
    // Service visits lives on the account, not on the name. A disabled tick is
    // not submitted. If it arrives anyway, ignore it and still save the rest.
    const shown = personAccessPages().map(([id]) => id);
    const shownWant = shown.filter((id) => id !== 'svc' && want.indexOf(id) >= 0);
    const shownNow = shown.filter((id) => id !== 'svc' && personPageOn(m, id));
    if (samePageIds(shownNow, shownWant)) return 'No change to save';
    const current = Array.isArray(m.pages)
      ? m.pages.filter((id) => id && id !== 'home')
      : checklistPages(roleGuess(m));
    const hidden = current.filter((id) => id !== 'svc' && shown.indexOf(id) < 0 && ADMIN_PAGES.indexOf(id) < 0);
    const next = hidden.slice();
    shownWant.forEach((id) => { if (next.indexOf(id) < 0) next.push(id); });
    if (!S.saveMember) throw new Error('Access cannot be saved from here.');
    await S.saveMember(Object.assign({}, m, { pages: next }));
    return 'Access saved';
  }
  function checklistPages(role) {
    return pagesOpenTo(role, 'linked').filter((id) => id !== 'home' && ADMIN_PAGES.indexOf(id) < 0 && id !== 'svc');
  }
  function accessBoxes(role) {
    const on = checklistPages(role);
    return grantablePages().map(([id, label]) => `<label><input type="checkbox" name="pages" value="${esc(id)}" ${on.indexOf(id) >= 0 ? 'checked' : ''}>${esc(label)}</label>`).join('');
  }
  function okEmail(s) { return !s || (s.length <= 120 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s)); }
  function monthsBetween(from, to) {
    const out = [];
    if (!from || !to || to < from) return out;
    let m = monthOf(from);
    const end = monthOf(to);
    for (let guard = 0; m <= end && guard < 36; guard += 1) { out.push(m); m = addMonth(m, 1); }
    return out;
  }
  function placeInOrder(list, id, how) {
    const cur = (list || []).filter((x) => x !== id);
    if (how === 'next') cur.unshift(id);
    else cur.splice(Math.floor(Math.random() * (cur.length + 1)), 0, id);
    return cur;
  }
  function openAccessDefault(grp, role) {
    const staff = grp === 'staff';
    const start = role || (staff ? 'cliniccoord' : grp);
    const picker = staff
      ? `<div class="field"><label for="f-role">Which role</label><select id="f-role" name="role" data-change="access-role">${STAFF_ROLES.map(([v, l]) => `<option value="${esc(v)}" ${v === start ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select></div>`
      : F.hidden('role', start);
    openModal('Default access', `${picker}<p class="small muted" style="margin:0">These pages open for a new ${esc(staff ? 'person in this role' : 'person in this group')}. Home always stays open. You can still change one account later under Accounts.</p><div class="checks" id="access-boxes">${accessBoxes(start)}</div>`, {
      wide: true,
      submitLabel: 'Save',
      onSubmit: async (v) => {
        const pages = [].concat(v.pages || []).filter((id) => id && id !== 'svc' && ADMIN_PAGES.indexOf(id) < 0);
        const access = Object.assign({}, cfg().access || {});
        access[v.role || start] = pages;
        await S.saveCfg({ access });
        return 'Default access saved';
      },
    });
  }
  function openMember(m) {
    if (!m) return openNewMember();
    const cons = sortMembers((D.members || []).filter((x) => x.grp === 'consultant').map((x) => x.id)).map((id) => [id, MI[id].name]);
    openModal('Edit member', [
      F.text('name', 'Full name', m.name, { req: true }),
      `<div class="fgrid">${F.select('grp', 'Group', GROUPS, m.grp, { req: true })}${F.text('level', 'Level / title', m.level || '', { ph: 'R3, R4, F1, Consultant…' })}</div>`,
      `<div class="fgrid">${F.text('phone', 'Phone', m.phone || '', { type: 'tel', ph: '+966 5X XXX XXXX' })}${F.text('email', 'Email', m.email || '', { type: 'email' })}</div>`,
      F.text('short', 'Short name (consultants)', m.short || '', { ph: 'e.g. Dr. Noor' }),
      F.text('specialty', 'Specialty', m.specialty || '', { ph: 'Leave blank if you do not know it yet' }),
      F.select('supervisorId', 'Supervisor (psychiatry residents)', cons, m.supervisorId || '', { blank: 'Not assigned yet' }),
      `<div class="fgrid">${F.date('from', 'With us from', m.from || '')}${F.date('to', 'With us until', m.to || '')}</div>`,
      F.area('notes', 'Notes (optional)', m.notes || ''),
    ].join(''), {
      submitLabel: 'Save', extra: `<button type="button" class="btn danger" data-act="member-del" data-id="${esc(m.id)}">Delete</button>`,
      onSubmit: async (v) => {
        if (!String(v.name || '').trim()) throw new Error('Write the name.');
        if (v.to && v.from && v.to < v.from) throw new Error('The end date is before the start date.');
        if (!okEmail(String(v.email || '').trim())) throw new Error('Check the email address.');
        if (!okPhone(v.phone)) throw new Error('Check the phone number.');
        const base = Object.assign({}, m, {
          name: v.name, grp: v.grp, level: v.level || '', phone: v.phone || '', email: v.email || '',
          short: v.short || '', specialty: v.specialty || '', supervisorId: v.supervisorId || '',
          from: v.from || '', to: v.to || '', notes: v.notes || '',
        });
        await S.saveMember(base);
        return 'Saved';
      },
    });
  }
  function openNewMember() {
    const cons = sortMembers((D.members || []).filter((x) => x.grp === 'consultant').map((x) => x.id)).map((id) => [id, MI[id].name]);
    const clinicFields = ADD_HALVES.map(([name, day, half, label]) => {
      const opts = clinicsList().filter((c) => c.day === day && c.half === half).map((c) => [c.key, clinicLabel(c)]);
      return F.select(name, label, opts, '', { blank: 'Not this session' });
    }).join('');
    const turnOpts = [['no', 'No'], ['next', 'Next'], ['random', 'Random']];
    const turns = [
      ['consult', 'New Consultation Rotation'],
      ['call', 'Consultation Calls'], ['new', 'OPD new pt Rotation'],
    ].map(([k, lab]) => F.radios('turn_' + k, lab, turnOpts, 'no')).join('');
    openModal('Add a person', [
      F.text('name', 'Full name', '', { req: true, ph: 'e.g. Dr. Sara Alqahtani' }),
      `<div class="fgrid">${F.select('grp', 'Group', GROUPS, 'resident', { req: true, change: 'member-grp' })}${F.text('level', 'Level / title', '', { ph: 'R3, R4, F1…' })}</div>`,
      `<div id="member-staff" hidden>${F.select('staffRole', 'Account role', STAFF_ROLES, 'cliniccoord', { change: 'member-staff' })}</div>`,
      `<div class="fgrid">${F.text('phone', 'Phone, if you have it', '', { type: 'tel', ph: '+966 5X XXX XXXX' })}${F.text('email', 'Email, if you have it', '', { type: 'email' })}</div>`,
      F.text('specialty', 'Specialty', '', { ph: 'Leave blank if you do not know it yet' }),
      F.text('short', 'Short name (consultants)', '', { ph: 'e.g. Dr. Noor' }),
      F.select('supervisorId', 'Supervisor (psychiatry residents)', cons, '', { blank: 'Not assigned yet' }),
      `<div class="fgrid">${F.date('from', 'With us from', '')}${F.date('to', 'With us until', '')}</div>`,
      `<div class="stack"><b>What they can open</b><p class="small muted" style="margin:0">This starts from the usual list for the group. Change any tick before you save.</p><div class="checks" id="access-boxes">${accessBoxes('resident')}</div></div>`,
      `<div id="member-clinics" class="stack"><b>Clinic Schedule</b><p class="small muted" style="margin:0">Sunday, Tuesday and Wednesday. Pick a clinic for a session, or leave every session blank.</p>${clinicFields}</div>`,
      `<div id="member-turns" class="stack"><b>Turns</b><p class="small muted" style="margin:0">Next puts them first when the counts are equal. Random picks a place in the list. Their dates are used straight away. A consult-call week that already has someone is left as it is.</p>${turns}</div>`,
    ].join(''), {
      wide: true,
      submitLabel: 'Add',
      onSubmit: (v) => saveNewMember(v),
    });
  }
  async function saveNewMember(v) {
    const name = String(v.name || '').trim();
    if (!name) throw new Error('Write the name.');
    if (!okEmail(String(v.email || '').trim())) throw new Error('Check the email address.');
    if (!okPhone(v.phone)) throw new Error('Check the phone number.');
    const scheduled = SCHEDULE_GRPS.indexOf(v.grp) >= 0;
    if (scheduled && (!v.from || !v.to)) throw new Error('Write the dates they will be with us.');
    if (v.to && v.from && v.to < v.from) throw new Error('The end date is before the start date.');
    const pages = [].concat(v.pages || []).filter((id) => id && id !== 'svc' && ADMIN_PAGES.indexOf(id) < 0);
    const id = 'm-' + uuid().slice(0, 8);
    const base = {
      id, name, grp: v.grp, level: v.level || '', phone: v.phone || '', email: String(v.email || '').trim(),
      short: v.short || '', specialty: v.specialty || '', supervisorId: v.supervisorId || '',
      from: v.from || '', to: v.to || '', notes: '', sort: 50, pages,
    };
    const clinicKeys = scheduled ? ADD_HALVES.map(([name]) => v[name]).filter(Boolean) : [];
    const turnNew = v.turn_new || 'no';
    if (turnNew !== 'no' && !clinicKeys.some((key) => { const c = clinicOf(key); return c && c.trackNew; })) {
      throw new Error('Pick a new-patient clinic, or choose No for that turn.');
    }
    const period = clinicKeys.length ? periodFor(base.from || todayISO()) : null;
    if (clinicKeys.length && !period) throw new Error('There is no clinic pattern covering that start date. Add one on the clinic schedule, then add this person.');
    const rosters = v.grp === 'resident' && base.from && base.to ? JSON.parse(JSON.stringify(cfg().rosters || {})) : null;
    if (rosters) {
      monthsBetween(base.from, base.to).forEach((m) => {
        const list = rosters[m] || [];
        if (list.indexOf(id) < 0) list.push(id);
        rosters[m] = list;
      });
    }
    let orders = null;
    if (scheduled) {
      orders = JSON.parse(JSON.stringify(cfg().orders || {}));
      orders.clinic = orders.clinic || {};
      if (!orders.out || typeof orders.out !== 'object') orders.out = {};
      if (!orders.out.clinic || typeof orders.out.clinic !== 'object') orders.out.clinic = {};
      const drop = (list) => (list || []).filter((x) => x !== id);
      [['consult', v.turn_consult || 'no'], ['call', v.turn_call || 'no']].forEach(([key, how]) => {
        orders.out[key] = drop(orders.out[key]);
        orders[key] = drop(orders[key]);
        if (how === 'no') orders.out[key].push(id);
        else orders[key] = placeInOrder(orders[key], id, how);
      });
      clinicKeys.forEach((key) => {
        const c = clinicOf(key);
        if (!c || !c.trackNew) return;
        orders.clinic[key] = drop(orders.clinic[key]);
        orders.out.clinic[key] = drop(orders.out.clinic[key]);
        if (turnNew === 'no') orders.out.clinic[key].push(id);
        else orders.clinic[key] = placeInOrder(orders.clinic[key], id, turnNew);
      });
    }
    await S.saveMember(base);
    if (period) {
      const assign = JSON.parse(JSON.stringify(period.assign || {}));
      clinicKeys.forEach((key) => {
        const list = assign[key] || [];
        if (list.indexOf(id) < 0) list.push(id);
        assign[key] = list;
      });
      await S.savePeriod(Object.assign({}, period, { assign }));
    }
    const patch = {};
    if (rosters) patch.rosters = rosters;
    if (orders) patch.orders = orders;
    if (patch.rosters || patch.orders) await S.saveCfg(patch);
    let callNote = '';
    if (scheduled && v.turn_call && v.turn_call !== 'no') {
      const start = base.from > todayISO() ? base.from : todayISO();
      const weeks = (D.oncall || []).filter((w) => w.from >= start && (!base.to || w.from <= base.to));
      const empty = weeks.filter((w) => !w.memberId).slice().sort(byKey('from'));
      if (empty.length) {
        const week = v.turn_call === 'random' ? empty[Math.floor(Math.random() * empty.length)] : empty[0];
        await S.saveOncall(Object.assign({}, week, { memberId: id }));
      } else if (weeks.length) callNote = ' Consult-call weeks in those dates already have someone, so that list was not changed.';
      else callNote = ' There is no consult-call week in those dates yet, so none was filled.';
    }
    return 'Added.' + callNote;
  }
  function openOncall(w) {
    const editing = !!w;
    const last = oncallSorted().slice(-1)[0];
    const from = editing ? w.from : (last ? addDays(last.from, 7) : defaultWeek());
    openModal(editing ? 'Edit consult-call week' : 'Add consult-call week', [
      `<div class="fgrid">${F.date('from', 'From (Sunday)', from, { req: true })}${F.date('to', 'To (Thursday)', editing ? w.to : addDays(from, 4), { req: true })}</div>`,
      F.select('memberId', 'Resident on call', sortMembers((D.members || []).filter((m) => m.grp === 'resident' || m.grp === 'fellow').map((m) => m.id)).map((id) => [id, `${MI[id].name} (${MI[id].level || ''})`]), editing ? w.memberId : '', { req: true, blank: 'Choose…' }),
      F.text('note', 'Note (optional)', editing ? w.note : ''),
    ].join(''), {
      submitLabel: 'Save',
      onSubmit: async (v) => {
        if (v.to < v.from) throw new Error('The end date is before the start date.');
        await S.saveOncall({ id: editing ? w.id : 'w-' + v.from + '-' + uuid().slice(0, 4), from: v.from, to: v.to, memberId: v.memberId, note: v.note || '' });
        return 'Saved';
      },
    });
  }
  function openPres(p) {
    const editing = !!p;
    const date = editing ? p.date : nextMonday();
    // consultants belong here too: the crash courses are theirs
    const speakers = sortMembers((D.members || []).map((m) => m.id)).map((id) => [id, `${MI[id].name}${MI[id].level ? ` (${MI[id].level})` : ''}`]);
    openModal(editing ? 'Edit this activity' : 'Add a Monday activity', [
      F.date('date', 'Date', date, { req: true }),
      F.radios('kind', 'What happens', PRES_KINDS, editing ? p.kind : 'talk', { req: true }),
      `<div class="fgrid">${F.text('startTime', 'Starts', editing ? p.startTime : '11:00', { type: 'time' })}${F.text('endTime', 'Ends', editing ? p.endTime : '12:00', { type: 'time' })}</div>`,
      F.select('memberId', 'Who gives it', speakers, editing ? p.memberId : '', { blank: '—', hint: 'If two people share it, pick one and put the other in the note.' }),
      F.text('topic', 'Topic', editing ? p.topic : ''),
      F.text('note', 'Note (optional)', editing ? p.note : ''),
    ].join(''), {
      intro: 'Add one of these for each lecture, so a day can hold several activities.',
      submitLabel: 'Save',
      onSubmit: async (v) => {
        const speaks = v.kind === 'talk' || v.kind === 'course';
        if (speaks && !v.memberId) throw new Error('Choose who is presenting.');
        if (v.startTime && v.endTime && v.endTime <= v.startTime) throw new Error('The end time is not after the start time.');
        await S.savePres({
          id: editing ? p.id : 'pr-' + v.date + '-' + uuid().slice(0, 4), date: v.date, kind: v.kind,
          memberId: speaks ? v.memberId : '', topic: v.topic || '', note: v.note || '',
          startTime: v.startTime || '', endTime: v.endTime || '',
        });
        return 'Saved';
      },
    });
  }
  function presSwapSide(p) {
    const who = hasSpeaker(p) && p.memberId ? mname(p.memberId) : presKind(p.kind);
    const topic = p.topic ? ` · ${p.topic}` : '';
    const time = timeRange(p);
    return `${who}${topic} on ${fmtLong(p.date)}${time ? ', ' + time : ''}`;
  }
  function presSwapLine(a, b) {
    if (!a || !b) return 'Choose two activities.';
    if (a.id === b.id) return 'Choose two different activities.';
    return `${presSwapSide(a)} <-> ${presSwapSide(b)}`;
  }
  function paintPresSwapPreview() {
    const box = document.getElementById('swap-preview');
    const how = document.getElementById('swap-how');
    if (!box) return;
    const mode = (document.querySelector('#mform input[name="mode"]:checked') || {}).value || 'slot';
    const leftId = (document.getElementById('f-left') || {}).value || '';
    const rightId = (document.getElementById('f-right') || {}).value || '';
    const left = (D.pres || []).find((p) => p.id === leftId);
    const right = (D.pres || []).find((p) => p.id === rightId);
    box.textContent = presSwapLine(left, right);
    if (how) {
      how.textContent = mode === 'presenter'
        ? 'Each date keeps its topic, slides, type and time. Only the presenter changes. A topic already sent stays on that date.'
        : 'Each activity keeps its presenter, topic, slides and type, and takes the other date and time. The supervisor moves with the presenter.';
    }
  }
  function openPresSwap(fixedId) {
    const ps = presSorted();
    if (ps.length < 2) { toast('Add another activity before swapping.', true); return; }
    const fixed = fixedId ? ps.find((p) => p.id === fixedId) : null;
    if (fixedId && !fixed) return;
    const left0 = fixed || ps[0];
    const right0 = ps.find((p) => p.id !== left0.id);
    const rightOpts = ps.filter((p) => p.id !== left0.id).map((p) => [p.id, presSwapSide(p)]);
    const leftField = fixed
      ? `<p class="small" style="margin:0"><b>First activity.</b> ${esc(presSwapSide(fixed))}</p><input type="hidden" id="f-left" name="left" value="${esc(fixed.id)}">`
      : F.select('left', 'First activity', ps.map((p) => [p.id, presSwapSide(p)]), left0.id, { req: true, change: 'pres-swap-preview' });
    const line = presSwapLine(left0, right0);
    openModal('Swap two Monday activities', [
      `<fieldset class="field" style="border:0;padding:0;margin:0"><legend class="lab" style="font-size:13px;font-weight:700;margin-bottom:4px">What to swap</legend><div class="choices"><label><input type="radio" name="mode" value="slot" checked data-change="pres-swap-preview">Dates and times</label><label><input type="radio" name="mode" value="presenter" data-change="pres-swap-preview">Presenters only</label></div></fieldset>`,
      leftField,
      F.select('right', 'Second activity', rightOpts, right0.id, { req: true, change: 'pres-swap-preview' }),
      `<p class="note swap-preview" id="swap-preview">${esc(line)}</p>`,
      '<p class="small muted" id="swap-how" style="margin:0">Each activity keeps its presenter, topic, slides and type, and takes the other date and time. The supervisor moves with the presenter.</p>',
    ].join(''), {
      wide: true,
      intro: 'No email is sent now. Reminders follow the dates after the swap.',
      submitLabel: 'Swap',
      onSubmit: async (v) => {
        const mode = v.mode === 'presenter' ? 'presenter' : 'slot';
        if (!v.left || !v.right) throw new Error('Choose two activities.');
        if (v.left === v.right) throw new Error('Choose two different activities.');
        if (!S.swapPres) throw new Error('Swap is not available on this page.');
        await S.swapPres(v.left, v.right, mode);
        return 'Swapped';
      },
    });
  }
  function openClinic(c) {
    const editing = !!c;
    const cons = sortMembers((D.members || []).filter((x) => x.grp === 'consultant').map((x) => x.id)).map((id) => [id, MI[id].name]);
    openModal(editing ? 'Edit clinic' : 'Add clinic', [
      `<div class="fgrid">${F.select('day', 'Day', ['Sun', 'Mon', 'Tue', 'Wed', 'Thu'].map((d) => [d, d]), editing ? c.day : 'Sun', { req: true })}${F.select('half', 'Session', [['AM', 'Morning'], ['PM', 'Afternoon']], editing ? c.half : 'AM', { req: true })}</div>`,
      F.select('consultant', 'Consultant', cons, editing ? c.consultant : '', { req: true, blank: 'Choose…' }),
      F.text('label', 'Type (optional)', editing ? c.label : '', { ph: 'New, Follow-Up, Group Therapy…' }),
      F.date('from', 'Starts on (optional)', editing ? (c.from || '') : '', { hint: 'Leave empty if it already runs. Before this date the clinic is hidden from the schedule and not checked.' }),
      F.check('trackNew', 'Track new patients in this clinic', editing ? c.trackNew : true),
      F.text('newSlots', 'New patients each time it runs', editing ? clinicSlots(c) || 2 : 2, { type: 'number', min: 1, max: 5, inputmode: 'numeric', hint: 'A new-patient clinic usually takes 2, a mixed clinic 1. This is how many residents are shown as next in turn.' }),
    ].join(''), {
      submitLabel: 'Save',
      onSubmit: async (v) => {
        const list = clinicsList().map((x) => Object.assign({}, x));
        const item = { key: editing ? c.key : 'k-' + uuid().slice(0, 6), day: v.day, half: v.half, consultant: v.consultant, label: v.label || '', trackNew: !!v.trackNew };
        if (v.from) item.from = v.from;
        if (item.trackNew) item.newSlots = Math.min(5, Math.max(1, Number(v.newSlots) || (v.label === 'New' ? 2 : 1)));
        const i = list.findIndex((x) => x.key === item.key);
        if (i >= 0) list[i] = item; else list.push(item);
        const order = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4 };
        list.sort((a, b) => order[a.day] - order[b.day] || a.half.localeCompare(b.half));
        await S.saveCfg({ clinics: list });
        return 'Clinic saved';
      },
    });
  }

  // ================================================================ actions
  let toastTimer = 0;
  function toast(msg, bad) {
    const el = document.getElementById('toast');
    if (!el) return;
    el.textContent = msg;
    el.className = bad ? 'bad' : '';
    el.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { el.hidden = true; }, bad ? 6000 : 3200);
  }
  function friendly(e) {
    const code = e && e.code;
    const msg = String((e && e.message) || e || '');
    if (code === 'invalid_argument' || /row-level security|permission denied|not authori[sz]ed|42501|violates/i.test(msg)) {
      return `Your account can't save this. Ask ${adminName()} to check your role.`;
    }
    if (code === 'quota_exceeded') return 'The shared storage is full. Export the records in Settings and remove old ones.';
    if (code === 'resource_exhausted' || code === 'rate_limited') return 'Too many changes at once. Wait a few seconds and try again.';
    if (code === 'unavailable' || /network|failed to fetch/i.test(msg)) return 'Connection problem. Check your internet and try again.';
    return msg || 'Something went wrong. Try again.';
  }
  async function run(fn) {
    try { const r = await fn(); if (typeof r === 'string') toast(r); scheduleRender(); return true; } catch (e) { console.error(e); toast(friendly(e), true); return false; }
  }
  const findSub = (id) => (D.subs || []).find((s) => s.id === id);
  const findRec = (id) => (D.rec || []).find((r) => r.id === id);
  async function removeMemberEverywhere(id) {
    const drop = (list) => (Array.isArray(list) ? list.filter((x) => x !== id) : list);
    const rosters = JSON.parse(JSON.stringify(cfg().rosters || {}));
    let rosterChanged = false;
    Object.keys(rosters).forEach((month) => {
      const next = drop(rosters[month]);
      if (next.length !== (rosters[month] || []).length) { rosters[month] = next; rosterChanged = true; }
    });
    const orders = JSON.parse(JSON.stringify(cfg().orders || {}));
    let orderChanged = false;
    ['consult', 'call'].forEach((key) => {
      if ((orders[key] || []).indexOf(id) >= 0) { orders[key] = drop(orders[key]); orderChanged = true; }
    });
    Object.keys(orders.clinic || {}).forEach((key) => {
      if ((orders.clinic[key] || []).indexOf(id) >= 0) { orders.clinic[key] = drop(orders.clinic[key]); orderChanged = true; }
    });
    const out = orders.out || {};
    ['consult', 'call'].forEach((key) => {
      if ((out[key] || []).indexOf(id) >= 0) { out[key] = drop(out[key]); orderChanged = true; }
    });
    Object.keys(out.clinic || {}).forEach((key) => {
      if ((out.clinic[key] || []).indexOf(id) >= 0) { out.clinic[key] = drop(out.clinic[key]); orderChanged = true; }
    });
    const periods = (D.periods || []).map((p) => {
      const assign = JSON.parse(JSON.stringify(p.assign || {}));
      let changed = false;
      Object.keys(assign).forEach((key) => {
        if ((assign[key] || []).indexOf(id) >= 0) { assign[key] = drop(assign[key]); changed = true; }
      });
      return changed ? Object.assign({}, p, { assign }) : null;
    }).filter(Boolean);
    const patch = {};
    if (rosterChanged) patch.rosters = rosters;
    if (orderChanged) patch.orders = orders;
    if (window.GroupTherapy) {
      const next = GroupTherapy.dropMember(cfg().groupTherapy, id);
      if (JSON.stringify(next) !== JSON.stringify(GroupTherapy.clean(cfg().groupTherapy))) patch.groupTherapy = next;
    }
    // Remove the person first. If the database refuses, the schedule is left as it was.
    await S.deleteMember(id);
    if (patch.rosters || patch.orders || patch.groupTherapy) await S.saveCfg(patch);
    for (let i = 0; i < periods.length; i++) await S.savePeriod(periods[i]);
  }

  async function saveAccessEdit() {
    if (!isAdmin() || !S || !S.setAccess || !UI.accessDraft || UI.accessSaving) return;
    const page = grantKey(UI.page);
    const rows = accessAccounts().filter((a) => accessEditable(a, page)).map((a) => ({ userId: a.user_id, open: durableOpen(a, page), name: accountLabel(a) }));
    const jobs = PA().changes(rows, UI.accessDraft).filter((job) => !(job.userId === ME.uid && page === 'accounts' && !job.open));
    jobs.forEach((job) => {
      const row = rows.find((r) => r.userId === job.userId);
      job.name = row ? row.name : 'Account';
    });
    UI.accessSaving = true;
    UI.accessError = '';
    render();
    const saved = [];
    try {
      for (let i = 0; i < jobs.length; i++) {
        await S.setAccess(jobs[i].userId, page, jobs[i].open);
        saved.push(jobs[i].name);
      }
      UI.accessSaving = false;
      UI.accessEdit = false;
      UI.accessDraft = null;
      render();
    } catch (err) {
      const failed = jobs[saved.length] ? jobs[saved.length].name : 'Account';
      const done = saved.length ? `Saved for ${saved.join(', ')}. ` : '';
      let message = (err && err.message) || 'Could not save.';
      if (page === 'clcounts' && /unknown page/i.test(message)) message = 'Monthly CL Counts is not its own page in the database yet. Apply the SQL update, then save this tick.';
      UI.accessSaving = false;
      UI.accessError = `${done}Not saved for ${failed}: ${message}`;
      render();
    }
  }

  const ACTIONS = {
    go: (el) => {
      UI.page = PAGES.indexOf(el.dataset.page) >= 0 ? el.dataset.page : 'home';
      UI.denied = '';
      UI.accessOpen = false;
      UI.accessEdit = false;
      UI.accessDraft = null;
      UI.accessError = '';
      shutMenu();
      const g = groupOf(UI.page);
      if (g) UI.navGroup = g;
      LS.set('page', UI.page);
      try { history.replaceState(null, '', '#' + UI.page); } catch { /* ignore */ }
      render();
      window.scrollTo(0, 0);
    },
    'skip-main': () => { const m = document.getElementById('main'); if (m) { m.focus(); m.scrollIntoView({ block: 'start' }); } },
    menu: () => {
      if (UI.menu) shutMenu();
      else { UI.menu = true; if (phoneMenu()) menuFocus = 'open'; }
      render();
    },
    'menu-close': () => { shutMenu(); render(); },
    'nav-group': (el) => {
      const name = el.dataset.group;
      const open = UI.navGroup == null ? groupOf(UI.page) : UI.navGroup;
      UI.navGroup = open === name ? '' : name;
      render();
    },
    month: (el) => { const ms = monthsList(); const i = ms.indexOf(UI.month) + Number(el.dataset.dir); if (ms[i]) { UI.month = ms[i]; render(); } },
    week: (el) => { const d = Number(el.dataset.dir); UI.week = d === 0 ? defaultWeek() : addDays(UI.week || defaultWeek(), d); render(); },
    'print-week': () => window.print(),
    'pres-print': () => openPresPrint(),
    'pres-remind': (el) => { if (isAdmin()) openManualReminder(el.dataset.id || ''); },
    'pres-remind-reset': () => resetManualReminderText(),
    'pres-remind-new': () => startNewManualReminder(),
    'tpl-add': () => { if (isAdmin()) openTemplateEditor(''); },
    'tpl-edit': (el) => { if (isAdmin()) openTemplateEditor(el.dataset.id || ''); },
    'tpl-default': (el) => {
      if (!isAdmin()) return;
      const lib = manualLib();
      const book = lib.readTemplates(cfg().reminderTemplates);
      if (!book.templates.some((row) => row.id === el.dataset.id)) return;
      run(async () => {
        await S.saveCfg({ reminderTemplates: lib.packTemplates({ templates: book.templates, defaultId: el.dataset.id }) });
        return 'Default template saved';
      });
    },
    'tpl-del': (el) => {
      if (!isAdmin()) return;
      const lib = manualLib();
      if (el.dataset.id === lib.BUILTIN_ID) { toast('The built-in template cannot be deleted.', true); return; }
      confirmBox('Delete this template?', 'Send reminder will use the built-in email if this one was the default.', 'Delete', async () => {
        const book = lib.readTemplates(cfg().reminderTemplates);
        const templates = book.templates.filter((row) => row.id !== el.dataset.id);
        const defaultId = book.defaultId === el.dataset.id ? lib.BUILTIN_ID : book.defaultId;
        await S.saveCfg({ reminderTemplates: lib.packTemplates({ templates, defaultId }) });
      }, 'Template deleted');
    },
    'tpl-insert': (el) => {
      const area = document.getElementById('f-tplMessage');
      if (!area) return;
      const token = el.dataset.token || '';
      const start = area.selectionStart || 0;
      const end = area.selectionEnd || 0;
      area.value = area.value.slice(0, start) + token + area.value.slice(end);
      area.focus();
      area.selectionStart = area.selectionEnd = start + token.length;
    },
    'tpl-restore': () => {
      const lib = manualLib();
      const original = (UI.templateEditor && UI.templateEditor.original) || lib.builtinTemplate();
      const subject = document.getElementById('f-tplSubject');
      const message = document.getElementById('f-tplMessage');
      if (subject) subject.value = original.subject;
      if (message) message.value = original.message;
    },
    'pres-view': (el) => { UI.presView = el.dataset.view; render(); },
    'pres-jump': (el) => {
      const t = presToday();
      const target = el.dataset.to === 'next' ? mondayOnOrAfter(t) : t;
      if (presView() === 'past') { UI.presView = 'upcoming'; render(); }
      const row = [...document.querySelectorAll('tr[data-date]')].find((r) => r.dataset.date >= target);
      if (!row) { toast('Nothing is scheduled from that date on.', true); return; }
      row.classList.add('is-jump');
      row.scrollIntoView({ block: 'center' });
    },
    svc: (el) => svcModule().act(svcHost(), el),
    schedsend: (el) => window.ScheduleSend && ScheduleSend.act(ssHost(), el),
    schedcheck: (el) => window.ScheduleCheck && ScheduleCheck.act(scHost(), el),
    fellow: (el) => fellowModule().act(fellowHost(), el),
    'sched-edit': () => { UI.schedEdit = !UI.schedEdit; render(); },
    'group-therapy': () => openGroupList(),
    'gt-add': () => openGroupTherapy(null),
    'gt-edit': (el) => {
      if (!window.GroupTherapy) return;
      const entry = GroupTherapy.clean(cfg().groupTherapy).find((e) => e.id === el.dataset.id);
      if (entry) openGroupTherapy(entry);
    },
    'gt-delete': (el) => {
      if (!isAdmin() || !window.GroupTherapy) return;
      const id = el.dataset.id;
      confirmBox('Remove this group therapy?', 'The holds for everyone in it come off the schedule.', 'Remove', async () => {
        await S.saveCfg({ groupTherapy: GroupTherapy.withoutEntry(cfg().groupTherapy, id) });
      });
    },
    'gt-drop-member': (el) => {
      if (!isAdmin() || !window.GroupTherapy) return;
      const id = el.dataset.id;
      const memberId = el.dataset.member;
      const who = (MI[memberId] && MI[memberId].name) || 'This person';
      confirmBox(`Remove ${who} from this group?`, 'Their hold comes off the schedule. Everyone else stays.', 'Remove', async () => {
        await S.saveCfg({ groupTherapy: GroupTherapy.withoutMember(cfg().groupTherapy, id, memberId) });
        reopenGroups = true;
      });
    },
    'edit-assign': (el) => openAssign(el.dataset.period, el.dataset.clinic),
    'clinic-span-add': () => openClinicSpan(null, null),
    'clinic-span': (el) => openClinicSpan(null, { clinic: el.dataset.clinic, date: el.dataset.date }),
    'clinic-span-edit': (el) => openClinicSpan((D.clinicEdits || []).find((x) => x.id === el.dataset.id), null),
    'clinic-span-end': (el) => endClinicSpan((D.clinicEdits || []).find((x) => x.id === el.dataset.id)),
    'clinic-span-del': (el) => {
      const row = (D.clinicEdits || []).find((x) => x.id === el.dataset.id);
      if (!row) return;
      confirmBox('Delete this change?', `${esc(clinicLabelKey(row.clinicKey))} goes back to the regular weekly pattern for those dates.`, 'Delete', () => S.deleteClinicEdit(row.id));
    },
    'period-new': () => openPeriod(null),
    'period-edit': (el) => openPeriod((D.periods || []).find((p) => p.id === el.dataset.id)),
    'period-week': (el) => { UI.week = sundayOf(el.dataset.from); render(); window.scrollTo(0, 0); },
    'period-del': (el) => { const p = (D.periods || []).find((x) => x.id === el.dataset.id); if (p) confirmBox('Delete this pattern?', `“${esc(p.label)}” and its clinic assignments will be removed. Weeks it covered fall back to the previous pattern.`, 'Delete', () => S.deletePeriod(p.id)); },
    add: (el) => { closeModal(); openEntryForm(el.dataset.type, null); },
    'case-date': () => {
      const box = document.getElementById('case-dates');
      if (!box) return;
      const n = box.querySelectorAll('input[name=dates]').length;
      const div = document.createElement('div');
      div.className = 'field';
      div.innerHTML = `<label for="f-dates-${n}">Another date</label><input id="f-dates-${n}" name="dates" type="date">`;
      box.appendChild(div);
      const input = div.querySelector('input');
      if (input) input.focus();
    },
    rec: (el) => { const r = findRec(el.dataset.id); if (r && savesDirect(r.type)) openEntryForm(r.type, r); },
    'rec-del': (el) => { const r = findRec(el.dataset.id); if (r) confirmBox('Delete this entry?', 'It will no longer count in the totals.', 'Delete', () => S.deleteRecord(r.id)); },
    'clinic-day': (el) => {
      if (!isAdmin()) return;
      const date = el.dataset.date;
      const key = UI.clinic;
      const people = turnClinic(key, monthOf(date)).rows.filter((r) => inClinicDay(key, r.id, date));
      if (!people.length) { toast('Nobody is covering this clinic that day'); return; }
      const boxes = people.map((r) => {
        const rec = recs('clinicnew').find((x) => x.memberId === r.id && x.date === date && x.clinic === key);
        const p = subsOf('clinicnew', 'pending').find((x) => x.memberId === r.id && x.date === date && x.clinic === key);
        const on = (rec ? rec.saw : (p && p.saw)) === 'Yes';
        const note = rec ? rec.saw : (p ? 'waiting' : '');
        return `<label class="row" style="gap:8px;font-weight:400"><input type="checkbox" name="yes" value="${esc(r.id)}" ${on ? 'checked' : ''}>${esc(mname(r.id))}${note ? ` <span class="small muted">${esc(note)}</span>` : ''}</label>`;
      }).join('');
      openModal(fmtDY(date), boxes, {
        intro: 'Tick who saw a new patient. Everyone you leave unticked is saved as No. A resident can still send their own Yes or No.',
        submitLabel: 'Save this clinic',
        onSubmit: async (v) => {
          const yes = new Set([].concat(v.yes || []));
          const rows = people.map((r) => {
            const rec = recs('clinicnew').find((x) => x.memberId === r.id && x.date === date && x.clinic === key);
            const p = subsOf('clinicnew', 'pending').find((x) => x.memberId === r.id && x.date === date && x.clinic === key);
            return { id: (rec && rec.id) || (p && p.id) || uuid(), type: 'clinicnew', memberId: r.id, clinic: key, date, saw: yes.has(r.id) ? 'Yes' : 'No' };
          });
          await S.saveRecords(rows);
          return 'Saved';
        },
      });
    },
    'clinic-fill-no': (el) => {
      if (!isAdmin()) return;
      const key = el.dataset.key;
      const month = el.dataset.month;
      const rows = blankClinicCells(key, month);
      if (!rows.length) { toast('Nothing left unanswered'); return; }
      const n = rows.length === 1 ? '1 clinic day has' : `${rows.length} clinic days have`;
      confirmBox('Mark unanswered as No', `${n} already passed with no answer. They will be marked No. Days that already say Yes or No, and anything still waiting for approval, stay as they are.`, 'Mark as No', async () => {
        const fresh = blankClinicCells(key, month);
        await S.saveRecords(fresh.map((r) => ({ id: uuid(), type: 'clinicnew', memberId: r.memberId, clinic: r.clinic, date: r.date, saw: 'No' })));
      }, rows.length === 1 ? 'Marked 1 as No' : `Marked ${rows.length} as No`);
    },
    'assigned-add': () => { if (isAdmin()) openAssignedTask(null); },
    'assigned-edit': (el) => {
      const row = (D.assignedTasks || []).find((t) => t.id === el.dataset.id);
      if (row && isAdmin()) openAssignedTask(row);
    },
    'assigned-done': (el) => {
      const row = (D.assignedTasks || []).find((t) => t.id === el.dataset.id);
      if (!row || row.assigneeId !== ME.uid || row.status !== 'open') return;
      run(async () => { await S.markAssignedDone(row.id); return 'Marked done. It stays here until an admin verifies it.'; });
    },
    'assigned-verify': (el) => {
      if (!isAdmin()) return;
      run(async () => { await S.completeAssignedTask(el.dataset.id); return 'Verified'; });
    },
    'assigned-complete': (el) => {
      if (!isAdmin()) return;
      run(async () => { await S.completeAssignedTask(el.dataset.id); return 'Marked done'; });
    },
    'assigned-return': (el) => {
      if (!isAdmin()) return;
      run(async () => { await S.reopenAssignedTask(el.dataset.id); return 'Reopened'; });
    },
    cell: (el) => {
      const memberId = el.dataset.member, date = el.dataset.date;
      const rec = recs('clinicnew').find((r) => r.memberId === memberId && r.date === date && r.clinic === UI.clinic);
      if (rec && isAdmin()) return openEntryForm('clinicnew', rec);
      openEntryForm('clinicnew', null, { memberId, date, clinic: UI.clinic });
    },
    approve: (el) => { const s = findSub(el.dataset.id); if (s) run(async () => { await S.decide(s, true, ''); return 'Approved'; }); },
    reject: (el) => { const s = findSub(el.dataset.id); if (s) openModal('Not approve', F.area('note', 'Reason (the resident sees this)', '', { ph: 'e.g. Wrong date, please send it again' }), { submitLabel: 'Not approve', danger: true, onSubmit: async (v) => { await S.decide(s, false, v.note || ''); return 'Marked as not approved'; } }); },
    'approve-all': () => { const list = pendingAll(); confirmBox(`Approve all ${list.length}?`, 'Every waiting update will be approved now. Check the warnings first.', 'Approve all', async () => { for (const s of list) await S.decide(s, true, ''); }, `${list.length} updates approved`); },
    'cancel-sub': (el) => { const s = findSub(el.dataset.id); if (s) run(async () => { await S.cancelSub(s); return 'Withdrawn'; }); },
    copy: (el) => copyText(el.dataset.text, el),
    'close-modal': () => closeModalBack(),
    'member-add': () => openMember(null),
    'member-edit': (el) => openMember(MI[el.dataset.id]),
    'member-access': (el) => { if (isAdmin()) openMemberAccess(MI[el.dataset.id]); },
    'member-del': (el) => { const m = MI[el.dataset.id]; if (m && isAdmin()) { closeModal(); confirmBox(`Delete ${esc(m.name)}?`, 'They will be removed from the department list. Approved totals stay. Their service visits stay, with the name they had.', 'Delete', () => removeMemberEverywhere(m.id)); } },
    'member-lock': (el) => {
      if (!isAdmin()) return;
      const m = MI[el.dataset.id];
      const acct = accountOfMember(el.dataset.id);
      if (!m || !acct || acct.user_id === ME.uid) return;
      if (acct && KEPT_ROLES.indexOf(acct.role) < 0) { toast('Give this account a role first.', true); return; }
      const locking = el.dataset.lock === '1';
      confirmBox(locking ? `Lock ${m.name}?` : `Unlock ${m.name}?`, locking ? 'They can still sign in, but the hub stays closed until you unlock it.' : 'They can use the hub again.', locking ? 'Lock' : 'Unlock', () => S.setLock(acct.user_id, locking), locking ? 'Account locked' : 'Account unlocked');
    },
    'access-default': (el) => { if (isAdmin()) openAccessDefault(el.dataset.grp, el.dataset.role); },
    'month-add': () => {
      const ms = monthsList();
      const next = ms.length ? addMonth(ms[ms.length - 1], 1) : monthOf(todayISO());
      openModal('Add a month', F.text('m', 'Month', next, { type: 'month', req: true }) + F.check('copy', 'Start with the same residents as the previous month', true), {
        submitLabel: 'Add month',
        onSubmit: async (v) => {
          if (!/^\d{4}-\d{2}$/.test(v.m)) throw new Error('Pick a month.');
          const r = JSON.parse(JSON.stringify(cfg().rosters || {}));
          if (r[v.m]) throw new Error('That month is already there.');
          const prev = Object.keys(r).filter((x) => x < v.m).sort().pop();
          r[v.m] = v.copy && prev ? r[prev].slice() : [];
          await S.saveCfg({ rosters: r });
          return 'Month added';
        },
      });
    },
    'month-del': (el) => { const m = el.dataset.m; confirmBox(`Remove ${esc(fmtMonth(m))}?`, 'The month disappears from the trackers. Records from that month are kept.', 'Remove', async () => { const r = JSON.parse(JSON.stringify(cfg().rosters || {})); delete r[m]; await S.saveCfg({ rosters: r }); }); },
    'oncall-add': () => openOncall(null),
    'oncall-edit': (el) => openOncall((D.oncall || []).find((w) => w.id === el.dataset.id)),
    'oncall-del': (el) => { const w = (D.oncall || []).find((x) => x.id === el.dataset.id); if (w) confirmBox('Delete this week?', `${esc(fmtDY(w.from))} – ${esc(mname(w.memberId))}`, 'Delete', () => S.deleteOncall(w.id)); },
    'pres-add': () => openPres(null),
    'cl-cover': () => openClCover(),
    'cl-counts-edit': () => openClCounts(),
    'cl-counts-reset': () => {
      if (!clFullAccess()) return;
      run(async () => {
        await saveClAdjust(UI.month, 0, 0);
        closeModal();
        return 'Back to the counted cases';
      });
    },
    'pres-edit': (el) => openPres((D.pres || []).find((p) => p.id === el.dataset.id)),
    'pres-swap': (el) => { if (isAdmin()) openPresSwap(el.dataset.id || ''); },
    'pres-del': (el) => { const p = (D.pres || []).find((x) => x.id === el.dataset.id); if (p) confirmBox('Delete this activity?', `${esc(presKind(p.kind))} on ${esc(fmtDY(p.date))}`, 'Delete', () => S.deletePres(p.id)); },
    'pres-file': (el) => {
      const p = (D.pres || []).find((x) => x.id === el.dataset.id);
      if (!p || !canEditSlides(p)) return;
      openModal(p.filePath ? 'Replace the slides' : 'Upload the slides',
        F.file('file', 'Slide file', { accept: '.pdf,.ppt,.pptx,.key', hint: 'PDF or PowerPoint, up to 25 MB. A PDF opens on every phone.' }), {
          intro: 'Everyone in the department can open this file from this page.',
          submitLabel: 'Upload',
          onSubmit: async (v) => {
            const f = v.file;
            if (!f || !f.name) throw new Error('Choose a file first.');
            if (!/\.(pdf|pptx?|key)$/i.test(f.name)) throw new Error('Use a PDF or a PowerPoint file.');
            if (f.size > 25 * 1024 * 1024) throw new Error('That file is larger than 25 MB. Save it as a PDF and try again.');
            await S.uploadPresFile(p, f);
            return 'Slides uploaded';
          },
        });
    },
    'pres-file-del': (el) => {
      const p = (D.pres || []).find((x) => x.id === el.dataset.id);
      if (p && canEditSlides(p)) confirmBox('Remove the slides?', `${esc(p.fileName || 'The file')} will be deleted for everyone.`, 'Remove', () => S.removePresFile(p));
    },
    'access-toggle': () => { UI.access = !UI.access; render(); },
    'access-open': () => {
      UI.accessOpen = !UI.accessOpen;
      if (!UI.accessOpen) { UI.accessEdit = false; UI.accessDraft = null; UI.accessError = ''; }
      render();
    },
    'access-edit': () => {
      if (ADMIN_PAGES.indexOf(UI.page) >= 0 || UI.page === 'home') return;
      const key = grantKey(UI.page);
      const draft = {};
      accessAccounts().forEach((a) => { draft[a.user_id] = durableOpen(a, key); });
      UI.accessDraft = draft;
      UI.accessEdit = true;
      UI.accessError = '';
      render();
    },
    'access-tab': (el) => { UI.accessTab = el.dataset.tab || 'all'; render(); },
    'access-cancel': () => {
      if (UI.accessSaving) return;
      UI.accessEdit = false;
      UI.accessDraft = null;
      UI.accessError = '';
      render();
    },
    'access-save': () => { saveAccessEdit(); },
    'access-set': (el) => {
      const uid = el.dataset.uid;
      const page = el.dataset.page;
      const open = el.dataset.open === '1';
      const acct = (D.accounts || []).find((a) => a.user_id === uid);
      if (!acct || acct.role === 'pending') { toast('Give this account a role first.', true); return; }
      run(async () => {
        try {
          await S.setAccess(uid, page, open);
        } catch (err) {
          let message = (err && err.message) || 'Could not save.';
          if (page === 'clcounts' && /unknown page/i.test(message)) message = 'Monthly CL Counts is not its own page in the database yet. Apply the schema update, then save this tick.';
          throw new Error(message);
        }
        return open ? (pageTitle(page) + ' added') : (pageTitle(page) + ' removed');
      });
    },
    'pres-file-open': (el) => {
      const p = (D.pres || []).find((x) => x.id === el.dataset.id);
      if (!p || !p.filePath || !S.presFileUrl) return;
      // open the tab on the click itself, then point it at the signed link, or the browser blocks it
      const w = window.open('', '_blank');
      run(async () => {
        try {
          const url = await S.presFileUrl(p.filePath);
          if (w) w.location = url; else window.location.href = url;
        } catch (e) { if (w) w.close(); throw e; }
      });
    },
    topic: (el) => {
      const p = (D.pres || []).find((x) => x.id === el.dataset.id);
      if (!p) return;
      openModal('Presentation topic', F.text('topic', `Topic for ${fmtDY(p.date)}`, p.topic || '', { req: true }), { intro: `This waits for ${adminName()}'s approval.`, submitLabel: 'Send for approval', onSubmit: async (v) => { await S.submit({ id: uuid(), type: 'topic', memberId: ME.memberId, presId: p.id, date: p.date, topic: v.topic }); return 'Topic sent for approval'; } });
    },
    'acct-save': (el) => {
      const uid = el.dataset.uid;
      const role = document.getElementById('role-' + uid).value;
      const mem = document.getElementById('mem-' + uid).value;
      if (NEEDS_NAME.includes(role) && !mem) { toast(`Choose the department name for a ${ROLE_LABEL[role].toLowerCase()}.`, true); return; }
      run(async () => { await S.setAccount(uid, role, mem || null); return 'Account saved'; });
    },
    'reminder-test': (el) => {
      const on = el.dataset.on !== '0';
      run(async () => {
        await S.saveCfg({ reminders: { testMode: on } });
        return on ? 'Test mode is on. Reminders go to the admin email.' : 'Test mode is off. Reminders go to the person they are for.';
      });
    },
    'settings-edit': () => {
      const st = ST();
      openModal('Department', [F.text('dept', 'Department', st.dept, { req: true }), F.text('hospital', 'Hospital', st.hospital), F.text('adminName', 'Admin name (shown to residents)', st.adminName),
        `<div class="fgrid">${F.text('leaveMax', 'Max residents on leave together', st.leaveMax || 2, { type: 'number', min: 1, max: 20 })}${F.text('leaveRare', 'Allowed in rare situations', st.leaveRare || 3, { type: 'number', min: 1, max: 20 })}</div>`].join(''), {
        submitLabel: 'Save',
        onSubmit: async (v) => { await S.saveCfg({ settings: Object.assign({}, st, { dept: v.dept, hospital: v.hospital, adminName: v.adminName, leaveMax: Number(v.leaveMax) || 2, leaveRare: Number(v.leaveRare) || 3 }) }); return 'Saved'; },
      });
    },
    'clinic-add': () => openClinic(null),
    'clinic-edit': (el) => openClinic(clinicOf(el.dataset.key)),
    'clinic-del': (el) => {
      const c = clinicOf(el.dataset.key);
      if (!c) return;
      confirmBox('Delete this clinic?', `${esc(clinicLabel(c))} disappears from the schedule. Past answers stay in the records.`, 'Delete', () => {
        const patch = { clinics: clinicsList().filter((x) => x.key !== c.key) };
        if (window.GroupTherapy) {
          const next = GroupTherapy.dropClinic(cfg().groupTherapy, c.key);
          if (JSON.stringify(next) !== JSON.stringify(GroupTherapy.clean(cfg().groupTherapy))) patch.groupTherapy = next;
        }
        return S.saveCfg(patch);
      });
    },
    'fixed-edit': () => {
      const fx = cfg().fixed || {};
      const keys = ['Mon AM', 'Mon PM', 'Thu AM', 'Thu PM'];
      openModal('Sessions without clinics', keys.map((k) => F.text('fx_' + k.replace(' ', '_'), k, fx[k] || '')).join(''), { submitLabel: 'Save', onSubmit: async (v) => { const out = {}; keys.forEach((k) => { const val = v['fx_' + k.replace(' ', '_')]; if (val) out[k] = val; }); await S.saveCfg({ fixed: out }); return 'Saved'; } });
    },
    'order-shuffle': (el) => { const k = el.dataset.key; const ids = orderList(k); for (let i = ids.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [ids[i], ids[j]] = [ids[j], ids[i]]; } run(async () => { await setOrder(k, ids); return 'Order shuffled'; }); },
    'order-move': (el) => { const k = el.dataset.key, i = Number(el.dataset.i), d = Number(el.dataset.dir); const ids = orderList(k); const j = i + d; if (j < 0 || j >= ids.length) return; [ids[i], ids[j]] = [ids[j], ids[i]]; run(async () => { await setOrder(k, ids); return 'Order saved'; }); },
    'holiday-add': () => openModal('Add holiday', F.date('date', 'Date', todayISO(), { req: true }) + F.text('label', 'Name', '', { req: true, ph: 'e.g. Eid al-Fitr' }), { submitLabel: 'Add', onSubmit: async (v) => { const st = ST(); const h = (st.holidays || []).filter((x) => x.date !== v.date).concat([{ date: v.date, label: v.label }]); await S.saveCfg({ settings: Object.assign({}, st, { holidays: h }) }); return 'Holiday added'; } }),
    'holiday-del': (el) => { const st = ST(); run(async () => { await S.saveCfg({ settings: Object.assign({}, st, { holidays: (st.holidays || []).filter((h) => h.date !== el.dataset.date) }) }); return 'Holiday removed'; }); },
    'export-csv': () => run(async () => { await S.saveFile(`department-records-${todayISO()}.csv`, recordsCSV()); return 'Export ready'; }),
    'export-json': () => run(async () => {
      const cfgOut = {};
      KEPT_CONFIG_KEYS.forEach((key) => { if (D.cfg && Object.prototype.hasOwnProperty.call(D.cfg, key)) cfgOut[key] = D.cfg[key]; });
      const recOut = (D.rec || []).filter((r) => KEPT_RECORD_TYPES.indexOf(r.type) >= 0);
      await S.saveFile(`department-backup-${todayISO()}.json`, JSON.stringify({ exported: new Date().toISOString(), members: D.members, cfg: cfgOut, periods: D.periods, clinicEdits: D.clinicEdits || [], oncall: D.oncall, pres: D.pres, rec: recOut }, null, 1));
      return 'Backup ready';
    }),
    signout: () => run(async () => { await S.signOut(); }),
    'delete-own': () => openDeleteAccount(ME.uid, 'your account'),
    'delete-account': (el) => openDeleteAccount(el.dataset.uid, el.dataset.who || 'this account'),
    reload: () => run(async () => { await S.reload(); }),
    'auth-mode': (el) => { UI.auth = el.dataset.mode; render(); }
  };
  function recordsCSV() {
    const cols = ['type', 'date', 'from', 'to', 'resident', 'level', 'clinic', 'answer', 'leave type', 'details / notes',
      'age', 'ward', 'referral', 'diagnosis', 'medications', 'plan', 'initials', 'dates', 'team', 'Category / count'];
    const q = (v) => { const s = String(v == null ? '' : v); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
    const rows = (D.rec || []).filter((r) => KEPT_RECORD_TYPES.indexOf(r.type) >= 0).slice().sort((a, b) => String(a.date || a.from).localeCompare(String(b.date || b.from))).map((r) => [
      TYPES[r.type] ? TYPES[r.type].label : r.type, r.date || '', r.from || '', r.to || '', mname(r.memberId), (MI[r.memberId] || {}).level || '',
      r.clinic ? clinicLabelKey(r.clinic) : '', r.saw || '', r.leaveType || '', r.details || r.notes || '',
      r.age || '', r.ward || '', r.referral || '', r.dx || '', r.meds || '', r.plan || '',
      r.initials || '', caseDates(r).join('; '), r.team === 'primary' ? 'Primary team' : r.team === 'consult' ? 'Consultation team' : '',
      r.type === 'cl' ? clRoundLabel(r) : '',
    ].map(q).join(','));
    return '﻿' + [cols.join(',')].concat(rows).join('\r\n');
  }
  async function copyText(t, btnEl) {
    try { await navigator.clipboard.writeText(t); toast('Copied'); } catch (e) {
      const span = btnEl && btnEl.previousElementSibling;
      if (span) { const r = document.createRange(); r.selectNodeContents(span); const sel = window.getSelection(); sel.removeAllRanges(); sel.addRange(r); }
      toast('Number selected — copy it from your menu');
    }
  }

  function onClick(e) {
    document.querySelectorAll('details.acts-menu[open]').forEach((d) => { if (!d.contains(e.target)) d.open = false; });
    const el = e.target.closest('[data-act]');
    if (!el || el.disabled) return;
    const fn = ACTIONS[el.dataset.act];
    if (!fn) return;
    e.preventDefault();
    const menu = el.closest('details.acts-menu');
    if (menu) menu.open = false;
    fn(el, e);
  }
  function onChange(e) {
    const el = e.target;
    const k = el.dataset && el.dataset.change;
    if (!k) return;
    if (k === 'month') { UI.month = el.value; render(); }
    else if (k === 'sched-member') { UI.schedMember = el.value; render(); }
    else if (k === 'assign-span') paintAssignPeople();
    else if (k === 'clinic') { UI.clinic = el.value; render(); }
    else if (k === 'svc') svcModule().change(svcHost(), el);
    else if (k === 'fellow') fellowModule().change(fellowHost(), el);
    else if (k === 'pres-swap-preview') paintPresSwapPreview();
    else if (k === 'pres-print-preview') paintPresPrint();
    else if (k === 'pres-remind') paintManualReminder();
    else if (k === 'member-grp' || k === 'member-staff') syncNewMemberForm();
    else if (k === 'access-tick') {
      if (!UI.accessDraft || !el.dataset.uid || UI.accessSaving) return;
      UI.accessDraft[el.dataset.uid] = !!el.checked;
    }
    else if (k === 'access-role') {
      const on = checklistPages(el.value);
      document.querySelectorAll('#access-boxes input').forEach((box) => { box.checked = on.indexOf(box.value) >= 0; });
    }
    else if (k === 'gt-clinic') el.setAttribute('data-touched', '1');
    else if (k === 'gt-span') syncGroupDuration(el);
    else if (k === 'gt-person') {
      const row = el.closest ? el.closest('.gt-person') : null;
      const sel = row && row.querySelector('select');
      if (!sel) return;
      sel.disabled = !el.checked;
      if (el.checked && sel.focus) sel.focus();
    }
    else if (k === 'roster') {
      const m = el.dataset.m, id = el.dataset.id, on = el.checked;
      const r = JSON.parse(JSON.stringify(cfg().rosters || {}));
      const list = (r[m] || []).filter((x) => x !== id);
      if (on) list.push(id);
      r[m] = list;
      run(async () => { await S.saveCfg({ rosters: r }); return on ? `${mname(id)} added to ${fmtMonth(m)}` : `${mname(id)} removed from ${fmtMonth(m)}`; });
    }
  }
  function onInput(e) {
    const el = e.target;
    if (el.dataset && el.dataset.input === 'q') { UI.q = el.value; render(); }
    else if (el.dataset && el.dataset.input === 'gt-span') syncGroupDuration(el);
    else if (el.dataset && el.dataset.input === 'pres-remind-text') {
      markManualReminderEdited(el);
      paintManualCopyPreview(UI.manualReminder && UI.manualReminder.lastPreview);
    }
  }
  async function onSubmit(e) {
    const form = e.target;
    if (form && form.getAttribute && form.getAttribute('id') === 'mform') {
      e.preventDefault();
      if (!modalCtx || !modalCtx.onSubmit) return;
      const errEl = document.getElementById('merr');
      const sub = form.querySelector('button[type=submit]');
      try {
        if (sub) sub.disabled = true;
        const ctx = modalCtx;
        const r = await ctx.onSubmit(formValues(form));
        if (modalCtx === ctx) closeModalBack();
        if (typeof r === 'string') toast(r);
        scheduleRender();
      } catch (err) {
        console.error(err);
        if (errEl) { errEl.textContent = friendly(err); errEl.hidden = false; }
        if (sub) sub.disabled = false;
      }
      return;
    }
    const kind = form.dataset && form.dataset.form;
    if (!kind) return;
    e.preventDefault();
    const v = formValues(form);
    if (kind === 'fellow-setup') { run(async () => fellowModule().saveSetup(fellowHost(), v)); return; }
    if (kind === 'request') { run(async () => { await S.requestMember(v.memberId); return 'Sent to the admin'; }); return; }
    if (kind === 'auth') {
      const errEl = document.getElementById('autherr');
      try {
        if (UI.auth === 'signin') await S.signIn(v.email, v.password);
        else if (UI.auth === 'signup') { await S.signUp(v.email, v.password); toast('Account created'); }
        else if (UI.auth === 'forgot') { await S.resetPassword(v.email); UI.auth = 'signin'; toast('If that email has an account, a reset link is on its way'); render(); }
        else if (UI.auth === 'recovery') { await S.updatePassword(v.password); UI.auth = 'signin'; toast('Password saved'); }
      } catch (err) {
        if (errEl) { errEl.textContent = (err && err.message) || 'Could not sign in.'; errEl.hidden = false; }
      }
    }
  }
  function manualSendRunning() {
    return !!(UI.manualSendRun && UI.manualSendRun.running);
  }
  function closeModalBack() {
    if (manualSendRunning()) {
      toast('Keep this window open until it finishes.', true);
      return;
    }
    const groups = reopenGroups;
    reopenGroups = false;
    closeModal();
    if (groups) openGroupList();
  }
  function onKey(e) {
    if (e.key === 'Escape' && modalCtx !== null && !document.getElementById('modal').hidden) { closeModalBack(); return; }
    if (e.key === 'Escape' && UI.menu) { shutMenu(); render(); return; }
    if (e.key === 'Escape') document.querySelectorAll('details.acts-menu[open]').forEach((d) => { d.open = false; });
  }

  function readLocationRoute() {
    const hash = (location.hash || '').replace(/^#\/?/, '');
    if (hash) { try { return decodeURIComponent(hash.split('?')[0]); } catch { return hash.split('?')[0]; } }
    const q = new URLSearchParams(location.search).get('page') || '';
    return q || '';
  }
  function applyRoute(raw) {
    const key = String(raw || '').split('/').filter(Boolean)[0] || '';
    if (key && PAGES.indexOf(key) >= 0) {
      UI.page = key;
      return true;
    }
    if (key) {
      UI.page = 'home';
      return true;
    }
    return false;
  }

  // ================================================================ start
  window.DeptApp = {
    pageAccess: {
      open(account, page) { return menuOpen(account, page); },
      durable(account, page) { return durableOpen(account, page); },
      grantKey(page) { return grantKey(page); },
    },
    addPerson(v) { return saveNewMember(v); },
    openPersonAccess(memberId) { const m = MI[memberId]; if (m) openMemberAccess(m); },
    savePersonAccess(memberId, pageIds) { return savePersonAccess(memberId, pageIds); },
    start(store) {
      S = store;
      const raw = readLocationRoute();
      const saved = LS.get('page');
      if (!(raw && applyRoute(raw)) && saved && PAGES.includes(saved)) UI.page = saved;
      document.addEventListener('click', onClick);
      document.addEventListener('change', onChange);
      document.addEventListener('input', onInput);
      document.addEventListener('submit', onSubmit);
      document.addEventListener('keydown', onKey);
      // A refresh redraws the page, so remember which folds the person opened.
      document.addEventListener('toggle', (e) => {
        const el = e.target;
        if (!el || !el.dataset || !el.dataset.keep) return;
        if (el.dataset.keep === 'inbox') UI.inboxOpen = el.open;
        else if (el.dataset.keep === 'roster' && el.dataset.key) { if (el.open) UI.rosterOpen[el.dataset.key] = true; else delete UI.rosterOpen[el.dataset.key]; }
      }, true);
      window.addEventListener('afterprint', presPrintClear);
      window.addEventListener('hashchange', () => {
        let raw = (location.hash || '').replace(/^#\/?/, '');
        try { raw = decodeURIComponent(raw); } catch { /* keep the raw hash */ }
        raw = raw.split('?')[0]; // #page?item=<id> links to one item on that page
        UI.denied = '';
        if (applyRoute(raw)) render();
      });
      render();
      store.start(scheduleRender, { setAuthMode: (m) => { UI.auth = m; scheduleRender(); } });
    },
    _ui: UI,
  };
})();
