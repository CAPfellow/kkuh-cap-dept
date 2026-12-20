/* KKUH CAP Hub — shared application code.
   Runs on either data store: the Claude shared-page store or the Supabase store.
   The store file calls DeptApp.start(store) once it is defined. */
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
  // Pages that now live only on capsychiatry.org. On the department host, an old
  // link is sent there with the same search and hash. See site/dept-forward.js.
  const MOVED_PAGES = ['cl', 'reports', 'excuse', 'files', 'cosign', 'panel', 'nurse', 'refill', 'slots', 'inref', 'intake', 'waits', 'queries', 'places', 'slack', 'study', 'osce', 'results', 'soe-self-training', 'mcq', 'book-red', 'book-dsm', 'book-dulcan', 'qbank', 'mail', 'mylog', 'mytask', 'resources', 'trainees', 'rconfirm'];
  const FULL_ORIGIN = 'https://capsychiatry.org';
  function deptForward(page) {
    if (location.hostname !== 'kkuh-cap-hub.netlify.app') return false;
    const key = String(page || '').split('/')[0];
    if (MOVED_PAGES.indexOf(key) < 0) return false;
    const search = location.search || '';
    let hash = location.hash || '';
    if (!hash || hash === '#' || hash === '#/') hash = '#' + key;
    location.replace(FULL_ORIGIN + '/' + search + hash);
    return true;
  }
  const UI = { page: 'home', month: null, clinic: null, week: null, q: '', schedEdit: false, schedMember: '', auth: 'signin', profiles: {}, profLoading: {}, menu: false, navGroup: null, rosterOpen: {}, inboxOpen: false, denied: '', access: false, accessOpen: false, accessEdit: false, accessTab: 'all', accessDraft: null, accessError: '', accessSaving: false, accessDrawn: false, activeScope: 'else', osce: { view: 'hub', examineeId: '', topicId: '', stationId: '', answers: false, sim: null }, mcq: { form: 'ai_version', bucket: 'unanswered', topic: '', batch: '', index: 0, view: 'practice', revealed: false, examineeId: '' } };

  const cfg = () => D.cfg || {};
  const ST = () => cfg().settings || {};
  const adminName = () => ST().adminName || 'the admin';
  // A personal assistant (stored role 'pa') loads as role 'admin' with ME.pa set,
  // so every admin screen opens for it. Two things stay with the owner: the AI
  // tools (aiAllowed) and changes to an admin or personal assistant account
  // (ownerOnlyAccount). The database enforces both.
  const isAdmin = () => ME.role === 'admin';
  const isPersonalAssistant = () => !!ME.pa;
  const aiAllowed = () => isAdmin() && !ME.pa;
  // Another account's stored role: 'pa' gets the admin's pages.
  const adminLike = (role) => role === 'admin' || role === 'pa';
  const pageRole = (role) => (role === 'pa' ? 'admin' : role);
  const ownerOnlyAccount = (a) => !!(ME.pa && a && adminLike(a.role));
  const canSubmit = () => isAdmin() || (ME.role === 'resident' && !!ME.memberId);

  // Account roles. Consultants and fellows read everything and change nothing, except that they
  // answer the co-sign requests sent to them. Rotators see the clinic schedule and the Monday
  // activities only — the rest holds patient MRNs and department business they are not part of.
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
    role = pageRole(role);
    if (role === 'trainee') return ['home'];
    const member = MI[memberId];
    const saved = role !== 'admin' && member && Array.isArray(member.pages);
    let base;
    if (saved) {
      base = ['home'].concat(member.pages.filter((id) => ADMIN_PAGES.indexOf(id) < 0 && id !== 'svc'));
      if (isAlameeraId(memberId) && base.indexOf('refill') < 0) base.push('refill');
    } else base = pagesOpenTo(role, memberId);
    const hide = remove || [];
    const extra = add || [];
    const ids = base.filter((id) => hide.indexOf(id) < 0);
    // Before the SQL, a list that names CL Round also opens Monthly CL Counts.
    // pagesSplit is readable by every signed-in account. After it is set, a
    // role can keep CL Round and drop the counts page.
    if (!pagesAreSplit() && hide.indexOf('clcounts') < 0 && ids.indexOf('clcounts') < 0 && base.indexOf('cl') >= 0) ids.push('clcounts');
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
  const slackHeld = () => {
    const s = cfg().slack;
    return !!(s && (s.hold === true || s.hold === 'true'));
  };
  const canOsce = () => isAdmin() || !!ME.osceAccess;
  const canSoe = () => isAdmin() || (!!ME.soeAllow && !!ME.osceAccess);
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
      has_mcq_access: !!ME.mcqAccess,
      locked: ME.role === 'locked',
    };
  }
  function soeAllowed() {
    return !!(soePack().allow || (ME && ME.soeAllow));
  }
  function examineeOn(userId) {
    const rows = (D.osce && D.osce.examinees) || [];
    if (rows.some((e) => e.userId === userId && e.hasOsceAccess)) return true;
    return !!(ME && userId && userId === ME.uid && ME.role !== 'admin' && ME.osceAccess);
  }
  // The grant stored for this account, before Slack hold and before a lock.
  // This is what Save compares, and what admin_set_access treats as already open.
  function durableOpen(a, page) {
    if (!a || !a.role || a.role === 'pending') return false;
    page = grantKey(page);
    const add = a.access_add || [];
    const rem = a.access_remove || [];
    if (a.role === 'trainee') {
      // The database ignores a trainee's added and removed pages. OSCE and the
      // question bank follow the switches on the Trainee page.
      if (page === 'osce' || page === 'results') return examineeOn(a.user_id);
      if (page === 'soe-self-training') return soeAllowed() && examineeOn(a.user_id);
      if (page === 'mcq') return !!a.has_mcq_access;
      return false;
    }
    if (page === 'home') return true;
    if (rem.indexOf(page) >= 0) return false;
    if (add.indexOf(page) >= 0 && !(!adminLike(a.role) && ADMIN_PAGES.indexOf(page) >= 0)) return true;
    if (page === 'osce' || page === 'results') return adminLike(a.role) || examineeOn(a.user_id);
    if (page === 'soe-self-training') return adminLike(a.role) || (soeAllowed() && examineeOn(a.user_id));
    if (page === 'mcq' && adminLike(a.role)) return true;
    const member = a.member_id ? MI[a.member_id] : null;
    const pages = !adminLike(a.role) && member && Array.isArray(member.pages) ? member.pages : null;
    if (pages && ADMIN_PAGES.indexOf(page) >= 0) return false;
    const alameera = !!(member && isAlameeraId(a.member_id));
    const roleHas = pages ? false : accountPages(a.role, a.member_id, [], []).indexOf(page) >= 0;
    const open = PA().grantHeld(pageRole(a.role), pages, page, roleHas, alameera);
    // Same pre-SQL bridge as accountPages. Once pagesSplit is set, naming CL
    // Round does not by itself open Monthly CL Counts.
    if (!pagesAreSplit() && !open && page === 'clcounts' && rem.indexOf('clcounts') < 0) {
      if (pages && pages.indexOf('cl') >= 0) return true;
      if (!pages && accountPages(a.role, a.member_id, [], []).indexOf('cl') >= 0) return true;
    }
    return open;
  }
  // What this account can open. A lock closes everything. Slack on hold closes Slack.
  function pageOpen(a, page) {
    if (!a || a.locked || a.role === 'locked' || a.role === 'pending' || a.role === 'signedout' || a.role === 'none') return false;
    if (!durableOpen(a, page)) return false;
    if (grantKey(page) === 'slack' && slackHeld() && !adminLike(a.role)) return false;
    return true;
  }
  // The refill menu also opens while any refill request is on the list.
  // That is a screen rule. It is not a saved grant and the database does not use it.
  function menuOpen(a, page) {
    if (pageOpen(a, page)) return true;
    if (page !== 'refill' || !a || a.locked || a.role === 'trainee' || a.role === 'pending' || a.role === 'locked') return false;
    return (D.clinicReq || []).length > 0;
  }
  // Study is a menu page only: it is open when any of the three study areas is, and it is never granted on its own.
  const canSee = (page) => (page === 'study' ? studyAreas().length > 0 : menuOpen(meRecord(), page));
  // The Active pages switch. Separate from grants.
  // Everyone else is config.activePages and hides the page for other accounts.
  // Only me is config.activePagesMine and hides the page in the owner's own menu.
  // Settings cannot be turned off, so this screen stays reachable.
  function pagesOff() {
    const saved = cfg().activePages;
    return saved && Array.isArray(saved.off) ? saved.off : [];
  }
  function pagesMineOff() {
    const saved = cfg().activePagesMine;
    return saved && Array.isArray(saved.off) ? saved.off : [];
  }
  // True only after database/2026-12-18-active-pages-split.sql has been applied.
  // Until then the owner stays on the everyone list, so a hidden page is hidden
  // in the menu and in the rows together.
  function ownerExempt() {
    const row = cfg().activePagesSplit;
    if (!row) return false;
    return row.ownerExempt === true || row.ownerExempt === 'true' || row.ownerExempt === 1;
  }
  // True after the SQL. Every signed-in account can read this key. The owner
  // exemption stays on activePagesSplit, which only the admin can read.
  function pagesAreSplit() {
    const v = cfg().pagesSplit;
    return v === true || v === 'true' || v === 1;
  }
  const ownerView = () => isAdmin() && !ME.pa;
  function switchedOff(page) {
    // The Active pages panel is not on the department site, so a saved off-list
    // cannot hide a page in this menu. Day 5 should clear config.activePages.
    return false;
  }

  const TYPES = {
    case: { label: 'New case', page: 'cases' },
    cl: { label: 'CL round case', page: 'cl' },
    consult: { label: 'Consultation', page: 'consults' },
    report: { label: 'Medical report', page: 'reports' },
    clinicnew: { label: 'Clinic new patient', page: 'clinicnew' },
    leave: { label: 'Leave', page: 'leave' },
    excuse: { label: 'Clinic excuse', page: 'excuse' },
    cosign: { label: 'Co-sign request', page: 'cosign' },
    topic: { label: 'Presentation topic', page: 'pres' },
    link: { label: 'Account link', page: 'accounts' },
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
  const EXCUSE_REASONS = ['Post-call', 'Sick leave', 'Other'];
  const SESSIONS = [['AM', 'Morning'], ['PM', 'Afternoon'], ['Day', 'Whole day']];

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
  const legendHTML = () => `<div class="legend"><span><i class="dot g-f"></i>CAP fellow</span><span><i class="dot g-r3"></i>R3</span><span><i class="dot g-r4"></i>R4</span><span><i class="dot g-rf"></i>Rotator fellow</span><span><i class="dot g-rr"></i>Rotator resident</span><span class="sup-key"><span class="star">★</span>Supervisee of this consultant</span><span class="leave-key"><span class="leave-tag">On leave</span>Approved leave that day</span><span class="hold-key"><span class="hold-sample" aria-hidden="true">Aa</span>On hold for group therapy</span></div>`;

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
  // co-sign requests are answered by the consultant they were sent to, not on the Approvals page
  const pendingAll = () => (D.subs || []).filter((s) => s.status === 'pending' && s.type !== 'cosign');
  function cosignAll() {
    const seen = new Map();
    (D.subs || []).concat(D.rec || []).forEach((r) => { if (r.type === 'cosign' && !seen.has(r.id)) seen.set(r.id, r); });
    return [...seen.values()].sort((a, b) => String(b.at).localeCompare(String(a.at)));
  }
  const cosignToMe = () => (ME.memberId ? cosignAll().filter((r) => r.toId === ME.memberId) : []);
  const cosignFromMe = () => cosignAll().filter((r) => (ME.uid && r.uid === ME.uid) || (ME.memberId && r.memberId === ME.memberId));
  const canAnswerCosign = (r) => isAdmin() || (!!ME.memberId && r.toId === ME.memberId);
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
  function reportAssignments() {
    return (D.reportReq || []).map((r) => ({
      memberId: r.memberId,
      date: r.assignedOn || String(r.at || '').slice(0, 10),
    })).filter((r) => r.memberId && r.date);
  }
  function turnFor(type, m) {
    const pm = prevMonthOf(m);
    // A medical report counts when it is assigned. Approving it later does not move the turn.
    // Older reports that were logged before assignments still count.
    const extra = type === 'report' ? reportAssignments() : null;
    return turnInfo(m, orderFor(type, m), pm ? orderFor(type, pm) : null, (r) => r.type === type, extra);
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
    if (!isAdmin() || !S || !S.setAccess || UI.page === 'study') return '';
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
  function switchPage(page) {
    const key = grantKey(page);
    return key === 'osce' || key === 'results' || key === 'soe-self-training';
  }
  function accessCatalogReady(page) {
    if (!switchPage(page)) return true;
    const osceReady = !!(D.osce && D.osce.ready);
    if (grantKey(page) !== 'soe-self-training') return osceReady;
    return osceReady && !!(D.soe && D.soe.ready);
  }
  function accessViewOpen(a, page) {
    if (switchPage(page)) return pageOpen(a, page);
    return menuOpen(a, page);
  }
  function accessEditable(a, page) {
    if (!a || a.locked || a.role === 'trainee' || a.role === 'pending') return false;
    if (!accessCatalogReady(page) || switchPage(page)) return false;
    const key = grantKey(page);
    if (a.user_id === ME.uid && key === 'accounts') return false;
    if (key === 'mcq' && adminLike(a.role)) return false;
    if (ownerOnlyAccount(a)) return false;
    return true;
  }
  function accessMarkHtml(page) {
    const label = PA().lockLabel(page);
    const note = PA().lockNote(page);
    return `<p class="small" style="margin:8px 0 0"><span class="pill info">${esc(label)}</span> ${esc(note)}</p>`;
  }
  function accessWhoHtml(page) {
    if (!accessCatalogReady(page)) return '<p class="small" style="margin:8px 0 0">OSCE access is still loading. Ticks stay off until it loads.</p>';
    const cats = PA().CATS.filter((c) => c[0] !== 'all');
    const blocks = cats.map(([id, label]) => {
      const names = accessPeople(id).filter((a) => accessViewOpen(a, page));
      if (!names.length) return '';
      return `<div class="small" style="margin-top:8px"><b>${esc(label)}</b></div><div class="chipline" style="margin-top:4px">${names.map((a) => {
        const quirk = page === 'refill' && !pageOpen(a, page);
        return `<span class="entry"${quirk ? ' title="Shown because a refill request is on the list"' : ''}>${esc(accountLabel(a))}</span>`;
      }).join('')}</div>`;
    }).join('');
    if (!blocks) return `<p class="muted" style="margin:8px 0 0">${esc(PA().lockEmpty(page))}</p>`;
    return blocks;
  }
  function accessEditHtml(page) {
    const key = grantKey(page);
    const cats = PA().CATS;
    const tabs = `<div class="access-tabs" role="tablist">${cats.map(([id, label]) => btn('access-tab', label, `data-tab="${esc(id)}" role="tab" aria-selected="${UI.accessTab === id ? 'true' : 'false'}"`, UI.accessTab === id ? 'sm primary' : 'sm ghost')).join('')}</div>`;
    if (!accessCatalogReady(page)) return '<p class="small" style="margin:8px 0 0">OSCE access is still loading. Ticks stay off until it loads.</p>';
    const people = accessPeople(UI.accessTab || 'all');
    const rows = people.length ? people.map((a) => {
      const editable = accessEditable(a, page);
      const on = editable ? !!(UI.accessDraft && UI.accessDraft[a.user_id]) : accessViewOpen(a, page);
      const locked = !!a.locked;
      const dis = !editable || UI.accessSaving ? 'disabled' : '';
      const bank = key === 'mcq' && adminLike(a.role) ? ' <span class="muted">(keeps the question bank)</span>' : '';
      return `<label class="access-row"><input type="checkbox" data-change="access-tick" data-uid="${esc(a.user_id)}" ${on ? 'checked' : ''} ${dis}><span>${esc(accountLabel(a))}${locked ? ' <span class="muted">(locked)</span>' : ''}${a.role === 'trainee' ? ' <span class="muted">(trainee)</span>' : ''}${bank}${a.user_id === ME.uid ? ' <span class="pill info">you</span>' : ''}</span></label>`;
    }).join('') : '<p class="muted" style="margin:8px 0 0">No accounts in this group.</p>';
    const pending = (D.accounts || []).filter((a) => a.role === 'pending').length;
    const note = pending ? `<p class="small muted" style="margin:8px 0 0">Accounts that are still waiting are not listed. Give them a role on the Accounts page first.</p>` : '';
    const hold = key === 'slack' && slackHeld() ? '<p class="small" style="margin:8px 0 0">Slack is on hold. A tick here is the saved access. The page stays closed until Slack is turned back on.</p>' : '';
    const traineeNote = '<p class="small" style="margin:8px 0 0">A trainee is not given or removed here. OSCE and the question bank follow the switches on the Trainee page.</p>';
    const bankNote = key === 'mcq' ? '<p class="small" style="margin:8px 0 0">The admin keeps the question bank, so that tick stays off. A tick for anyone else does change who can read the questions.</p>' : '';
    const switchNote = key === 'soe-self-training'
      ? '<p class="small" style="margin:8px 0 0">This follows the examinee switch and the SOE setting. The list matches the ticks. Nothing is saved from here.</p>'
      : '<p class="small" style="margin:8px 0 0">This follows the examinee switch. The list matches the ticks. Nothing is saved from here.</p>';
    const fixed = switchPage(page) ? switchNote : `${traineeNote}${bankNote}`;
    const err = UI.accessError ? `<div class="note bad">${esc(UI.accessError)}</div>` : '';
    const canSave = accessAccounts().some((a) => accessEditable(a, page));
    const save = canSave ? btn('access-save', UI.accessSaving ? 'Saving…' : 'Save', UI.accessSaving ? 'disabled' : '', 'primary') : '';
    return `${tabs}${hold}${fixed}${rows}${note}${err}<div class="row" style="margin-top:10px">${save}${btn('access-cancel', 'Cancel', UI.accessSaving ? 'disabled' : '', 'ghost')}</div>`;
  }
  function accessStripHtml() {
    if (UI.accessDrawn || !UI.accessOpen || !isAdmin() || !S || !S.setAccess) return '';
    UI.accessDrawn = true;
    const page = UI.page;
    if (ADMIN_PAGES.indexOf(page) >= 0) {
      return `<section class="panel access-panel" id="access-panel"><h2>Who can open this page</h2><p style="margin:0">Admin only.</p>${accessMarkHtml(page)}</section>`;
    }
    const book = page === 'book-red' || page === 'book-dsm' || page === 'book-dulcan';
    const intro = book ? '<p class="small muted" style="margin:0 0 8px">This book opens with the question bank. The list is who can open the question bank.</p>' : '';
    let body = accessWhoHtml(page);
    if (page === 'home') {
      body += '<p class="small" style="margin:8px 0 0">Home stays open.</p>';
    } else if (UI.accessEdit) {
      body = accessEditHtml(page);
    }
    const edit = page === 'home' ? '' : btn('access-edit', 'Edit', '', 'sm');
    return `<section class="panel access-panel" id="access-panel"><h2>Who can open this page ${page === 'home' || UI.accessEdit ? '' : edit}</h2>${accessMarkHtml(page)}${intro}${body}</section>`;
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
    const items = group.filter(([id]) => id === page || (!switchedOff(id) && canSee(id)));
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
    if (S.kind === 'claude' && ME.role === 'viewer') {
      if (!ME.uid) out.push('<div class="note">You can view everything here. Sign in to Claude to submit your own updates.</div>');
      else if (LS.get('linkDismissed') !== '1') out.push(linkPanel());
    }
    if (ME.role === 'resident' && !ME.memberId) out.push(`<div class="note warn">Your account isn't connected to a name in the department list yet. Ask ${esc(adminName())} to connect it.</div>`);
    return out.join('');
  }
  function linkPanel() {
    const mine = (D.subs || []).find((s) => s.type === 'link' && s.status === 'pending');
    if (mine) return `<div class="note">You asked to be connected as <b>${esc(mname(mine.memberId))}</b>. ${esc(adminName())} will confirm it soon.</div>`;
    const opts = sortMembers((D.members || []).filter((m) => m.grp !== 'consultant' && !m.uid).map((m) => m.id));
    return `<section class="panel"><h2>Are you a resident or fellow here?</h2><p class="muted small" style="margin:0 0 10px">Pick your name so you can log your own cases, consultations, leave and clinic excuses. ${esc(adminName())} confirms it once.</p><form class="row" data-form="link"><label class="sr" for="linkpick">Your name</label><select id="linkpick" class="inp" name="memberId" required><option value="">Choose your name…</option>${opts.map((id) => `<option value="${id}">${esc(MI[id].name)} (${esc(MI[id].level || '')})</option>`).join('')}</select><button class="btn primary" type="submit">Connect me</button><button class="btn ghost" type="button" data-act="link-dismiss">I'm only viewing</button></form></section>`;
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
    if (switchedOff(id)) return false;
    if (!canSee(id)) return false;
    if (need === 'admin' && !isAdmin()) return false;
    if (need === 'member' && !(ME.role === 'resident' && ME.memberId) && !pageAdded(id)) return false;
    if (id === 'intake' && !canIntake() && !pageAdded(id)) return false;
    if (id === 'panel' && !canPanel() && !pageAdded(id)) return false;
    if (id === 'queries' && !canQuery() && !pageAdded(id)) return false;
    return true;
  }
  function shell(body) {
    const pend = isAdmin() ? pendingAll().length : 0;
    const filePend = isAdmin() ? (D.library || []).filter((r) => r.status === 'pending').length : 0;
    const inPend = (D.inref || []).filter((r) => canDecideInref(r)).length;
    const intakePend = canDecideIntake() ? (D.intake || []).filter((r) => r.status === 'pending').length : 0;
    const panelPend = (isAdmin() || ME.role === 'consultant') ? (D.panel || []).filter((r) => r.status === 'pending' && (isAdmin() || r.consultantId === ME.memberId)).length : 0;
    const myPend = !isAdmin() ? (D.subs || []).filter((s) => s.status === 'pending' && s.type !== 'cosign').length : 0;
    const toSign = cosignToMe().filter((r) => r.status === 'pending').length;
    const qPend = (D.queries || []).filter((q) => q.status === 'open' && (isAdmin() || q.toId === ME.memberId)).length;
    const reqPend = (D.clinicReq || []).filter((r) => r.status === 'open').length;
    const nursePend = (D.clinicReq || []).filter((r) => r.status === 'open' && r.source === 'nurse').length;
    const taskDue = isAdmin() ? (D.myTasks || []).filter((t) => t.status !== 'done' && t.date && t.date <= todayISO()).length : 0;
    const assignedDue = (typeof assignedForMe === 'function') ? assignedForMe().length : 0;
    const countFor = (id) => (id === 'approvals' && pend) || (id === 'files' && filePend) || (id === 'inref' && inPend) || (id === 'intake' && intakePend) || (id === 'panel' && panelPend) || (id === 'mine' && myPend) || (id === 'cosign' && toSign) || (id === 'queries' && qPend) || (id === 'refill' && reqPend) || (id === 'nurse' && nursePend) || (id === 'mytask' && taskDue) || (id === 'home' && (pendingTasks().length + clinicNotices().length + assignedDue)) || 0;
    const pageBtn = (id, label) => {
      let text = label;
      if (id === 'rconfirm' && window.ResourcesConfirm) {
        text = window.ResourcesConfirm.navTitle(isAdmin(), scheduleRender);
        if (!text) return '';
      }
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
      const qbank = '';
      let inner;
      if (subs) {
        inner = subs.map(([subName, ids]) => {
          const rows = ids.map((id) => items.find((it) => it[0] === id)).filter((it) => it && navAllowed(it));
          if (!rows.length) return '';
          return `<div class="subhead">${esc(subName)}</div>${rows.map(([id, label]) => pageBtn(id, label)).join('')}`;
        }).join('');
      } else inner = shown.map(([id, label]) => pageBtn(id, label)).join('');
      return `<button type="button" class="grp" data-act="nav-group" data-group="${esc(name)}" aria-expanded="${on ? 'true' : 'false'}"${here}>${esc(name)}${badge}</button><div class="sub ${on ? 'open' : ''}">${inner}${qbank}</div>`;
    }).join('');
    const who = ME.memberId ? mname(ME.memberId) : (ME.name || ME.email || '');
    const role = ROLE_LABEL[ME.pa ? 'pa' : ME.role] || '';
    const out = S.kind === 'supabase' && ME.role !== 'signedout' ? '<button type="button" data-act="delete-own">Delete account</button><button type="button" data-act="signout">Sign out</button>' : '';
    const scrim = UI.menu ? '<button type="button" class="nav-scrim" data-act="menu-close" aria-label="Close the menu"></button>' : '';
    const homeBtn = ME.role === 'trainee' || switchedOff('home') ? '' : pageBtn('home', 'Home');
    return `<div class="app-frame"><button type="button" class="skip-link" data-act="skip-main">Skip to the page content</button>${scrim}<nav class="rail ${UI.menu ? 'open' : ''}" aria-label="Sections"><div class="rail-in">${homeBtn}${groups}</div></nav><div class="main-col"><header class="top"><div class="top-in"><button type="button" class="menu-btn" data-act="menu" aria-expanded="${UI.menu ? 'true' : 'false'}">Menu</button><div class="brand"><b>${esc(ST().dept || 'Department')}</b><span>${esc(ST().hospital || '')}</span></div><div class="me">${who ? `<span class="small">${esc(who)}</span>` : ''}${role ? `<span class="role">${role}</span>` : ''}${out}</div></div></header><main id="main" tabindex="-1">${body}</main></div></div>`;
  }

  // ================================================================ render
  function markQuietRefresh() {
    const onSim = UI.page === 'osce' && UI.osce && (UI.osce.view === 'simulate' || UI.osce.view === 'simulation');
    if (S && S.setQuietRefresh) S.setQuietRefresh(!!(onSim || UI.page === 'mcq' || UI.page === 'book-red' || UI.page === 'book-dsm' || UI.page === 'book-dulcan'));
    const osceWaiting = UI.page === 'osce' && !(D.osce && D.osce.ready);
    const soeWaiting = UI.page === 'soe-self-training' && !(D.osce && D.osce.ready);
    const mcqWaiting = UI.page === 'mcq' && !(D.mcq && D.mcq.ready);
    if (S && S.setCatalogPaint) S.setCatalogPaint(osceWaiting || soeWaiting || mcqWaiting);
  }
  function render() {
    if (!S) return;
    UI.accessDrawn = false;
    window.__kkuhRenders = (window.__kkuhRenders || 0) + 1;
    D = S.data || D; ME = S.me || ME;
    if (UI.page !== 'pres' && document.getElementById('pres-print')) presPrintClear();
    noteSoeVisit();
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
      if (switchedOff(UI.page)) body = pageOffNotice();
      else try { body = PAGE_FN[UI.page] ? PAGE_FN[UI.page]() : pageHome(); } catch (e) { console.error(e); body = `<div class="note bad" role="alert"><b>Something went wrong.</b> This section could not be shown: ${esc(e.message)}</div>`; }
      html = shell(body);
    }
    // A background refresh that would draw the same review page leaves the DOM alone,
    // so an open card, an unsaved comment and the scroll position stay as they are.
    const sameReview = background && UI.page === 'rconfirm' && html === lastHtml;
    if (!sameReview) root.innerHTML = html;
    lastHtml = html;
    if (UI.page !== 'slack') UI.slackSetup = false;
    else if (ME.ready && isAdmin() && S.loadSlackSetup && !UI.slackSetup) {
      UI.slackSetup = true;
      S.loadSlackSetup();
    }
    if (background && keptScroll && !sameReview) {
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
    if (keep && !sameReview) {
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
    if (window.ResourcesConfirm) window.ResourcesConfirm.syncRobots(UI.page === 'rconfirm' && ME.role === 'admin');
    markQuietRefresh();
    syncOsceClock();
    syncSoeClock();
    syncActiveTicks();
  }
  function syncActiveTicks() {
    const nodes = document.querySelectorAll ? document.querySelectorAll('#active-pages input[data-state="mixed"]') : [];
    Array.prototype.forEach.call(nodes || [], (el) => { el.indeterminate = true; });
  }
  // A Slack link may point at one item: #approvals?item=<id>. Once the page shows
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
    if (MOVED_PAGES.indexOf(UI.page) >= 0) {
      if (!deptForward(UI.page)) UI.page = 'home';
    }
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
    if (['approvals', 'accounts', 'settings', 'mail', 'rconfirm'].includes(UI.page) && !isAdmin()) UI.page = 'home';
    if (UI.page === 'intake' && !canIntake() && !pageAdded('intake')) UI.page = 'home';
    if (UI.page === 'panel' && !canPanel() && !pageAdded('panel')) UI.page = 'home';
    if (UI.page === 'queries' && !canQuery() && !pageAdded('queries')) UI.page = 'home';
    const asked = UI.page;
    const osceWait = (asked === 'osce' || asked === 'results') && !isAdmin() && !ME.osceChecked;
    const soeWait = asked === 'soe-self-training' && !isAdmin() && (!ME.osceChecked || !ME.soeChecked);
    const accessWait = !ME.ready;
    if (!accessWait && !osceWait && !soeWait && !canSee(UI.page)) UI.page = 'home';
    if (UI.page === 'home' && askedFirst !== 'home' && ME.ready && PAGES.includes(askedFirst) && !switchedOff(askedFirst) && !osceWait && !soeWait) UI.denied = askedFirst;
    if (!osceWait && !soeWait && UI.page === 'home' && asked !== 'home' && (asked === 'osce' || asked === 'results' || asked === 'soe-self-training')) {
      try { history.replaceState(null, '', '#home'); } catch { /* ignore */ }
    }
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
  const rcHost = () => ({ D, ME, S, esc, head, render, isAdmin });
  const ssHost = () => ({ D, ME, S, esc, openModal, render, run, isAdmin, activeOn, todayISO, addDays });
  const aiHost = () => ({ D, ME, S, esc, head, btn, emptyBox, F, openModal, closeModal, render, run, isAdmin: aiAllowed, toast, UI });
  const aiReviewHost = () => ({ D, S, UI, esc, btn, emptyBox, F, openModal, closeModal, confirmBox, render, run, isAdmin: aiAllowed, toast, switchedOff, todayISO, addDays, sundayOf, periodFor, activeOn, clinicsList, clinicOf, clinicLabel, mname, holidays: () => ST().holidays || [] });
  const scHost = () => ({ D, MI, UI, S, esc, openModal, isAdmin, aiAllowed, activeOn, periodFor, holidayOn, clinicsList, todayISO, closedOn: clinicIsClosed });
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
  function pendingTasks() {
    const items = [];
    (D.inref || []).filter((r) => canDecideInref(r)).forEach((r) => {
      items.push({ page: 'inref', label: 'Referral inside', detail: `${r.initials} · ${r.mrn} · ${serviceLabel(inrefService(r))}` });
    });
    if (canDecideIntake()) {
      (D.intake || []).filter((r) => r.status === 'pending').forEach((r) => {
        items.push({ page: 'intake', label: 'New referral', detail: `${r.firstName} ${r.familyName} · ${r.mrn}` });
      });
    }
    (D.queries || []).filter((q) => q.status === 'open' && q.toId === ME.memberId).forEach((q) => {
      items.push({ page: 'queries', label: 'Query', detail: `${q.subject} · from ${mname(q.memberId)}` });
    });
    cosignToMe().filter((r) => r.status === 'pending').forEach((r) => {
      items.push({ page: 'cosign', label: 'Co-sign', detail: `${r.what || 'Note'} · ${r.mrn || ''}` });
    });
    if (isAdmin() || ME.role === 'consultant') {
      (D.panel || []).filter((r) => r.status === 'pending' && (isAdmin() || r.consultantId === ME.memberId)).forEach((r) => {
        items.push({ page: 'panel', label: 'Patient to accept', detail: `${r.firstName} ${r.familyInitial}. · ${r.mrn}` });
      });
    }
    (D.reportReq || []).filter((r) => r.memberId && r.memberId === ME.memberId && (r.status || 'assigned') === 'assigned').forEach((r) => {
      items.push({ page: 'reports', label: 'Report to write', detail: `${r.initials} · ${r.mrn}` });
    });
    if (isAdmin()) {
      (D.reportReq || []).filter((r) => r.status === 'done').forEach((r) => {
        items.push({ page: 'reports', label: 'Report to approve', detail: `${r.initials} · ${r.mrn} · ${mname(r.memberId)}` });
      });
    }
    if (isAdmin()) {
      const n = pendingAll().length;
      if (n) items.push({ page: 'approvals', label: 'Approvals', detail: `${n} update${n === 1 ? '' : 's'} waiting` });
      const today = todayISO();
      const due = (D.myTasks || []).filter((t) => t.status !== 'done' && t.date && t.date <= today).length;
      if (due) items.push({ page: 'mytask', label: 'Your tasks', detail: `${due} due` });
      const fresh = newResourceBatches();
      if (fresh) items.push({ page: 'resources', label: 'Family resources', detail: `${fresh} new suggestion${fresh === 1 ? '' : 's'}` });
    }
    (D.clinicReq || []).filter((r) => r.status === 'open').forEach((r) => {
      const who = r.source === 'public' ? `${r.firstName} ${r.familyName}` : (r.initials || 'Patient');
      const kind = r.kind === 'renew' ? 'Appointment order' : r.kind === 'other' ? 'Clinic request' : 'Refill';
      items.push({ page: 'refill', label: kind, detail: `${who} · ${r.mrn}` });
    });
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
    recs('excuse').forEach((r) => {
      const c = clinicOf(r.clinic);
      if (!c || c.consultant !== ME.memberId || !r.date || r.date < addDays(today, -14)) return;
      items.push({
        page: 'excuse',
        label: 'Clinic excuse',
        detail: `${mname(r.memberId)} · ${fmtDY(r.date)} · ${sessionLabel(r.session)} · ${r.reason || ''}`,
      });
    });
    return items.filter((t) => PAGES.indexOf(t.page) >= 0);
  }
  // What the button will do, in a word, so the inbox says where each row leads.
  const TASK_ACTION = { approvals: 'Review', inref: 'Review', intake: 'Review', panel: 'Accept', cosign: 'Sign', queries: 'Reply', reports: 'Open', refill: 'Open', mytask: 'Open', resources: 'Review', leave: 'Open', excuse: 'Open' };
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
  function pageOffNotice() {
    const next = isAdmin()
      ? `<p style="margin:0">Turn it back on under Settings, in Active pages.</p><div class="row">${btn('go', 'Open Settings', 'data-page="settings"')}</div>`
      : `<p style="margin:0">Ask ${esc(adminName())} to turn it back on.</p>`;
    return `<div class="center"><div class="card"><h1>This page is currently turned off</h1>${next}</div></div>`;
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
      out.push(emptyBox('Nothing here yet', isAdmin() ? 'Start on the Department page: add consultants, fellows and residents, then the monthly rosters and the clinic schedule.' : 'The admin has not added the department data yet.'));
      return out.join('');
    }
    out.push(assignedHomeSection());
    if (window.ScheduleSend) out.push(ScheduleSend.inboxPanel(ssHost()));
    const tasks = pendingTasks();
    const notices = clinicNotices();
    out.push(`<section class="panel"><h2>Waiting for you ${countPill(tasks.length)}</h2>${tasks.length ? inboxList(tasks) : '<p class="muted" style="margin:0">Nothing is waiting for you.</p>'}</section>`);
    out.push(homeGlance(t));
    if (notices.length) out.push(`<section class="panel"><h2>For your clinics ${countPill(notices.length)}</h2><div class="list joined">${notices.map(homeTask).join('')}</div></section>`);
    if (canSee('schedule') && !switchedOff('schedule')) out.push(todayClinicsPanel(t));
    return out.join('');
  }
  function trouble(message) {
    return `<div class="note bad" role="alert">${esc(message)} ${btn('reload', 'Try again', '', 'sm ghost')}</div>`;
  }
  const awayOn = (id, d) => !!(window.ScheduleLeave && ScheduleLeave.onDate(D.approvedLeave, id, d));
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
    if (canSee('pres') && !switchedOff('pres')) {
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
    if (canSee('schedule') && !switchedOff('schedule')) {
      if (ME.memberId) {
        const mine = myNextClinic(t);
        const call = !switchedOff('oncall') && canSee('oncall') ? myNextCall(t) : null;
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
    const mine = (D.subs || []).slice().sort((a, b) => String(b.at).localeCompare(String(a.at)));
    const list = limit ? mine.slice(0, limit) : mine;
    return `<section class="panel"><h2>My submissions <span class="muted">${mine.filter((s) => s.status === 'pending').length} pending</span>${limit && mine.length > limit ? btn('go', 'See all', 'data-page="mine"', 'sm ghost') : ''}</h2>${list.length ? `<div class="list">${list.map(subItem).join('')}</div>` : emptyBox('Nothing sent yet', 'Use the buttons above or the section pages to log your work.')}</section>`;
  }
  function subSummary(s) {
    const when = (v) => esc(fmtDY(v));
    switch (s.type) {
      case 'case': {
        const dates = caseDates(s);
        const shown = dates.length ? dates.map((d) => esc(fmtDY(d))).join(', ') : esc(fmtDY(s.date));
        const who = s.initials || (s.mrn ? `MRN ${s.mrn}` : 'Patient');
        const c = clinicOf(s.clinic);
        const toNew = s.status === 'pending' && c && c.trackNew && s.date && DOW[dowOf(s.date)] === c.day;
        return `${esc(who)}${shown ? ' · ' + shown : ''}${s.clinic ? ' · ' + esc(clinicLabelKey(s.clinic)) : ''}${toNew ? ' · <span class="muted">Approving also adds it to OPD new pt Rotation</span>' : ''}`;
      }
      case 'cl': return `${when(s.date)} · ${esc(clRoundLabel(s))} · ${s.origin === 'endorsed' ? 'Endorsed' : 'New'} · MRN <span class="mono">${esc(s.mrn)}</span>${s.ward ? ' · ' + esc(s.ward) : ''} · ${esc(s.referral || '')}`;
      case 'cosign': return `${esc(s.what || 'Note')} · ${when(s.date)} · MRN <span class="mono">${esc(s.mrn)}</span> · to <b>${esc(mname(s.toId))}</b>`;
      case 'consult': {
        const who = s.initials || (s.mrn ? `MRN ${s.mrn}` : 'Patient');
        const tail = s.mrn3 ? ` · ${s.mrn3}` : '';
        const team = s.team === 'primary' ? ' · Primary team' : s.team === 'consult' ? ' · Consultation team' : '';
        return `${when(s.date)} · ${esc(who)}${esc(tail)}${esc(team)}`;
      }
      case 'report': return `${when(s.date)} · MRN <span class="mono">${esc(s.mrn)}</span>`;
      case 'clinicnew': return `${esc(clinicLabelKey(s.clinic))} · ${when(s.date)} · saw a new patient: <b>${esc(s.saw)}</b>`;
      case 'leave': return `${when(s.from)} – ${when(s.to)} · ${workdays(s.from, s.to)} working day${workdays(s.from, s.to) === 1 ? '' : 's'} · ${esc(s.leaveType || '')}${s.notes ? ' · ' + esc(s.notes) : ''}`;
      case 'excuse': return `${when(s.date)} · ${esc(sessionLabel(s.session))}${s.clinic ? ' · ' + esc(clinicLabelKey(s.clinic)) : ''} · <b>${esc(s.reason)}</b>: ${esc(s.details || '')}`;
      case 'topic': { const p = (D.pres || []).find((x) => x.id === s.presId); return `${p ? when(p.date) : ''} · “${esc(s.topic)}”`; }
      case 'link': return `Connect this account as <b>${esc(mname(s.memberId))}</b>`;
      default: return '';
    }
  }
  const sessionLabel = (v) => (SESSIONS.find((x) => x[0] === v) || [v, v])[1];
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
      const hold = window.GroupTherapy && GroupTherapy.onDate(holds, id, c.key, d);
      const star = sup ? '<span class="star" aria-hidden="true">★</span><span class="sr"> (supervisee of this consultant)</span>' : '';
      const tag = away ? '<span class="leave-tag">On leave</span>' : '';
      const holdSr = hold ? '<span class="sr"> (on hold for group therapy)</span>' : '';
      return `<li class="${sup ? 'sup' : ''}${away ? ' on-leave' : ''}${hold ? ' on-hold' : ''}"><span class="dot ${gcls(m)}" aria-hidden="true"></span><span class="pname">${sup ? '<b>' : ''}${esc(m.name)}${sup ? '</b>' : ''}</span>${star}${tag}${holdSr}<small class="lvl">${esc(m.level || '')}</small></li>`;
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
      html += '<p class="print-key">Levels: F1 fellow · R3/R4 residents · R5 rotator · ★ supervisee of this consultant · boxed “ON LEAVE” = approved leave that day · ringed name = on hold for group therapy</p>';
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
    const mrnCount = {};
    all.forEach((r) => { if (r.mrn) mrnCount[r.mrn] = (mrnCount[r.mrn] || 0) + 1; });
    const pend = subsOf('case', 'pending');
    const tools = monthPicker() + (canSubmit() ? btn('add', 'Log a new case', 'data-type="case"', 'primary') : '');
    let html = head('Log book for new cases', '', tools) + relatedBar('cases');
    if (!ids.length) return html + emptyBox('No residents listed for this month', isAdmin() ? 'Add them on Monthly rosters.' : '');
    const chipText = (r) => {
      const dates = caseDates(r);
      const when = dates.length ? dates.map(fmtD).join(', ') : fmtD(r.date);
      const who = r.initials || r.mrn || '—';
      return `${who}${when ? ' · ' + when : ''}${r.clinic ? ' · ' + clinicLabelKey(r.clinic) : ''}`;
    };
    const rows = ids.map((id) => {
      const sp = countSplit('case', id, m);
      const mine = all.filter((r) => r.memberId === id && monthOf(r.date) === m).sort(byKey('date'));
      const pp = pend.filter((s) => s.memberId === id && monthOf(s.date) === m);
      const chips = mine.map((r) => {
        const text = esc(chipText(r));
        return isAdmin()
          ? `<button type="button" class="entry ${r.mrn && mrnCount[r.mrn] > 1 ? 'dup' : ''}" data-act="rec" data-id="${esc(r.id)}">${text} <span class="small">Edit</span></button>`
          : `<span class="entry ${r.mrn && mrnCount[r.mrn] > 1 ? 'dup' : ''}">${text}</span>`;
      }).join('') + pp.map((s) => `<span class="entry pending">${esc(chipText(s))} <span class="small">pending</span></span>`).join('');
      return `<tr><td>${whoHTML(id)}</td><td class="n">${sp.prev}</td><td class="n"><b>${sp.cur}</b></td><td class="tot">${sp.total}</td><td><div class="chipline">${chips || '<span class="muted small">None yet</span>'}</div></td></tr>`;
    }).join('');
    html += `<div class="tw"><table class="t"><thead><tr><th>Resident</th><th class="c">From previous months</th><th class="c">This month</th><th class="c">Total so far</th><th>Log</th></tr></thead><tbody>${rows}</tbody></table></div>`;
    return html;
  }

  // ---------------------------------------------------------------- CL round cases
  const clBrief = (r) => {
    const rows = [['Referral', r.referral], ['Working diagnosis', r.dx], ['Medications', r.meds], ['Plan', r.plan]].filter(([, v]) => v);
    if (!rows.length) return '';
    return `<dl class="cl-brief">${rows.map(([l, v]) => `<dt>${esc(l)}</dt><dd>${esc(v)}</dd>`).join('')}</dl>`;
  };
  const clIsNew = (r) => (r.origin || 'new') !== 'endorsed';
  function clItem(r, waiting) {
    const m = MI[r.memberId];
    const line = [r.age ? `${esc(r.age)} y` : '', r.ward ? esc(r.ward) : ''].filter(Boolean).join(' · ');
    const follow = r.follow === 'off' ? '<span class="pill rejected">Signed off</span>' : '<span class="pill approved">Still with us</span>';
    const origin = clIsNew(r) ? '<span class="pill neutral">New</span>' : '<span class="pill outline">Endorsed</span>';
    const round = `<span class="pill outline">${esc(clRoundLabel(r))}</span>`;
    const followed = r.follow === 'off';
    const side = waiting ? pill('pending') : (isAdmin() ? btn('rec', 'Edit', `data-id="${esc(r.id)}"`, 'sm') : '');
    return `<div class="item ${waiting ? 'warn' : ''} ${followed ? 'follow-off' : 'follow-on'}"><div class="main"><div class="cl-line"><span class="mono cl-mrn">${esc(r.mrn || '—')}</span>${line ? ` <span class="muted">· ${line}</span>` : ''}${side}</div><div class="row cl-tags">${follow} ${origin} ${round}</div>${clBrief(r)}<div class="small muted">Seen by ${m ? esc(m.name) : '—'}</div></div></div>`;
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
    const edit = isAdmin() ? btn('cl-cover', 'Choose', '', 'sm') : '';
    const numbers = ownerView() && counts && !counts.failed && counts.admission != null ? btn('cl-counts-edit', 'Edit numbers', '', 'sm ghost') : '';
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
  // People who cannot read CL case rows still see the month totals.
  // The clinic coordinator is one. So is anyone who has Monthly CL Counts without CL Round.
  function clSummaryOnly() {
    // Case rows stay on CL Round. When that page is closed, or this account
    // cannot open it, the month totals come from the aggregate function.
    return ME.role === 'cliniccoord' || !canSee('cl') || switchedOff('cl');
  }
  // The same month counts for CL round and Monthly CL Counts.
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
  // Adding a case writes a CL round row. The coordinator does not get that,
  // and neither does an account that cannot open CL Round.
  function canAddClCase() {
    return canSubmit() && ME.role !== 'cliniccoord' && canSee('cl') && !switchedOff('cl');
  }
  function pageCL() {
    const m = UI.month;
    const summaryOnly = ME.role === 'cliniccoord';
    const done = summaryOnly ? [] : recs('cl').filter((r) => monthOf(r.date) === m);
    const waiting = summaryOnly ? [] : subsOf('cl', 'pending').filter((s) => monthOf(s.date) === m);
    const tools = monthPicker({ seg: true }) + (canAddClCase() ? btn('add', 'Add a CL case', 'data-type="cl"', 'primary') : '');
    let html = head('CL Round', summaryOnly ? 'How many new rounds the service received this month, and who is covering.' : '', tools) + (summaryOnly ? '' : relatedBar('cl'));
    const pack = clMonthCounts(m);
    if (pack.error) html += `<div class="note bad">${esc(pack.error)}</div>`;
    html += clMonthPanel(m, pack.counts, pack.endN);
    if (summaryOnly) return html;
    const dates = [...new Set(done.map((r) => r.date).concat(waiting.map((s) => s.date)))].sort().reverse();
    if (!dates.length) return html + emptyBox('No CL cases this month', canSubmit() ? 'Choose “Add a CL case” after the round.' : 'Nothing has been added for this month yet.');
    html += dates.map((d) => {
      const items = done.filter((r) => r.date === d).map((r) => clItem(r, false))
        .concat(waiting.filter((s) => s.date === d).map((s) => clItem(s, true)));
      return `<section class="panel"><h2>${esc(fmtLong(d))} <span class="pill neutral">${items.length} case${items.length === 1 ? '' : 's'}</span></h2><div class="list">${items.join('')}</div></section>`;
    }).join('');
    return html;
  }
  function openClCover() {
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
    if (!ownerView() || !PA()) return;
    const pack = clMonthCounts(UI.month);
    const c = pack.counts || {};
    if (c.failed || c.admission == null) return;
    openModal(`Numbers for ${fmtMonth(UI.month)}`, [
      F.text('admission', 'Admission', c.admission, { type: 'number', min: '0', max: '100000' }),
      F.text('consultation', 'Consultation', c.consultation, { type: 'number', min: '0', max: '100000' }),
    ].join(''), {
      intro: 'This sets the number for this month on Monthly CL Counts and on CL Round. It does not add or remove a case.',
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
    // This page has no case list, so it does not mention endorsed rows "listed below".
    html += clMonthPanel(m, pack.counts, 0);
    return html;
  }

  // ---------------------------------------------------------------- co-sign requests
  const COSIGN_DOCS = ['Admission note', 'Progress note', 'Discharge summary', 'Consultation note', 'Medical report', 'Clinic note', 'Other'];
  const cosignState = (r) => (r.status === 'approved' ? '<span class="pill approved">Co-signed</span>'
    : r.status === 'rejected' ? '<span class="pill rejected">Changes asked</span>' : '<span class="pill pending">Waiting</span>');
  function cosignItem(r, forMe) {
    const when = [r.date ? esc(fmtDY(r.date)) : '', r.what ? esc(r.what) : ''].filter(Boolean).join(' · ');
    const acts = forMe && r.status === 'pending' && canAnswerCosign(r)
      ? btn('cosign-ok', 'Co-sign', `data-id="${esc(r.id)}"`, 'ok sm') + btn('cosign-no', 'Ask for changes', `data-id="${esc(r.id)}"`, 'sm ghost')
      : (!forMe && r.status === 'pending' && r.uid === ME.uid ? btn('cancel-sub', 'Withdraw', `data-id="${esc(r.id)}"`, 'sm ghost') : '');
    const party = forMe ? `from ${esc(mname(r.memberId))}` : `to ${esc(mname(r.toId))}`;
    return `<div class="item ${r.status === 'pending' && forMe ? 'warn' : ''}"><div class="main"><div><b>${when || 'Co-sign request'}</b> <span class="muted">${party}</span></div>${r.mrn ? `<div class="small">MRN <span class="mono">${esc(r.mrn)}</span></div>` : ''}${r.message ? `<div class="small">${esc(r.message)}</div>` : ''}<div class="small muted">Sent ${esc(fmtStamp(r.at))}</div>${r.note ? `<div class="small">Reply: ${esc(r.note)}</div>` : ''}</div><div class="side">${cosignState(r)}${acts}</div></div>`;
  }
  function pageCosign() {
    const forMe = cosignToMe();
    const fromMe = cosignFromMe().filter((r) => !forMe.some((x) => x.id === r.id));
    const waiting = forMe.filter((r) => r.status === 'pending');
    const answered = forMe.filter((r) => r.status !== 'pending').slice(0, 25);
    const tools = canSubmit() ? btn('add', 'Ask for a co-signature', 'data-type="cosign"', 'primary') : '';
    const sub = canSubmit() ? 'Ask a consultant to co-sign a note, and answer the requests sent to you.' : 'Notes the residents have asked you to co-sign.';
    let html = head('Co-sign', sub, tools);
    if (!ME.memberId && !isAdmin()) html += '<div class="note warn">Your account is not connected to a name in the department list yet, so requests cannot be sent to you. Ask the admin to connect it under Accounts.</div>';
    if (ME.memberId || isAdmin()) {
      html += `<section class="panel"><h2>Waiting for you <span class="muted">${waiting.length}</span></h2>${waiting.length ? `<div class="list">${waiting.map((r) => cosignItem(r, true)).join('')}</div>` : emptyBox('Nothing to sign', 'Requests sent to you appear here.')}</section>`;
      if (answered.length) html += `<section class="panel"><h2>You answered</h2><div class="list">${answered.map((r) => cosignItem(r, true)).join('')}</div></section>`;
    }
    if (fromMe.length || canSubmit()) html += `<section class="panel"><h2>Your requests <span class="muted">${fromMe.length}</span></h2>${fromMe.length ? `<div class="list">${fromMe.map((r) => cosignItem(r, false)).join('')}</div>` : emptyBox('You have not asked for any co-signatures', 'Choose “Ask for a co-signature”.')}</section>`;
    return html;
  }

  // ---------------------------------------------------------------- consultations & medical reports
  function availableTurn(t, m) {
    const today = todayISO();
    if (monthOf(today) !== m) return t;
    const next = t.next.filter((r) => !onLeave(r.id, today));
    return Object.assign({}, t, { next, nextId: next.length ? next[0].id : null });
  }
  function pageTurns(type) {
    const m = UI.month;
    const isC = type === 'consult';
    const t = availableTurn(turnFor(type, m), m);
    const today = todayISO();
    const all = recs(type);
    const pend = subsOf(type, 'pending');
    const tools = monthPicker() + (isC
      ? (canSubmit() ? btn('add', isAdmin() ? 'Add consultation' : 'I took a consultation', 'data-type="consult"', 'primary') : '')
      : (canAssignReport() ? btn('report-add', 'Assign a report', '', 'primary') : ''));
    let html = head(isC ? 'New Consultation Rotation' : 'Medical reports Rotation', '', tools) + relatedBar(isC ? 'consults' : 'reports');
    html += turnBox(t, 'Next eligible', 'a suggestion from the rotation, not an assignment');
    if (!isC) html += assignedToLine();
    const extra = type === 'report' ? reportAssignHTML() : '';
    if (!t.rows.length) return html + emptyBox('No residents listed for this month', '') + extra;
    const rows = t.rows.map((r) => {
      const mine = all.filter((x) => x.memberId === r.id && monthOf(x.date) === m).sort(byKey('date'));
      const pp = pend.filter((s) => s.memberId === r.id && monthOf(s.date) === m);
      const assigned = type === 'report' ? (D.reportReq || []).filter((s) => s.memberId === r.id && monthOf(s.assignedOn || s.at) === m) : [];
      const chipInner = (x, pending) => {
        if (!isC) return `<span class="small muted">${esc(fmtD(x.date))}</span><span class="mono">${esc(x.mrn || 'MRN?')}</span>${pending ? '<span class="small">pending</span>' : ''}`;
        const who = x.initials || x.mrn || '—';
        const team = x.team === 'primary' ? 'Primary' : x.team === 'consult' ? 'Consult' : '';
        return `<span class="small muted">${esc(fmtD(x.date))}</span><span>${esc(who)}</span>${x.mrn3 ? `<span class="mono">${esc(x.mrn3)}</span>` : ''}${team ? `<span class="small">${esc(team)}</span>` : ''}${pending ? '<span class="small">pending</span>' : (isAdmin() ? '<span class="small">Edit</span>' : '')}`;
      };
      const chips = mine.map((x) => (isC
        ? (isAdmin() ? `<button type="button" class="entry" data-act="rec" data-id="${esc(x.id)}">${chipInner(x, false)}</button>` : `<span class="entry">${chipInner(x, false)}</span>`)
        : `<button type="button" class="entry" data-act="rec" data-id="${esc(x.id)}">${chipInner(x, false)}</button>`)).join('')
        + pp.map((s) => `<span class="entry pending">${chipInner(s, true)}</span>`).join('')
        + assigned.map((s) => `<span class="entry"><span class="small muted">${esc(fmtD(s.assignedOn || String(s.at || '').slice(0, 10)))}</span><span class="mono">${esc(s.mrn || '—')}</span><span class="small">${esc(reportStateLabel(s))}</span></span>`).join('');
      return `<tr class="${r.id === t.nextId ? 'is-next' : ''}"><td class="n">${r.i + 1}</td><td>${whoHTML(r.id, r.id === t.nextId)}${r.id === t.nextId ? ' <span class="pill turn">next</span>' : ''}${!r.cont ? ' <span class="pill info">new this month</span>' : ''}${monthOf(today) === m && onLeave(r.id, today) ? ' <span class="pill pending">on leave today</span>' : ''}</td><td class="n">${r.prev}</td><td class="n"><b>${r.cur}</b></td><td class="tot">${r.total}</td><td><div class="chipline">${chips || '<span class="muted small">—</span>'}</div></td></tr>`;
    }).join('');
    html += `<div class="tw"><table class="t"><thead><tr><th class="c">Order</th><th>Resident</th><th class="c">From previous months</th><th class="c">This month</th><th class="c">Total so far</th><th>${isC ? 'This month' : 'This month (date · MRN)'}</th></tr></thead><tbody>${rows}</tbody></table></div>`;
    return html + extra;
  }
  function assignedToLine() {
    const open = (D.reportReq || []).filter((r) => r.memberId && (r.status || 'assigned') === 'assigned');
    if (!open.length) return '<p class="assign-line"><b>Assigned to:</b> <span class="muted">no report is waiting to be written.</span></p>';
    const names = [...new Set(open.map((r) => mname(r.memberId)))];
    return `<p class="assign-line"><b>Assigned to:</b> ${esc(names.join(', '))} <span class="muted">· ${open.length} report${open.length === 1 ? '' : 's'} waiting to be written (listed below).</span></p>`;
  }
  function reportStateLabel(r) {
    const s = r.status || 'assigned';
    if (s === 'done') return 'ready to approve';
    if (s === 'approved') return 'approved';
    if (s === 'rejected') return 'not approved';
    return 'to write';
  }
  function reportStatePill(r) {
    const s = r.status || 'assigned';
    if (s === 'done') return '<span class="pill pending">Ready to approve</span>';
    if (s === 'approved') return '<span class="pill approved">Approved</span>';
    if (s === 'rejected') return '<span class="pill rejected">Not approved</span>';
    return '<span class="pill info">To write</span>';
  }
  function reportAssignHTML() {
    const rows = (D.reportReq || []).slice().sort((a, b) => String(b.at || '').localeCompare(String(a.at || '')));
    if (!canAssignReport() && !rows.length) return '';
    let html = `<section class="panel"><h2>Assigned reports <span class="muted">${rows.length}</span></h2>`;
    html += rows.length ? `<div class="list">${rows.map(reportItem).join('')}</div>` : emptyBox('None assigned', 'Choose the resident. Any other detail can wait.');
    return html + '</section>';
  }
  function reportConfirmLine(r) {
    const who = mname(r && r.memberId);
    const when = fmtStamp(r && r.at) || fmtDY(r && r.assignedOn);
    const lead = `Assigned to ${esc(who)}${when ? ` · ${esc(when)}` : ''}`;
    const known = [];
    if (r && r.initials) known.push(`Initials ${esc(r.initials)}`);
    if (r && r.mrn) known.push(`MRN ${esc(r.mrn)}`);
    let detail = known.join(' ');
    if (!detail) detail = 'No initials or MRN on this assignment.';
    else if (!/[.!?]$/.test(detail)) detail += '.';
    const id = r && r.id ? ` Assignment ${esc(r.id)}.` : '';
    return `${lead}. ${detail}${id}`;
  }
  function reportItem(r) {
    const lang = r.lang === 'ar' ? 'Arabic' : r.lang === 'en' ? 'English' : '';
    const st = r.status || 'assigned';
    const open = r.filePath ? `<button type="button" class="entry" data-act="report-open" data-id="${esc(r.id)}">${esc(r.fileName || 'Open the file')}</button>` : '';
    const done = st === 'assigned' && r.memberId === ME.memberId ? btn('report-done', 'Done', `data-id="${esc(r.id)}"`, 'sm primary') : '';
    const yes = isAdmin() && st === 'done' ? btn('report-yes', 'Approve', `data-id="${esc(r.id)}"`, 'sm ok') : '';
    const no = isAdmin() && st === 'done' ? btn('report-no', 'Not approve', `data-id="${esc(r.id)}"`, 'sm danger') : '';
    const del = isAdmin() || (canAssignReport() && st === 'assigned') ? btn('report-del', 'Delete', `data-id="${esc(r.id)}"`, 'sm ghost') : '';
    const who = r.initials ? `<b>${esc(r.initials)}</b>` : '<b>Assigned report</b>';
    const mrn = r.mrn ? ` <span class="mono">${esc(r.mrn)}</span>` : '';
    const language = lang ? ` <span class="pill info">${esc(lang)}</span>` : '';
    return `<div class="item"><div class="main"><div>${who}${mrn}${language} ${reportStatePill(r)}</div>${r.details ? `<div class="small">${esc(r.details)}</div>` : ''}<div class="small muted">Assigned to ${esc(mname(r.memberId))} · ${esc(fmtStamp(r.at))}</div>${r.note ? `<div class="small">Note: ${esc(r.note)}</div>` : ''}${open ? `<div class="chipline">${open}</div>` : ''}</div><div class="side">${done}${yes}${no}${del}</div></div>`;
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
  function pagePres() {
    const all = presSorted();
    const t = presToday();
    const view = presView();
    const ps = presVisible();
    const swapBtn = isAdmin() && S && S.swapPres && all.length > 1 ? btn('pres-swap', 'Swap two activities', '') : '';
    const printBtn = all.length ? btn('pres-print', 'Print / Save as PDF', '', isAdmin() ? '' : 'primary') : '';
    const tools = `${printBtn}${swapBtn}${isAdmin() ? btn('pres-add', 'Add an activity', '', 'primary') : ''}`;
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
        return `${pre}<tr class="${mine ? 'now' : ''}" data-date="${esc(p.date)}">${dateCell}${timeCell}<td data-label="Activity">${esc(presKind(p.kind))}</td><td data-label="Presenter">${whoHTML(p.memberId, true)}${supv}</td><td data-label="Topic">${topicCell}</td><td data-label="Slides">${slidesCell(p)}</td><td class="acts pres-acts">${residentAct}${menu}</td></tr>`;
      }).join('');
      html += `<div class="tw"><table class="t pres-t"><thead><tr><th>Date</th><th>Time</th><th>Activity</th><th>Presenter</th><th>Topic</th><th>Slides</th><th><span class="sr">Actions</span></th></tr></thead><tbody>${rows}</tbody></table></div>`;
    }
    const counts = {};
    all.forEach((p) => { if (hasSpeaker(p) && p.memberId) counts[p.memberId] = (counts[p.memberId] || 0) + 1; });
    if (!isRotator() && ME.role !== 'allied') html += `<section class="panel"><h2>Activities per person</h2><div class="chipline">${sortMembers(Object.keys(counts)).map((id) => `<span class="entry">${esc(mname(id))} <b class="num">${counts[id]}</b></span>`).join('')}</div><p class="small muted" style="margin:10px 0 0">Counts all activities, past and upcoming. Supervisor comes from the Department page (the clinic-schedule supervisor).</p></section>`;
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

  // ---------------------------------------------------------------- clinic excuses
  function pageExcuse() {
    const m = UI.month;
    const ids = sortMembers(rosterOf(m));
    const tools = monthPicker() + (canSubmit() ? btn('add', isAdmin() ? 'Add excuse' : 'Request to be excused', 'data-type="excuse"', 'primary') : '');
    let html = head('Clinic excuses', '', tools);
    const approved = recs('excuse');
    const pend = subsOf('excuse', 'pending');
    html += `<section class="panel"><h2>Clinics excused</h2>${ids.length ? `<div class="tw"><table class="t"><thead><tr><th>Resident</th><th class="c">From previous months</th><th class="c">This month</th><th class="c">Total so far</th><th>Post-call / sick / other this month</th></tr></thead><tbody>${ids.map((id) => {
      const sp = countSplit('excuse', id, m);
      const br = EXCUSE_REASONS.map((rs) => approved.filter((r) => r.memberId === id && monthOf(r.date) === m && r.reason === rs).length);
      return `<tr><td>${whoHTML(id)}</td><td class="n">${sp.prev}</td><td class="n"><b>${sp.cur}</b></td><td class="tot">${sp.total}</td><td class="num small">${br.join(' / ')}</td></tr>`;
    }).join('')}</tbody></table></div>` : emptyBox('No residents listed for this month', '')}</section>`;
    const list = approved.filter((r) => monthOf(r.date) === m).map((r) => ({ ...r, status: 'approved' })).concat(pend.filter((r) => monthOf(r.date) === m)).sort(byKey('date'));
    html += `<section class="panel"><h2>Requests in ${esc(fmtMonth(m))}</h2>${list.length ? `<div class="list">${list.map((r) => `<div class="item"><div class="main"><div>${whoHTML(r.memberId)} · <span class="num">${esc(fmtDY(r.date))}</span> · ${esc(sessionLabel(r.session))}${r.clinic ? ' · ' + esc(clinicLabelKey(r.clinic)) : ''}</div><div class="small"><b>${esc(r.reason)}</b>: ${esc(r.details || '')}</div></div><div class="side">${pill(r.status)}${isAdmin() && r.status === 'approved' ? btn('rec', 'Edit', `data-id="${esc(r.id)}"`, 'sm ghost') : ''}</div></div>`).join('')}</div>` : emptyBox('No requests this month', '')}</section>`;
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
  function clock(mins) { return `${Math.floor(mins / 60)}:${pad(mins % 60)}`; }
  function isHybridClinic(c) {
    return !!(c && (c.key === 'enizi' || c.key === 'samah' || (c.trackNew && clinicSlots(c) === 1 && c.label !== 'New' && c.label !== 'Group Therapy')));
  }
  function isNewClinic(c) { return !!(c && !isHybridClinic(c) && (c.label === 'New' || (c.trackNew && clinicSlots(c) >= 2))); }
  function slotBook() {
    const book = cfg().slotPlan;
    return book && typeof book === 'object' ? book : {};
  }
  function builtinSlotCounts(c) {
    if (isHybridClinic(c)) return { fu: 10, neu: 1, urgent: 2 };
    if (isNewClinic(c)) return { fu: 0, neu: 2, urgent: 1 };
    return { fu: 12, neu: 0, urgent: 4 };
  }
  function countOf(v, max, label) {
    const n = Math.round(Number(v));
    if (!Number.isFinite(n) || n < 0 || n > max) throw new Error(`${label} must be a number from 0 to ${max}.`);
    return n;
  }
  function readCounts(raw, fallback) {
    if (!raw || typeof raw !== 'object') return { fu: fallback.fu, neu: fallback.neu, urgent: fallback.urgent };
    return {
      fu: raw.fu == null ? fallback.fu : countOf(raw.fu, 24, 'Follow-up slots'),
      neu: raw.neu == null ? fallback.neu : countOf(raw.neu, 12, 'New-patient slots'),
      urgent: raw.urgent == null ? fallback.urgent : countOf(raw.urgent, 12, 'Urgent slots'),
    };
  }
  function clinicSlotCounts(c) {
    const saved = ((slotBook().clinics || {})[c.key]);
    return readCounts(saved, builtinSlotCounts(c));
  }
  function daySlotCounts(c, date) {
    const saved = (((slotBook().dates || {})[c.key] || {})[date]);
    return { counts: readCounts(saved, clinicSlotCounts(c)), own: !!(saved && typeof saved === 'object') };
  }
  function countText(counts) {
    const parts = [];
    if (counts.fu) parts.push(`${counts.fu} follow-up`);
    if (counts.neu) parts.push(`${counts.neu} new`);
    if (counts.urgent) parts.push(`${counts.urgent} urgent`);
    return parts.length ? parts.join(' · ') : 'No slots';
  }
  function slotPlan(c, date) {
    if (!c) return [];
    const counts = date ? daySlotCounts(c, date).counts : clinicSlotCounts(c);
    const start = c.half === 'PM' ? 13 * 60 : 8 * 60 + 30;
    const slots = [];
    if (counts.fu === 0) {
      for (let i = 0; i < counts.neu; i++) slots.push({ no: i, tag: 'new', time: clock(start + 45 * i) });
    } else if (counts.neu === 0) {
      for (let i = 0; i < counts.fu; i++) slots.push({ no: i, tag: 'fu', time: clock(start + 15 * i) });
    } else {
      let neuLeft = counts.neu;
      const total = counts.fu + counts.neu;
      for (let i = 0; i < total; i++) {
        const tag = i > 0 && neuLeft > 0 ? 'new' : 'fu';
        if (tag === 'new') neuLeft -= 1;
        slots.push({ no: i, tag, time: clock(start + 15 * i) });
      }
    }
    for (let u = 0; u < counts.urgent; u++) slots.push({ no: 100 + u, tag: 'urgent', time: '' });
    return slots;
  }
  function slotSummary(c, rows, date) {
    const plan = slotPlan(c, date);
    const taken = {};
    (rows || []).forEach((r) => { if (r.kind === 'book') taken[r.no] = true; });
    const left = (tag) => plan.filter((s) => s.tag === tag && !taken[s.no]).length;
    const parts = [];
    if (plan.some((s) => s.tag === 'fu')) parts.push(`${left('fu')} follow-up`);
    if (plan.some((s) => s.tag === 'new')) parts.push(`${left('new')} new`);
    if (plan.some((s) => s.tag === 'urgent')) parts.push(`${left('urgent')} urgent`);
    if (!parts.length) parts.push('No slots');
    const extra = (rows || []).filter((r) => r.kind === 'extra').length;
    const own = date && daySlotCounts(c, date).own ? ' · this day only' : '';
    return parts.join(' · ') + (extra ? ` · ${extra} extra` : '') + own;
  }
  function upcomingClinicDates(key) {
    const c = clinicOf(key);
    if (!c) return [];
    const wd = DOW.indexOf(c.day);
    const start = todayISO();
    const end = addDays(start, 183);
    const out = [];
    for (let d = start; d <= end; d = addDays(d, 1)) {
      if (dowOf(d) !== wd) continue;
      if (holidayOn(d)) continue;
      if (!clinicRuns(c, d)) continue;
      const p = periodFor(d);
      if (clinicIsClosed(key, d, p)) continue;
      out.push(d);
    }
    return out;
  }
  function pageSlots() {
    const clinics = clinicsList();
    const key = UI.slotClinic && clinicOf(UI.slotClinic) ? UI.slotClinic : (clinics[0] ? clinics[0].key : '');
    UI.slotClinic = key;
    const c = clinicOf(key);
    let html = head('Clinic organization', isAdmin() ? 'Only you can open this page until you give it to someone else.' : '');
    if (!clinics.length) return html + emptyBox('No clinics yet', '');
    html += `<section class="panel"><label class="sr" for="slotpick">Clinic</label><select id="slotpick" class="inp" data-change="slot-clinic">${clinics.map((x) => `<option value="${esc(x.key)}" ${x.key === key ? 'selected' : ''}>${esc(clinicLabel(x))}</option>`).join('')}</select></section>`;
    const dates = upcomingClinicDates(key);
    const rows = (D.slots || []).filter((s) => s.clinic === key);
    const usual = clinicSlotCounts(c);
    const ownClinic = !!((slotBook().clinics || {})[key]);
    html += `<section class="panel"><div class="row"><div><b>Usual slots</b><div class="small">${esc(countText(usual))}${ownClinic ? '' : ' · built in'}</div></div>${isAdmin() ? btn('slot-counts', 'Change usual slots', `data-clinic="${esc(key)}"`, 'sm') + (ownClinic ? btn('slot-counts-reset', 'Use the built-in numbers', `data-clinic="${esc(key)}"`, 'sm ghost') : '') : ''}</div></section>`;
    html += `<section class="panel"><h2>${esc(clinicLabel(c))} <span class="muted">${dates.length}</span></h2>`;
    html += dates.length ? `<div class="list">${dates.map((d) => `<button type="button" class="item task" data-act="slot-day" data-clinic="${esc(key)}" data-date="${esc(d)}"><span class="main"><b>${esc(fmtDY(d))}</b><span class="small">${esc(slotSummary(c, rows.filter((r) => r.date === d), d))}</span></span></button>`).join('')}</div>` : emptyBox('No dates in the next six months', '');
    html += '</section>';
    return html;
  }
  function openSlotDay(clinicKey, date) {
    const c = clinicOf(clinicKey);
    if (!c) return;
    const plan = slotPlan(c, date);
    const rows = (D.slots || []).filter((s) => s.clinic === clinicKey && s.date === date);
    const byNo = {};
    rows.forEach((r) => { if (r.kind === 'book') byNo[r.no] = r; });
    const info = daySlotCounts(c, date);
    const line = (s, row) => {
      const mine = row && row.by === ME.uid;
      const locked = row && !mine && !isAdmin();
      const label = s.label || (s.tag === 'urgent' ? 'Urgent' : `${s.time}${s.tag === 'new' ? ' · New patient' : ' · Follow-up'}`);
      const who = row ? (mine ? ' <span class="small muted">You</span>' : ' <span class="small muted">Booked</span>') : '';
      return `<label class="row" style="gap:8px;font-weight:400"><input type="checkbox" data-change="slot-toggle" data-clinic="${esc(clinicKey)}" data-date="${esc(date)}" data-no="${s.no}" data-id="${row ? esc(row.id) : ''}" ${row ? 'checked' : ''} ${locked ? 'disabled' : ''}>${esc(label)}${who}</label>`;
    };
    const planned = {};
    plan.forEach((s) => { planned[s.no] = true; });
    const boxes = plan.map((s) => line(s, byNo[s.no])).join('');
    const older = rows.filter((r) => r.kind === 'book' && !planned[r.no]).map((r) => line({
      no: r.no,
      label: r.no >= 100 && r.no < 200 ? 'Urgent booked before this day was shortened' : 'Booked before this day was shortened',
    }, r)).join('');
    const extras = rows.filter((r) => r.kind === 'extra').map((r) => {
      const mine = r.by === ME.uid;
      const locked = !mine && !isAdmin();
      return `<label class="row" style="gap:8px;font-weight:400"><input type="checkbox" data-change="slot-toggle" data-clinic="${esc(clinicKey)}" data-date="${esc(date)}" data-id="${esc(r.id)}" checked ${locked ? 'disabled' : ''}>Extra${r.approver ? ` · Approved by ${esc(r.approver)}` : ''}${mine ? ' <span class="small muted">You</span>' : ''}</label>`;
    }).join('');
    const full = plan.length > 0 && plan.every((s) => byNo[s.no]);
    const extraBtn = full ? btn('slot-extra', 'Add an extra slot', `data-clinic="${esc(clinicKey)}" data-date="${esc(date)}"`, 'primary') : '';
    const dayBar = isAdmin() ? `<div class="row">${btn('slot-counts', 'Change this day', `data-clinic="${esc(clinicKey)}" data-date="${esc(date)}"`, 'sm')}</div><p class="small muted" style="margin:0">${esc(countText(info.counts))}${info.own ? ' for this day only.' : ' — the usual numbers for this clinic.'}</p>` : '';
    openModal(`${clinicLabel(c)} · ${fmtDY(date)}`, `<div class="stack">${dayBar}${boxes}${older}${extras}</div>`, { extra: extraBtn, wide: true });
  }
  function openSlotCounts(clinicKey, date) {
    const c = clinicOf(clinicKey);
    if (!c || !isAdmin()) return;
    const info = date ? daySlotCounts(c, date) : { counts: clinicSlotCounts(c), own: !!((slotBook().clinics || {})[clinicKey]) };
    const counts = info.counts;
    if (date) reopenSlot = { clinic: clinicKey, date };
    else reopenSlot = null;
    const reset = date && info.own ? btn('slot-counts-reset', 'Use the usual numbers', `data-clinic="${esc(clinicKey)}" data-date="${esc(date)}"`, 'sm ghost') : (!date && info.own ? btn('slot-counts-reset', 'Use the built-in numbers', `data-clinic="${esc(clinicKey)}"`, 'sm ghost') : '');
    openModal(date ? `Slots on ${fmtDY(date)}` : 'Usual slots', [
      F.text('fu', 'Follow-up slots', counts.fu, { type: 'number', min: '0', max: '24', inputmode: 'numeric' }),
      F.text('neu', 'New-patient slots', counts.neu, { type: 'number', min: '0', max: '12', inputmode: 'numeric' }),
      F.text('urgent', 'Urgent slots', counts.urgent, { type: 'number', min: '0', max: '12', inputmode: 'numeric' }),
    ].join(''), {
      intro: date
        ? 'This changes only this date. Other dates keep the usual numbers. Follow-up times are 15 minutes apart. A clinic with only new patients keeps 45 minutes between them. If both are set, the first time is a follow-up and the new patient is next. Urgent slots have no clock time.'
        : 'This is the number for every date of this clinic, except dates you change on their own. Follow-up times are 15 minutes apart. A clinic with only new patients keeps 45 minutes between them. If both are set, the first time is a follow-up and the new patient is next.',
      extra: reset,
      submitLabel: 'Save',
      onSubmit: async (v) => {
        const next = { fu: countOf(v.fu, 24, 'Follow-up slots'), neu: countOf(v.neu, 12, 'New-patient slots'), urgent: countOf(v.urgent, 12, 'Urgent slots') };
        const plan = JSON.parse(JSON.stringify(cfg().slotPlan || {}));
        plan.clinics = plan.clinics || {};
        plan.dates = plan.dates || {};
        if (date) {
          plan.dates[clinicKey] = plan.dates[clinicKey] || {};
          plan.dates[clinicKey][date] = next;
          reopenSlot = { clinic: clinicKey, date };
        } else plan.clinics[clinicKey] = next;
        await S.saveCfg({ slotPlan: plan });
        return date ? 'This day is updated' : 'Usual slots saved';
      },
    });
  }
  async function resetSlotCounts(clinicKey, date) {
    const plan = JSON.parse(JSON.stringify(cfg().slotPlan || {}));
    plan.clinics = plan.clinics || {};
    plan.dates = plan.dates || {};
    if (date) {
      if (plan.dates[clinicKey]) delete plan.dates[clinicKey][date];
      if (plan.dates[clinicKey] && !Object.keys(plan.dates[clinicKey]).length) delete plan.dates[clinicKey];
    } else delete plan.clinics[clinicKey];
    await S.saveCfg({ slotPlan: plan });
  }
  function toggleSlot(el) {
    const clinic = el.dataset.clinic;
    const date = el.dataset.date;
    const id = el.dataset.id;
    const want = el.checked;
    if (!S.bookSlot) { el.checked = !want; toast('This list is not connected yet.', true); return; }
    run(async () => {
      try {
        if (want) await S.bookSlot({ id: uuid(), clinic, date, kind: 'book', no: Number(el.dataset.no), approver: '' });
        else if (id) await S.clearSlot(id);
        openSlotDay(clinic, date);
        return want ? 'Booked' : 'Slot freed';
      } catch (err) {
        el.checked = !want;
        throw err;
      }
    });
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
    if (s.type === 'consult' && s.initials && s.mrn3 && recs('consult').some((r) => r.initials === s.initials && r.mrn3 === s.mrn3 && r.id !== s.id)) w.push('These initials and last 3 numbers are already recorded');
    if (['case', 'report'].includes(s.type) && s.mrn && recs(s.type).some((r) => r.mrn === s.mrn)) w.push('This MRN is already recorded here');
    if (s.type === 'link') { const m = MI[s.memberId]; if (m && m.uid && m.uid !== s.uid) w.push('This name is already connected to another account'); }
    return w;
  }
  function pageApprovals() {
    const pend = pendingAll().sort(byKey('at'));
    const done = (D.subs || []).filter((s) => s.status !== 'pending').sort((a, b) => String(b.decidedAt || b.at).localeCompare(String(a.decidedAt || a.at))).slice(0, 25);
    const tools = pend.length > 1 ? btn('approve-all', `Approve all ${pend.length}`, '', 'ok') : '';
    let html = head('Approvals', 'Updates from residents wait here until you approve them. Approved items count straight away.', tools);
    const uids = [...new Set(pend.filter((s) => s.type === 'link').map((s) => s.uid))];
    if (S.kind === 'claude' && uids.length) wantProfiles(uids);
    html += `<section class="panel"><h2>Waiting <span class="muted">${pend.length}</span></h2>${pend.length ? `<div class="list">${pend.map((s) => {
      const w = warningsFor(s);
      const who = s.type === 'link' ? `<div class="small muted">Account: ${esc(profName(s.uid))}</div>` : '';
      return `<div class="item ${w.length ? 'warn' : ''}"><div class="main"><div><b>${esc(TYPES[s.type] ? TYPES[s.type].label : s.type)}</b> · ${whoHTML(s.memberId)}</div><div class="small">${subSummary(s)}</div>${who}<div class="small muted">Sent ${esc(fmtStamp(s.at))}</div>${w.map((x) => `<div class="small" style="color:var(--warn)">⚠ ${esc(x)}</div>`).join('')}</div><div class="side">${btn('approve', 'Approve', `data-id="${esc(s.id)}"`, 'ok sm')}${btn('reject', 'Not approve', `data-id="${esc(s.id)}"`, 'danger sm')}</div></div>`;
    }).join('')}</div>` : emptyBox('All caught up', 'New submissions appear here.')}</section>`;
    if (done.length) html += `<section class="panel"><h2>Recently decided</h2><div class="list">${done.map((s) => `<div class="item"><div class="main"><div><b>${esc(TYPES[s.type] ? TYPES[s.type].label : s.type)}</b> · ${whoHTML(s.memberId)}</div><div class="small">${subSummary(s)}</div>${s.note ? `<div class="small muted">Note: ${esc(s.note)}</div>` : ''}</div><div class="side">${pill(s.status)}</div></div>`).join('')}</div></section>`;
    return html;
  }
  function wantProfiles(uids) {
    const need = uids.filter((u) => u && !UI.profiles[u] && !UI.profLoading[u]);
    if (!need.length || !S.profiles) return;
    need.forEach((u) => { UI.profLoading[u] = true; });
    S.profiles(need).then((ps) => { Object.assign(UI.profiles, ps || {}); scheduleRender(); }).catch(() => {});
  }
  const profName = (uid) => { const p = UI.profiles[uid]; if (!p) return 'loading…'; return [p.name, p.email].filter(Boolean).join(' · ') || 'name hidden by Claude'; };

  // ---------------------------------------------------------------- files
  const FILE_KINDS = [
    ['scale', 'Scale'],
    ['family', 'Family supplementary information'],
    ['cap', 'CAP related files'],
    ['other', 'Other'],
  ];
  const FILE_OK = /\.(pdf|pptx?|docx?|xlsx?|png|jpe?g|webp|gif|txt|csv|key)$/i;
  function fileKindLabel(r) {
    if (r.kind === 'other') return r.kindNote || 'Other';
    const hit = FILE_KINDS.find((k) => k[0] === r.kind);
    return hit ? hit[1] : (r.kind || '');
  }
  function fileItem(r) {
    const open = r.filePath ? btn('file-open', 'Open', `data-id="${esc(r.id)}"`, 'sm') : '';
    const decide = isAdmin() && r.status === 'pending'
      ? btn('file-approve', 'Approve', `data-id="${esc(r.id)}"`, 'sm primary') + btn('file-reject', 'Not approve', `data-id="${esc(r.id)}"`, 'sm danger')
      : '';
    const del = (isAdmin() || (r.uid === ME.uid && r.status === 'pending')) ? btn('file-del', 'Delete', `data-id="${esc(r.id)}"`, 'sm ghost') : '';
    const mark = r.status === 'approved' ? '' : pill(r.status);
    const who = r.memberId && MI[r.memberId] ? mname(r.memberId) : '';
    return `<div class="item"><div class="main"><div>${mark} <b>${esc(r.title || 'Untitled')}</b></div><div class="small muted">${esc(fileKindLabel(r))}${r.fileName ? ` · ${esc(r.fileName)}` : ''}${who ? ` · ${esc(who)}` : ''}</div></div><div class="side">${open}${decide}${del}</div></div>`;
  }
  function pageFiles() {
    const rows = (D.library || []).slice().sort((a, b) => String(b.at || '').localeCompare(String(a.at || '')));
    const blurb = isAdmin()
      ? 'Scales, family information and other department files. A file stays hidden from everyone else until you approve it. Up to 50 MB.'
      : 'Scales, family information and other department files. A file you add stays hidden until the admin approves it. Up to 50 MB.';
    let html = head('Files', blurb, btn('file-add', 'Add a file', '', 'primary'));
    const waiting = rows.filter((r) => r.status === 'pending');
    const rejected = rows.filter((r) => r.status === 'rejected');
    if (waiting.length) html += `<section class="panel"><h2>Waiting for approval <span class="muted">${waiting.length}</span></h2><div class="list">${waiting.map(fileItem).join('')}</div></section>`;
    FILE_KINDS.forEach(([kind, label]) => {
      const list = rows.filter((r) => r.status === 'approved' && (r.kind === kind || (kind === 'other' && !FILE_KINDS.some((k) => k[0] === r.kind))));
      html += `<section class="panel"><h2>${esc(label)} <span class="muted">${list.length}</span></h2>${list.length ? `<div class="list">${list.map(fileItem).join('')}</div>` : emptyBox('None yet', '')}</section>`;
    });
    if (rejected.length) html += `<section class="panel"><h2>Not approved <span class="muted">${rejected.length}</span></h2><div class="list">${rejected.map(fileItem).join('')}</div></section>`;
    return html;
  }

  // ---------------------------------------------------------------- admin message
  function pageMail() {
    const order = ['resident', 'rotresident', 'fellow', 'rotfellow', 'consultant', 'allied', 'cliniccoord', 'rescoord', 'viewer', 'pa', 'admin'];
    const people = (D.accounts || []).filter((a) => a.email && a.role && a.role !== 'pending');
    let html = head('Send a message', 'Write it here and tick who should receive it. Only people who already have an account can be ticked.');
    if (!people.length) return html + emptyBox('No accounts yet', 'People appear here after they create an account and you give them a role.');
    const groups = order.map((role) => {
      const list = people.filter((a) => a.role === role).sort((a, b) => String(a.email).localeCompare(String(b.email)));
      if (!list.length) return '';
      return `<fieldset class="field" style="border:0;padding:0;margin:0"><legend class="lab" style="font-size:13px;font-weight:700;margin-bottom:4px">${esc(ROLE_LABEL[role] || role)} <button type="button" class="linkbtn" data-act="mail-pick" data-role="${esc(role)}">Select these</button></legend><div class="stack">${list.map((a) => {
        const name = a.member_id && MI[a.member_id] ? MI[a.member_id].name : '';
        return `<label class="row" style="gap:8px;font-weight:400"><input type="checkbox" name="to" value="${esc(a.email)}" data-role="${esc(a.role)}"><span>${name ? esc(name) + ' · ' : ''}<span class="small muted">${esc(a.email)}</span></span></label>`;
      }).join('')}</div></fieldset>`;
    }).join('');
    html += `<form id="mailform" class="panel stack" data-form="mail"><div class="row">${btn('mail-pick', 'Select all', '', 'sm ghost')}${btn('mail-clear', 'Clear', '', 'sm ghost')}</div>${F.text('subject', 'Subject', '', { req: true, ph: 'e.g. Clinic change this week' })}${F.area('body', 'Message', '', { req: true, ph: 'Write the message here.' })}<div class="stack">${groups}</div><div class="err" id="mailerr" hidden></div><div><button class="btn primary" type="submit">Send</button></div></form>`;
    return html;
  }

  // ---------------------------------------------------------------- referrals, places, slack
  const SERVICES = [
    ['psychology', 'Psychology'],
    ['specialed', 'Special education'],
    ['speech', 'Speech therapy'],
    ['social', 'Social work'],
    ['learning', 'Child learning disability'],
    ['testing', 'Standardized testing (IQ, CARS)'],
  ];
  const serviceLabel = (k) => (SERVICES.find((s) => s[0] === k) || [k, k])[1];
  function serviceMatch(member, key) {
    if (!member) return false;
    const t = `${member.specialty || ''} ${member.level || ''}`.toLowerCase();
    if (key === 'psychology' || key === 'testing') return t.includes('psycholog') && !t.includes('special education');
    if (key === 'specialed') return t.includes('special education');
    if (key === 'speech') return t.includes('speech');
    if (key === 'social') return t.includes('social');
    if (key === 'learning') return t.includes('learning');
    return false;
  }
  function canRefer() { return isAdmin() || (['consultant', 'fellow', 'resident'].includes(ME.role) && !!ME.memberId); }
  function inrefService(r) { return (r && (r.service || (r.services || [])[0])) || ''; }
  function stampMonth(at) {
    if (!at) return '';
    const d = new Date(at);
    if (isNaN(d.getTime())) return String(at).slice(0, 7);
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}`;
  }
  function monthsOf(rows) {
    const map = {};
    rows.forEach((r) => { const m = stampMonth(r.at) || 'undated'; (map[m] = map[m] || []).push(r); });
    return Object.keys(map).sort((a, b) => b.localeCompare(a)).map((m) => ({ month: m, rows: map[m] }));
  }
  function countChips(pairs) {
    if (!pairs.length) return '';
    return `<div class="chipline">${pairs.map(([lab, n]) => `<span class="entry">${esc(lab)} <b class="num">${n}</b></span>`).join('')}</div>`;
  }
  function serviceCounts(list) {
    const n = {};
    list.forEach((r) => { const k = inrefService(r); if (k) n[k] = (n[k] || 0) + 1; });
    return SERVICES.map(([k, lab]) => [lab, n[k] || 0]).filter(([, c]) => c).concat(
      Object.keys(n).filter((k) => !SERVICES.some((s) => s[0] === k)).map((k) => [serviceLabel(k), n[k]])
    );
  }
  function canIntake() { return isAdmin() || ME.role === 'consultant' || ME.role === 'cliniccoord'; }
  function canPanel() { return isAdmin() || ME.role === 'consultant' || ME.role === 'cliniccoord' || ((ME.role === 'fellow' || ME.role === 'resident') && !!ME.memberId); }
  function canQuery() { return isAdmin() || !!ME.memberId; }
  function canEditWait(kind, ref) {
    if (isAdmin() || ME.role === 'cliniccoord') return true;
    if (kind === 'consultant') return ME.role === 'consultant' && ME.memberId === ref;
    if (kind === 'service') return serviceMatch(MI[ME.memberId], ref);
    return false;
  }
  function canAddPanel() { return isAdmin() || (['consultant', 'fellow', 'resident', 'cliniccoord'].includes(ME.role) && !!ME.memberId); }
  function canDecidePanel(r) { return !!(r && r.status === 'pending' && (isAdmin() || (ME.role === 'consultant' && r.consultantId === ME.memberId))); }
  function canEditPanel(r) { return !!(r && r.status === 'approved' && (isAdmin() || ME.role === 'cliniccoord' || (ME.role === 'consultant' && r.consultantId === ME.memberId))); }
  function canSharePanel(r) { return !!(r && r.status === 'approved' && (isAdmin() || (ME.role === 'consultant' && r.consultantId === ME.memberId))); }
  function okPhone(p) { return !p || /^[0-9+() ./-]{7,24}$/.test(p); }
  function isNoorId(id) { const m = MI[id]; return !!(m && (m.id === 'c_noor' || m.short === 'Dr. Noor')); }
  function isAlameeraId(id) {
    if (id === 'f_alahmadi') return true;
    const m = MI[id];
    return !!(m && (m.id === 'f_alahmadi' || /alameera/i.test(m.name || '')));
  }
  function canDecideIntake() { return isAdmin() || isNoorId(ME.memberId); }
  function canAssignReport() { return isAdmin() || isAlameeraId(ME.memberId); }
  function canDecideInref(r) {
    if (!r || r.status !== 'pending') return false;
    if (isAdmin() || ME.role === 'cliniccoord') return true;
    if (r.providerId && r.providerId === ME.memberId) return true;
    if (!r.providerId && (r.services || []).some((k) => serviceMatch(MI[ME.memberId], k))) return true;
    return false;
  }
  const answerPill = (s) => s === 'accepted' ? '<span class="pill approved">Accepted</span>' : s === 'rejected' ? '<span class="pill rejected">Not accepted</span>' : '<span class="pill pending">Waiting</span>';
  function publicOrigin() { return location.origin; }
  function qrBlock(url, label) {
    let svg = '';
    try {
      if (typeof qrcode === 'function') {
        const q = qrcode(0, 'M');
        q.addData(url);
        q.make();
        svg = q.createSvgTag({ cellSize: 4, margin: 8, scalable: true });
      }
    } catch { svg = ''; }
    return `<div class="qr-wrap"><div class="qr">${svg}</div><div class="stack"><div class="small">${esc(label)}</div><div class="mono small" style="word-break:break-all">${esc(url)}</div>${btn('copy-link', 'Copy the link', `data-text="${esc(url)}"`, 'sm ghost')}</div></div>`;
  }
  function pageInref() {
    const rows = (D.inref || []).slice().sort((a, b) => String(b.at || '').localeCompare(String(a.at || '')));
    let html = head('Referrals inside', 'Each service is its own request.', canRefer() ? btn('inref-add', 'Add a referral', '', 'primary') : '');
    if (!rows.length) return html + emptyBox('No referrals yet', canRefer() ? 'Add the first one.' : '');
    monthsOf(rows).forEach(({ month, rows: list }) => {
      html += `<section class="panel"><h2>${esc(fmtMonth(month))} <span class="muted">${list.length}</span></h2>${countChips(serviceCounts(list))}`;
      [['pending', 'Waiting'], ['accepted', 'Accepted'], ['rejected', 'Not accepted']].forEach(([status, title]) => {
        const part = list.filter((r) => r.status === status);
        if (!part.length) return;
        html += `<div class="eyebrow" style="margin-top:12px">${esc(title)} ${part.length}</div><div class="list">${part.map(inrefItem).join('')}</div>`;
      });
      html += '</section>';
    });
    return html;
  }
  function inrefItem(r) {
    const who = r.providerId ? mname(r.providerId) : 'Open to the service';
    const svc = serviceLabel(inrefService(r));
    const acts = canDecideInref(r)
      ? btn('inref-yes', 'Accept', `data-id="${esc(r.id)}"`, 'sm primary') + btn('inref-no', 'Not accept', `data-id="${esc(r.id)}"`, 'sm danger')
      : '';
    const del = (isAdmin() || (r.uid === ME.uid && r.status === 'pending')) ? btn('inref-del', 'Delete', `data-id="${esc(r.id)}"`, 'sm ghost') : '';
    return `<div class="item"><div class="main"><div>${answerPill(r.status)} <b>${esc(r.initials)}</b> <span class="mono">${esc(r.mrn)}</span></div><div class="small">${esc(svc)} · ${esc(who)}${r.clinic ? ` · from ${esc(clinicLabelKey(r.clinic))}` : ''}</div><div class="small">${esc(r.brief)}</div><div class="small muted">Sent by ${esc(mname(r.memberId))}${r.note ? ` · ${esc(r.note)}` : ''}</div></div><div class="side">${acts}${del}</div></div>`;
  }
  function pageIntake() {
    const rows = (D.intake || []).slice().sort((a, b) => String(b.at || '').localeCompare(String(a.at || '')));
    const url = publicOrigin() + '/new-referral.html';
    let html = head('New referrals', 'New patients referred to the department.', (isAdmin() || ME.role === 'cliniccoord') ? btn('intake-add', 'Add a patient', '', 'primary') : '');
    html += `<section class="panel"><h2>Code for families</h2>${qrBlock(url, 'The phone opens the form.')}</section>`;
    if (!rows.length) return html + emptyBox('No referrals yet', '');
    monthsOf(rows).forEach(({ month, rows: list }) => {
      html += `<section class="panel"><h2>${esc(fmtMonth(month))} <span class="muted">${list.length}</span></h2>`;
      [['pending', 'Waiting'], ['accepted', 'Accepted'], ['rejected', 'Not accepted']].forEach(([status, title]) => {
        const part = list.filter((r) => r.status === status);
        if (!part.length) return;
        html += `<div class="eyebrow" style="margin-top:12px">${esc(title)} ${part.length}</div><div class="list">${part.map(intakeItem).join('')}</div>`;
      });
      html += '</section>';
    });
    return html;
  }
  function intakeItem(r) {
    const where = r.whereLive === 'outside' ? 'Outside Riyadh' : 'Riyadh';
    const acts = canDecideIntake() && r.status === 'pending'
      ? btn('intake-yes', 'Accept', `data-id="${esc(r.id)}"`, 'sm primary') + btn('intake-no', 'Not accept', `data-id="${esc(r.id)}"`, 'sm danger')
      : '';
    const del = isAdmin() ? btn('intake-del', 'Delete', `data-id="${esc(r.id)}"`, 'sm ghost') : '';
    return `<div class="item"><div class="main"><div>${answerPill(r.status)} <b>${esc(r.firstName)} ${esc(r.familyName)}</b> <span class="mono">${esc(r.mrn)}</span></div><div class="small">${esc(r.age)}${r.grade ? ` · ${esc(r.grade)}` : ''} · ${esc(where)}${r.fromDept ? ` · ${esc(r.fromDept)}` : ''}</div><div class="small">${esc(r.reason)}</div>${r.brief ? `<div class="small">${esc(r.brief)}</div>` : ''}<div class="small muted">Filled by ${esc(r.filledBy)} · ${esc(r.phone)}${r.source === 'coordinator' ? ' · added on the hub' : ''}${r.note ? ` · ${esc(r.note)}` : ''}</div></div><div class="side">${acts}${del}</div></div>`;
  }
  function pagePanel() {
    const rows = D.panel || [];
    const add = canAddPanel() ? btn('panel-add', 'Add a patient', '', 'primary') : '';
    let html = head('Patients', 'Patients who follow with each consultant.', add);
    if (ME.role === 'resident' || ME.role === 'fellow') {
      const mine = rows.filter((r) => r.uid === ME.uid);
      const shared = rows.filter((r) => r.uid !== ME.uid);
      if (shared.length) html += `<section class="panel"><h2>Shared with you <span class="muted">${shared.length}</span></h2><p class="small muted" style="margin:0 0 8px">Access ends 72 hours after it was given.</p><div class="list">${shared.map(panelItem).join('')}</div></section>`;
      html += `<section class="panel"><h2>Your requests <span class="muted">${mine.length}</span></h2>${mine.length ? `<div class="list">${mine.map(panelItem).join('')}</div>` : emptyBox('None yet', 'Add a patient. It stays off the list until the consultant accepts it.')}</section>`;
      return html;
    }
    const ids = [];
    rows.forEach((r) => { if (r.consultantId && !ids.includes(r.consultantId)) ids.push(r.consultantId); });
    let show = ME.role === 'consultant' ? (ME.memberId ? [ME.memberId] : []) : sortMembers(ids);
    if (!show.length) return html + emptyBox('No patients yet', canAddPanel() ? 'Add the first one.' : '');
    show.forEach((id) => {
      const list = rows.filter((r) => r.consultantId === id);
      const approved = list.filter((r) => r.status === 'approved');
      const pending = list.filter((r) => r.status === 'pending');
      const rejected = list.filter((r) => r.status === 'rejected');
      html += `<section class="panel"><h2>${esc(mname(id))} <span class="muted">${approved.length}</span></h2>`;
      if (pending.length) html += `<div class="eyebrow">Waiting ${pending.length}</div><div class="list">${pending.map(panelItem).join('')}</div>`;
      html += approved.length ? `<div class="list" style="margin-top:8px">${approved.map(panelItem).join('')}</div>` : (pending.length ? '' : '<p class="small muted" style="margin:8px 0 0">No patients on this list yet.</p>');
      if (rejected.length) html += `<div class="eyebrow" style="margin-top:12px">Not added ${rejected.length}</div><div class="list">${rejected.map(panelItem).join('')}</div>`;
      html += '</section>';
    });
    if (ME.role === 'consultant') {
      const shared = rows.filter((r) => r.consultantId !== ME.memberId && r.status === 'approved');
      if (shared.length) html += `<section class="panel"><h2>Shared with you <span class="muted">${shared.length}</span></h2><div class="list">${shared.map(panelItem).join('')}</div></section>`;
    }
    return html;
  }
  function panelItem(r) {
    const phones = [r.phone1, r.phone2].filter(Boolean).map((p) => phoneHTML(p)).join(' ');
    const acts = [];
    if (canDecidePanel(r)) {
      acts.push(btn('panel-yes', 'Accept', `data-id="${esc(r.id)}"`, 'sm primary'));
      acts.push(btn('panel-no', 'Not accept', `data-id="${esc(r.id)}"`, 'sm danger'));
    }
    if (canEditPanel(r)) acts.push(btn('panel-edit', 'Edit', `data-id="${esc(r.id)}"`, 'sm ghost'));
    if (canSharePanel(r)) acts.push(btn('panel-share', 'Share for 72 hours', `data-id="${esc(r.id)}"`, 'sm'));
    if (isAdmin() || (r.uid === ME.uid && r.status === 'pending')) acts.push(btn('panel-del', 'Delete', `data-id="${esc(r.id)}"`, 'sm ghost'));
    const grants = (isAdmin() || (ME.role === 'consultant' && r.consultantId === ME.memberId))
      ? (D.panelGrants || []).filter((g) => g.panelId === r.id && new Date(g.until) > new Date())
      : [];
    const shareLine = grants.length ? `<div class="small">Shared with ${grants.map((g) => `${esc(mname(g.memberId))} until ${esc(fmtStamp(g.until))} ${btn('panel-unshare', 'Remove', `data-id="${esc(g.id)}"`, 'sm ghost')}`).join(', ')}</div>` : '';
    const pill = r.status === 'approved' ? '' : answerPill(r.status);
    return `<div class="item"><div class="main"><div>${pill} <b>${esc(r.firstName)} ${esc(r.familyInitial)}.</b> <span class="mono">${esc(r.mrn)}</span></div><div class="small">${esc(r.assessment)}</div>${r.points ? `<div class="small">${esc(r.points)}</div>` : ''}${r.shortPlan ? `<div class="small"><b>Next visit.</b> ${esc(r.shortPlan)}</div>` : ''}${r.longPlan ? `<div class="small"><b>Long term.</b> ${esc(r.longPlan)}</div>` : ''}${phones ? `<div class="small">${phones}</div>` : ''}<div class="small muted">Added by ${esc(mname(r.memberId))}${r.note ? ` · ${esc(r.note)}` : ''}</div>${shareLine}</div><div class="side">${acts.join('')}</div></div>`;
  }
  function openPanelForm(rec) {
    const cons = sortMembers((D.members || []).filter((m) => m.grp === 'consultant').map((m) => m.id))
      .map((id) => [id, MI[id].name]);
    const cur = rec ? rec.consultantId : (ME.role === 'consultant' ? ME.memberId : '');
    const who = rec
      ? `<p class="small" style="margin:0">Consultant: <b>${esc(mname(rec.consultantId))}</b></p>`
      : F.select('consultantId', 'Consultant', cons, cur, { req: true, blank: 'Choose…' });
    openModal(rec ? 'Edit patient' : 'Add a patient', [
      `<div class="fgrid">${F.text('firstName', 'First name', rec ? rec.firstName : '', { req: true })}${F.text('familyInitial', 'Family initial', rec ? rec.familyInitial : '', { req: true, ph: 'H' })}</div>`,
      `<div class="fgrid">${F.text('mrn', 'MRN', rec ? rec.mrn : '', { req: true, mono: true })}${who}</div>`,
      F.area('assessment', 'Assessment', rec ? rec.assessment : '', { req: true }),
      F.area('points', 'Significant points', rec ? rec.points : ''),
      F.area('shortPlan', 'Plan for the next visit', rec ? rec.shortPlan : ''),
      F.area('longPlan', 'Long-term plan', rec ? rec.longPlan : ''),
      `<div class="fgrid">${F.text('phone1', 'Phone', rec ? rec.phone1 : '', { type: 'tel' })}${F.text('phone2', 'Second phone', rec ? rec.phone2 : '', { type: 'tel' })}</div>`,
    ].join(''), {
      wide: true,
      intro: rec || isAdmin() ? '' : (ME.role === 'consultant' ? 'Your own patients are added now. Another consultant’s patient waits until they accept it.' : 'This stays off the list until the consultant or the admin accepts it.'),
      submitLabel: rec ? 'Save' : 'Send',
      onSubmit: async (v) => {
        if (!v.firstName) throw new Error('Write the first name.');
        if (!v.familyInitial) throw new Error('Write the family initial.');
        if (v.familyInitial.length > 8) throw new Error('Use only the family initial.');
        if (!v.mrn) throw new Error('Write the MRN.');
        if (!/^[A-Za-z0-9-]{1,20}$/.test(v.mrn)) throw new Error('The MRN should be letters and numbers only.');
        if (!rec && !v.consultantId) throw new Error('Choose the consultant.');
        if (!v.assessment) throw new Error('Write the assessment.');
        if (!okPhone(v.phone1)) throw new Error('Check the first phone number.');
        if (!okPhone(v.phone2)) throw new Error('Check the second phone number.');
        const body = { firstName: v.firstName, familyInitial: v.familyInitial, mrn: v.mrn, assessment: v.assessment, points: v.points || '', shortPlan: v.shortPlan || '', longPlan: v.longPlan || '', phone1: v.phone1 || '', phone2: v.phone2 || '' };
        if (rec) { await S.savePanel(Object.assign({ id: rec.id }, body)); return 'Saved'; }
        await S.addPanel(Object.assign({ consultantId: v.consultantId }, body));
        const direct = isAdmin() || (ME.role === 'consultant' && v.consultantId === ME.memberId);
        return direct ? 'Added to the list' : 'Sent to the consultant';
      },
    });
  }
  function pagePlaces() {
    const rows = (D.places || []).slice().sort((a, b) => String(b.at || '').localeCompare(String(a.at || '')));
    const url = publicOrigin() + '/places.html';
    let html = head('Helpful places', 'Centers and activities families recommend.', btn('place-add', 'Add a place', '', 'primary'));
    html += `<section class="panel"><h2>Code for families</h2>${qrBlock(url, 'The phone opens a short form.')}</section>`;
    html += rows.length ? `<div class="list">${rows.map(placeItem).join('')}</div>` : emptyBox('Nothing added yet', '');
    return html;
  }
  function placeItem(r) {
    const bits = [r.activity, r.location, r.phone].filter(Boolean).map((x) => esc(x)).join(' · ');
    const del = isAdmin() ? btn('place-del', 'Delete', `data-id="${esc(r.id)}"`, 'sm ghost') : '';
    return `<div class="item"><div class="main"><b>${esc(r.center)}</b><div class="small">${bits}</div>${r.extra ? `<div class="small muted">${esc(r.extra)}</div>` : ''}</div><div class="side">${del}</div></div>`;
  }
  // Suggestions sent through the public form since the admin last opened Family resources.
  function resourceBatchTimes() {
    const at = {};
    (D.resources || []).forEach((r) => { if (r.batchId && String(r.at || '') > String(at[r.batchId] || '')) at[r.batchId] = r.at || ''; });
    return at;
  }
  function newResourceBatches() {
    const seen = LS.get('resSeen');
    const at = resourceBatchTimes();
    return Object.keys(at).filter((k) => !seen || String(at[k]) > seen).length;
  }
  const RSTAT = { data: null, err: '', loading: false, at: 0 };
  function loadResourceStats() {
    if (RSTAT.loading || !S.resourceStats) return;
    RSTAT.loading = true;
    S.resourceStats().then((d) => { RSTAT.data = d || {}; RSTAT.err = ''; })
      .catch((e) => { RSTAT.err = (e && e.message) || String(e); })
      .then(() => { RSTAT.loading = false; RSTAT.at = Date.now(); if (UI.page === 'resources') render(); });
  }
  function resourceStatsPanel() {
    if (!S.resourceStats || !isAdmin()) return '';
    if (!RSTAT.data && !RSTAT.err) { loadResourceStats(); return '<section class="panel" id="res-stats"><h2>Visits</h2><p class="small muted" style="margin:0">Loading…</p></section>'; }
    if (Date.now() - RSTAT.at > 5000) loadResourceStats(); // shown again meanwhile; refreshed when the admin comes back to the page
    if (RSTAT.err) return `<section class="panel" id="res-stats"><h2>Visits</h2><p class="small muted" style="margin:0">Not available yet. ${esc(RSTAT.err)}</p></section>`;
    const d = RSTAT.data;
    const cell = (n, label) => `<div class="stack" style="gap:0;min-width:96px"><b style="font-size:22px">${esc(String(Number(n) || 0))}</b><span class="small muted">${esc(label)}</span></div>`;
    return `<section class="panel" id="res-stats"><h2>Last ${esc(String(d.days || 30))} days</h2>
      <div class="row" style="gap:20px;flex-wrap:wrap">${cell(d.formViews, 'Form views')}${cell(d.directoryViews, 'Directory views')}${cell(d.suggestions, 'Suggestions')}</div>
      <p class="small muted" style="margin:8px 0 0">Page loads, not people: a reload counts again, and your own visits count. Nothing about the visitor is kept.</p></section>`;
  }
  function pageResources() {
    const url = publicOrigin() + '/resources.html';
    let html = head('Family resources', 'Share the code or the link. People can add up to three centers. Ask them not to write a patient name. Reports that a directory entry is out of date arrive here too, marked as reports.');
    html += `<section class="panel"><h2>Share this</h2>${qrBlock(url, 'The phone opens the form.')}<p class="small">The public list of services is separate: <a href="family-directory.html">Family directory</a>.</p></section>`;
    html += resourceStatsPanel();
    const seenTimes = Object.values(resourceBatchTimes()).sort();
    if (seenTimes.length) LS.set('resSeen', String(seenTimes[seenTimes.length - 1]));
    const batches = [];
    const seen = {};
    (D.resources || []).forEach((r) => {
      if (!seen[r.batchId]) {
        seen[r.batchId] = { id: r.batchId, at: r.at || '', name: r.submitterName, role: r.submitterRole, contact: r.submitterContact, centers: [] };
        batches.push(seen[r.batchId]);
      }
      seen[r.batchId].centers.push(r);
      if (String(r.at || '') > String(seen[r.batchId].at || '')) seen[r.batchId].at = r.at;
    });
    batches.sort((a, b) => String(b.at || '').localeCompare(String(a.at || '')));
    batches.forEach((b) => b.centers.sort((a, c) => (Number(a.slot) || 0) - (Number(c.slot) || 0)));
    const n = (D.resources || []).length;
    html += `<section class="panel"><h2>Collected <span class="muted">${n}</span></h2>`;
    html += batches.length ? `<div class="list">${batches.map(resourceBatch).join('')}</div>` : emptyBox('Nothing sent yet', 'When someone uses the form, the centers show up here.');
    html += '</section>';
    return html;
  }
  // The type the public form stores for an "outdated information" report on a directory record (site/public.js).
  const RESOURCE_REPORT_TYPE = 'Report: outdated info';
  function resourceLine(label, value) {
    return value ? `<div class="small"><span class="muted">${esc(label)}:</span> ${esc(value)}</div>` : '';
  }
  function resourceBatch(b) {
    const who = [b.role, b.contact].filter(Boolean).map((x) => esc(x)).join(' · ');
    const centers = b.centers.map((c) => (c.centerType === RESOURCE_REPORT_TYPE
      ? `<div class="stack" style="gap:2px;margin-top:8px;overflow-wrap:anywhere"><div><span class="pill pending">Outdated-info report</span> <b>${esc(c.centerName)}</b></div>${resourceLine('Directory record', String(c.howKnown || '').replace(/^Directory record:\s*/, ''))}${c.note ? `<div class="small" style="white-space:pre-wrap">${esc(c.note)}</div>` : ''}</div>`
      : `<div class="stack" style="gap:2px;margin-top:8px;overflow-wrap:anywhere"><b>${esc(c.centerName)}</b>${resourceLine('Type', c.centerType)}${resourceLine('City / area', c.city)}${resourceLine('Contact', c.contact)}${resourceLine('Age group', c.ageGroup)}${resourceLine('Needs', c.needs)}${resourceLine('Cost', c.cost)}${resourceLine('How they know', c.howKnown)}${c.note ? `<div class="small muted">${esc(c.note)}</div>` : ''}</div>`)).join('');
    const del = S.deleteResource ? btn('resource-del', 'Delete', `data-id="${esc(b.id)}"`, 'sm ghost') : '';
    const whoName = String(b.name || '').trim() || 'Not given';
    return `<div class="item" data-item="${esc(b.centers.map((c) => c.id).join(' '))}"><div class="main"><div><b>${esc(whoName)}</b> <span class="muted small">${esc(fmtStamp(b.at))}</span></div>${who ? `<div class="small">${who}</div>` : ''}${centers}</div><div class="side">${del}</div></div>`;
  }
  // Direct messages to the owner and the personal assistant, and the Slack assistant
  // (supabase/functions/slack-hub). The settings live in config.slack; only the owner
  // can read or change them (slack_hub_settings / slack_hub_settings_save).
  const SLACK_DM_EVENTS = [
    ['family_resource', 'Family resource suggestions and outdated-info reports'],
    ['leave', 'Leave from a resident or a fellow'],
    ['case', 'A resident logs a new case seen in clinic'],
    ['cl', 'A new CL round patient'],
  ];
  function slackHubPanel() {
    if (!S.slackHubSettings) return '';
    const st = D.slackHub;
    let body;
    if (D.slackHubError) body = `<p class="small muted" style="margin:0">${esc(D.slackHubError)}</p>`;
    else if (!st) body = '<p class="small muted" style="margin:0" role="status">Loading…</p>';
    else {
      const who = (role, label) => {
        const r = (st.recipients || []).find((x) => x.role === role);
        return `<li>${esc(label)}: ${r ? `<span class="pill approved">Slack connected</span> <span class="mono small">${esc(r.slack)}</span>` : '<span class="pill neutral">Slack not connected</span>'}</li>`;
      };
      const recent = (st.recent || []).map((r) => `<li class="small"><span class="muted">${esc(fmtStamp(r.at))}</span> ${esc(r.actor || '—')} · ${esc(r.action)} · ${esc(r.outcome)}</li>`).join('');
      body = `<p class="small" style="margin:0 0 8px">${st.dmOn ? '<span class="pill approved">On</span> Direct messages go to you and your personal assistant.' : '<span class="pill neutral">Off</span> No direct messages are sent.'} Nothing goes to a channel. A message says what happened and links to the exact item. It never includes a patient name, an MRN, a phone number or what someone wrote. The personal assistant can ask who is next. The answer goes to their own messages. Only you can approve or add a case.</p>`
        + `<ul class="small" style="margin:0 0 8px;padding-left:18px">${who('admin', 'You')}${who('pa', 'Personal assistant')}</ul>`
        + `<form class="stack" data-form="slack-hub">${F.check('dmOn', 'Send direct messages', st.dmOn)}<fieldset class="field" style="border:0;padding:0;margin:0"><legend class="lab" style="font-size:13px;font-weight:700;margin-bottom:4px">Which events</legend>${SLACK_DM_EVENTS.map(([k, l]) => F.check('ev_' + k, l, (st.events || {})[k] !== false)).join('')}</fieldset>`
        + `<div class="fgrid">${F.text('teamId', 'Slack workspace ID', st.teamId || '', { mono: true, ph: 'T0123456789', hint: 'The assistant only answers in this workspace.' })}${F.text('dotUserId', 'Dot’s Slack member ID', st.dotUserId || '', { mono: true, ph: 'U0123456789', hint: 'Dot can ask; only you can confirm. Leave empty to turn Dot off.' })}</div>`
        + `<div><button class="btn primary" type="submit">Save</button></div></form>`
        + `<p class="small muted" style="margin:8px 0 0">${esc(String(st.queued || 0))} waiting to send · ${esc(String(st.sent || 0))} sent.</p>`
        + (recent ? `<details style="margin-top:8px"><summary class="small">Recent Slack activity</summary><ul style="margin:6px 0 0;padding-left:18px">${recent}</ul></details>` : '');
    }
    return `<section class="panel" id="slack-dm"><h2>Direct messages and the Slack assistant</h2>${body}</section>`;
  }
  function pageSlack() {
    const mine = ME.slack || {};
    let html = head('Slack', isAdmin()
      ? 'Connect your own Slack, and choose which channel hears about each list. A Slack message only says that something is waiting. It does not include a name, an MRN, a symptom, or a phone number.'
      : 'Connect your own Slack. A Slack message only says that something is waiting. It does not include a name, an MRN, a symptom, or a phone number.');
    html += `<section class="panel"><h2>Your Slack</h2>`;
    if (ME.slackError) html += `<div class="note bad">${esc(ME.slackError)}</div>`;
    if (mine.status === 'connected') {
      html += `<p style="margin:0">Connected${mine.name ? ` as <b>${esc(mine.name)}</b>` : ''}${mine.email ? ` · ${esc(mine.email)}` : ''}.</p><div class="row" style="margin-top:8px">${btn('slack-off', 'Disconnect', '', 'sm ghost')}</div>`;
    } else if (mine.status === 'pending') {
      html += `<p style="margin:0">Waiting for ${esc(adminName())} to approve ${esc(mine.email || 'your request')}.</p>`;
    } else {
      html += `<p class="small muted" style="margin:0 0 8px">${mine.status === 'rejected' ? 'The last request was not approved. You can send another.' : 'Use the email address you sign in to Slack with.'}</p>`;
      html += `<form class="row" data-form="slack-request"><label class="sr" for="slackmail">Slack email</label><input class="inp" id="slackmail" name="email" type="email" required value="${esc(ME.email || '')}"><button class="btn primary" type="submit">Request connection</button></form>`;
      html += `<div class="row" style="margin-top:8px">${btn('slack-oauth', 'Connect with Slack', '', 'sm ghost')}</div>`;
    }
    html += `</section>`;
    if (!isAdmin()) return html;
    const held = slackHeld();
    html += `<section class="panel"><h2>Slack link</h2><p style="margin:0 0 8px">${held ? 'Slack is on hold. Nothing is sent to Slack, and only you can open this page.' : 'Slack is on. People who have this page can connect, and short notices can go out.'}</p><div class="row">${btn('slack-hold', held ? 'Turn Slack back on' : 'Put Slack on hold', `data-hold="${held ? '0' : '1'}"`, held ? 'primary' : '')}</div></section>`;
    html += slackHubPanel();
    const people = (D.accounts || []).filter((a) => a.slack_status);
    const waiting = people.filter((a) => a.slack_status === 'pending');
    html += `<section class="panel"><h2>Requests <span class="muted">${waiting.length}</span></h2>${waiting.length ? `<div class="list">${waiting.map((a) => `<div class="item"><div class="main"><b>${esc((a.member_id && MI[a.member_id] && MI[a.member_id].name) || a.email || '')}</b><div class="small muted">${esc(a.slack_email || a.email || '')}</div></div><div class="side">${btn('slack-yes', 'Approve', `data-uid="${esc(a.user_id)}"`, 'sm primary')}${btn('slack-no', 'Not approve', `data-uid="${esc(a.user_id)}"`, 'sm danger')}</div></div>`).join('')}</div>` : emptyBox('No requests waiting', '')}</section>`;
    const linked = people.filter((a) => a.slack_status === 'connected');
    html += `<section class="panel"><h2>Connected <span class="muted">${linked.length}</span></h2>${linked.length ? `<div class="list">${linked.map((a) => `<div class="item"><div class="main"><b>${esc(a.slack_name || (a.member_id && MI[a.member_id] && MI[a.member_id].name) || a.email || '')}</b><div class="small muted">${esc(a.slack_email || '')}${a.slack_user_id ? ` · ${esc(a.slack_user_id)}` : ''}</div></div><div class="side">${btn('slack-off-user', 'Disconnect', `data-uid="${esc(a.user_id)}"`, 'sm ghost')}</div></div>`).join('')}</div>` : '<p class="small muted" style="margin:0">Nobody is connected yet.</p>'}</section>`;
    const routes = {};
    (D.slackRoutes || []).forEach((r) => { routes[r.key] = r.channel_id; });
    const routeRow = (key, label, note) => `<div class="item"><div class="main"><b>${esc(label)}</b><div class="small muted">${esc(note)}</div><div class="row" style="margin-top:6px"><input class="inp mono" style="flex:1;min-width:10em" id="ch-${esc(key)}" value="${esc(routes[key] || '')}" placeholder="C0123456789" aria-label="Channel for ${esc(label)}">${btn('slack-route', 'Save', `data-key="${esc(key)}"`, 'sm')}</div></div></div>`;
    const lists = [
      ['requests', 'Requests and queries', 'Pings the member who received a query, a co-sign, a turn, or a named referral.'],
      ['announce', 'Announcements', 'Department-wide notices, monthly rosters, and general updates from the admin.'],
      ['monday', 'Monday activities', 'Notices for weekly talks, crash courses, meetings, and newly attached slides.'],
      ['inref', 'Referrals inside', 'One notice for each internal service request sent within the department.'],
      ['intake', 'New referrals', 'A notice whenever a new patient referral is sent to the department.'],
    ];
    const cons = sortMembers((D.members || []).filter((m) => m.grp === 'consultant').map((m) => m.id));
    html += `<section class="panel"><h2>Channels</h2><p class="small muted" style="margin:0 0 8px">Open the channel in Slack, click its name, and copy the ID at the bottom. It starts with C. In that channel, type /invite and choose the CAP Hub app. A message only says that something is waiting.</p><div class="list">${lists.map(([key, label, note]) => routeRow(key, label, note)).join('')}</div></section>`;
    html += `<section class="panel"><h2>Consultant clinics</h2><p class="small muted" style="margin:0 0 8px">One channel per consultant. Notices for their patient list, plans, and clinic updates.</p><div class="list">${cons.map((id) => routeRow('clinic:' + id, mname(id), 'This consultant’s channel.')).join('') || emptyBox('No consultants yet', '')}</div></section>`;
    const st = D.slackStatus || {};
    html += `<section class="panel"><h2>Set up Slack once</h2><div class="stack small"><div>1. Open <b>api.slack.com/apps</b> and choose <b>Create New App</b>, then <b>From scratch</b>. Name it CAP Hub and pick the department workspace.</div><div>2. Open <b>OAuth &amp; Permissions</b>. Under Redirect URLs add <span class="mono">${esc(st.redirect || 'https://kkuh-cap-hub.netlify.app/')}</span></div><div>3. Add these Bot Token Scopes on the same CAP Hub app: <span class="mono">chat:write</span>, <span class="mono">im:write</span>, <span class="mono">im:history</span>, <span class="mono">app_mentions:read</span>, <span class="mono">users:read</span>, <span class="mono">users:read.email</span>. The first four are what direct messages and the assistant use. Do not create a second Slack app.</div><div>4. Open <b>Sign in with Slack</b> and add the same redirect URL. The scopes are openid, profile and email.</div><div>5. Install the app to the workspace. Copy the <b>Bot User OAuth Token</b> (it starts with xoxb-).</div><div>6. On <b>Basic Information</b>, copy the Client ID and the Client Secret.</div><div>7. Paste them below and press Save. The secret and the token are locked away after that. This page will not show them again.</div></div><form class="stack" data-form="slack-setup" style="margin-top:10px">${F.text('clientId', 'Client ID', st.clientId || '', { ph: 'From Basic Information' })}${F.text('clientSecret', 'Client secret', '', { ph: st.hasSecret ? 'Saved. Paste a new one only to replace it.' : 'From Basic Information' })}${F.text('botToken', 'Bot token', '', { ph: st.hasBot ? 'Saved. Paste a new one only to replace it.' : 'Starts with xoxb-' })}<div><button class="btn primary" type="submit">Save Slack setup</button></div></form></section>`;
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
    if (!role || role === 'pending') return [];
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
    role = pageRole(role);
    const custom = savedRolePages(role);
    if (!custom) return builtinPages(role, memberId);
    const ids = ['home'];
    const add = (id) => { if (id && ids.indexOf(id) < 0) ids.push(id); };
    custom.forEach((id) => {
      if (id === 'svc' && role !== 'admin') return;
      if (role !== 'admin' && ADMIN_PAGES.indexOf(id) >= 0) return;
      if (id === 'mine' && !(role === 'resident' && memberId)) return;
      if (id === 'queries' && !(role === 'admin' || memberId)) return;
      if (id === 'panel' && !(role === 'admin' || role === 'consultant' || role === 'cliniccoord' || ((role === 'fellow' || role === 'resident') && memberId))) return;
      add(id);
    });
    if (isAlameeraId(memberId)) add('refill');
    // Before the SQL, a saved role list that only names CL Round still opens the counts.
    if (!pagesAreSplit() && ids.indexOf('cl') >= 0) add('clcounts');
    return ids;
  }
  function accessChange(role, memberId) {
    role = pageRole(role);
    if (!role || role === 'pending') return ['No access yet. They only see a “who are you?” question.'];
    if (role === 'admin') return [
      'Approves or declines what residents send.',
      'Assigns medical reports, and approves one after the resident marks it done. The turn moves when it is assigned, not when it is approved.',
      'Edits the schedule, the rosters, the department list, accounts and settings.',
      'Accepts new referrals and any referral inside. Sets every waiting time. Sends email.',
      'Sees every refill and appointment request, and can send one on.',
    ];
    if (role === 'resident') return [
      'Sends cases, CL notes, consultations, clinic answers, leave and excuses. Each one stays pending until the admin approves it.',
      'Marks an assigned medical report as done. Cannot assign the next report.',
      'Sends a referral inside, a query, and a patient for a consultant to accept.',
      'Asks for a co-signature. Adds a file, which waits for approval.',
    ];
    if (role === 'fellow') {
      const lines = [
        'Reads the clinical pages. Does not log resident counts.',
        'Sends a referral inside, and a patient for a consultant to accept.',
        'Answers a co-sign or a query that was sent to them.',
      ];
      if (isAlameeraId(memberId)) lines.push('Assigns medical reports, together with the admin. Assigning uses the resident’s turn.');
      if (isAlameeraId(memberId)) lines.push('Sees refill and appointment requests, and can send one on to a clinic or one person.');
      return lines;
    }
    if (role === 'consultant') return [
      'Reads the clinical pages.',
      'Keeps their own patient list, and sets the waiting time for their own clinic.',
      isNoorId(memberId) ? 'Accepts or declines new referrals.' : 'Can read new referrals. Accepting them stays with Dr. Noor and the admin.',
      'Answers a co-sign or a query that was sent to them.',
      'Sees refill and appointment requests from families who follow with them, and can send one on.',
    ];
    if (role === 'rotresident' || role === 'rotfellow') return [
      'Sees the clinic week, Monday activities, files, places and Slack.',
      'Can send a query to one person.',
      'Cannot open records, referrals, leave, or the consult-call roster.',
    ];
    if (role === 'allied') return [
      'Accepts or declines a referral for their own service, and sets that service’s waiting time.',
      'Sees the clinic week, Monday activities, files and places.',
      'Cannot open case notes, patient lists, or new referrals to the department.',
    ];
    if (role === 'cliniccoord') return [
      'Sees the clinic week, the consult call, and the monthly count of new CL consultations. Case notes stay closed.',
      'Answers any referral inside. Adds a new referral so it is already accepted. Sets every waiting time.',
      'Sees every consultant’s patient list. Accepting a patient stays with that consultant.',
      'Sees every refill and appointment request, and can send one on to a clinic or one person.',
    ];
    if (role === 'chief') return [
      'Sees the clinic week and the Monday activities.',
      'Cannot open records, referrals, files, or the rest of the department pages.',
    ];
    if (role === 'rescoord') return [
      'Sees the clinic week, Monday activities, the consult call, and approved leave.',
      'Sees files, places and Slack, and can send a query.',
      'Cannot open case notes, referrals, waiting times, or patient lists.',
    ];
    if (role === 'nurse') return [
      'Sees the clinic week, and sends a refill, an appointment order, or another request for one clinic or one person in that clinic.',
      'Sees family requests from the refill code, and can send one on to a clinic or one person.',
      'Does not open case notes, referrals, or the rest of the hub.',
    ];
    if (role === 'viewer') return [
      'Looks at the clinical pages. There is no Add, Accept, or Change.',
      'Patient lists and new referrals stay closed.',
    ];
    if (role === 'trainee') return [
      'External account. Not on the department list, the schedule, or the internal pages.',
      'OSCE and the question bank open only when those switches are on.',
    ];
    return ['No access.'];
  }
  function accessTickRefused(a, id) {
    const key = grantKey(id);
    if (!a || a.role === 'pending' || a.role === 'trainee') return true;
    if (id === 'home' || ADMIN_PAGES.indexOf(id) >= 0) return true;
    if (key === 'osce' || key === 'results' || key === 'soe-self-training') return true;
    if (key === 'mcq' && adminLike(a.role)) return true;
    if (ownerOnlyAccount(a)) return true;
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
    NAV_GROUPS.forEach(([, items]) => items.forEach((item) => { if (item[2] !== 'mcq' && item[2] !== 'soe' && item[2] !== 'study') known.push(item[0]); }));
    const cards = accts.map((a) => {
      const open = accountPages(a.role, a.member_id, a.access_add, a.access_remove);
      const closed = known.filter((id) => open.indexOf(id) < 0);
      const closedEditable = closed.filter((id) => id !== 'home' && (adminLike(a.role) || ADMIN_PAGES.indexOf(id) < 0));
      const who = a.member_id ? mname(a.member_id) : (a.email || 'Account');
      const unlinked = NEEDS_NAME.includes(a.role) && !a.member_id ? '<div class="small">This account is not linked to a department name, so requests cannot reach them.</div>' : '';
      const closedTicks = closedEditable.filter((id) => !accessTickRefused(a, id));
      const pages = a.role === 'pending'
        ? '<div class="small" style="margin-top:6px">Give this account a role before changing pages.</div>'
        : a.role === 'trainee'
          ? '<div class="small" style="margin-top:6px">OSCE and the question bank follow the switches on this row. This card does not change them.</div>'
          : `<div class="small" style="margin-top:8px"><b>Can open.</b></div><div class="chipline" style="margin-top:4px">${open.map((id) => accessChip(a, id, true)).join('')}</div>`
            + (closedTicks.length ? `<div class="small" style="margin-top:8px"><b>Closed.</b></div><div class="chipline" style="margin-top:4px">${closedTicks.map((id) => accessChip(a, id, false)).join('')}</div>` : '')
            + (!adminLike(a.role) ? '<div class="small muted" style="margin-top:6px">Approvals, Send a message, Accounts, Settings, My cases, My tasks and Family resources stay with the admin role. OSCE, Results and SOE follow the examinee switch. The admin keeps the question bank.</div>' : '<div class="small muted" style="margin-top:6px">OSCE, Results and SOE follow the examinee switch. The question bank stays open for the admin.</div>');
      return `<div class="item"><div class="main"><div><b>${esc(who)}</b> <span class="pill info">${esc(ROLE_LABEL[a.role] || 'Waiting')}</span></div><div class="small muted">${esc(a.email || '')}</div>${unlinked}${pages}<div class="small" style="margin-top:8px"><b>Can change.</b> ${accessChange(a.role, a.member_id).map((line) => esc(line)).join(' ')}</div></div></div>`;
    }).join('');
    let html = `<section class="panel"><h2>What each account can do <span class="muted">${accts.length}</span></h2><p class="small muted" style="margin:0 0 8px">Press Add or Remove. This changes the menu for that account. It does not change the role. Locked in database closes the rows. A shared list stays while another open page still needs it. Admin only stays with the admin, and those pages have no Add or Remove. Follows the examinee switch is not changed here. Home stays open. You cannot take Accounts off your own account.</p><p class="small muted" style="margin:0 0 10px">Adding Patients shows the accepted patient lists. Adding Referrals inside or New referrals shows those lists. A query or a co-sign still shows only the people in it.</p>${cards ? `<div class="list">${cards}</div>` : emptyBox('No accounts yet', '')}</section>`;
    if (bare.length) html += `<section class="panel"><h2>Names with no account <span class="muted">${bare.length}</span></h2><p class="small muted" style="margin:0 0 8px">They cannot sign in, so they have no access.</p><div class="chipline">${bare.map((id) => `<span class="entry">${esc(mname(id))}</span>`).join('')}</div></section>`;
    return html;
  }
  function accountDeleteBtn(a) {
    if (!a || !a.user_id || S.kind !== 'supabase') return '';
    const ownerMail = 'mnas55589@gmail.com';
    const theirs = String(a.email || '').toLowerCase() === ownerMail;
    const mine = a.user_id === ME.uid && String(ME.email || '').toLowerCase() === ownerMail;
    if (theirs && !mine) return '';
    if (ownerOnlyAccount(a) && a.user_id !== ME.uid) return '';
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
    if (S.kind === 'claude') {
      const linked = sortMembers((D.members || []).filter((m) => m.uid).map((m) => m.id));
      wantProfiles(linked.map((id) => MI[id].uid));
      let html = head('Accounts', 'Who can do what on this page.');
      html += `<section class="panel"><h2>How access works here</h2><div class="stack small"><div>Share this page from Claude's share menu and choose a level for each person:</div><div><b>Editor</b> for residents and fellows who log their own work. They can only change their own submissions; everything waits for your approval.</div><div><b>Viewer</b> for consultants and anyone who only needs to look.</div><div>Don't turn on the public link: it switches Editors invited by email down to view-only.</div><div>The first time a resident opens the page, they pick their name; you confirm it under Approvals.</div></div></section>`;
      html += `<section class="panel"><h2>Connected accounts <span class="muted">${linked.length}</span></h2>${linked.length ? `<div class="tw"><table class="t"><thead><tr><th>Department name</th><th>Claude account</th><th></th></tr></thead><tbody>${linked.map((id) => `<tr><td>${whoHTML(id)}</td><td class="small">${esc(profName(MI[id].uid))}</td><td class="acts">${btn('unlink', 'Disconnect', `data-id="${esc(id)}"`, 'sm danger')}</td></tr>`).join('')}</tbody></table></div>` : emptyBox('No one connected yet', 'Residents connect themselves the first time they open the page.')}</section>`;
      return html;
    }
    const accts = (D.accounts || []).slice().sort((a, b) => (a.role === 'pending' ? 0 : 1) - (b.role === 'pending' ? 0 : 1) || String(a.email).localeCompare(String(b.email)));
    const opts = sortMembers((D.members || []).map((m) => m.id));
    let html = head('Accounts', 'Everyone who created an account. New accounts wait as “Waiting” until you give them a role.', btn('access-toggle', UI.access ? 'Hide access' : 'Check access', '', 'primary'));
    if (UI.access) html += accessPanel();
    html += `<section class="panel"><h2>Roles</h2><div class="stack small"><div><b>Admin</b> — approves updates and edits schedules, rosters and the department list.</div><div><b>Resident</b> — psychiatry R3/R4. Logs their own cases, consultations, clinic new patients and leave. Each one waits for your approval.</div><div><b>Fellow</b> — reads the department pages. Give them their department name so fellow tracking can name them.</div><div><b>Consultant</b> — reads the department pages.</div><div><b>Rotating resident</b> and <b>Rotating fellow</b> — the clinic schedule and the Monday activities. Records and leave stay closed.</div><div><b>Clinic coordinator</b> — the clinic schedule, who is receiving the consultation calls, and the monthly CL counts.</div><div><b>Resident coordinator</b> — the clinic schedule, the Monday activities, the consultation-call weeks, and each resident’s leave days.</div><div><b>Chief resident</b> — the clinic schedule and the Monday activities.</div><div><b>Viewer</b> — anyone else who only needs to look.</div><div><b>Waiting</b> — a new account with no access yet.</div></div></section>`;
    html += accts.length ? `<div class="tw"><table class="t"><thead><tr><th>Email</th><th>Asked to be</th><th>Role</th><th>Department name</th><th></th></tr></thead><tbody>${accts.map((a) => {
      const switches = '';
      if (ownerOnlyAccount(a)) {
        return `<tr><td class="small">${esc(a.email || '')}${a.user_id === ME.uid ? ' <span class="pill info">you</span>' : ''}</td><td class="small">${a.member_id ? esc(mname(a.member_id)) : '<span class="muted">—</span>'}</td><td><span class="pill info">${esc(ROLE_LABEL[a.role] || a.role)}</span></td><td class="small muted">Only the owner can change this account.</td><td class="acts">${accountDeleteBtn(a)}</td></tr>`;
      }
      const nameCell = a.role === 'trainee'
        ? `<span class="muted">Not used</span><select hidden id="mem-${esc(a.user_id)}"><option value="" selected></option></select>`
        : `<select class="inp" id="mem-${esc(a.user_id)}" aria-label="Department name"><option value="">—</option>${opts.map((id) => `<option value="${esc(id)}" ${(a.member_id || a.requested_member) === id ? 'selected' : ''}>${esc(MI[id].name)}</option>`).join('')}</select>`;
      return `<tr><td class="small">${esc(a.email || '')}${a.user_id === ME.uid ? ' <span class="pill info">you</span>' : ''}${switches}</td><td class="small">${a.requested_as === 'trainee' ? 'Trainee' : (a.requested_member ? esc(mname(a.requested_member)) : '<span class="muted">—</span>')}</td><td><select class="inp" id="role-${esc(a.user_id)}" aria-label="Role">${ROLE_OPTS.filter(([v]) => !ME.pa || !adminLike(v)).map(([v, l]) => `<option value="${esc(v)}" ${a.role === v ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select></td><td>${nameCell}</td><td class="acts">${btn('acct-save', 'Save', `data-uid="${esc(a.user_id)}"`, 'sm primary')}${accountDeleteBtn(a)}</td></tr>`;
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
      consultant_week: 'Consultant weekly clinics',
    }[kind] || kind || '';
  }
  function reminderPanel() {
    const on = reminderTestOn();
    const rows = (D.reminderLog || []).slice().sort((a, b) => String(b.at || '').localeCompare(String(a.at || ''))).slice(0, 20);
    const status = on
      ? 'Test mode is on. The allied summary, the supervisor reminders, and the consultant clinic schedule go only to the admin sign-in email. The subject starts with [TEST], and the message names the person who would have received it.'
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
    return `<section class="panel"><h2>Reminder emails ${button}</h2><p style="margin:0">${status}</p><p class="small muted" style="margin:8px 0 0">The consultant clinic schedule is sent on Sunday at 6:00 in the morning, Riyadh time, and lists that week, from that Sunday through Thursday. The allied-health summary is sent on Sunday at 7:00 in the morning, Riyadh time, and lists the following week, from the next Sunday through Thursday. Supervisor reminders are sent every day at 7:00 in the morning, Riyadh time, 30 days and 14 days before a resident presentation.</p>${log}</section>`;
  }
  function pageSettings() {
    const st = ST();
    let html = head('Settings', 'Clinics, turn orders, holidays and exports.');
    html += `<section class="panel"><h2>Department <span class="muted">shown in the top bar</span>${btn('settings-edit', 'Edit', '', 'sm ghost')}</h2><dl class="kv"><dt>Department</dt><dd>${esc(st.dept || '')}</dd><dt>Hospital</dt><dd>${esc(st.hospital || '')}</dd><dt>Admin name</dt><dd>${esc(st.adminName || '')}</dd><dt>Leave rule</dt><dd>No more than ${esc(st.leaveMax || 2)} at the same time (${esc(st.leaveRare || 3)} in rare situations)</dd></dl></section>`;
    html += reminderPanel();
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
  function activePagesPanel() {
    const mine = ownerView() && UI.activeScope === 'mine';
    const off = mine ? pagesMineOff() : pagesOff();
    const box = (id, label) => {
      const locked = PA() && PA().ALWAYS_ON.indexOf(id) >= 0;
      const on = locked || (PA() ? PA().pageActive(off, id) : true);
      const dis = locked ? ' disabled' : '';
      const note = locked ? ' <span class="muted">Always on</span>' : '';
      return `<label><input type="checkbox" data-change="active-page" data-page="${esc(id)}" ${on ? 'checked' : ''}${dis}>${esc(label)}${note}</label>`;
    };
    const groupTick = (name, ids, sub) => {
      const switchable = ids.filter((id) => !PA() || PA().ALWAYS_ON.indexOf(id) < 0);
      if (!switchable.length) return `<div class="grp">${esc(name)}</div>`;
      const state = PA() ? PA().groupTickState(off, switchable) : 'on';
      const checked = state === 'on' ? ' checked' : '';
      return `<label class="grp-tick${sub ? ' sub' : ''}"><input type="checkbox" data-change="active-group" data-pages="${esc(switchable.join(','))}" data-state="${esc(state)}"${checked}><span>${esc(name)}</span></label>`;
    };
    const oneGroup = (name, items, subs) => {
      if (!subs) return groupTick(name, items.map((it) => it[0]), false) + items.map(([id, label]) => box(id, label)).join('');
      let html = groupTick(name, items.map((it) => it[0]), false);
      subs.forEach(([subName, ids]) => {
        const rows = ids.map((id) => items.find((it) => it[0] === id)).filter(Boolean);
        html += groupTick(subName, rows.map((it) => it[0]), true) + rows.map(([id, label]) => box(id, label)).join('');
      });
      return html;
    };
    const groups = [['Home', [['home', 'Home']]]].concat(NAV_GROUPS);
    const list = groups.map((group) => oneGroup(group[0], group[1], group[2])).join('');
    const pubs = (PA() ? PA().PUBLIC_PAGES : []).map(([file, label]) => `<li>${esc(label)} <span class="muted">(${esc(file)})</span></li>`).join('');
    const scope = ownerView() ? `<div class="seg" role="group" aria-label="Who this switch hides the page from">${btn('active-scope', 'Everyone else', `data-scope="else" aria-pressed="${mine ? 'false' : 'true'}"`, mine ? '' : 'primary')}${btn('active-scope', 'Only me', `data-scope="mine" aria-pressed="${mine ? 'true' : 'false'}"`, mine ? 'primary' : '')}</div>` : '';
    const which = mine
      ? 'Only me hides a page in your own menu. Other people are not changed. Settings stays on, so you can always open this screen.'
      : 'Everyone else hides a page for every other account. The list already saved is this one. Tick a page again and it comes back for the people who already had it. This does not change who has access.';
    const pending = ownerView() && !ownerExempt()
      ? '<p class="small" style="margin:0 0 10px">The database update is not applied yet. A page hidden for everyone else is also hidden for you, so the menu and the rows stay in step. After that update, Everyone else leaves the page open for you. Only me can still hide it from your own menu. Settings stays on either way.</p>'
      : '';
    return `<section class="panel" id="active-pages"><h2>Active pages</h2>${scope}<p style="margin:10px 0">${which}</p>${pending}<p class="small muted" style="margin:0 0 10px">The tick beside a category turns every page under it on or off. A dash means only some of them are on. Monday email and the reminder emails are not affected. They still send on their usual days.</p><div class="checks">${list}</div><h3 style="margin:14px 0 6px;font-size:15px">Not switched here</h3><p class="small" style="margin:0 0 8px">These pages are open to families. They have no sign-in gate, so this list cannot hide them. Helpful places, New referrals, and Refill requests inside the hub are in the list above.</p><ul class="small" style="margin:0;padding-left:18px">${pubs}</ul></section>`;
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
      runtime: 'Open this page inside Claude (claude.ai or the Claude app) to use it.',
      db: 'Sign in to Claude with the email this page was shared with, then reload.',
      config: 'This website is not connected to its database yet. Put your Supabase project URL and anon key in config.js (see the setup guide).',
    }[r] || 'This page could not connect to its data. Reload to try again.';
    return `<div class="center"><div class="card"><h1>Can't open the department hub</h1><p style="margin:0">${esc(msg)}</p></div></div>`;
  }

  function pageWaits() {
    const cons = sortMembers((D.members || []).filter((m) => m.grp === 'consultant').map((m) => m.id));
    const row = (kind, ref, label) => {
      const saved = (D.waits || []).find((w) => w.kind === kind && w.ref === ref) || {};
      const edit = canEditWait(kind, ref) ? btn('wait-edit', 'Change', `data-kind="${esc(kind)}" data-ref="${esc(ref)}"`, 'sm') : '';
      return `<div class="item"><div class="main"><b>${esc(label)}</b><div class="small">Expected wait: ${saved.waitText ? esc(saved.waitText) : '<span class="muted">not set</span>'}</div><div class="small">Nearest appointment: ${saved.nextDate ? esc(fmtDY(saved.nextDate)) : '<span class="muted">not set</span>'}</div></div><div class="side">${edit}</div></div>`;
    };
    let html = head('Waiting times', 'Expected wait and the nearest appointment. New referrals are listed by consultant. Referrals inside the department are listed by service.');
    html += `<section class="panel"><h2>New referrals</h2><div class="list">${cons.map((id) => row('consultant', id, mname(id))).join('') || emptyBox('No consultants yet', '')}</div></section>`;
    html += `<section class="panel"><h2>Referrals inside</h2><div class="list">${SERVICES.map(([k, lab]) => row('service', k, lab)).join('')}</div></section>`;
    return html;
  }
  function pageQueries() {
    const rows = (D.queries || []).slice().sort((a, b) => String(b.at || '').localeCompare(String(a.at || '')));
    let html = head('Queries', 'A question to one person. Only the two of you, and the admin, can see it.', canQuery() && ME.memberId ? btn('query-add', 'Send a query', '', 'primary') : '');
    if (!rows.length) return html + emptyBox('No queries', canQuery() && ME.memberId ? 'Send the first one.' : '');
    [['open', 'Open'], ['answered', 'Answered']].forEach(([status, title]) => {
      const list = rows.filter((r) => r.status === status);
      if (!list.length) return;
      html += `<section class="panel"><h2>${title} <span class="muted">${list.length}</span></h2><div class="list">${list.map(queryItem).join('')}</div></section>`;
    });
    return html;
  }
  function queryItem(q) {
    const mine = q.toId === ME.memberId;
    const reply = (mine || isAdmin()) && q.status === 'open' ? btn('query-reply', 'Reply', `data-id="${esc(q.id)}"`, 'sm primary') : '';
    const del = (isAdmin() || (q.uid === ME.uid && q.status === 'open')) ? btn('query-del', 'Delete', `data-id="${esc(q.id)}"`, 'sm ghost') : '';
    return `<div class="item"><div class="main"><div>${q.status === 'answered' ? '<span class="pill approved">Answered</span>' : '<span class="pill pending">Open</span>'} <b>${esc(q.subject)}</b></div><div class="small">To ${esc(mname(q.toId))} · from ${esc(mname(q.memberId))}</div><div class="small">${esc(q.body)}</div>${q.reply ? `<div class="small"><b>Reply.</b> ${esc(q.reply)}</div>` : ''}</div><div class="side">${reply}${del}</div></div>`;
  }

  const REQ_KIND = { refill: 'Refill', renew: 'Appointment order', other: 'Other' };
  // Same rule as member_active_on in the database. A missing rosters row leaves
  // residents active. An empty rosters object does not.
  function coverActive(id, date) {
    const m = MI[id];
    if (!m) return false;
    if (m.grp === 'resident') {
      const rosters = cfg().rosters;
      if (rosters == null) return true;
      const month = rosters[monthOf(date)];
      return Array.isArray(month) && month.indexOf(id) >= 0;
    }
    if (m.from && date < m.from) return false;
    if (m.to && date > m.to) return false;
    return true;
  }
  function clinicCover(key) {
    const c = clinicOf(key);
    const ids = [];
    const today = todayISO();
    const p = periodFor(today);
    const closed = clinicIsClosed(key, today, p);
    if (c && !clinicRuns(c, today)) return ids;
    if (c && c.consultant && coverActive(c.consultant, today)) ids.push(c.consultant);
    if (!closed) {
      ((p && p.assign && p.assign[key]) || []).forEach((id) => {
        if (coverActive(id, today) && ids.indexOf(id) < 0) ids.push(id);
      });
    }
    return ids;
  }
  function deskTargets() {
    const opts = [];
    clinicsList().forEach((c) => {
      const label = clinicLabel(c);
      opts.push(['clinic:' + c.key, 'Everyone in ' + label]);
      clinicCover(c.key).forEach((id) => opts.push(['person:' + id + ':' + c.key, mname(id) + ' — ' + label]));
    });
    return opts;
  }
  function parseDeskTarget(v) {
    const parts = String(v || '').split(':');
    if (parts[0] === 'clinic' && parts[1]) return { target: 'clinic', clinic: parts[1], toId: '' };
    if (parts[0] === 'person' && parts[1] && parts[2]) return { target: 'person', toId: parts[1], clinic: parts.slice(2).join(':') };
    return null;
  }
  function canManageReq() { return isAdmin() || ME.role === 'nurse' || ME.role === 'cliniccoord' || isAlameeraId(ME.memberId); }
  function canRedirectReq(r) {
    if (!r || r.status !== 'open') return false;
    if (canManageReq()) return true;
    return ME.role === 'consultant' && !!ME.memberId;
  }
  function reqWho(r) { return r.source === 'public' ? `${r.firstName || ''} ${r.familyName || ''}`.trim() : (r.initials || 'Patient'); }
  function reqWhere(r) {
    if (r.redirectTo) return 'Sent on to ' + mname(r.redirectTo);
    if (r.redirectClinic) return 'Sent on to everyone in ' + clinicLabelKey(r.redirectClinic);
    if (r.target === 'person' && r.toId) return 'For ' + mname(r.toId);
    if (r.target === 'clinic' && r.clinic) return 'For everyone in ' + clinicLabelKey(r.clinic);
    if (r.consultantId) return 'Follows ' + mname(r.consultantId);
    return '';
  }
  function reqPill(s) { return s === 'done' ? '<span class="pill approved">Done</span>' : '<span class="pill pending">Waiting</span>'; }
  function reqItem(r) {
    const kind = REQ_KIND[r.kind] || r.kind;
    const where = reqWhere(r);
    const meds = r.meds ? `<div class="small">${esc(r.meds)}</div>` : '';
    const comment = r.comment ? `<div class="small">${esc(r.comment)}</div>` : '';
    const phone = r.phone ? `<div class="small">Phone ${esc(r.phone)}</div>` : '';
    const from = r.source === 'public' ? 'From the family form' : 'From clinic nursing';
    const send = canRedirectReq(r) ? btn('req-send', 'Send on', `data-id="${esc(r.id)}"`, 'sm') : '';
    const done = r.status === 'open' ? btn('req-done', 'Done', `data-id="${esc(r.id)}"`, 'sm ghost') : '';
    const del = isAdmin() ? btn('req-del', 'Delete', `data-id="${esc(r.id)}"`, 'sm danger') : '';
    return `<div class="item"><div class="main"><div>${reqPill(r.status)} <b>${esc(kind)}</b> <b>${esc(reqWho(r))}</b> <span class="mono">${esc(r.mrn)}</span></div><div class="small">${esc(from)}${where ? ' · ' + esc(where) : ''}</div>${meds}${comment}${phone}</div><div class="side">${send}${done}${del}</div></div>`;
  }
  function reqList(rows, emptyTitle) {
    const open = rows.filter((r) => r.status !== 'done');
    const done = rows.filter((r) => r.status === 'done');
    if (!rows.length) return emptyBox(emptyTitle, '');
    let html = '';
    if (open.length) html += `<div class="list">${open.map(reqItem).join('')}</div>`;
    if (done.length) html += `<div class="eyebrow" style="margin-top:12px">Done ${done.length}</div><div class="list">${done.map(reqItem).join('')}</div>`;
    return html;
  }
  function pageNurse() {
    const rows = (D.clinicReq || []).filter((r) => r.source === 'nurse').slice().sort((a, b) => String(b.at || '').localeCompare(String(a.at || '')));
    const send = (ME.role === 'nurse' || isAdmin()) ? btn('nurse-add', 'New request', '', 'primary') : '';
    let html = head('Nursing desk', 'Send a refill, an appointment order, or another request. Pick one clinic, or one person in that clinic.', send);
    html += `<section class="panel"><h2>Requests from nursing <span class="muted">${rows.filter((r) => r.status === 'open').length}</span></h2>${reqList(rows, 'No requests yet')}</section>`;
    return html;
  }
  function pageRefill() {
    const rows = (D.clinicReq || []).slice().sort((a, b) => String(b.at || '').localeCompare(String(a.at || '')));
    let html = head('Refill requests', 'Family requests, and requests sent on to a clinic or a person.');
    if (canManageReq()) {
      const url = publicOrigin() + '/refill.html';
      html += `<section class="panel"><h2>Code for families</h2>${qrBlock(url, 'The phone opens the refill form.')}</section>`;
    }
    html += `<section class="panel"><h2>Requests <span class="muted">${rows.filter((r) => r.status === 'open').length}</span></h2>${reqList(rows, 'No requests yet')}</section>`;
    return html;
  }

  // ---------------------------------------------------------------- admin-only personal log
  function myCaseItem(r) {
    const clinic = r.clinic ? clinicLabelKey(r.clinic) : '';
    return `<div class="item"><div class="main"><div><b>${esc(r.patientName)}</b> <span class="mono">${esc(r.mrn)}</span></div><div class="small">${esc(fmtDY(r.date))}${clinic ? ' · ' + esc(clinic) : ''}</div><div class="small">${esc(r.dx)}</div></div><div class="side">${btn('mycase-edit', 'Edit', `data-id="${esc(r.id)}"`, 'sm')}${btn('mycase-del', 'Delete', `data-id="${esc(r.id)}"`, 'sm ghost')}</div></div>`;
  }
  function pageMyLog() {
    const rows = (D.myCases || []).slice().sort((a, b) => String(b.date).localeCompare(String(a.date)));
    let html = head('My cases', 'Your own new cases. Only you can see this page.', btn('mycase-add', 'Add a case', '', 'primary'));
    if (!rows.length) return html + emptyBox('No cases yet', 'Add the patient’s name, MRN, diagnosis, clinic and date.');
    return html + `<div class="list">${rows.map(myCaseItem).join('')}</div>`;
  }
  function taskPill(t) {
    if (t.status === 'done') return '<span class="pill approved">Done</span>';
    if (t.status === 'delayed') return '<span class="pill pending">Delayed</span>';
    return '<span class="pill info">Pending</span>';
  }
  function myTaskItem(t) {
    const clinic = t.clinic ? clinicLabelKey(t.clinic) : '';
    const done = t.status === 'done';
    const actions = (done ? '' : btn('mytask-status', 'Done', `data-id="${esc(t.id)}" data-status="done"`, 'sm ok'))
      + btn('mytask-delay', 'Delay', `data-id="${esc(t.id)}"`, 'sm')
      + btn('mytask-status', 'Pending', `data-id="${esc(t.id)}" data-status="pending"`, 'sm ghost');
    return `<div class="item"><div class="main"><div><b>${esc(t.patientName)}</b> <span class="mono">${esc(t.mrn)}</span> ${taskPill(t)}</div><div class="small">${esc(fmtDY(t.date))}${clinic ? ' · ' + esc(clinic) : ''}</div><div class="small">${esc(t.comment)}</div></div><div class="side">${actions}${btn('mytask-edit', 'Edit', `data-id="${esc(t.id)}"`, 'sm ghost')}${btn('mytask-del', 'Delete', `data-id="${esc(t.id)}"`, 'sm ghost')}</div></div>`;
  }
  function pageMyTasks() {
    const all = D.myTasks || [];
    const wait = all.filter((t) => t.status !== 'done').slice().sort((a, b) => String(a.date).localeCompare(String(b.date)));
    const done = all.filter((t) => t.status === 'done').slice().sort((a, b) => String(b.date).localeCompare(String(a.date)));
    let html = head('My tasks', 'Only you can see this page. Mark a task done, move it to another day, or put it back to pending.', btn('mytask-add', 'Add a task', '', 'primary'));
    html += assignedAdminSection();
    html += `<section class="panel"><h2>Waiting <span class="muted">${wait.length}</span></h2>${wait.length ? `<div class="list">${wait.map(myTaskItem).join('')}</div>` : emptyBox('Nothing waiting', 'Add the date, the patient, and what you need to do.')}</section>`;
    if (done.length) html += `<section class="panel"><h2>Done <span class="muted">${done.length}</span></h2><div class="list">${done.map(myTaskItem).join('')}</div></section>`;
    return html;
  }
  function openMyCase(row) {
    const clinics = clinicsList().map((c) => [c.key, clinicLabel(c)]);
    openModal(row ? 'Edit case' : 'Add a case', [
      F.text('patientName', 'Patient name', row ? row.patientName : '', { req: true }),
      F.text('mrn', 'MRN', row ? row.mrn : '', { req: true, mono: true }),
      F.text('dx', 'Diagnosis', row ? row.dx : '', { req: true }),
      F.select('clinic', 'Clinic', clinics, row ? row.clinic : '', { blank: 'No clinic' }),
      F.date('date', 'Date', row ? row.date : todayISO(), { req: true }),
    ].join(''), { submitLabel: 'Save', onSubmit: async (v) => {
      const patientName = String(v.patientName || '').trim();
      const mrn = String(v.mrn || '').trim();
      const dx = String(v.dx || '').trim();
      if (!patientName || patientName.length > 80) throw new Error('Write the patient name.');
      if (!/^[A-Za-z0-9-]{1,20}$/.test(mrn)) throw new Error('Enter the MRN.');
      if (!dx || dx.length > 200) throw new Error('Write the diagnosis.');
      if (!v.date) throw new Error('Choose the date.');
      if (v.clinic && !clinicOf(v.clinic)) throw new Error('Choose a clinic from the list.');
      await S.saveMyCase({ id: row ? row.id : uuid(), patientName, mrn, dx, clinic: v.clinic || '', date: v.date });
      return row ? 'Saved' : 'Added';
    } });
  }
  function openMyTask(row) {
    const clinics = clinicsList().map((c) => [c.key, clinicLabel(c)]);
    openModal(row ? 'Edit task' : 'Add a task', [
      F.date('date', 'Date', row ? row.date : todayISO(), { req: true }),
      F.select('clinic', 'Clinic (optional)', clinics, row ? row.clinic : '', { blank: 'No clinic' }),
      F.text('patientName', 'Patient name', row ? row.patientName : '', { req: true }),
      F.text('mrn', 'MRN', row ? row.mrn : '', { req: true, mono: true }),
      F.area('comment', 'What to do', row ? row.comment : '', { req: true }),
    ].join(''), { submitLabel: 'Save', onSubmit: async (v) => {
      const patientName = String(v.patientName || '').trim();
      const mrn = String(v.mrn || '').trim();
      const comment = String(v.comment || '').trim();
      if (!v.date) throw new Error('Choose the date.');
      if (v.clinic && !clinicOf(v.clinic)) throw new Error('Choose a clinic from the list.');
      if (!patientName || patientName.length > 80) throw new Error('Write the patient name.');
      if (!/^[A-Za-z0-9-]{1,20}$/.test(mrn)) throw new Error('Enter the MRN.');
      if (!comment || comment.length > 2000) throw new Error('Write what you need to do.');
      await S.saveMyTask({
        id: row ? row.id : uuid(), date: v.date, clinic: v.clinic || '', patientName, mrn, comment,
        status: row ? row.status : 'pending',
      });
      return row ? 'Saved' : 'Added';
    } });
  }

  // ---------------------------------------------------------------- OSCE
  let osceClock = null;
  let reopenOsce = null;
  function oscePrepSeconds() {
    const n = D && D.osce && D.osce.settings && Number(D.osce.settings.prepSeconds);
    return n > 0 ? n : 120;
  }
  function osceStationSeconds() {
    const settings = D && D.osce && D.osce.settings;
    if (window.OsceContent && window.OsceContent.stationExamSeconds) {
      return window.OsceContent.stationExamSeconds({
        settingsSeconds: settings && settings.stationSeconds,
      });
    }
    return 900;
  }
  function chosenStationSeconds(rawMinutes) {
    const OC = window.OsceContent;
    if (!OC || !OC.stationExamSeconds) return 900;
    return OC.stationExamSeconds({
      choiceGiven: true,
      choiceSeconds: OC.minutesToStationSeconds(rawMinutes),
    });
  }
  function oscePrepLeft(live, prepDur) {
    if (!live) return prepDur;
    if (live.phase === 'prep' && live.timerStatus === 'running') return osceRemaining(live);
    if (live.phase === 'station' || live.phase === 'completed' || (live.phase === 'prep' && osceRemaining(live) <= 0 && live.timerStatus !== 'stopped')) return 0;
    return prepDur;
  }
  function osceStationLeft(live, stationDur) {
    if (!live) return stationDur;
    if (live.phase === 'station' && live.timerStatus === 'running') return osceRemaining(live);
    if (live.phase === 'completed' || live.timerStatus === 'expired_overtime') return 0;
    return stationDur;
  }
  function osceMinutes(seconds, fallback) {
    const n = Number(seconds);
    if (!n || n < 1) return fallback;
    return Math.round((n / 60) * 100) / 100;
  }
  function osceClockText(n) {
    const s = Math.max(0, Number(n) || 0);
    return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
  }
  function syncOsceClock() {
    const onPage = !!(UI.page === 'osce' && UI.osce && (UI.osce.view === 'simulate' || UI.osce.view === 'simulation'));
    const catalogReady = !!(D && D.osce && D.osce.ready && (D.osce.stations || []).length);
    if (S && S.holdOsceCatalog) S.holdOsceCatalog(onPage && catalogReady);
    markQuietRefresh();
    if (!onPage && UI.osce && UI.osce.unwatch) {
      UI.osce.unwatch();
      UI.osce.unwatch = null;
      UI.osce.liveKey = '';
    }
    const live = UI.osce && UI.osce.live;
    const left = live ? osceRemaining(live) : 0;
    const on = !!(onPage && ME.ready && canOsce() && live && live.timerStatus === 'running' && left > 0);
    if (on && !osceClock) osceClock = setInterval(osceClockTick, 1000);
    if (!on && osceClock) { clearInterval(osceClock); osceClock = null; }
  }
  function osceClockTick() {
    const live = UI.osce && UI.osce.live;
    if (!live || live.timerStatus !== 'running') { syncOsceClock(); return; }
    const left = osceRemaining(live);
    if (left <= 0) {
      if (live.phase === 'station' && osceExaminer() && !UI.osce.expireSent) {
        UI.osce.expireSent = true;
        UI.osce.live = Object.assign({}, live, { timerStatus: 'expired_overtime', remainingSeconds: 0 });
        S.updateOsceSession(live.id, { timerStatus: 'expired_overtime', remainingSeconds: 0 }).catch((err) => {
          toast(friendly(err), true);
        });
      }
      syncOsceClock();
      scheduleRender();
      return;
    }
    const onSim = UI.page === 'osce' && UI.osce && (UI.osce.view === 'simulate' || UI.osce.view === 'simulation');
    const prepEl = document.querySelector('[data-osce-clock="prep"]');
    const stationEl = document.querySelector('[data-osce-clock="station"]');
    if (!prepEl || !stationEl) {
      if (onSim) scheduleRender();
      return;
    }
    prepEl.textContent = osceClockText(oscePrepLeft(live, live.prepSeconds || oscePrepSeconds()));
    stationEl.textContent = osceClockText(osceStationLeft(live, live.stationSeconds || osceStationSeconds()));
  }
  function osceRemaining(live) {
    if (!live) return 0;
    const dur = live.phase === 'station' || live.phase === 'completed' ? live.stationSeconds : live.prepSeconds;
    if (live.timerStatus === 'expired_overtime') return 0;
    if (live.timerStatus !== 'running' || !live.phaseStartedAt) return Math.max(0, dur);
    const started = new Date(live.phaseStartedAt).getTime();
    if (!started) return Math.max(0, dur);
    const now = S && S.serverNow ? S.serverNow() : Date.now();
    return Math.max(0, dur - Math.floor((now - started) / 1000));
  }
  function osceRole() {
    if (UI.osce && (UI.osce.role === 'examiner' || UI.osce.role === 'examinee')) return UI.osce.role;
    return isAdmin() ? 'examiner' : 'examinee';
  }
  function osceExaminer() {
    return canOsce() && osceRole() === 'examiner';
  }
  function osceShortMinutes(seconds) {
    const m = Math.round((Number(seconds) || 0) / 60 * 10) / 10;
    return m % 1 === 0 ? String(m) : String(m);
  }
  function osceScopeKey(prefix, sessionId) {
    const OC = window.OsceContent;
    const userId = (S && S.me && S.me.uid) || (ME && ME.uid) || '';
    const stationId = UI.osce && UI.osce.stationId;
    if (!OC || !OC.osceScopedKey) return '';
    return OC.osceScopedKey(prefix, userId, stationId, sessionId);
  }
  function osceStoredMarks(sessionId) {
    const key = osceScopeKey('osce-marks', sessionId);
    if (!key) return {};
    try {
      const raw = sessionStorage.getItem(key);
      const parsed = raw ? JSON.parse(raw) : {};
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch (e) { return {}; }
  }
  function osceSaveMarks() {
    const id = UI.osce.live && UI.osce.live.id;
    const key = osceScopeKey('osce-marks', id);
    if (!key) return;
    try { sessionStorage.setItem(key, JSON.stringify(UI.osce.marks || {})); } catch { /* the browser blocked storage */ }
  }
  function osceRememberDuration(sessionId, seconds) {
    const key = osceScopeKey('kkuh-osce-duration', sessionId);
    if (!key) return;
    try { sessionStorage.setItem(key, JSON.stringify({ s: seconds, at: new Date().toISOString() })); } catch { /* the browser blocked storage */ }
  }
  function osceWriteSimUrl() {
    const params = new URLSearchParams(location.search);
    if (UI.osce.examineeId) params.set('examineeId', UI.osce.examineeId);
    if (UI.osce.role) params.set('osceRole', UI.osce.role);
    const q = params.toString();
    const hash = '#osce/station/' + encodeURIComponent(UI.osce.stationId) + '/simulate';
    try { history.replaceState(null, '', (q ? '?' + q : '') + hash); } catch { /* ignore */ }
  }
  function osceReadSimParams() {
    const params = new URLSearchParams(location.search);
    const id = params.get('examineeId');
    const role = params.get('osceRole');
    if (id) UI.osce.examineeId = id;
    if (role === 'examiner' || role === 'examinee') UI.osce.role = role;
  }
  function osceBindLive() {
    if (!S || !S.openOsceSession || !UI.osce.stationId || !UI.osce.examineeId) return;
    const key = UI.osce.stationId + ':' + UI.osce.examineeId;
    if (UI.osce.liveKey === key) return;
    UI.osce.liveKey = key;
    UI.osce.live = null;
    UI.osce.liveReady = false;
    UI.osce.liveError = '';
    UI.osce.result = null;
    UI.osce.expireSent = false;
    UI.osce.marks = {};
    UI.osce.reveal = {};
    if (UI.osce.unwatch) UI.osce.unwatch();
    UI.osce.unwatch = S.watchOsceSession(UI.osce.examineeId, (patch) => {
      if (!UI.osce || UI.osce.liveKey !== key || !patch) return;
      if (patch.stationId && patch.stationId !== UI.osce.stationId) return;
      const prev = UI.osce.live || {};
      const row = Object.assign({}, prev, patch);
      if (!row.phase) row.phase = 'idle';
      if (!row.timerStatus) row.timerStatus = 'stopped';
      if (!row.prepSeconds) row.prepSeconds = oscePrepSeconds();
      if (!row.stationSeconds) row.stationSeconds = osceStationSeconds();
      if (row.timerStatus === 'expired_overtime') UI.osce.expireSent = true;
      const same = prev.phase === row.phase && prev.timerStatus === row.timerStatus && prev.phaseStartedAt === row.phaseStartedAt && prev.stationSeconds === row.stationSeconds;
      UI.osce.live = row;
      if (!same) scheduleRender();
    });
    S.openOsceSession(UI.osce.stationId, UI.osce.examineeId).then((row) => {
      if (!UI.osce || UI.osce.liveKey !== key) return;
      UI.osce.live = row;
      UI.osce.liveReady = true;
      UI.osce.marks = row ? osceStoredMarks(row.id) : {};
      scheduleRender();
    }).catch((err) => {
      if (!UI.osce || UI.osce.liveKey !== key) return;
      UI.osce.liveReady = true;
      UI.osce.liveError = (err && err.message) || 'The station timer could not be opened.';
      scheduleRender();
    });
  }
  function osceExaminees() {
    return ((D.osce && D.osce.examinees) || []).slice().sort((a, b) => String(a.displayName).localeCompare(String(b.displayName)));
  }
  function osceExaminee() {
    return osceExaminees().find((e) => e.id === UI.osce.examineeId) || null;
  }
  function oscePinTrainee() {
    if (!ME || ME.role !== 'trainee' || !UI.osce) return;
    const own = osceExaminees().find((e) => e.userId && e.userId === ME.uid);
    UI.osce.examineeId = own ? own.id : '';
  }
  function osceTopics() {
    return ((D.osce && D.osce.topics) || []).slice().sort((a, b) => (a.sort - b.sort) || String(a.title).localeCompare(String(b.title)));
  }
  function osceTopic(id) {
    return osceTopics().find((t) => t.id === id) || null;
  }
  function osceStations(topicId) {
    return ((D.osce && D.osce.stations) || []).filter((s) => s.topicId === topicId).slice().sort((a, b) => String(a.stationCode || a.title).localeCompare(String(b.stationCode || b.title), undefined, { numeric: true }));
  }
  function osceStation(id) {
    return ((D.osce && D.osce.stations) || []).find((s) => s.id === id) || null;
  }
  function osceAttempts(examineeId, stationId) {
    return ((D.osce && D.osce.attempts) || []).filter((a) => a.examineeId === examineeId && (!stationId || a.stationId === stationId))
      .slice().sort((a, b) => String(a.at).localeCompare(String(b.at)));
  }
  function osceScoreText(n) {
    if (n == null || n === '' || Number.isNaN(Number(n))) return '—';
    const x = Math.round(Number(n) * 100) / 100;
    return (x % 1 === 0 ? String(x) : x.toFixed(2)) + '/100';
  }
  function osceStationStats(examineeId, stationId) {
    const rows = osceAttempts(examineeId, stationId);
    if (!rows.length) return { done: false, last: null, high: null };
    let high = rows[0].total;
    rows.forEach((r) => { if (Number(r.total) > high) high = Number(r.total); });
    return { done: true, last: rows[rows.length - 1].total, high };
  }
  function osceSuggestions() {
    return ((D.osce && D.osce.suggestions) || []);
  }
  function osceSuggestionCount(stationId) {
    return osceSuggestions().filter((row) => row.stationId === stationId).length;
  }
  function osceSuggestOpts(station) {
    const id = station && station.id;
    return {
      suggest: !!id,
      stationId: id || '',
      suggestions: osceSuggestions().filter((row) => row.stationId === id),
      canModerate: isAdmin(),
    };
  }
  function openOsceSuggest(stationId, targetType, targetId) {
    const who = osceExaminee();
    if (!who) {
      toast('Choose the examinee first. The suggestion is saved under that name.', true);
      return;
    }
    openModal('Suggest an Answer', `<p class="small" style="margin:0">This is saved as <b>${esc(who.displayName)}</b>.</p><div class="field"><label for="f-answer">Suggested answer</label><textarea id="f-answer" name="answer" required></textarea></div><div class="field"><label for="f-comment">Comment, if you want to say why</label><textarea id="f-comment" name="comment"></textarea></div>`, {
      submitLabel: 'Save suggestion',
      onSubmit: async (v) => {
        if (!v.answer) throw new Error('Write the suggested answer.');
        await S.addOsceSuggestion({
          stationId,
          targetType,
          targetId: targetId || '',
          examineeId: who.id,
          suggestedAnswer: v.answer,
          comment: v.comment || '',
        });
        return 'Suggestion saved';
      },
    });
  }
  function osceSourcePill(source) {
    return source === 'ai_bonus' ? '<span class="pill approved">Bonus station</span>' : '<span class="pill neutral">Original file station</span>';
  }
  function osceAccountLabel(userId) {
    if (!userId) return 'Not linked';
    const a = (D.accounts || []).find((x) => x.user_id === userId);
    if (!a) return 'Linked account';
    const person = a.member_id && MI[a.member_id] ? MI[a.member_id].name : '';
    const wait = a.role === 'pending' ? ' · waiting' : '';
    return (a.email || 'Account') + (person ? ' · ' + person : '') + wait;
  }
  function osceSwitcher() {
    const who = osceExaminee();
    if (!who) return '';
    const change = ME.role === 'trainee' ? '' : btn('osce-clear', 'Change', '', 'sm');
    return `<div class="strip osce-switch"><span class="small muted">Examinee</span><b>${esc(who.displayName)}</b>${change}</div>`;
  }
  function osceAdminTools() {
    if (!isAdmin()) return '';
    return `${btn('osce-people', 'Examinees')}${btn('osce-timer', 'Timer')}${btn('osce-import', 'Import stations')}`;
  }
  function oscePickList() {
    const rows = osceExaminees();
    if (!rows.length) return emptyBox('No examinee yet', isAdmin() ? 'Add one under Examinees. Access stays off until you turn it on.' : 'Your OSCE profile is not linked yet.');
    return `<div class="list">${rows.map((r) => `<button type="button" class="item task" data-act="osce-pick" data-id="${esc(r.id)}"><span class="main"><b>${esc(r.displayName)}</b><span class="small">${esc(r.hasOsceAccess ? 'Access on' : 'Access off')}${isAdmin() && r.email ? ' · ' + esc(r.email) : ''}</span></span></button>`).join('')}</div>`;
  }
  function osceContent() {
    if (!window.OsceContent) throw new Error('The OSCE content script did not load.');
    return window.OsceContent;
  }
  function osceItem(item, i) {
    const row = osceContent().itemView(item, i);
    return {
      id: row.id,
      category: row.category,
      label: row.label,
      answer: row.answer,
      weight: row.weight == null ? '' : row.weight,
      critical: row.critical,
      qaId: row.qaId,
    };
  }
  function osceParse(text, sourceFile) {
    return osceContent().parse(text, { sourceFile: sourceFile || '' });
  }
  function openOsceRoute(kind, stationId) {
    UI.page = kind === 'results' ? 'results' : 'osce';
    shutMenu();
    UI.navGroup = 'Learning';
    if (kind === 'simulation') kind = 'simulate';
    if (kind === 'revision' || kind === 'simulate') {
      UI.osce.view = kind;
      UI.osce.stationId = stationId;
      UI.osce.answers = kind === 'revision';
      UI.osce.sim = null;
      if (kind === 'simulate' && !UI.osce.role) UI.osce.role = isAdmin() ? 'examiner' : 'examinee';
    } else {
      UI.osce.view = 'hub';
      UI.osce.sim = null;
    }
    if (kind === 'simulate') osceWriteSimUrl();
    else {
      const hash = kind === 'revision' ? '#osce/station/' + encodeURIComponent(stationId) + '/revision' : '#' + UI.page;
      try { history.replaceState(null, '', hash); } catch { /* ignore */ }
    }
    LS.set('page', UI.page);
    render();
    window.scrollTo(0, 0);
  }
  function openOsceResult(attemptId) {
    if (!attemptId) return;
    const attempt = ((D.osce && D.osce.attempts) || []).find((a) => a.id === attemptId);
    if (attempt) UI.osce.examineeId = attempt.examineeId;
    UI.page = 'results';
    shutMenu();
    UI.navGroup = 'Learning';
    UI.osce.view = 'result';
    UI.osce.attemptId = attemptId;
    UI.osce.sim = null;
    try { history.replaceState(null, '', '#osce/result/' + encodeURIComponent(attemptId)); } catch { /* ignore */ }
    LS.set('page', 'results');
    render();
    window.scrollTo(0, 0);
  }
  function readLocationRoute() {
    const hash = (location.hash || '').replace(/^#\/?/, '');
    if (hash) { try { return decodeURIComponent(hash.split('?')[0]); } catch { return hash.split('?')[0]; } }
    const q = new URLSearchParams(location.search).get('page') || '';
    if (q) return q;
    const path = String(location.pathname || '').replace(/\/index\.html$/, '');
    const nested = path.match(/\/osce\/station\/([^/]+)\/(revision|simulation|simulate)\/?$/);
    if (nested) return 'osce/station/' + decodeURIComponent(nested[1]) + '/' + (nested[2] === 'simulation' ? 'simulate' : nested[2]);
    const one = path.match(/\/osce\/result\/([^/]+)\/?$/);
    if (one) return 'osce/result/' + decodeURIComponent(one[1]);
    const many = path.match(/\/results\/([^/]+)\/?$/);
    if (many) return 'results/' + decodeURIComponent(many[1]);
    if (/\/osce\/?$/.test(path)) return 'osce';
    if (/\/results\/?$/.test(path)) return 'results';
    if (/\/soe-self-training\/?$/.test(path)) return 'soe-self-training';
    return '';
  }
  function applyRoute(raw) {
    const parts = String(raw || '').split('/').filter(Boolean);
    if (parts[0] && MOVED_PAGES.indexOf(parts[0]) >= 0) {
      deptForward(parts[0]);
      return false;
    }
    if (parts[3] === 'simulation') parts[3] = 'simulate';
    if (parts[0] === 'osce' && parts[1] === 'station' && parts[2] && (parts[3] === 'revision' || parts[3] === 'simulate')) {
      UI.page = 'osce';
      UI.osce.view = parts[3];
      UI.osce.stationId = parts[2];
      UI.osce.answers = parts[3] === 'revision';
      UI.osce.sim = null;
      UI.osce.attemptId = '';
      if (parts[3] === 'simulate') osceReadSimParams();
      return true;
    }
    if ((parts[0] === 'osce' && parts[1] === 'result' && parts[2]) || (parts[0] === 'results' && parts[1])) {
      UI.page = 'results';
      UI.osce.view = 'result';
      UI.osce.attemptId = parts[0] === 'osce' ? parts[2] : parts[1];
      UI.osce.sim = null;
      return true;
    }
    if (parts.length === 1 && (parts[0] === 'osce' || parts[0] === 'results' || PAGES.indexOf(parts[0]) >= 0)) {
      UI.page = parts[0];
      if (parts[0] === 'osce' || parts[0] === 'results') {
        UI.osce.view = 'hub';
        UI.osce.sim = null;
        UI.osce.attemptId = '';
      }
      return true;
    }
    return false;
  }
  function openOscePeople(editId) {
    if (!isAdmin()) return;
    const edit = editId ? osceExaminees().find((r) => r.id === editId) : null;
    const opts = (D.accounts || []).filter((a) => a.user_id && a.email).slice()
      .sort((a, b) => String(a.email).localeCompare(String(b.email)))
      .map((a) => [a.user_id, osceAccountLabel(a.user_id)]);
    const list = osceExaminees().map((r) => `<div class="item"><div class="main"><b>${esc(r.displayName)}</b><span class="small">${esc(osceAccountLabel(r.userId))}${r.email ? ' · ' + esc(r.email) : ''}</span></div><div class="side"><span class="pill ${r.hasOsceAccess ? 'approved' : 'info'}">${r.hasOsceAccess ? 'Access on' : 'Access off'}</span>${btn('osce-access', r.hasOsceAccess ? 'Turn off' : 'Turn on', `data-id="${esc(r.id)}" data-on="${r.hasOsceAccess ? '1' : '0'}"`, 'sm ghost')}${btn('osce-edit', 'Edit', `data-id="${esc(r.id)}"`, 'sm ghost')}</div></div>`).join('');
    openModal(edit ? 'Edit examinee' : 'Examinees', [
      list || '<p class="muted" style="margin:0">No examinees yet.</p>',
      F.hidden('examineeId', edit ? edit.id : ''),
      F.text('displayName', 'Name', edit ? edit.displayName : '', { req: true }),
      F.text('email', 'Email (optional)', edit ? edit.email : ''),
      F.select('userId', 'Website account', opts, edit ? edit.userId : '', { blank: 'Not linked' }),
      F.check('access', 'This person can open OSCE Prep and OSCE Results', !!(edit && edit.hasOsceAccess)),
    ].join(''), {
      wide: true,
      intro: 'Access starts off. Turn it on only for the people who should see these pages.',
      submitLabel: edit ? 'Save' : 'Add examinee',
      onSubmit: async (v) => {
        const name = String(v.displayName || '').trim();
        if (!name || name.length > 80) throw new Error('Write the examinee name.');
        await S.saveOsceExaminee({
          id: v.examineeId || '',
          displayName: name,
          email: v.email || '',
          userId: v.userId || '',
          hasOsceAccess: v.access === '1',
        });
        reopenOsce = 'people';
        return v.examineeId ? 'Saved' : 'Examinee added. Access is off until you turn it on.';
      },
    });
  }
  function openOsceTimer() {
    if (!isAdmin()) return;
    openModal('OSCE timer', [
      F.text('prep', 'Preparation (minutes)', osceMinutes(oscePrepSeconds(), 2), { req: true, inputmode: 'decimal' }),
      F.text('station', 'Station (minutes)', osceMinutes(osceStationSeconds(), 15), { inputmode: 'decimal', hint: 'Leave this blank, or type something that is not a station length, and the station stays 15 minutes.' }),
    ].join(''), {
      intro: 'The station time you save here is used on every browser: the countdown, the start button, and the preview. Leave the station time blank, or enter a value that is not a real length, and it becomes 15 minutes. Revision pages still show the curriculum time.',
      submitLabel: 'Save timer',
      onSubmit: async (v) => {
        const prepMin = Number(v.prep);
        if (!prepMin || prepMin < 0.5 || prepMin > 60) throw new Error('Preparation must be between half a minute and 60 minutes.');
        const stationSeconds = chosenStationSeconds(v.station);
        await S.saveOsceSettings(Math.round(prepMin * 60), stationSeconds);
        if (UI.osce && UI.osce.live && UI.osce.live.phase !== 'station' && UI.osce.live.phase !== 'completed') {
          UI.osce.live = Object.assign({}, UI.osce.live, { stationSeconds });
        }
        const minutes = osceShortMinutes(stationSeconds);
        return minutes === '15' && !(window.OsceContent && window.OsceContent.minutesToStationSeconds(v.station))
          ? 'Station time set to 15 minutes'
          : 'Timer saved. The station is ' + minutes + ' minutes.';
      },
    });
  }
  async function commitStationSeconds(rawMinutes) {
    const live = UI.osce && UI.osce.live;
    if (!osceExaminer() || !live || live.phase === 'completed') return;
    const seconds = chosenStationSeconds(rawMinutes);
    const patch = { stationSeconds: seconds };
    const restart = live.phase === 'station' && (live.timerStatus === 'running' || live.timerStatus === 'expired_overtime');
    if (restart) {
      patch.timerStatus = 'running';
      patch.phaseStartedAt = new Date().toISOString();
      patch.remainingSeconds = seconds;
    }
    const saved = await S.updateOsceSession(live.id, patch);
    if (!UI.osce || !UI.osce.live || UI.osce.live.id !== live.id) return;
    UI.osce.live = Object.assign({}, UI.osce.live, patch, saved || {});
    if (restart) UI.osce.expireSent = false;
    osceRememberDuration(live.id, seconds);
    closeModal();
    scheduleRender();
  }
  function openOsceImport() {
    if (!isAdmin()) return;
    openModal('Import stations', `<div class="field"><label for="f-json-file">Station file</label><input id="f-json-file" name="jsonFile" type="file" accept="application/json,.json"><span class="hint">A dataset file with topics and stations, or the older file that nests stations inside each topic. The same station id is updated. Points without a question id are kept.</span></div><div class="field"><label for="f-json">Or paste JSON</label><textarea id="f-json" name="json" placeholder='{"schema_version":"1.0","topics":[{"topic_id":"mood","title":"Mood","order":1}],"stations":[{"station_id":"MOOD-01","topic_id":"mood","title":"Low mood","source":"original_file","examinee_instructions":"…","questions_and_answers":[{"examiner_script":"…","model_answer":"…"}],"scoring_checklist":[{"item_id":"1","prompt_label":"…","detailed_model_answer":"…","weight":5,"is_critical":false}],"revision_notes":{"pearls":["…"]}}]}'></textarea></div>`, {
      wide: true,
      submitLabel: 'Import',
      onSubmit: async (v) => {
        const file = document.getElementById('f-json-file');
        let text = v.json || '';
        let sourceFile = '';
        if (file && file.files && file.files[0]) {
          sourceFile = file.files[0].name || '';
          text = await file.files[0].text();
        }
        if (!String(text).trim()) throw new Error('Choose a JSON file or paste the station JSON.');
        const bundles = osceParse(text, sourceFile);
        const c = await S.importOsce(bundles);
        const bits = [];
        if (c.addedTopics) bits.push(c.addedTopics + (c.addedTopics === 1 ? ' topic added' : ' topics added'));
        if (c.updatedTopics) bits.push(c.updatedTopics + (c.updatedTopics === 1 ? ' topic updated' : ' topics updated'));
        if (c.addedStations) bits.push(c.addedStations + (c.addedStations === 1 ? ' station added' : ' stations added'));
        if (c.updatedStations) bits.push(c.updatedStations + (c.updatedStations === 1 ? ' station updated' : ' stations updated'));
        return bits.length ? bits.join(', ') : 'Nothing new to import';
      },
    });
  }
  function pageOsceHub() {
    const o = D.osce || {};
    let body = head('OSCE Prep', '', osceAdminTools());
    if (o.error) body += trouble(o.error);
    if (o.suggestionsError) body += trouble(o.suggestionsError);
    if (!o.ready) return body + '<p class="muted">Loading OSCE…</p>';
    if (!osceExaminee()) {
      if (ME.role === 'trainee') return body + emptyBox('Your OSCE profile is not ready yet', 'The admin turns OSCE on for this account.');
      return body + '<section class="panel"><h2>Choose the examinee</h2>' + oscePickList() + '</section>';
    }
    body += osceSwitcher();
    const topic = osceTopic(UI.osce.topicId);
    if (!topic) {
      const topics = osceTopics();
      if (!topics.length) return body + emptyBox('No topics yet', isAdmin() ? 'Import a station batch to begin.' : '');
      const current = topics.filter((t) => !t.collectionTitle);
      const groups = [];
      topics.forEach((t) => {
        if (!t.collectionTitle) return;
        let group = groups.find((g) => g.title === t.collectionTitle);
        if (!group) {
          group = { title: t.collectionTitle, topics: [] };
          groups.push(group);
        }
        group.topics.push(t);
      });
      const topicButton = (t) => {
        const who = osceExaminee();
        const stations = osceStations(t.id);
        const done = stations.filter((s) => osceStationStats(who.id, s.id).done).length;
        const pct = stations.length ? Math.round((done / stations.length) * 100) : 0;
        const prefix = t.prefix ? `<span class="pill outline mono">${esc(t.prefix)}</span>` : '';
        return `<button type="button" class="item task osce-topic" data-act="osce-topic" data-id="${esc(t.id)}"><span class="main"><span class="osce-topic-title">${prefix}<b>${esc(t.title)}</b></span><span class="osce-topic-progress"><span class="osce-bar" aria-hidden="true"><i style="width:${pct}%"></i></span><span class="small muted">${done} of ${stations.length} done · ${pct}%</span></span></span><span class="chev" aria-hidden="true">›</span></button>`;
      };
      if (current.length) body += `<h2 class="sub-h">Topics <span class="small muted">${current.length} topics</span></h2><div class="osce-topics">${current.map(topicButton).join('')}</div>`;
      groups.forEach((group) => {
        body += `<section class="panel"><h2>${esc(group.title)} <span class="small muted">${group.topics.length} topics</span></h2><div class="osce-topics">${group.topics.map(topicButton).join('')}</div></section>`;
      });
      return body;
    }
    const who = osceExaminee();
    const stations = osceStations(topic.id);
    body += `<div class="osce-topic-head">${btn('osce-topics', 'All topics', '', 'sm link')}<h2>${esc(topic.title)} <span class="pill outline">${stations.length} station${stations.length === 1 ? '' : 's'}</span></h2>${topic.description ? `<p class="muted">${esc(topic.description)}</p>` : ''}</div>`;
    if (!stations.length) return body + emptyBox('No stations in this topic', '');
    body += `<div class="grid2">${stations.map((s) => {
      const stats = osceStationStats(who.id, s.id);
      const code = s.stationCode ? `<span class="mono small muted">${esc(s.stationCode)}</span>` : '';
      const ideas = osceSuggestionCount(s.id);
      const idea = ideas ? `<span class="pill pending">💬 ${ideas} Suggested Answer${ideas === 1 ? '' : 's'}</span>` : '';
      const donePill = stats.done ? '<span class="pill approved">Done</span>' : '<span class="pill outline">Not done</span>';
      return `<article class="panel osce-card"><div class="osce-card-top">${code}${donePill}${osceSourcePill(s.source)}${idea}</div><h2>${esc(s.title)}</h2><p class="small muted mono">Last score ${esc(osceScoreText(stats.last))} · Highest ${esc(osceScoreText(stats.high))}</p><div class="osce-card-actions">${btn('osce-revision', 'Revision &amp; Preparation', `data-id="${esc(s.id)}"`, 'sm primary')}${btn('osce-simulation', 'Station Simulation', `data-id="${esc(s.id)}"`, 'sm')}</div></article>`;
    }).join('')}</div>`;
    return body;
  }
  function pageOsceRevision() {
    const station = osceStation(UI.osce.stationId);
    if (!station) return head('OSCE Prep', '') + emptyBox('That station is not on the list', '') + btn('osce-back', 'Back to stations', '', 'sm link');
    let body = head(station.title, '') + `<div class="row">${btn('osce-back', 'Back to stations', '', 'sm link')}${osceSourcePill(station.source)}${btn('osce-answers', UI.osce.answers ? 'Hide model answers' : 'Show model answers', '', 'sm')}</div>`;
    body += osceContent().revisionHtml(station, Object.assign({ showAnswers: !!UI.osce.answers, answersOpen: !!UI.osce.answers }, osceSuggestOpts(station)));
    return body;
  }
  function pageOsceSimulate() {
    const station = osceStation(UI.osce.stationId);
    if (!station) return head('Station simulation', '') + emptyBox('That station is not on the list', '') + btn('osce-back', 'Back to stations', '', 'sm link');
    if (!UI.osce.examineeId) return head(station.title, '') + emptyBox('Choose an examinee first', '') + btn('osce-back', 'Back to stations', '', 'sm link');
    osceBindLive();
    const role = osceRole();
    const examiner = osceExaminer();
    const live = UI.osce.live;
    const prepDur = (live && live.prepSeconds) || oscePrepSeconds();
    const stationDur = (live && live.stationSeconds) || osceStationSeconds();
    const prepLeft = oscePrepLeft(live, prepDur);
    const stationLeft = osceStationLeft(live, stationDur);
    const prepRunning = !!(live && live.phase === 'prep' && live.timerStatus === 'running' && prepLeft > 0);
    const stationRunning = !!(live && live.phase === 'station' && live.timerStatus === 'running' && stationLeft > 0);
    const timeUp = !!(live && live.phase === 'station' && (live.timerStatus === 'expired_overtime' || (live.timerStatus === 'running' && stationLeft <= 0)));
    const done = !!(live && live.phase === 'completed');
    const who = osceExaminee();
    const roleBtn = (name, label) => btn('osce-role', label, `data-role="${name}" aria-pressed="${role === name ? 'true' : 'false'}"`, role === name ? 'primary' : '');
    let body = head(station.title, '') + `<div class="row">${btn('osce-back', 'Back to stations', '', 'sm link')}${osceSourcePill(station.source)}</div>`;
    body += `<div class="strip osce-switch"><span class="small muted">This screen</span><span class="seg">${roleBtn('examiner', 'Examiner')}${roleBtn('examinee', 'Examinee')}</span>${who ? `<b>${esc(who.displayName)}</b>` : ''}</div>`;
    if (UI.osce.liveError) body += `<div class="note bad">${esc(UI.osce.liveError)}</div>`;
    if (!UI.osce.liveReady) return body + '<p class="muted">Opening the station timer…</p>';
    const stationClock = examiner && live && live.phase !== 'completed'
      ? `<button type="button" class="osce-clock" data-act="osce-time" data-osce-clock="station" aria-label="Change the station time">${esc(osceClockText(stationLeft))}</button>`
      : `<div class="osce-clock" data-osce-clock="station" role="timer">${esc(osceClockText(stationLeft))}</div>`;
    const prepNote = prepRunning ? 'Preparation is running.' : (prepLeft === 0 && live && live.phase !== 'idle' ? 'Preparation is finished.' : 'Not started.');
    body += `<section class="panel osce-timers"><div class="grid2"><div class="osce-timer"><div class="small muted"><b>Preparation</b></div><div class="osce-clock" data-osce-clock="prep" role="timer">${esc(osceClockText(prepLeft))}</div><p class="small muted">${prepNote}</p>${examiner && live && live.phase === 'idle' ? btn('osce-start-prep', 'Start ' + osceShortMinutes(prepDur) + 'm Prep', '', 'sm') : ''}</div>`;
    body += `<div class="osce-timer${timeUp ? ' osce-alert' : ''}"><div class="small muted"><b>Station</b></div>${stationClock}`;
    const clickNote = examiner && live && live.phase !== 'completed' ? 'Click the time to change this station.' : '';
    if (timeUp) body += '<div class="osce-timeup">Time Up</div>' + (examiner ? '<p class="small">The station stays open. The result is calculated when you press End Exam &amp; Calculate Result.</p>' : '') + (clickNote ? `<p class="small muted">${clickNote}</p>` : '');
    else {
      const status = stationRunning ? 'The station is running.' : (done ? 'The station is finished.' : 'Not started.');
      body += `<p class="small muted">${status}${clickNote ? ' ' + clickNote : ''}</p>`;
    }
    if (examiner && live && (live.phase === 'idle' || live.phase === 'prep')) body += btn('osce-start-station', 'Start ' + osceShortMinutes(stationDur) + 'm Station', '', 'sm primary');
    body += '</div></div></section>';
    const bits = osceContent().metaBits(station, { prepSeconds: prepDur, stationSeconds: stationDur });
    if (bits.length) body += `<p class="osce-facts">${bits.map((b, i) => `<span class="pill ${i === 0 ? 'outline mono' : 'outline'}">${esc(b)}</span>`).join('')}</p>`;
    body += `<section class="panel osce-scenario"><h2>Scenario</h2><p class="osce-read">${esc(station.instructions)}</p></section>`;
    if (!examiner) {
      body += osceContent().examineeQuestionsHtml(station);
      if (!live) body += '<p class="muted">Waiting for the examiner to open this station.</p>';
      return body;
    }
    if (station.guidance) body += `<section class="panel"><h2>Examiner notes</h2><p class="osce-read">${esc(station.guidance)}</p></section>`;
    body += osceContent().examinerQuestionsHtml(station, UI.osce.reveal || {}, osceSuggestOpts(station));
    const checklist = [].concat(station.checklist || []).map(osceItem);
    body += '<section class="panel"><h2>Scoring sheet</h2><p class="small muted">Full is the whole weight, Partial is half, and Missed is zero. The total is scaled to 100. Click a point to show the model answer.</p>';
    if (!checklist.length) body += '<p class="muted">This station has no scoring points.</p>';
    body += `<div class="list joined osce-score-list">${checklist.map((item, i) => {
      const shown = UI.osce.reveal && UI.osce.reveal[item.id];
      const mark = (UI.osce.marks || {})[item.id] || '';
      const weight = item.weight === '' ? 1 : item.weight;
      const raw = (station.checklist || [])[i] || {};
      const linked = osceContent().linkedAnswerHtml(station, raw);
      const answer = linked || `<div style="white-space:pre-wrap">${esc(item.answer || '—')}</div>`;
      const choice = (status, label) => btn('osce-mark', label, `data-item="${esc(item.id)}" data-status="${status}" aria-pressed="${mark === status ? 'true' : 'false'}"`, mark === status ? 'sm primary' : 'sm');
      return `<div class="osce-item"><div class="osce-item-main"><button type="button" class="linkbtn" data-act="osce-reveal" data-item="${esc(item.id)}">${esc(item.label || 'Point')}</button>${item.critical ? ' <span class="pill rejected">Critical</span>' : ''}<div class="small muted">${item.category ? esc(item.category) + ' · ' : ''}Weight ${esc(String(weight))}${item.qaId ? '' : ' · station-wide'}</div>${shown ? `<div class="ans"><span class="small muted">Right answer</span>${answer}</div>` : ''}${osceContent().suggestionListHtml(osceSuggestOpts(station), 'checklist_item', item.id)}</div>${done ? '' : `<div class="seg osce-mark">${choice('full', 'Full')}${choice('partial', 'Partial')}${choice('missed', 'Missed')}</div>`}</div>`;
    }).join('')}</div>`;
    if (done || UI.osce.result != null) body += `<p><b>Result ${esc(osceScoreText(UI.osce.result))}</b></p>`;
    else if (live && live.phase === 'station') body += btn('osce-end', 'End Exam &amp; Calculate Result', '', 'primary');
    body += osceContent().suggestionListHtml(osceSuggestOpts(station), 'station_general', '');
    body += '</section>';
    return body;
  }
  function pageTrainees() {
    if (!isAdmin()) return '';
    const rows = D.trainees || [];
    const pending = (D.accounts || []).filter((a) => a.role === 'pending' || a.role === 'trainee');
    const openRoster = rows.filter((row) => row.active && !row.userId);
    let body = head('Trainee', 'External trainees. Linking a waiting account gives it the trainee role. It does not add a department name.');
    body += `<form class="panel stack" data-form="trainee-save"><h2>Add a trainee</h2><div class="row"><label class="small">Full name <input class="inp" name="name" required></label><label class="small">Institution or program <input class="inp" name="institution"></label></div><div class="row"><label class="small">Email <input class="inp" name="email" type="email"></label><label class="small">Phone <input class="inp" name="phone"></label></div><label class="small">Notes <input class="inp" name="notes"></label><label class="row"><input type="checkbox" name="active" checked> Active</label><div><button class="btn primary" type="submit">Add trainee</button></div></form>`;
    if (D.traineesError) body += trouble(D.traineesError);
    if (!rows.length && !D.traineesError) body += emptyBox('No trainees yet', 'Add the people who will use OSCE before they create an account.');
    else body += `<div class="list">${rows.map((row) => {
      const account = (D.accounts || []).find((a) => a.user_id === row.userId);
      const linked = row.userId ? (account && account.email) || 'Linked account' : 'Not linked';
      const osceOn = !!(account && ((D.osce && D.osce.examinees) || []).some((e) => e.userId === row.userId && e.hasOsceAccess));
      const mcqOn = !!(account && account.has_mcq_access);
      const toggles = row.userId ? `<div class="row">${btn('trainee-osce', osceOn ? 'Turn OSCE off' : 'Turn OSCE on', `data-uid="${esc(row.userId)}" data-on="${osceOn ? '0' : '1'}" data-mcq="${mcqOn ? '1' : '0'}"`, 'sm')}${btn('trainee-mcq', mcqOn ? 'Turn MCQ off' : 'Turn MCQ on', `data-uid="${esc(row.userId)}" data-on="${mcqOn ? '0' : '1'}" data-osce="${osceOn ? '1' : '0'}"`, 'sm ghost')}</div>` : '';
      return `<article class="item"><div class="main"><b>${esc(row.name)}</b><span class="small">${esc(row.institution || 'No institution')}${row.email ? ' · ' + esc(row.email) : ''}${row.phone ? ' · ' + esc(row.phone) : ''}</span><span class="small">${row.active ? 'Active' : 'Inactive'} · ${esc(linked)}</span>${row.notes ? `<span class="small">${esc(row.notes)}</span>` : ''}${toggles}</div><div class="side">${row.userId ? btn('trainee-unlink', 'Unlink', `data-id="${esc(row.id)}"`, 'sm ghost') : ''}${btn('trainee-edit', 'Edit', `data-id="${esc(row.id)}"`, 'sm ghost')}${btn('trainee-del', 'Remove', `data-id="${esc(row.id)}"`, 'sm danger')}</div></article>`;
    }).join('')}</div>`;
    body += '<section class="panel"><h2>Waiting accounts</h2><p class="small muted">Assign a waiting account to a trainee on the roster. That account becomes a trainee and is no longer asked for a department name.</p>';
    const waiting = pending.filter((a) => a.role === 'pending');
    if (!waiting.length) body += '<p class="muted">No waiting account.</p>';
    else body += waiting.map((a) => `<form class="row" data-form="trainee-link" data-uid="${esc(a.user_id)}"><b class="small">${esc(a.email || 'Account')}</b><span class="small">${a.requested_as === 'trainee' ? 'Asked to be a trainee' : 'Waiting'}</span><select class="inp" name="traineeId"><option value="">Choose a trainee…</option>${openRoster.map((row) => `<option value="${esc(row.id)}">${esc(row.name)}</option>`).join('')}</select><button class="btn sm primary" type="submit">Assign</button></form>`).join('');
    body += '</section>';
    return body;
  }
  function mcqState() {
    if (!UI.mcq) UI.mcq = { form: 'ai_version', bucket: 'unanswered', topic: '', batch: '', index: 0, view: 'practice', revealed: false, examineeId: '' };
    if (!Object.prototype.hasOwnProperty.call(UI.mcq, 'batchId')) UI.mcq.batchId = '';
    if (!Object.prototype.hasOwnProperty.call(UI.mcq, 'proposed')) UI.mcq.proposed = false;
    if (!Object.prototype.hasOwnProperty.call(UI.mcq, 'version')) UI.mcq.version = 'original';
    if (!Object.prototype.hasOwnProperty.call(UI.mcq, 'pTopic')) UI.mcq.pTopic = '';
    if (!Object.prototype.hasOwnProperty.call(UI.mcq, 'sfSet')) UI.mcq.sfSet = '';
    if (!Object.prototype.hasOwnProperty.call(UI.mcq, 'sfTopic')) UI.mcq.sfTopic = '';
    if (!Object.prototype.hasOwnProperty.call(UI.mcq, 'mode')) {
      let mode = 'practice';
      try { mode = sessionStorage.getItem('kkuh-mcq-mode') === 'exam' ? 'exam' : 'practice'; } catch (e) { /* private mode */ }
      UI.mcq.mode = mode;
    }
    if (!Object.prototype.hasOwnProperty.call(UI.mcq, 'picking')) UI.mcq.picking = false;
    return UI.mcq;
  }
  function mcqPeople() {
    const rows = ((D.mcq && D.mcq.examinees) || []).slice();
    const source = rows.length ? rows : osceExaminees();
    return source.slice().sort((a, b) => String(a.displayName).localeCompare(String(b.displayName)));
  }
  function mcqWho() {
    const state = mcqState();
    if (ME.role !== 'admin') {
      const own = mcqPeople().find((e) => e.userId && e.userId === ME.uid);
      state.examineeId = own ? own.id : '';
      return own || null;
    }
    // An admin with a linked examinee lands on their own profile; Change opens the list.
    if (!state.examineeId && !state.picking) {
      const own = mcqPeople().find((e) => e.userId && e.userId === ME.uid);
      if (own) state.examineeId = own.id;
    }
    return mcqPeople().find((e) => e.id === state.examineeId) || null;
  }
  function mcqQuestions() {
    const state = mcqState();
    return ((D.mcq && D.mcq.questions) || []).filter((q) => {
      if (state.topic && q.topic !== state.topic) return false;
      if (state.batch && q.batch !== state.batch) return false;
      return true;
    }).sort((a, b) => String(a.id).localeCompare(String(b.id), undefined, { numeric: true }));
  }
  function mcqAttempt(questionId) {
    const who = mcqWho();
    const state = mcqState();
    if (!who) return null;
    return ((D.mcq && D.mcq.attempts) || []).find((row) => row.examineeId === who.id && row.questionId === questionId && row.form === state.form) || null;
  }
  function mcqBucket(q) {
    const MC = window.McqContent;
    const attempt = mcqAttempt(q.id);
    if (MC && MC.attemptBucket) return MC.attemptBucket(attempt);
    if (!attempt || (attempt.status !== 'done_right' && attempt.status !== 'wrong_needs_review')) return 'unanswered';
    return attempt.status;
  }
  function mcqFiltered() {
    const state = mcqState();
    const bucket = state.bucket === 'done_right' || state.bucket === 'wrong_needs_review' ? state.bucket : 'unanswered';
    // Keep the question just answered on screen even though its answer moved it out of this list.
    const rows = mcqQuestions().filter((q) => q.id === state.pinnedId || mcqBucket(q) === bucket);
    if (!rows.length || state.index < 0) state.index = 0;
    else if (state.index >= rows.length) state.index = rows.length - 1;
    return rows;
  }
  function mcqCounts(form, questions) {
    const who = mcqWho();
    const MC = window.McqContent;
    const empty = { total: 0, unanswered: 0, doneRight: 0, needsReview: 0 };
    if (!who || !MC || !MC.studyCounts) return empty;
    return MC.studyCounts(questions || mcqQuestions(), (D.mcq && D.mcq.attempts) || [], who.id, form);
  }
  function mcqCountBlock(questions) {
    const state = mcqState();
    const list = questions || mcqQuestions();
    const scope = [];
    if (!questions) {
      if (state.topic) scope.push(state.topic);
      if (state.batch) scope.push(state.batch);
    }
    const where = scope.length ? ' · ' + esc(scope.join(' · ')) : '';
    const line = (form, label) => {
      const c = mcqCounts(form, list);
      return `<tr><th>${esc(label)}</th><td>${c.total}</td><td>${c.unanswered}</td><td>${c.doneRight}</td><td>${c.needsReview}</td></tr>`;
    };
    const headCell = (long, short) => `<th><span class="long">${long}</span><span class="short">${short}</span></th>`;
    return `<table class="mcq-counts"><thead><tr><th>Set${where}</th><th>Total</th>${headCell('Unanswered', 'Left')}${headCell('Done right', 'Right')}${headCell('Needs review', 'Review')}</tr></thead><tbody>${line('word_for_word', 'Word for word')}${line('ai_version', 'AI version')}</tbody></table>`;
  }
  function mcqOptionHtml(option, revealed, correctId, selected) {
    const MC = window.McqContent;
    const mark = revealed && option.option_id === correctId ? ' approved' : '';
    const mine = revealed && option.option_id === selected ? ' info' : '';
    const origin = MC.originLabel(option.option_origin);
    const tags = (mark ? '<span class="pill approved">Right answer</span>' : '') + (mine ? `<span class="pill ${mark ? 'neutral' : 'rejected'}">Your answer</span>` : '');
    return `<label class="item mcq-opt${mark}${mine}"><input type="radio" name="mcq-option" value="${esc(option.option_id)}" ${selected === option.option_id ? 'checked' : ''}><span class="mcq-letter">${esc(option.option_id)}</span><span class="main">${esc(option.text)}</span>${tags}${origin ? `<span class="small muted mcq-origin">${esc(origin)}</span>` : ''}</label>`;
  }
  function mcqFeedback(q) {
    const MC = window.McqContent;
    const key = q.key || {};
    const word = q.word || {};
    let html = '<div class="ans"><div class="small muted"><b>Answer</b></div>';
    html += `<div class="ans-main">${esc(key.file_answer_text || (key.file_answer_missing ? 'No answer recorded in the source file.' : '—'))}</div>`;
    if (word.source_answer_evidence) html += `<div class="small muted">Evidence: ${esc(word.source_answer_evidence)}</div>`;
    if (q.ai && q.ai.explanation) html += `<div class="ans-expl">${esc(q.ai.explanation)}</div>`;
    else html += '<div class="small muted">No explanation in the source.</div>';
    const note = MC.confidenceNote(q);
    if (note) html += `<div class="small muted">Confidence: ${esc(note)}</div>`;
    html += '</div>';
    if (MC.flagged(q)) {
      const suggested = key.ai_suggested_option_id ? `${key.ai_suggested_option_id} — ${key.ai_suggested_answer_text || key.ai_correct_option_id}` : (key.ai_correct_option_id || '');
      html += `<div class="note warn"><b>AI answer flag</b><div class="small">File answer: ${esc(key.file_answer_text || 'Missing in the file')}</div><div class="small">AI suggested answer: ${esc(suggested)}</div>${key.ai_flag_explanation ? `<div>${esc(key.ai_flag_explanation)}</div>` : ''}</div>`;
    }
    return html;
  }
  function mcqReviewsHtml(questionId) {
    const rows = ((D.mcq && D.mcq.reviews) || []).filter((row) => row.questionId === questionId);
    if (!rows.length) return '<p class="small muted">No friend comments on this question yet.</p>';
    return rows.map((row) => `<div class="ans"><div class="small muted">Reviewed by ${esc(row.authorName)} · ${esc(row.form === 'ai_version' ? 'AI version' : 'Word for word')}</div>${row.suggestedOption || row.suggestedText ? `<div class="small">Suggested answer: ${esc([row.suggestedOption, row.suggestedText].filter(Boolean).join(' — '))}</div>` : ''}<div>${esc(row.comment)}</div>${isAdmin() ? btn('mcq-review-del', 'Remove', `data-id="${esc(row.id)}"`, 'sm ghost') : ''}</div>`).join('');
  }
  function alameeraPack() {
    return D.alameera || { ready: false, batches: [], attempts: [], saveNotice: '', error: '' };
  }
  function alameeraCurrent() {
    const rows = alameeraPack().batches || [];
    if (!rows.length) return null;
    const state = mcqState();
    return rows.find((row) => row.meta && row.meta.batch_id === state.batchId) || rows[0];
  }
  function alameeraQuestions() {
    const cur = alameeraCurrent();
    return (cur && cur.batch && cur.batch.questions) || [];
  }
  function alameeraFiltered() {
    const state = mcqState();
    const AC = window.AlameeraContent;
    const who = mcqWho();
    const questions = alameeraQuestions();
    if (!AC || !who) return [];
    const bucket = state.bucket === 'done_right' || state.bucket === 'wrong_needs_review' || state.bucket === 'unverified' ? state.bucket : 'unanswered';
    const rows = questions.filter((q) => q.id === state.pinnedId || AC.attemptBucket(q, AC.findAttempt(alameeraPack().attempts || [], who.id, q.id)) === bucket);
    if (!rows.length || state.index < 0) state.index = 0;
    else if (state.index >= rows.length) state.index = rows.length - 1;
    return rows;
  }
  function alameeraCounts() {
    const AC = window.AlameeraContent;
    const who = mcqWho();
    if (!AC || !who) return { total: 0, unanswered: 0, doneRight: 0, needsReview: 0, unverified: 0 };
    return AC.studyCounts(alameeraQuestions(), alameeraPack().attempts || [], who.id);
  }
  function alameeraCountLine(batch) {
    const c = alameeraCounts();
    const label = (batch && batch.meta && batch.meta.label) || 'Batch';
    return `<div class="mcq-counts"><div class="small"><b>Alameera work · ${esc(label)}</b>: ${c.total} total · ${c.unanswered} unanswered · ${c.doneRight} done right · ${c.needsReview} needs review · ${c.unverified} unverified</div></div>`;
  }
  function alameeraOptionHtml(option, revealed, correctId, selected) {
    const AC = window.AlameeraContent;
    const mark = revealed && option.option_id === correctId ? ' approved' : '';
    const mine = revealed && option.option_id === selected ? ' info' : '';
    return `<label class="item${mark}${mine}"><input type="radio" name="mcq-option" value="${esc(option.option_id)}" ${selected === option.option_id ? 'checked' : ''}><span class="main"><b>${esc(option.option_id)}. ${esc(AC.joinWrapped(option.text))}</b></span></label>`;
  }
  function alameeraNotesHtml(batch) {
    const notes = (batch && batch.batch && batch.batch.notes) || [];
    if (!notes.length) return '';
    const blocks = notes.map((note) => {
      let inner = '';
      if (note.intro) inner += `<div class="alameera-pre">${esc(note.intro)}</div>`;
      if (note.text) inner += `<div class="alameera-pre">${esc(note.text)}</div>`;
      if (note.note) inner += `<div class="alameera-pre">${esc(note.note)}</div>`;
      if (note.table && note.table.columns && note.table.rows) {
        const cols = note.table.columns;
        inner += '<div class="tw"><table class="osce-table"><thead><tr>' + cols.map((col) => `<th>${esc(col.label || col.key || '')}</th>`).join('') + '</tr></thead><tbody>';
        note.table.rows.forEach((row) => {
          inner += '<tr>' + cols.map((_, i) => `<td class="alameera-pre">${esc(row[i] == null ? '' : row[i])}</td>`).join('') + '</tr>';
        });
        inner += '</tbody></table></div>';
      }
      const pages = (note.pdf_pages || []).length ? ' · pages ' + note.pdf_pages.join(', ') : '';
      return `<details class="alameera-note"><summary>${esc(note.heading || note.id || 'Note')}${pages ? `<span class="small muted">${esc(pages)}</span>` : ''}</summary>${inner}</details>`;
    }).join('');
    return `<section class="panel"><h2>Batch notes</h2>${blocks}</section>`;
  }
  function alameeraQuestionHtml(q) {
    const AC = window.AlameeraContent;
    const state = mcqState();
    const attempt = AC.findAttempt(alameeraPack().attempts || [], (mcqWho() || {}).id, q.id);
    const scored = AC.canMark(q);
    const revealed = scored && (!!state.revealed || !!attempt);
    const place = AC.studyPlace(alameeraQuestions(), q.id);
    const progress = place.number ? ('Question ' + place.number + ' of ' + place.total) : '';
    let body = `<section class="panel"><p class="small muted">${esc(progress)}${place.sourceId ? ' · ' + esc(place.sourceId) : ''}</p>`;
    (q.stem_labels || []).forEach((label) => { body += `<div class="small muted">${esc(label)}</div>`; });
    body += `<h2 style="margin-top:4px">${esc(AC.joinWrapped(q.stem))}</h2>`;
    (q.stem_notes || []).forEach((line) => { body += `<p class="small muted">${esc(line)}</p>`; });
    AC.flagNotes(q.flags).forEach((note) => { body += `<p class="small muted">${esc(note)}</p>`; });
    if (!scored) body += '<span class="pill pending">Answer unverified</span>';
    const options = q.options || [];
    if (scored) {
      const correctId = revealed ? (q.answer.option_id || '') : '';
      body += `<div class="list" style="margin-top:8px">${options.map((option) => alameeraOptionHtml(option, revealed, correctId, attempt && attempt.selected)).join('')}</div>`;
      if (revealed) body += AC.scoredRevealHtml(q);
      body += btn('alameera-check', revealed ? 'Check again' : 'Check answer', '', revealed ? 'ghost' : '');
    } else {
      if (options.length) body += `<div class="list" style="margin-top:8px">${options.map((option) => `<div class="item"><div class="main"><b>${esc(option.option_id)}. ${esc(AC.joinWrapped(option.text))}</b></div></div>`).join('')}</div>`;
      if (state.proposed) body += AC.proposedHtml(q);
      else body += btn('alameera-show', 'Show proposed answer');
    }
    body += `<div class="row" style="margin-top:8px">${btn('alameera-step', 'Previous', 'data-step="-1"', 'ghost')}${btn('alameera-step', 'Next question', 'data-step="1"')}</div></section>`;
    return body;
  }
  function alameeraResults(who) {
    const pack = alameeraPack();
    const AC = window.AlameeraContent;
    if (!AC) return emptyBox('Alameera work could not be loaded', 'Reload the page.');
    const blocks = (pack.batches || []).map((row) => {
      const label = (row.meta && row.meta.label) || 'Batch';
      if (!row.batch) return `<section class="panel"><h2>${esc(label)}</h2><p class="small">${esc(row.error || 'This batch could not be loaded.')}</p></section>`;
      const c = AC.studyCounts(row.batch.questions || [], pack.attempts || [], who.id);
      const done = c.doneRight + c.needsReview;
      const accuracy = done ? Math.round((c.doneRight / done) * 100) : 0;
      return `<section class="panel"><h2>${esc(label)}</h2><p class="small">${esc((row.meta && row.meta.title) || '')}</p><p>${c.doneRight} done right · ${c.needsReview} needs review · ${accuracy}% of marked answers · ${c.unverified} unverified, not scored</p></section>`;
    }).join('');
    return blocks || emptyBox('No batch yet', 'A batch appears here after it is added to the index.');
  }
  function alameeraBody(who) {
    if (S.ensureAlameera) S.ensureAlameera();
    const pack = alameeraPack();
    if (!pack.ready) return '<p class="muted">Loading Alameera work…</p>';
    const state = mcqState();
    if (state.view === 'results') return alameeraResults(who);
    if (state.view === 'friends') return emptyBox('Reviewed by a friend stays with the other two categories', 'Alameera work does not take friend comments.');
    const cur = alameeraCurrent();
    let body = '';
    if (pack.error) body += trouble(pack.error);
    if (pack.saveNotice) body += `<p class="small muted alameera-save-notice">${esc(pack.saveNotice)}</p>`;
    body += `<div class="row">${(pack.batches || []).map((row) => {
      const id = (row.meta && row.meta.batch_id) || '';
      const on = cur && cur.meta && cur.meta.batch_id === id;
      return btn('alameera-batch', esc((row.meta && row.meta.label) || 'Batch'), `data-id="${esc(id)}"`, on ? 'primary' : 'ghost');
    }).join('')}</div>`;
    if (!cur || !cur.batch) return body + emptyBox('This batch could not be opened', (cur && cur.error) || 'Try again in a moment.');
    if (cur.meta && cur.meta.title) body += `<p class="small muted">${esc(cur.meta.title)}</p>`;
    body += alameeraCountLine(cur);
    const counts = alameeraCounts();
    body += `<div class="row">${btn('mcq-bucket', 'Unanswered (' + counts.unanswered + ')', 'data-bucket="unanswered"', state.bucket === 'unanswered' ? 'primary' : 'ghost')}${btn('mcq-bucket', 'Done right (' + counts.doneRight + ')', 'data-bucket="done_right"', state.bucket === 'done_right' ? 'primary' : 'ghost')}${btn('mcq-bucket', 'Needs review (' + counts.needsReview + ')', 'data-bucket="wrong_needs_review"', state.bucket === 'wrong_needs_review' ? 'primary' : 'ghost')}${btn('mcq-bucket', 'Answer unverified (' + counts.unverified + ')', 'data-bucket="unverified"', state.bucket === 'unverified' ? 'primary' : 'ghost')}</div>`;
    body += alameeraNotesHtml(cur);
    const rows = alameeraFiltered();
    if (!rows.length) return body + emptyBox('No questions in this list', 'Try another status.');
    const q = rows[Math.min(state.index, rows.length - 1)] || rows[0];
    return body + alameeraQuestionHtml(q);
  }
  function perplexityModule() { return window.PerplexityContent; }
  function perplexityBank() {
    const bank = S.perplexityBank || { versions: {}, attempts: [] };
    if (!bank.versions) bank.versions = {};
    return bank;
  }
  function perplexityVersion(version) {
    return perplexityBank().versions[version] || { ready: false, error: '', doc: null };
  }
  function perplexityQuestions(version) {
    const held = perplexityVersion(version);
    return (held.doc && held.doc.questions) || [];
  }
  function perplexityDisclaimer(version) {
    const doc = perplexityVersion(version).doc;
    return (doc && doc.metadata && doc.metadata.review_disclaimer) || '';
  }
  function perplexityCountLine(version, label) {
    const PC = perplexityModule();
    const held = perplexityVersion(version);
    if (!held.ready) return 'Perplexity work · ' + label + ': open ' + label + ' to load this count';
    if (held.error) return 'Perplexity work · ' + label + ': ' + held.error;
    const who = mcqWho();
    const counts = PC.studyCounts(perplexityQuestions(version), perplexityBank().attempts, who ? who.id : '', version);
    return 'Perplexity work · ' + label + ': ' + counts.total + ' total · ' + counts.unanswered + ' unanswered · ' + counts.doneRight + ' done right · ' + counts.needsReview + ' needs review · ' + counts.notScored + ' not scored';
  }
  const perplexityGuard = {};
  function requestPerplexity(version) {
    if (perplexityGuard[version]) return perplexityGuard[version];
    if (typeof S.ensurePerplexity !== 'function') {
      perplexityGuard[version] = 'Perplexity work could not be loaded.';
      return perplexityGuard[version];
    }
    try {
      const job = S.ensurePerplexity(version);
      if (job && typeof job.catch === 'function') {
        job.catch(function (err) {
          if (perplexityVersion(version).ready || perplexityGuard[version]) return;
          perplexityGuard[version] = (err && err.message) || 'Perplexity work could not be loaded.';
          render();
        });
      }
    } catch (e) {
      perplexityGuard[version] = (e && e.message) || 'Perplexity work could not be loaded.';
    }
    return perplexityGuard[version] || '';
  }
  function requestPerplexityMarks() {
    if (perplexityGuard.marks || typeof S.ensurePerplexityMarks !== 'function') return;
    try {
      const job = S.ensurePerplexityMarks();
      if (job && typeof job.catch === 'function') {
        job.catch(function (err) {
          if (perplexityBank().attemptsReady || perplexityGuard.marks) return;
          perplexityGuard.marks = (err && err.message) || 'Saved marks could not be loaded.';
          render();
        });
      }
    } catch (e) {
      perplexityGuard.marks = (e && e.message) || 'Saved marks could not be loaded.';
    }
  }
  function perplexityProgressLine(version, label) {
    const PC = perplexityModule();
    const held = perplexityVersion(version);
    const bank = perplexityBank();
    const who = mcqWho();
    const id = who ? who.id : '';
    let counts = null;
    if (PC && held.ready && held.doc) counts = PC.studyCounts(held.doc.questions || [], bank.attempts || [], id, version);
    else if (PC && bank.attemptsReady) counts = PC.countsFromMarks(bank.attempts || [], id, version);
    if (counts) {
      return 'Perplexity work · ' + label + ': ' + counts.total + ' total · ' + counts.unanswered + ' unanswered · ' + counts.doneRight + ' done right · ' + counts.needsReview + ' needs review · ' + counts.notScored + ' not scored';
    }
    if (held.ready && held.error) return 'Perplexity work · ' + label + ': ' + held.error;
    if (perplexityGuard.marks) return 'Perplexity work · ' + label + ': ' + perplexityGuard.marks;
    if (typeof S.ensurePerplexityMarks === 'function') return 'Perplexity work · ' + label + ': loading saved marks…';
    return 'Perplexity work · ' + label + ': open ' + label + ' to load this count';
  }
  function perplexityCountsHtml() {
    return '<div class="mcq-counts"><span>' + esc(perplexityProgressLine('original', 'Original')) + '</span><span>' + esc(perplexityProgressLine('expanded', 'Expanded')) + '</span></div>';
  }
  function perplexityFiltered() {
    const PC = perplexityModule();
    const state = mcqState();
    const who = mcqWho();
    const id = who ? who.id : '';
    return perplexityQuestions(state.version).filter((q) => {
      if (state.pTopic && q.topic !== state.pTopic) return false;
      if (q.id === state.pinnedId) return true;
      return PC.bucketOf(q, state.version, PC.findAttempt(perplexityBank().attempts, id, state.version, q.id)) === state.bucket;
    });
  }
  function perplexityBody(who) {
    const PC = perplexityModule();
    const state = mcqState();
    const version = state.version === 'expanded' ? 'expanded' : 'original';
    state.version = version;
    const loadProblem = requestPerplexity(version);
    const held = perplexityVersion(version);
    const label = version === 'expanded' ? 'Expanded' : 'Original';
    let html = '<div class="row">';
    html += '<button type="button" class="btn sm' + (version === 'original' ? ' primary' : '') + '" data-act="perplexity-version" data-version="original">Original</button>';
    html += '<button type="button" class="btn sm' + (version === 'expanded' ? ' primary' : '') + '" data-act="perplexity-version" data-version="expanded">Expanded</button>';
    html += '</div>';
    if (version === 'expanded') html += '<p class="small muted">Some choices in this version were written by AI. The answer key is always the source\'s printed answer.</p>';
    if (loadProblem) return html + '<div class="trouble">' + esc(loadProblem) + '</div>';
    if (!held.ready) return html + '<p class="muted">Loading ' + label + '…</p>';
    if (held.error) return html + '<div class="trouble">' + esc(held.error) + '</div>';
    const questions = held.doc.questions;
    const topics = PC.topicsOf(questions);
    const counts = PC.studyCounts(questions, perplexityBank().attempts, who.id, version);
    html += '<div class="mcq-counts"><span>' + esc(perplexityCountLine(version, label)) + '</span>';
    const other = version === 'original' ? 'expanded' : 'original';
    const otherLabel = other === 'original' ? 'Original' : 'Expanded';
    if (perplexityVersion(other).ready) html += '<span>' + esc(perplexityCountLine(other, otherLabel)) + '</span>';
    html += '</div>';
    html += '<div class="row">';
    [['unanswered', 'Unanswered (' + counts.unanswered + ')'], ['done_right', 'Done right (' + counts.doneRight + ')'], ['wrong_needs_review', 'Needs review (' + counts.needsReview + ')'], ['not_scored', 'Not scored (' + counts.notScored + ')']].forEach(([id, text]) => {
      html += '<button type="button" class="btn sm' + (state.bucket === id ? ' primary' : '') + '" data-act="mcq-bucket" data-bucket="' + id + '">' + text + '</button>';
    });
    html += '</div>';
    html += '<div class="row"><label class="small">Topic <select class="inp" data-change="perplexity-topic"><option value="">All topics</option>' + topics.map((topic) => '<option value="' + esc(topic) + '"' + (state.pTopic === topic ? ' selected' : '') + '>' + esc(topic) + '</option>').join('') + '</select></label></div>';
    if (perplexityBank().saveNotice) html += '<p class="small muted">' + esc(perplexityBank().saveNotice) + '</p>';
    const list = perplexityFiltered();
    if (!list.length) return html + '<div class="empty">Nothing in this list.</div>';
    if (state.index >= list.length) state.index = 0;
    const q = list[state.index];
    const place = PC.studyPlace(questions, q.id);
    const attempt = PC.findAttempt(perplexityBank().attempts, who.id, version, q.id);
    const revealed = state.revealed && state.pinnedId === q.id;
    const picked = revealed && attempt ? attempt.selected : '';
    html += '<section class="panel mcq-card">';
    html += '<p class="small muted">Question ' + place.number + ' of ' + place.total + ' · ' + esc(q.id) + '</p>';
    html += '<div class="perplexity-pre">' + esc(q.question_text || '') + '</div>';
    const flags = PC.flagLabels(q.flags);
    if (flags.length) html += '<p>' + flags.map((name) => '<span class="small muted">' + esc(name) + '</span>').join(' ') + '</p>';
    if (PC.canMark(q, version)) {
      html += q.choices.map((opt) => {
        const on = picked === opt.label;
        const chip = PC.choiceChip(opt, revealed);
        return '<label class="item"><input type="radio" name="mcq-option" value="' + esc(opt.label) + '"' + (on ? ' checked' : '') + (revealed ? ' disabled' : '') + '><span class="main"><b>' + esc(opt.label) + '.</b> <span class="perplexity-pre">' + esc(opt.text || '') + '</span> ' + chip + '</span></label>';
      }).join('');
      if (revealed && attempt) html += '<p><b>' + (attempt.status === 'done_right' ? 'That answer is right.' : 'Saved for review.') + '</b></p>';
      if (revealed) html += PC.sourceBlock(q, version) + PC.aiReviewHtml(q, perplexityDisclaimer(version));
      html += '<div class="row"><button type="button" class="btn primary" data-act="perplexity-check">Check answer</button></div>';
    } else {
      if (q.choices && q.choices.length) {
        html += q.choices.map((opt) => '<div class="item"><span class="main"><b>' + esc(opt.label) + '.</b> <span class="perplexity-pre">' + esc(opt.text || '') + '</span> ' + PC.choiceChip(opt, revealed) + '</span></div>').join('');
      }
      if (revealed) html += PC.sourceBlock(q, version) + PC.aiReviewHtml(q, perplexityDisclaimer(version));
      else html += '<div class="row"><button type="button" class="btn" data-act="perplexity-show">Show answer</button></div>';
    }
    html += '<div class="row"><button type="button" class="btn sm ghost" data-act="perplexity-step" data-dir="-1"' + (state.index ? '' : ' disabled') + '>Previous</button><button type="button" class="btn sm ghost" data-act="perplexity-step" data-dir="1"' + (state.index < list.length - 1 ? '' : ' disabled') + '>Next</button></div>';
    return html + '</section>';
  }
  function perplexityPage(who) {
    const state = mcqState();
    if (state.view === 'friends') return emptyBox('Reviewed by a friend stays with the other two categories', 'Perplexity work does not take friend comments.');
    if (state.view === 'results') {
      requestPerplexityMarks();
      return '<section class="panel"><h2>Perplexity work</h2>' + perplexityCountsHtml() + '</section>';
    }
    return perplexityBody(who);
  }
  function substanceModule() { return window.SubstanceContent; }
  function substancePack() {
    return S.substanceBank || { ready: false, sets: [], attempts: [], saveNotice: '', error: '' };
  }
  function substanceCurrent() {
    const rows = substancePack().sets || [];
    if (!rows.length) return null;
    const state = mcqState();
    return rows.find((row) => row.meta && row.meta.setId === state.sfSet) || rows[0];
  }
  function substanceQuestions() {
    const cur = substanceCurrent();
    return (cur && cur.doc && cur.doc.questions) || [];
  }
  function substanceSetId() {
    const cur = substanceCurrent();
    return (cur && cur.meta && cur.meta.setId) || '';
  }
  function substanceBucket() {
    const b = mcqState().bucket;
    return b === 'done_right' || b === 'wrong_needs_review' || b === 'not_scored' ? b : 'unanswered';
  }
  function substanceFiltered() {
    const SC = substanceModule();
    const state = mcqState();
    const who = mcqWho();
    if (!SC || !who) return [];
    const setId = substanceSetId();
    const bucket = substanceBucket();
    const rows = substanceQuestions().filter((q) => {
      if (state.sfTopic && q.topic !== state.sfTopic) return false;
      if (q.question_id === state.pinnedId) return true;
      return SC.bucketOf(q, SC.findAttempt(substancePack().attempts || [], who.id, setId, q.question_id)) === bucket;
    });
    if (!rows.length || state.index < 0) state.index = 0;
    else if (state.index >= rows.length) state.index = rows.length - 1;
    return rows;
  }
  function substanceCountLine(label, c) {
    return `<div class="mcq-counts"><div class="small"><b>Substance and Forensic · ${esc(label)}</b>: ${c.total} total · ${c.unanswered} unanswered · ${c.doneRight} done right · ${c.needsReview} needs review · ${c.notScored} not scored</div></div>`;
  }
  function substanceChoiceRows(list) {
    return `<div class="list" style="margin-top:8px">${list.map((o) => `<div class="item"><span class="main"><b>${esc(o.id)}.</b> <span class="perplexity-pre">${esc(o.text || '')}</span></span></div>`).join('')}</div>`;
  }
  function substanceQuestionHtml(q) {
    const SC = substanceModule();
    const state = mcqState();
    const who = mcqWho() || {};
    const setId = substanceSetId();
    const attempt = SC.findAttempt(substancePack().attempts || [], who.id, setId, q.question_id);
    const kind = SC.kindOf(q);
    const revealed = !!kind && state.pinnedId === q.question_id && !!state.revealed;
    const picked = attempt ? String(attempt.selected || '') : '';
    const place = SC.studyPlace(substanceQuestions(), q.question_id);
    const w = q.word_for_word || {};
    let body = `<section class="panel mcq-card"><p class="small muted">Question ${place.number} of ${place.total} · ${esc(q.question_id)} · printed number ${esc(q.source_number || '')}</p>`;
    body += `<p class="small muted">${esc(q.topic || '')}</p>`;
    body += `<div class="perplexity-pre"><b>${esc(w.stem_verbatim || '')}</b></div>`;
    if (!kind) body += '<span class="pill pending">Not scored</span>';
    else if (SC.KIND_LABELS[kind]) body += `<p class="small muted">${esc(SC.KIND_LABELS[kind])}</p>`;
    const opts = SC.options(q);
    const pool = SC.shared(q);
    const keyed = revealed ? SC.keys(q) : [];
    if (kind === 'single') {
      body += `<div class="list" style="margin-top:8px">${SC.choicesOf(q).map((o) => {
        const mark = revealed && keyed[0] === o.id ? ' approved' : '';
        const mine = revealed && picked === o.id ? ' info' : '';
        return `<label class="item${mark}${mine}"><input type="radio" name="mcq-option" value="${esc(o.id)}" ${picked === o.id ? 'checked' : ''}><span class="main"><b>${esc(o.id)}.</b> <span class="perplexity-pre">${esc(o.text || '')}</span></span></label>`;
      }).join('')}</div>`;
    } else if (kind === 'multi') {
      const mineSet = picked ? picked.split(',') : [];
      body += `<div class="list" style="margin-top:8px">${opts.map((o) => {
        const mark = revealed && keyed.indexOf(o.id) >= 0 ? ' approved' : '';
        return `<label class="item${mark}"><input type="checkbox" name="sf-multi" value="${esc(o.id)}" ${mineSet.indexOf(o.id) >= 0 ? 'checked' : ''}><span class="main"><b>${esc(o.id)}.</b> <span class="perplexity-pre">${esc(o.text || '')}</span></span></label>`;
      }).join('')}</div>`;
    } else if (kind === 'match') {
      const mine = {};
      picked.split(',').forEach((pair) => { const bits = pair.split(':'); if (bits[0]) mine[bits[0]] = bits[1] || ''; });
      body += substanceChoiceRows(pool);
      body += `<div class="list" style="margin-top:8px">${opts.map((o) => `<label class="item"><span class="main"><b>${esc(o.id)}.</b> <span class="perplexity-pre">${esc(o.text || '')}</span></span><select class="inp" data-sf-match="${esc(o.id)}" aria-label="${esc('Match for ' + o.id)}"><option value="">Choose…</option>${pool.map((c) => `<option value="${esc(c.id)}" ${mine[o.id] === c.id ? 'selected' : ''}>${esc(c.id)}</option>`).join('')}</select></label>`).join('')}</div>`;
    } else {
      if (opts.length) body += substanceChoiceRows(opts);
      if (pool.length) body += substanceChoiceRows(pool);
    }
    if (kind) {
      if (revealed && attempt) body += `<p><b>${attempt.status === 'done_right' ? 'That answer is right.' : 'Saved for review.'}</b></p>`;
      if (revealed) body += SC.revealHtml(q);
      body += btn('substance-check', revealed ? 'Check again' : 'Check answer', '', revealed ? 'ghost' : '');
    } else if (state.proposed && state.pinnedId === q.question_id) {
      body += SC.notScoredHtml(q);
    } else {
      body += btn('substance-show', 'Show source notes');
    }
    body += `<div class="row" style="margin-top:8px">${btn('substance-step', 'Previous', 'data-step="-1"', 'ghost')}${btn('substance-step', 'Next question', 'data-step="1"')}</div></section>`;
    return body;
  }
  function substanceResults(who) {
    const SC = substanceModule();
    const pack = substancePack();
    const blocks = (pack.sets || []).map((row) => {
      const label = (row.meta && row.meta.label) || 'Set';
      if (!row.doc) return `<section class="panel"><h2>${esc(label)}</h2><p class="small">${esc(row.error || 'This set could not be loaded.')}</p></section>`;
      const questions = row.doc.questions || [];
      const setId = row.meta.setId;
      const c = SC.studyCounts(questions, pack.attempts || [], who.id, setId);
      const done = c.doneRight + c.needsReview;
      const accuracy = done ? Math.round((c.doneRight / done) * 100) : 0;
      const topics = SC.topicsOf(questions).map((topic) => {
        const t = SC.studyCounts(questions.filter((q) => q.topic === topic), pack.attempts || [], who.id, setId);
        return `<li>${esc(topic)}: ${t.total} total · ${t.doneRight} done right · ${t.needsReview} needs review · ${t.notScored} not scored</li>`;
      }).join('');
      return `<section class="panel"><h2>Substance and Forensic · ${esc(label)}</h2><p class="small">${esc(row.meta.title || '')}</p><p>${c.doneRight} done right · ${c.needsReview} needs review · ${accuracy}% of marked answers · ${c.notScored} not scored</p><ul class="small">${topics}</ul></section>`;
    }).join('');
    return (pack.error ? trouble(pack.error) : '') + (blocks || emptyBox('No set yet', 'A set appears here after it is added to the question bank.'));
  }
  function substanceBody(who) {
    const SC = substanceModule();
    if (!SC) return emptyBox('Substance and Forensic could not be loaded', 'Reload the page.');
    if (S.ensureSubstance) S.ensureSubstance();
    const pack = substancePack();
    const state = mcqState();
    if (state.view === 'friends') return emptyBox('Reviewed by a friend stays with the other two categories', 'Substance and Forensic does not take friend comments.');
    if (!pack.ready) return '<p class="muted">Loading Substance and Forensic…</p>';
    if (state.view === 'results') return substanceResults(who);
    const cur = substanceCurrent();
    let body = '';
    if (pack.error) body += trouble(pack.error);
    if (pack.saveNotice) body += `<p class="small muted">${esc(pack.saveNotice)}</p>`;
    if ((pack.sets || []).length > 1) {
      body += `<div class="row">${pack.sets.map((row) => {
        const id = (row.meta && row.meta.setId) || '';
        const on = cur && cur.meta && cur.meta.setId === id;
        return btn('substance-set', esc((row.meta && row.meta.label) || 'Set'), `data-id="${esc(id)}"`, on ? 'primary' : 'ghost');
      }).join('')}</div>`;
    }
    if (!cur || !cur.doc) return body + emptyBox('This set could not be opened', (cur && cur.error) || 'Try again in a moment.');
    if (cur.meta && cur.meta.title) body += `<p class="small muted">${esc(cur.meta.title)}</p>`;
    const questions = substanceQuestions();
    const topics = SC.topicsOf(questions);
    if (state.sfTopic && topics.indexOf(state.sfTopic) < 0) state.sfTopic = '';
    const scope = state.sfTopic ? questions.filter((q) => q.topic === state.sfTopic) : questions;
    const counts = SC.studyCounts(scope, pack.attempts || [], who.id, cur.meta.setId);
    body += substanceCountLine(state.sfTopic || cur.meta.label || 'All', counts);
    const bucket = substanceBucket();
    body += `<div class="row">${[['unanswered', 'Unanswered (' + counts.unanswered + ')'], ['done_right', 'Done right (' + counts.doneRight + ')'], ['wrong_needs_review', 'Needs review (' + counts.needsReview + ')'], ['not_scored', 'Not scored (' + counts.notScored + ')']].map(([id, text]) => btn('mcq-bucket', text, `data-bucket="${id}"`, bucket === id ? 'primary' : 'ghost')).join('')}</div>`;
    body += `<div class="row"><label class="small">Book and chapter <select class="inp" data-change="sf-topic"><option value="">All books and chapters</option>${topics.map((topic) => `<option value="${esc(topic)}" ${state.sfTopic === topic ? 'selected' : ''}>${esc(topic)}</option>`).join('')}</select></label></div>`;
    const rows = substanceFiltered();
    if (!rows.length) return body + emptyBox('No questions in this list', 'Try another status or chapter.');
    const q = rows[Math.min(state.index, rows.length - 1)] || rows[0];
    return body + substanceQuestionHtml(q);
  }
  // ---- Question bank: Exam mode (feedback at the end) ----------------------
  // The database picks and freezes the items and returns no answer key, no
  // rationale and no score until the exam is submitted (mcq_exam_* functions).
  function examModule() { return window.McqExam; }
  function examState() {
    const state = mcqState();
    if (!state.exam) state.exam = { view: 'setup', sets: null, mix: true, topics: [], count: 20, shuffle: true, confirm: false, error: '', filter: 'all', index: 0, autoTried: {}, busy: false };
    return state.exam;
  }
  function examWhen(iso) {
    const d = new Date(iso || '');
    if (Number.isNaN(d.getTime())) return '';
    try {
      return d.toLocaleString('en-GB', { timeZone: 'Asia/Riyadh', day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }) + ' (Riyadh)';
    } catch (e) { return d.toISOString().slice(0, 16).replace('T', ' '); }
  }
  function examText(item, text) {
    const extra = (item && item.stem_extra) || {};
    if (extra.source === 'alameera' && window.AlameeraContent) return window.AlameeraContent.joinWrapped(text);
    return String(text == null ? '' : text);
  }
  function examCurrent(who) {
    const cur = S.examBank && S.examBank.current;
    return cur && who && cur.examinee_id === who.id ? cur : null;
  }
  function examChosenSets(cat) {
    const st = examState();
    const ids = ((cat && cat.sets) || []).map((s) => s.id);
    if (!Array.isArray(st.sets)) st.sets = ids.slice();
    st.sets = st.sets.filter((id) => ids.indexOf(id) >= 0);
    return st.sets;
  }
  function examSetupState(cat) {
    const EX = examModule();
    const st = examState();
    const sets = examChosenSets(cat);
    const topicRows = EX.topicsFor(cat, sets);
    const known = topicRows.map((t) => t.topic);
    const topics = st.mix ? [] : st.topics.filter((t) => known.indexOf(t) >= 0);
    const eligible = sets.length && (st.mix || topics.length) ? EX.eligibleCount(cat, sets, topics) : 0;
    const count = EX.countState(st.count, eligible);
    let reason = '';
    if (!sets.length) reason = 'Choose at least one question set.';
    else if (!st.mix && !topics.length) reason = 'Choose at least one topic, or use Random mix.';
    else if (!count.ok) reason = count.reason;
    return { sets, topicRows, topics, eligible, count, reason, ok: !reason };
  }
  function examHistoryRows(who) {
    const held = S.examHistory ? S.examHistory(who.id) : null;
    return held ? held : null;
  }
  function examSettingsLine(settings) {
    const s = settings || {};
    const cat = S.examBank && S.examBank.catalog;
    const label = (id) => { const row = ((cat && cat.sets) || []).find((x) => x.id === id); return row ? row.label : id; };
    const sets = (s.sets || []).map(label);
    const topics = s.random_mix || !s.topics ? 'Random mix' : s.topics.length + ' topic' + (s.topics.length === 1 ? '' : 's');
    return (sets.length > 3 ? sets.length + ' sets' : sets.join(', ')) + ' · ' + topics + (s.shuffle ? ' · shuffled order' : '');
  }
  function examSetupHtml(who, cat) {
    const EX = examModule();
    const st = examState();
    const plan = examSetupState(cat);
    const held = examHistoryRows(who);
    const open = held && (held.rows || []).find((r) => r.status === 'in_progress');
    let html = '';
    if (open) {
      html += `<section class="panel exam-open"><h2>Exam in progress</h2><p>${open.itemCount} questions · started ${esc(examWhen(open.createdAt))}. Your answers are saved.</p><div class="row">${btn('exam-open', 'Resume exam', `data-id="${esc(open.id)}"`, 'primary')}${btn('exam-abandon', 'End without a score', `data-id="${esc(open.id)}"`, 'ghost')}</div></section>`;
    }
    html += '<section class="panel exam-setup"><h2>Set up an exam</h2><p class="small muted">No answer, mark or explanation is shown until you submit. Exam results are kept apart from Practice progress.</p>';
    const groups = [];
    (cat.sets || []).forEach((s) => { let g = groups.find((x) => x.name === s.group); if (!g) { g = { name: s.group, sets: [] }; groups.push(g); } g.sets.push(s); });
    html += `<fieldset class="exam-field"><legend>1. Question sets to draw from</legend><div class="row">${btn('exam-sets-all', 'Select all', '', 'sm ghost')}${btn('exam-sets-none', 'Clear', '', 'sm ghost')}</div>`;
    html += groups.map((g) => `<div class="exam-group"><div class="eyebrow">${esc(g.name)}</div>${g.sets.map((s) => `<label class="exam-check"><input type="checkbox" data-change="exam-set" value="${esc(s.id)}" ${plan.sets.indexOf(s.id) >= 0 ? 'checked' : ''}><span>${esc(s.label)}</span><span class="small muted">${s.count}</span></label>`).join('')}</div>`).join('');
    html += '</fieldset>';
    html += `<fieldset class="exam-field"><legend>2. Topics</legend><label class="exam-check"><input type="radio" name="exam-mix" data-change="exam-mix" value="mix" ${st.mix ? 'checked' : ''}><span><b>Random mix</b> — every topic in the chosen sets</span></label><label class="exam-check"><input type="radio" name="exam-mix" data-change="exam-mix" value="pick" ${st.mix ? '' : 'checked'}><span><b>Choose topics</b></span></label>`;
    if (!st.mix) {
      html += plan.topicRows.length
        ? `<div class="exam-topics">${plan.topicRows.map((t) => `<label class="exam-check"><input type="checkbox" data-change="exam-topic" value="${esc(t.topic)}" ${plan.topics.indexOf(t.topic) >= 0 ? 'checked' : ''}><span>${esc(t.topic)}</span><span class="small muted">${t.count}</span></label>`).join('')}</div>`
        : '<p class="small muted">Choose a question set first.</p>';
    }
    html += '</fieldset>';
    const cap = plan.count.cap;
    html += `<fieldset class="exam-field"><legend>3. How many questions</legend><div class="row exam-presets">${EX.PRESETS.map((n) => btn('exam-preset', String(n), `data-n="${n}" aria-pressed="${Number(st.count) === n ? 'true' : 'false'}" ${n > cap ? 'disabled' : ''}`, Number(st.count) === n ? 'sm primary' : 'sm ghost')).join('')}<label class="small exam-custom">Custom <input class="inp" type="number" inputmode="numeric" min="1" max="${Math.max(cap, 1)}" step="1" data-change="exam-count" value="${esc(String(st.count || ''))}" aria-label="Custom number of questions"></label></div>`;
    html += `<p class="exam-eligible"><b>${plan.eligible}</b> eligible question${plan.eligible === 1 ? '' : 's'} match these choices${plan.eligible > EX.MAX_COUNT ? ` (an exam takes at most ${EX.MAX_COUNT})` : ''}.</p>`;
    html += '<p class="small muted">Only questions whose answer the source confirms are used. Alternate versions of one question (Word for word and AI version, Perplexity Original and Expanded, Batch 1 and Batch 1 dup) count once, and an exam never shows both.</p>';
    if (!plan.count.ok && plan.count.count > 0) html += `<p class="note warn">${esc(plan.count.reason)} ${btn('exam-preset', 'Use ' + plan.count.count, `data-n="${plan.count.count}"`, 'sm')}</p>`;
    html += '</fieldset>';
    html += `<fieldset class="exam-field"><legend>4. Question order</legend><label class="exam-check"><input type="checkbox" data-change="exam-shuffle" ${st.shuffle ? 'checked' : ''}><span><b>Shuffle the order of the questions</b></span></label><p class="small muted">This only changes the order. Which questions you get is always a random draw from the eligible questions; with shuffle off they are shown grouped by set, in source order.</p></fieldset>`;
    if (st.error) html += trouble(st.error);
    const startLabel = plan.ok ? `Start exam (${plan.count.count} questions)` : 'Start exam';
    html += `<div class="row exam-start">${btn('exam-start', startLabel, plan.ok && !open && !st.busy ? '' : 'disabled', 'primary')}${plan.reason ? `<span class="small muted">${esc(plan.reason)}</span>` : (open ? '<span class="small muted">Finish or end the exam in progress first.</span>' : '')}</div>`;
    return html + '</section>';
  }
  function examOptionInput(item, opt, picked) {
    const id = String(opt.id);
    if (item.kind === 'multi') {
      const on = String(item.selected || '').split(',').indexOf(id) >= 0;
      return `<label class="item mcq-opt exam-opt"><input type="checkbox" name="exam-multi" data-change="exam-answer" value="${esc(id)}" ${on ? 'checked' : ''}><span class="mcq-letter">${esc(id)}</span><span class="main exam-pre">${esc(examText(item, opt.text))}</span></label>`;
    }
    return `<label class="item mcq-opt exam-opt"><input type="radio" name="exam-opt" data-change="exam-answer" value="${esc(id)}" ${picked === id ? 'checked' : ''}><span class="mcq-letter">${esc(id)}</span><span class="main exam-pre">${esc(examText(item, opt.text))}</span></label>`;
  }
  function examItemHtml(item) {
    const extra = item.stem_extra || {};
    let html = '';
    (extra.labels || []).forEach((label) => { html += `<div class="small muted">${esc(label)}</div>`; });
    html += `<h2 class="mcq-stem exam-pre">${esc(examText(item, item.stem))}</h2>`;
    (extra.notes || []).forEach((line) => { html += `<p class="small muted">${esc(line)}</p>`; });
    if (item.kind === 'multi') html += '<p class="small"><b>Choose every answer that applies.</b></p>';
    if (item.kind === 'match') {
      html += '<p class="small"><b>Match each item with one choice.</b></p>';
      const pairs = {};
      String(item.selected || '').split(',').forEach((p) => { const x = p.split(':'); if (x[0]) pairs[x[0]] = x[1] || ''; });
      html += `<div class="list exam-pool">${(item.shared_options || []).map((o) => `<div class="small"><b>${esc(o.id)}.</b> <span class="exam-pre">${esc(o.text)}</span></div>`).join('')}</div>`;
      html += `<div class="list" style="margin-top:8px">${(item.options || []).map((o) => `<label class="item exam-match"><span class="main"><b>${esc(o.id)}.</b> <span class="exam-pre">${esc(o.text)}</span></span><select class="inp" data-change="exam-answer" data-row="${esc(o.id)}" aria-label="Choice for ${esc(o.id)}"><option value="">Choose…</option>${(item.shared_options || []).map((p) => `<option value="${esc(p.id)}" ${pairs[o.id] === p.id ? 'selected' : ''}>${esc(p.id)}</option>`).join('')}</select></label>`).join('')}</div>`;
      return html;
    }
    html += `<div class="list" style="margin-top:8px">${(item.options || []).map((o) => examOptionInput(item, o, item.selected)).join('')}</div>`;
    return html;
  }
  function examTakeHtml(cur) {
    const EX = examModule();
    const st = examState();
    const items = cur.items || [];
    if (!items.length) return emptyBox('This exam has no questions', 'End it and start a new one.');
    if (st.index < 0) st.index = 0;
    if (st.index >= items.length) st.index = items.length - 1;
    const item = items[st.index];
    const p = EX.progress(cur);
    let html = `<section class="panel exam-bar"><div class="exam-bar-top"><div><div class="eyebrow">Exam · no feedback until you submit</div><b>Question ${st.index + 1} of ${items.length}</b></div><div class="exam-counts small" aria-live="polite"><span><b>${p.answered}</b> answered</span><span><b>${p.unanswered}</b> unanswered</span><span><b>${p.flagged}</b> flagged</span></div></div>`;
    html += `<div class="row">${btn('exam-leave', 'Save and leave', '', 'sm ghost')}${btn('exam-submit-ask', 'Submit exam', '', 'sm primary')}</div></section>`;
    if (st.confirm) {
      html += `<section class="panel exam-confirm" role="alertdialog" aria-labelledby="exam-confirm-h"><h2 id="exam-confirm-h">Submit this exam?</h2><p>${p.unanswered ? `<b>${p.unanswered} question${p.unanswered === 1 ? ' is' : 's are'} unanswered.</b> Unanswered questions count as incorrect.` : 'Every question has an answer.'}${p.flagged ? ` ${p.flagged} flagged for review.` : ''} You cannot change answers after you submit.</p><div class="row">${btn('exam-submit', 'Submit now', st.busy ? 'disabled' : '', 'primary')}${btn('exam-submit-cancel', 'Keep working', '', 'ghost')}</div></section>`;
    }
    if (st.error) html += trouble(st.error);
    html += `<section class="panel mcq-card exam-card"><p class="small muted mcq-meta">${esc(item.set_label)}${item.topic !== item.set_label ? ' · ' + esc(item.topic) : ''}${item.flagged ? ' <span class="pill pending">Flagged</span>' : ''}</p>`;
    html += examItemHtml(item);
    html += `<div class="row exam-item-tools">${btn('exam-flag', item.flagged ? 'Remove flag' : 'Flag for review', `aria-pressed="${item.flagged ? 'true' : 'false'}"`, 'sm ghost')}${btn('exam-clear', 'Clear answer', item.selected == null ? 'disabled' : '', 'sm ghost')}</div>`;
    html += `<div class="row mcq-steps">${btn('exam-step', 'Previous', `data-step="-1" ${st.index ? '' : 'disabled'}`)}${btn('exam-step', 'Next question', `data-step="1" ${st.index < items.length - 1 ? '' : 'disabled'}`, 'primary')}</div></section>`;
    html += `<section class="panel"><h2>Questions</h2><div class="exam-nav" role="list">${items.map((it, i) => {
      const cls = ['exam-dot', it.selected != null ? 'done' : '', it.flagged ? 'flag' : '', i === st.index ? 'on' : ''].filter(Boolean).join(' ');
      const label = `Question ${i + 1}, ${it.selected != null ? 'answered' : 'unanswered'}${it.flagged ? ', flagged' : ''}`;
      return `<button type="button" role="listitem" class="${cls}" data-act="exam-go" data-i="${i}" aria-label="${esc(label)}" ${i === st.index ? 'aria-current="true"' : ''}>${i + 1}</button>`;
    }).join('')}</div><p class="small muted exam-legend"><span class="exam-dot done">1</span> answered <span class="exam-dot">2</span> unanswered <span class="exam-dot flag">3</span> flagged</p></section>`;
    return html;
  }
  function examResultsHtml(cur) {
    const EX = examModule();
    const st = examState();
    const items = cur.items || [];
    const total = cur.item_count || items.length;
    const right = cur.score_correct || 0;
    const left = cur.unanswered || 0;
    const wrong = total - right - left;
    const flagged = items.filter((it) => it.flagged).length;
    let html = `<section class="panel exam-results"><h2>Exam result</h2><p class="small muted">Submitted ${esc(examWhen(cur.submitted_at))} · ${esc(examSettingsLine(cur.settings))}</p>`;
    html += `<div class="mcq-stats"><div class="stat"><div class="label">Score</div><div class="num">${right} / ${total}</div></div><div class="stat"><div class="label">Percent</div><div class="num">${EX.percent(right, total)}%</div></div><div class="stat"><div class="label">Wrong answers</div><div class="num">${wrong}</div></div><div class="stat"><div class="label">Unanswered</div><div class="num">${left}</div></div></div>`;
    html += `<p class="small">Unanswered questions count as incorrect: the score is ${right} right out of all ${total}.</p>`;
    html += `<div class="row">${btn('exam-new', 'New exam', '', 'primary sm')}${btn('exam-history', 'Exam history', '', 'sm')}</div></section>`;
    html += '<section class="panel"><h2>By topic</h2><div class="tw"><table class="osce-table mcq-topic-table"><thead><tr><th>Topic</th><th class="num">Right</th><th class="num">Total</th><th class="num">Unanswered</th><th class="num">%</th></tr></thead><tbody>';
    (cur.topic_breakdown || []).forEach((t) => {
      html += `<tr><td>${esc(t.topic)}</td><td class="num${t.correct ? ' ok' : ''}">${t.correct}</td><td class="num">${t.total}</td><td class="num">${t.unanswered}</td><td class="num">${EX.percent(t.correct, t.total)}</td></tr>`;
    });
    html += '</tbody></table></div></section>';
    const filters = [['all', 'All (' + items.length + ')'], ['wrong', 'Wrong (' + wrong + ')'], ['unanswered', 'Unanswered (' + left + ')'], ['flagged', 'Flagged (' + flagged + ')']];
    html += `<section class="panel"><h2>Review each question</h2><div class="seg">${filters.map(([id, label]) => btn('exam-filter', label, `data-f="${id}" aria-pressed="${st.filter === id ? 'true' : 'false'}"`, st.filter === id ? 'primary' : 'ghost')).join('')}</div></section>`;
    const shown = items.filter((it) => {
      if (st.filter === 'wrong') return it.selected != null && !it.is_correct;
      if (st.filter === 'unanswered') return it.selected == null;
      if (st.filter === 'flagged') return it.flagged;
      return true;
    });
    if (!shown.length) return html + emptyBox('Nothing in this list', 'Try another filter.');
    html += shown.map((it) => {
      const review = it.review || {};
      const status = it.selected == null ? '<span class="pill pending">Unanswered · counted incorrect</span>' : (it.is_correct ? '<span class="pill approved">Correct</span>' : '<span class="pill rejected">Incorrect</span>');
      let card = `<section class="panel exam-review"><p class="small muted mcq-meta">Question ${it.position + 1} · ${esc(it.set_label)}${it.topic !== it.set_label ? ' · ' + esc(it.topic) : ''} ${status}${it.flagged ? ' <span class="pill info">Flagged</span>' : ''}</p>`;
      card += `<h3 class="exam-pre">${esc(examText(it, it.stem))}</h3>`;
      card += `<div class="ans"><div><span class="small muted">Your answer</span> <b class="exam-pre">${it.selected == null ? 'Not answered' : esc(examText(it, EX.selectedText(it)))}</b></div><div><span class="small muted">Correct answer</span> <b class="exam-pre">${esc(examText(it, EX.answerText(it)))}</b></div></div>`;
      if (review.explanation) card += `<div class="ans"><div class="small muted"><b>${esc(review.explanation_label || 'Explanation')}</b></div><div class="ans-expl exam-pre">${esc(examText(it, review.explanation))}</div></div>`;
      else card += '<p class="small muted">No explanation in the source.</p>';
      (review.notes || []).forEach((n) => { if (n && n.text) card += `<div class="small muted exam-pre">${esc(n.label)}: ${esc(n.text)}</div>`; });
      return card + '</section>';
    }).join('');
    return html;
  }
  function examHistoryHtml(who) {
    const held = examHistoryRows(who);
    if (!held) return '<p class="muted">Loading exam history…</p>';
    let html = '';
    if (held.error) html += trouble(held.error);
    const rows = held.rows || [];
    if (!rows.length) return html + emptyBox('No exam yet', 'Exams you start appear here. Practice progress is kept separately.');
    html += '<section class="panel"><h2>Exam history</h2><p class="small muted">Kept separately from Practice progress.</p><div class="tw"><table class="osce-table exam-history"><thead><tr><th>Started</th><th>Questions</th><th>Status</th><th>Score</th><th>Drawn from</th><th></th></tr></thead><tbody>';
    html += rows.map((r) => {
      const status = r.status === 'submitted' ? 'Submitted' : (r.status === 'in_progress' ? 'In progress' : 'Ended without a score');
      const score = r.status === 'submitted' ? `${r.scoreCorrect} / ${r.itemCount} · ${examModule().percent(r.scoreCorrect, r.itemCount)}%${r.unanswered ? ` · ${r.unanswered} unanswered` : ''}` : '—';
      const act = r.status === 'submitted' ? btn('exam-open', 'Review', `data-id="${esc(r.id)}"`, 'sm') : (r.status === 'in_progress' ? btn('exam-open', 'Resume', `data-id="${esc(r.id)}"`, 'sm primary') : '');
      return `<tr><td>${esc(examWhen(r.createdAt))}</td><td class="num">${r.itemCount}</td><td>${status}</td><td>${esc(score)}</td><td class="small">${esc(examSettingsLine(r.settings))}</td><td>${act}</td></tr>`;
    }).join('');
    return html + '</tbody></table></div></section>';
  }
  function examBody(who) {
    const EX = examModule();
    if (!EX) return emptyBox('Exam mode could not be loaded', 'Reload the page.');
    const st = examState();
    if (S.ensureExamCatalog) S.ensureExamCatalog();
    if (S.ensureExamHistory) S.ensureExamHistory(who.id);
    const bank = S.examBank || {};
    const cur = examCurrent(who);
    const held = examHistoryRows(who);
    // After a refresh, reopen the exam that is still in progress.
    const open = held && (held.rows || []).find((r) => r.status === 'in_progress');
    if (open && !cur && !st.autoTried[who.id]) {
      st.autoTried[who.id] = true;
      S.examOpen(open.id).then((view) => { st.view = 'take'; st.index = (view && view.current_index) || 0; st.confirm = false; render(); }).catch((e) => { st.error = e.message; render(); });
    }
    const historyCount = held ? (held.rows || []).length : 0;
    const tab = (label, view, on) => btn('exam-tab', label, `data-view="${view}" aria-pressed="${on ? 'true' : 'false'}"`, on ? 'primary' : 'ghost');
    const taking = cur && cur.status === 'in_progress' && st.view === 'take';
    let html = '';
    if (!taking) html += `<div class="row exam-tabs"><div class="seg">${tab('New exam', 'setup', st.view === 'setup')}${tab('Exam history' + (held ? ' (' + historyCount + ')' : ''), 'history', st.view === 'history')}</div></div>`;
    if (taking) return html + examTakeHtml(cur);
    if (cur && cur.status === 'submitted' && st.view === 'results') return html + examResultsHtml(cur);
    if (st.view === 'history') return html + examHistoryHtml(who);
    if (bank.catalogError) return html + trouble(bank.catalogError) + emptyBox('Exam mode is not available yet', 'Practice still works as before.');
    if (!bank.catalog) return html + '<p class="muted">Loading the exam choices…</p>';
    return html + examSetupHtml(who, bank.catalog);
  }
  function examSelectionFromDom(item) {
    if (item.kind === 'multi') return [...document.querySelectorAll('input[name="exam-multi"]:checked')].map((el) => el.value).join(',');
    if (item.kind === 'match') return [...document.querySelectorAll('select[data-row]')].map((el) => el.getAttribute('data-row') + ':' + el.value).join(',');
    const on = document.querySelector('input[name="exam-opt"]:checked');
    return on ? on.value : '';
  }
  function examSaveQuiet(input) {
    const st = examState();
    return S.examSave(input).then(() => { st.error = ''; render(); }).catch((e) => { st.error = friendly(e); render(); });
  }
  function examChange(k, el) {
    const st = examState();
    if (k === 'exam-set') {
      const sets = examChosenSets(S.examBank && S.examBank.catalog).slice();
      const at = sets.indexOf(el.value);
      if (el.checked && at < 0) sets.push(el.value);
      if (!el.checked && at >= 0) sets.splice(at, 1);
      st.sets = sets;
    } else if (k === 'exam-mix') {
      st.mix = el.value === 'mix';
    } else if (k === 'exam-topic') {
      const at = st.topics.indexOf(el.value);
      if (el.checked && at < 0) st.topics.push(el.value);
      if (!el.checked && at >= 0) st.topics.splice(at, 1);
    } else if (k === 'exam-count') {
      st.count = Math.floor(Number(el.value)) || '';
    } else if (k === 'exam-shuffle') {
      st.shuffle = !!el.checked;
    } else if (k === 'exam-answer') {
      const who = mcqWho();
      const cur = examCurrent(who);
      if (!cur || cur.status !== 'in_progress') return;
      const item = (cur.items || [])[st.index];
      if (!item) return;
      const selected = examSelectionFromDom(item);
      const keep = item.kind === 'match' && !selected.split(',').some((p) => /:.+$/.test(p)) ? '' : selected;
      item.selected = keep ? keep : null;
      examSaveQuiet({ attemptId: cur.id, position: item.position, selected: keep, current: st.index });
      return;
    }
    st.error = '';
    render();
  }
  function pageMcq() {
    if (!canSee('mcq')) return head('Question bank', '') + emptyBox('This section is closed', 'The admin has not opened the question bank on this account.');
    const bank = D.mcq || {};
    let body = head('Question bank', 'Fellowship recall questions. The file wording and the AI completion stay separate.');
    if (bank.error) body += trouble(bank.error);
    if (!bank.ready) return body + '<p class="muted">Loading the question bank…</p>';
    const who = mcqWho();
    if (!who) {
      if (ME.role !== 'admin') return body + emptyBox('Your practice profile is not ready yet', 'Answers are saved on the examinee linked to this account.');
      const people = mcqPeople();
      if (!people.length) return body + emptyBox('No examinee yet', 'Add an examinee on the OSCE page first.');
      return body + `<section class="panel"><h2>Choose the examinee</h2><div class="list">${people.map((r) => `<button type="button" class="item task" data-act="mcq-pick" data-id="${esc(r.id)}"><span class="main"><b>${esc(r.displayName)}</b></span></button>`).join('')}</div></section>`;
    }
    const state = mcqState();
    const topics = [...new Set(((bank.questions) || []).map((q) => q.topic))].sort();
    const batches = [...new Set(((bank.questions) || []).map((q) => q.batch))].sort();
    const friendCount = new Set(((bank.reviews) || []).map((row) => row.questionId)).size;
    const viewBtn = (label, extra, on) => btn('mcq-view', label, extra + ` aria-pressed="${on ? 'true' : 'false'}"`, on ? 'primary' : 'ghost');
    const mine = who.userId && who.userId === ME.uid;
    const whoLabel = ME.role === 'admin' ? (mine ? 'Viewing your own progress' : 'Viewing the progress of') : 'Your progress';
    body += `<div class="strip osce-switch" id="mcq-who"><span class="small muted">${whoLabel}</span><b>${esc(who.displayName)}</b>${mine && ME.role === 'admin' ? ' <span class="pill info">you</span>' : ''}${ME.role === 'admin' ? btn('mcq-clear', 'Change', 'aria-label="Change whose progress is shown"', 'sm') : ''}</div>`;
    const modeBtn = (label, mode, hint) => btn('mcq-mode', `<b>${label}</b><span class="small">${hint}</span>`, `data-mode="${mode}" aria-pressed="${state.mode === mode ? 'true' : 'false'}"`, state.mode === mode ? 'primary' : 'ghost');
    body += `<div class="seg mcq-mode" role="group" aria-label="Question bank mode">${modeBtn('Practice', 'practice', 'Check each answer')}${modeBtn('Exam', 'exam', 'Feedback at the end')}</div>`;
    if (state.mode === 'exam') return body + examBody(who);
    body += `<div class="mcq-controls"><div><div class="eyebrow">Question set</div><div class="seg">${viewBtn('Word for word', 'data-view="practice" data-form="word_for_word"', state.view === 'practice' && state.form === 'word_for_word')}${viewBtn('AI version', 'data-view="practice" data-form="ai_version"', state.view === 'practice' && state.form === 'ai_version')}${viewBtn('Alameera work', 'data-view="practice" data-form="alameera_work"', state.view === 'practice' && state.form === 'alameera_work')}${viewBtn('Perplexity work', 'data-view="practice" data-form="perplexity_work"', state.view === 'practice' && state.form === 'perplexity_work')}${viewBtn('Substance and Forensic', 'data-view="practice" data-form="substance_forensic"', state.view === 'practice' && state.form === 'substance_forensic')}</div></div><div class="seg">${viewBtn('Reviewed by a friend (' + friendCount + ')', 'data-view="friends"', state.view === 'friends')}${viewBtn('Progress', 'data-view="results"', state.view === 'results')}</div></div>`;
    if (state.form === 'alameera_work') return body + alameeraBody(who);
    if (state.form === 'perplexity_work') return body + perplexityPage(who);
    if (state.form === 'substance_forensic') return body + substanceBody(who);
    if (state.view === 'results') return body + mcqResultsHtml(who);
    if (state.view === 'friends') return body + mcqFriendsHtml();
    const counts = mcqCounts(state.form);
    const bucketBtn = (label, bucket) => btn('mcq-bucket', label, `data-bucket="${bucket}" aria-pressed="${state.bucket === bucket ? 'true' : 'false'}"`, state.bucket === bucket ? 'primary' : 'ghost');
    body += mcqCountBlock();
    body += `<div class="mcq-toolbar"><div><div class="eyebrow">Status</div><div class="seg">${bucketBtn('Unanswered (' + counts.unanswered + ')', 'unanswered')}${bucketBtn('Done right (' + counts.doneRight + ')', 'done_right')}${bucketBtn('Needs review (' + counts.needsReview + ')', 'wrong_needs_review')}</div></div><label class="small">Topic <select class="inp" data-change="mcq-topic"><option value="">All topics</option>${topics.map((topic) => `<option value="${esc(topic)}" ${state.topic === topic ? 'selected' : ''}>${esc(topic)}</option>`).join('')}</select></label><label class="small">Batch <select class="inp" data-change="mcq-batch"><option value="">All batches</option>${batches.map((batch) => `<option value="${esc(batch)}" ${state.batch === batch ? 'selected' : ''}>${esc(batch)}</option>`).join('')}</select></label></div>`;
    const rows = mcqFiltered();
    if (!rows.length) return body + emptyBox('No questions in this list', 'Try another topic, batch, or status.');
    const q = rows[Math.min(state.index, rows.length - 1)] || rows[0];
    const attempt = mcqAttempt(q.id);
    const revealed = !!state.revealed || !!attempt;
    const MC = window.McqContent;
    const word = state.form === 'word_for_word';
    const stem = word ? (q.word.stem_verbatim || '') : (q.ai.stem_completed || '');
    const options = word ? (q.word.options_verbatim || []) : (q.ai.options_completed || []);
    const correctId = word ? ((q.key.verbatim_correct_option_ids || [])[0] || '') : (q.key.ai_correct_option_id || '');
    const place = MC.studyPlace(mcqQuestions(), q.id);
    const progress = place.number ? (place.number + ' of ' + place.total) : ((state.index + 1) + ' of ' + rows.length);
    body += `<section class="panel"><p class="small muted mcq-meta"><span class="mono">${esc(q.id)}</span> · ${esc(q.topic)} · ${esc(q.batch)}<span class="mcq-place">${esc(progress)}</span></p>`;
    if (!word && q.ai.was_stem_expanded) body += '<span class="pill pending">AI-completed stem</span>';
    if (word) body += '<span class="pill info">Verbatim recall</span>';
    body += `<h2 class="mcq-stem">${esc(stem)}</h2>`;
    if (MC.blankChoiceMark(q, attempt, state.form)) body += '<p class="small">This mark was saved with no answer chosen, so it was left as it is. Pick an answer to record it again.</p>';
    if (word && MC.needsSelfGrade(q)) {
      body += options.length ? `<div class="list" style="margin-top:8px">${options.map((option) => `<div class="item"><div class="main"><b>${esc(option.option_id)}. ${esc(option.text)}</b></div></div>`).join('')}</div>` : '<p class="small muted">This recall has no options in the source file.</p>';
      if (revealed) body += mcqFeedback(q) + `<div class="row">${btn('mcq-grade', 'I knew it', 'data-status="done_right"')}${btn('mcq-grade', 'Needs review', 'data-status="wrong_needs_review"', 'ghost')}</div>`;
      else body += btn('mcq-reveal', 'Reveal file recall answer');
    } else {
      body += `<div class="list" style="margin-top:8px">${options.map((option) => mcqOptionHtml(option, revealed, correctId, attempt && attempt.selected)).join('')}</div>`;
      if (revealed && attempt && attempt.selected) body += MC.isCorrect(q, state.form, attempt.selected) ? '<p class="mcq-verdict ok"><b>Correct.</b> Your answer is right.</p>' : '<p class="mcq-verdict bad"><b>Incorrect.</b> The right answer is marked in green.</p>';
      if (revealed) body += mcqFeedback(q) + (attempt ? btn('mcq-check', 'Check again', '', 'sm') : '');
      else body += btn('mcq-check', 'Check answer');
    }
    body += `<div class="mcq-friend"><h3>Reviewed by a friend</h3>${mcqReviewsHtml(q.id)}<div class="field"><label for="mcq-comment">Comment for a friend</label><textarea id="mcq-comment" name="comment"></textarea></div><div class="field"><label for="mcq-suggest">Suggested answer, if you disagree</label><input id="mcq-suggest" name="suggest"></div>${btn('mcq-comment', 'Submit to Reviewed by a friend', `data-id="${esc(q.id)}"`, 'sm')}</div>`;
    body += `<div class="row mcq-steps">${btn('mcq-step', 'Previous', 'data-step="-1"')}${btn('mcq-step', 'Next question', 'data-step="1"', 'primary')}</div></section>`;
    return body;
  }
  function mcqResultsHtml(who) {
    const state = mcqState();
    const all = (D.mcq && D.mcq.questions) || [];
    const attempts = ((D.mcq && D.mcq.attempts) || []).filter((row) => row.examineeId === who.id && row.form === state.form);
    const counts = mcqCounts(state.form, all);
    const right = counts.doneRight;
    const wrong = counts.needsReview;
    const done = right + wrong;
    const left = counts.unanswered;
    const accuracy = done ? Math.round((right / done) * 100) : 0;
    const byTopic = {};
    all.forEach((q) => {
      if (!byTopic[q.topic]) byTopic[q.topic] = { total: 0, right: 0, wrong: 0 };
      byTopic[q.topic].total += 1;
      const attempt = attempts.find((row) => row.questionId === q.id);
      const bucket = window.McqContent && window.McqContent.attemptBucket ? window.McqContent.attemptBucket(attempt) : (attempt && attempt.status);
      if (bucket === 'done_right') byTopic[q.topic].right += 1;
      if (bucket === 'wrong_needs_review') byTopic[q.topic].wrong += 1;
    });
    const topicCount = Object.keys(byTopic).length;
    let body = mcqCountBlock(all);
    body += `<div class="mcq-stats"><div class="stat"><div class="label">Done</div><div class="num">${done} of ${all.length}</div></div><div class="stat"><div class="label">Left</div><div class="num">${left}</div></div><div class="stat"><div class="label">Done right</div><div class="num">${right} · ${accuracy}%</div></div><div class="stat"><div class="label">Needs review</div><div class="num">${wrong}</div></div></div>`;
    body += `<section class="panel"><h2>By topic <span class="small muted">${topicCount} topics</span><span class="row" style="margin-left:auto">${btn('mcq-bucket', 'Practice unanswered (' + left + ')', 'data-bucket="unanswered"', 'primary sm')}${btn('mcq-bucket', 'Retry missed questions (' + wrong + ')', 'data-bucket="wrong_needs_review"', 'sm')}</span></h2>`;
    body += '<div class="tw"><table class="osce-table mcq-topic-table"><thead><tr><th>Topic</th><th>Total</th><th>Right</th><th>Wrong</th><th>Left</th><th>Done</th><th><span class="sr">Retry</span></th></tr></thead><tbody>';
    Object.keys(byTopic).sort().forEach((topic) => {
      const row = byTopic[topic];
      const donePct = row.total ? Math.round(((row.right + row.wrong) / row.total) * 100) : 0;
      const retryBtn = row.wrong > 0 ? btn('mcq-retry', 'Retry missed', `data-form="${esc(state.form)}" data-topic="${esc(topic)}" aria-label="Retry missed questions in ${esc(topic)}"`, 'sm ghost') : '';
      body += `<tr><td>${esc(topic)}</td><td class="num">${row.total}</td><td class="num${row.right > 0 ? ' ok' : ''}">${row.right}</td><td class="num${row.wrong > 0 ? ' bad' : ''}">${row.wrong}</td><td class="num">${row.total - row.right - row.wrong}</td><td class="num">${donePct}%</td><td>${retryBtn}</td></tr>`;
    });
    return body + '</tbody></table></div></section>';
  }
  function mcqFriendsHtml() {
    const reviews = (D.mcq && D.mcq.reviews) || [];
    const ids = [];
    reviews.forEach((row) => { if (ids.indexOf(row.questionId) < 0) ids.push(row.questionId); });
    if (!ids.length) return emptyBox('No friend reviews yet', 'A comment appears here after someone disagrees or explains an answer.');
    return ids.map((id) => {
      const q = ((D.mcq && D.mcq.questions) || []).find((item) => item.id === id);
      if (!q) return '';
      return `<section class="panel"><p class="small muted">${esc(q.id)} · ${esc(q.topic)}</p><h2>${esc(q.ai.stem_completed || q.word.stem_verbatim || '')}</h2>${mcqFeedback(q)}${mcqReviewsHtml(id)}</section>`;
    }).join('');
  }
  // ================================================================ study
  // One entry point for the question bank, OSCE Prep and SOE Self-Training. It only reads what those pages already
  // load for this person. Each area is drawn only when the account can open that page.
  const STUDY_MCQ_FORMS = [['ai_version', 'AI version'], ['word_for_word', 'Word for word']];
  function studyAreas() {
    const open = (id) => !switchedOff(id) && menuOpen(meRecord(), id);
    return [['mcq', open('mcq')], ['osce', open('osce')], ['soe', open('soe-self-training')]].filter((x) => x[1]).map((x) => x[0]);
  }
  // Practice rows for one set: how many are right, missed and left, by topic.
  function mcqTopicRows(form, examineeId) {
    const all = (D.mcq && D.mcq.questions) || [];
    const attempts = ((D.mcq && D.mcq.attempts) || []).filter((row) => row.examineeId === examineeId && row.form === form);
    const MC = window.McqContent;
    const byTopic = {};
    all.forEach((q) => {
      if (!byTopic[q.topic]) byTopic[q.topic] = { topic: q.topic, total: 0, right: 0, wrong: 0 };
      byTopic[q.topic].total += 1;
      const attempt = attempts.find((row) => row.questionId === q.id);
      const bucket = MC && MC.attemptBucket ? MC.attemptBucket(attempt) : (attempt && attempt.status);
      if (bucket === 'done_right') byTopic[q.topic].right += 1;
      if (bucket === 'wrong_needs_review') byTopic[q.topic].wrong += 1;
    });
    return Object.keys(byTopic).sort().map((k) => byTopic[k]);
  }
  // Open Practice on the questions that were missed (marked Needs review): every topic, or one.
  function mcqRetryMissed(form, topic) {
    const state = mcqState();
    if (STUDY_MCQ_FORMS.some((f) => f[0] === form)) state.form = form;
    state.mode = 'practice';
    try { sessionStorage.setItem('kkuh-mcq-mode', 'practice'); } catch (e) { /* private mode */ }
    state.view = 'practice';
    state.bucket = 'wrong_needs_review';
    state.topic = topic || '';
    state.batch = '';
    state.index = 0;
    state.revealed = false;
    state.proposed = false;
    state.pinnedId = '';
  }
  function studyWhoOsce() {
    const rows = osceExaminees();
    const own = rows.find((e) => e.userId && e.userId === ME.uid);
    if (own) return own;
    if (!isAdmin()) return null;
    return rows.find((e) => e.id === (UI.osce && UI.osce.examineeId)) || null;
  }
  function studyBlock(title, text, buttons, extra) {
    return `<section class="panel study-card"><h2>${esc(title)}</h2><p class="small muted" style="margin:0 0 8px">${esc(text)}</p>${extra || ''}<div class="row">${buttons}</div></section>`;
  }
  function studyMcq() {
    const out = { resume: [], recent: [], card: '' };
    const text = 'Practice with instant feedback, or sit an exam and see the score at the end.';
    const open = btn('study-mcq', 'Open practice', 'data-mode="practice"') + btn('study-mcq', 'Exam mode', 'data-mode="exam"', 'ghost');
    const bank = D.mcq || {};
    if (!bank.ready) { out.card = studyBlock('Question bank', text, open, '<p class="muted">Loading the question bank…</p>'); return out; }
    const who = mcqWho();
    if (!who) {
      const note = ME.role === 'admin' ? 'Choose whose progress to show when you open the question bank.' : 'Your practice profile is not ready yet.';
      out.card = studyBlock('Question bank', text, ME.role === 'admin' ? open : '', `<p class="muted">${esc(note)}</p>`);
      return out;
    }
    const MC = window.McqContent;
    const all = bank.questions || [];
    let extra = `<p class="small" style="margin:0 0 6px">Progress for <b>${esc(who.displayName)}</b>.</p>`;
    const counts = {};
    STUDY_MCQ_FORMS.forEach(([form]) => {
      counts[form] = MC && MC.studyCounts ? MC.studyCounts(all, bank.attempts || [], who.id, form) : { total: 0, unanswered: 0, doneRight: 0, needsReview: 0 };
    });
    // The set where this person last answered a question.
    let last = { at: '', form: STUDY_MCQ_FORMS[0][0] };
    (bank.attempts || []).forEach((a) => { if (a.examineeId === who.id && counts[a.form] && String(a.at || '') > last.at) last = { at: String(a.at || ''), form: a.form }; });
    let rows = '';
    let retry = '';
    STUDY_MCQ_FORMS.forEach(([form, label]) => {
      const c = counts[form];
      rows += `<tr><th scope="row">${esc(label)}</th><td class="num">${c.doneRight}</td><td class="num${c.needsReview ? ' bad' : ''}">${c.needsReview}</td><td class="num">${c.unanswered}</td></tr>`;
      if (c.needsReview > 0) retry += btn('study-retry', `Retry missed · ${esc(label)} (${c.needsReview})`, `data-form="${form}"`, 'sm');
    });
    extra += `<div class="tw"><table class="osce-table study-counts"><thead><tr><th>Set</th><th>Right</th><th>Missed</th><th>Left</th></tr></thead><tbody>${rows}</tbody></table></div>`;
    // The topics with the most missed questions, each with its own retry.
    const weak = mcqTopicRows(last.form, who.id).filter((r) => r.wrong > 0).sort((a, b) => b.wrong - a.wrong || a.topic.localeCompare(b.topic)).slice(0, 3);
    if (weak.length) {
      const label = (STUDY_MCQ_FORMS.find((f) => f[0] === last.form) || [])[1] || '';
      extra += `<p class="small" style="margin:8px 0 4px"><b>Most to review</b> <span class="muted">(${esc(label)})</span></p><ul class="study-weak">${weak.map((r) => `<li><span>${esc(r.topic)} <span class="muted small">${r.wrong} missed of ${r.total}</span></span>${btn('study-retry', 'Retry', `data-form="${esc(last.form)}" data-topic="${esc(r.topic)}" aria-label="Retry missed questions in ${esc(r.topic)}"`, 'sm ghost')}</li>`).join('')}</ul>`;
    }
    out.card = studyBlock('Question bank', text, open + retry, extra);
    // Resume: an exam still in progress comes first, then the practice list where the person last answered.
    if (S.ensureExamHistory) S.ensureExamHistory(who.id);
    const held = S.examHistory ? S.examHistory(who.id) : null;
    const EX = typeof examModule === 'function' ? examModule() : null;
    const exams = held && held.rows ? held.rows : [];
    const live = exams.find((r) => r.status === 'in_progress');
    if (live) out.resume.push({ at: '9', title: 'Exam in progress', detail: `${live.itemCount} questions · started ${examWhen(live.createdAt)}. Your answers are saved.`, act: btn('study-exam', 'Resume exam', `data-id="${esc(live.id)}"`, 'primary sm') });
    if (last.at && counts[last.form].unanswered > 0) {
      const label = (STUDY_MCQ_FORMS.find((f) => f[0] === last.form) || [])[1] || 'Practice';
      out.resume.push({ at: '8' + last.at, title: 'Continue practice', detail: `${counts[last.form].unanswered} questions left in ${label}.`, act: btn('study-continue', 'Continue practice', `data-form="${last.form}"`, 'primary sm') });
    }
    exams.filter((r) => r.status === 'submitted').slice(0, 3).forEach((r) => {
      out.recent.push({ at: String(r.createdAt || ''), title: 'Question bank exam', detail: `${r.scoreCorrect} / ${r.itemCount}${EX ? ' · ' + EX.percent(r.scoreCorrect, r.itemCount) + '%' : ''}${r.unanswered ? ' · ' + r.unanswered + ' unanswered' : ''}`, when: examWhen(r.createdAt), act: btn('study-exam', 'Review', `data-id="${esc(r.id)}"`, 'sm') });
    });
    return out;
  }
  function studyOsce() {
    const out = { resume: [], recent: [], card: '' };
    const text = 'Practise stations with a checklist, a timer and a score.';
    const open = btn('go', 'Open OSCE Prep', 'data-page="osce"') + btn('go', 'OSCE Results', 'data-page="results"', 'ghost');
    const o = D.osce || {};
    if (!o.ready) { out.card = studyBlock('OSCE Prep', text, open, '<p class="muted">Loading OSCE…</p>'); return out; }
    const who = studyWhoOsce();
    if (!who) {
      out.card = studyBlock('OSCE Prep', text, open, `<p class="muted">${esc(isAdmin() ? 'Choose the examinee when you open OSCE Prep.' : 'Your OSCE profile is not ready yet.')}</p>`);
      return out;
    }
    const attempts = osceAttempts(who.id);
    const done = {};
    attempts.forEach((a) => { done[a.stationId] = true; });
    const total = (o.stations || []).length;
    let extra = `<p class="small" style="margin:0 0 6px">Progress for <b>${esc(who.displayName)}</b>: ${Object.keys(done).length} of ${total} stations practised, ${attempts.length} attempt${attempts.length === 1 ? '' : 's'}.</p>`;
    const lastAttempt = attempts[attempts.length - 1];
    if (lastAttempt) {
      const st = osceStation(lastAttempt.stationId);
      extra += `<p class="small" style="margin:0">Last: <b>${esc(st ? st.title : 'a station')}</b> · ${esc(osceScoreText(lastAttempt.total))} · ${esc(osceAttemptWhen(lastAttempt.at))}</p>`;
      out.resume.push({ at: '7' + String(lastAttempt.at || ''), title: 'OSCE Prep', detail: `Last station: ${st ? st.title : 'a station'} · ${osceScoreText(lastAttempt.total)}.`, act: btn('go', 'Open OSCE Prep', 'data-page="osce"', 'sm primary') });
    }
    attempts.slice(-3).reverse().forEach((a) => {
      const st = osceStation(a.stationId);
      out.recent.push({ at: String(a.at || ''), title: st ? st.title : 'OSCE station', detail: 'OSCE · ' + osceScoreText(a.total), when: osceAttemptWhen(a.at), act: btn('study-osce-result', 'Review', `data-id="${esc(a.id)}"`, 'sm') });
    });
    out.card = studyBlock('OSCE Prep', text, open, extra);
    return out;
  }
  function studySoe() {
    const out = { resume: [], recent: [], card: '' };
    const text = 'One question at a time with a stopwatch, for the SOE station format.';
    const open = btn('go', 'Open SOE Self-Training', 'data-page="soe-self-training"');
    const pack = soePack();
    if (!pack.ready || !(D.osce && D.osce.ready)) { out.card = studyBlock('SOE Self-Training', text, open, '<p class="muted">Loading SOE…</p>'); return out; }
    const who = studyWhoOsce();
    if (!who) {
      out.card = studyBlock('SOE Self-Training', text, open, `<p class="muted">${esc(isAdmin() ? 'Choose the examinee when you open SOE Self-Training.' : 'Your OSCE profile is not ready yet.')}</p>`);
      return out;
    }
    const attempts = (pack.attempts || []).filter((a) => a.examineeId === who.id).slice().sort((a, b) => String(a.at).localeCompare(String(b.at)));
    let extra = `<p class="small" style="margin:0 0 6px">Progress for <b>${esc(who.displayName)}</b>: ${attempts.length} session${attempts.length === 1 ? '' : 's'} saved.</p>`;
    const title = (a) => { const st = (pack.stations || []).find((s) => s.id === a.stationId); return st ? st.title : 'SOE station'; };
    const lastAttempt = attempts[attempts.length - 1];
    if (lastAttempt) {
      extra += `<p class="small" style="margin:0">Last: <b>${esc(title(lastAttempt))}</b> · ${esc(osceAttemptWhen(lastAttempt.at))}</p>`;
      out.resume.push({ at: '6' + String(lastAttempt.at || ''), title: 'SOE Self-Training', detail: `Last session: ${title(lastAttempt)}.`, act: btn('go', 'Open SOE Self-Training', 'data-page="soe-self-training"', 'sm primary') });
    }
    attempts.slice(-3).reverse().forEach((a) => {
      const n = (a.questions || []).length;
      out.recent.push({ at: String(a.at || ''), title: title(a), detail: `SOE · ${n} question${n === 1 ? '' : 's'}`, when: osceAttemptWhen(a.at), act: btn('go', 'Open', 'data-page="soe-self-training"', 'sm ghost') });
    });
    out.card = studyBlock('SOE Self-Training', text, open, extra);
    return out;
  }
  function pageStudy() {
    const areas = studyAreas();
    let body = head('Study', 'The question bank, OSCE Prep and SOE Self-Training in one place. Pick up where you left off, or look back at recent results.');
    if (!areas.length) return body + emptyBox('Nothing to study yet', 'The admin has not opened the question bank, OSCE Prep or SOE Self-Training on this account.');
    const mcq = areas.includes('mcq') ? studyMcq() : null;
    const osce = areas.includes('osce') ? studyOsce() : null;
    const soe = areas.includes('soe') ? studySoe() : null;
    const parts = [mcq, osce, soe].filter(Boolean);
    const resume = [].concat(...parts.map((p) => p.resume)).sort((a, b) => String(b.at).localeCompare(String(a.at)));
    const recent = [].concat(...parts.map((p) => p.recent)).sort((a, b) => String(b.at).localeCompare(String(a.at))).slice(0, 6);
    const row = (r) => `<div class="item"><div class="main"><b>${esc(r.title)}</b>${r.when ? ` <span class="muted small">${esc(r.when)}</span>` : ''}<div class="small">${esc(r.detail)}</div></div><div class="side">${r.act}</div></div>`;
    body += `<section class="panel" id="study-resume"><h2>Resume</h2>${resume.length ? `<div class="list">${resume.map(row).join('')}</div>` : '<p class="muted" style="margin:0">Nothing to pick up yet. Start with one of the areas below.</p>'}</section>`;
    body += `<section class="panel" id="study-recent"><h2>Recent results</h2>${recent.length ? `<div class="list">${recent.map(row).join('')}</div>` : '<p class="muted" style="margin:0">No exam, OSCE or SOE result yet.</p>'}</section>`;
    const subHead = (label) => `<h3 class="study-sub">${esc(label)}</h3>`;
    let cards = '';
    if (mcq) cards += subHead('MCQ') + `<div class="grid2 study-areas">${mcq.card}</div>`;
    if (osce || soe) cards += subHead('OSCE') + `<div class="grid2 study-areas">${(osce ? osce.card : '') + (soe ? soe.card : '')}</div>`;
    body += `<h2 class="sub-h">Start</h2>${cards}`;
    return body;
  }

  function pageOsce() {
    if (!isAdmin() && !ME.osceChecked) return head('OSCE Prep', '') + '<p class="muted">Checking access…</p>';
    if (!canOsce()) return '';
    oscePinTrainee();
    if (UI.osce.view === 'revision') return pageOsceRevision();
    if (UI.osce.view === 'simulate' || UI.osce.view === 'simulation') return pageOsceSimulate();
    return pageOsceHub();
  }
  function osceAttemptWhen(at) {
    if (!at) return '';
    const d = new Date(at);
    if (Number.isNaN(d.getTime())) return fmtDY(String(at).slice(0, 10));
    return fmtDY(isoOf(d));
  }
  function osceScoreItem(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const status = raw.status === 'full' || raw.status === 'partial' || raw.status === 'missed' ? raw.status : '';
    return {
      id: String(raw.item_id || raw.id || ''),
      label: raw.prompt_label || raw.label || 'Point',
      category: raw.category || '',
      status,
      max: raw.max_points,
      answer: raw.detailed_model_answer || raw.model_answer || raw.answer || '',
      critical: !!(raw.is_critical || raw.critical),
    };
  }
  function osceScoreItems(attempt) {
    return [].concat((attempt && attempt.items) || []).map(osceScoreItem).filter((item) => item && item.status);
  }
  function osceStatusLabel(status) {
    return status === 'full' ? 'Full' : (status === 'partial' ? 'Partial' : 'Missed');
  }
  function osceStatusPill(status) {
    const cls = status === 'full' ? 'approved' : (status === 'partial' ? 'pending' : 'rejected');
    return `<span class="pill ${cls}">${esc(osceStatusLabel(status))}</span>`;
  }
  function osceWeightText(item) {
    const weight = item.max == null || item.max === '' ? 1 : item.max;
    return (item.category ? esc(item.category) + ' · ' : '') + 'Weight ' + esc(String(weight));
  }
  function osceResultAnswer(station, item) {
    const raw = station && (station.checklist || []).find((row) => String((row && (row.item_id || row.id)) || '') === String(item.id));
    const linked = raw && osceContent().linkedAnswerHtml(station, raw);
    if (linked) return linked;
    return `<div style="white-space:pre-wrap">${esc(item.answer || '—')}</div>`;
  }
  function osceWeakHtml(item, station) {
    return `<div class="item osce-weak ${item.status === 'partial' ? 'partial' : 'missed'}"><div class="main"><div>${osceStatusPill(item.status)} <b>${esc(item.label)}</b>${item.critical ? ' <span class="pill rejected">Critical</span>' : ''}</div><div class="small muted">${osceWeightText(item)}</div><div class="ans"><span class="small muted">Right answer</span>${osceResultAnswer(station, item)}</div>${station ? osceContent().suggestionListHtml(osceSuggestOpts(station), 'checklist_item', item.id) : ''}</div></div>`;
  }
  function osceFullHtml(item, station) {
    return `<details class="osce-item"><summary>${esc(item.label || 'Point')} ${osceStatusPill('full')}</summary><div class="small" style="margin-top:8px">${osceWeightText(item)}<div class="ans"><span class="muted">Right answer</span>${osceResultAnswer(station, item)}</div>${station ? osceContent().suggestionListHtml(osceSuggestOpts(station), 'checklist_item', item.id) : ''}</div></details>`;
  }
  function osceTopicStats(examineeId, topicId) {
    const ids = {};
    osceStations(topicId).forEach((s) => { ids[s.id] = true; });
    const rows = osceAttempts(examineeId).filter((a) => ids[a.stationId]);
    if (!rows.length) return { last: null, high: null, count: 0 };
    let high = Number(rows[0].total);
    rows.forEach((r) => { if (Number(r.total) > high) high = Number(r.total); });
    return { last: rows[rows.length - 1].total, high, count: rows.length };
  }
  function osceLatestByStation(examineeId) {
    const map = {};
    osceAttempts(examineeId).forEach((a) => { map[a.stationId] = a; });
    return Object.keys(map).map((id) => map[id]);
  }
  function pageOsceResult(attemptId) {
    const attempt = ((D.osce && D.osce.attempts) || []).find((a) => a.id === attemptId);
    let body = `<div class="row">${btn('osce-results', 'All results', '', 'sm ghost')}</div>`;
    if (!attempt) return body + emptyBox('That result is not on the list', '');
    if (attempt.examineeId) UI.osce.examineeId = attempt.examineeId;
    const who = osceExaminees().find((r) => r.id === attempt.examineeId);
    const station = osceStation(attempt.stationId);
    const topic = station ? osceTopic(station.topicId) : null;
    const items = osceScoreItems(attempt);
    const weak = items.filter((item) => item.status === 'partial' || item.status === 'missed');
    const full = items.filter((item) => item.status === 'full');
    body += `<section class="panel"><p class="small muted" style="margin:0">Examinee</p><h2 style="margin:2px 0 8px">${esc(who ? who.displayName : 'Examinee')}</h2><p style="margin:0"><b>${esc(station ? station.title : 'Station')}</b>${topic ? ' · ' + esc(topic.title) : ''}</p><p class="small muted">${esc(osceAttemptWhen(attempt.at))}</p><div class="osce-score">${esc(osceScoreText(attempt.total))}</div></section>`;
    body += '<section class="panel"><h2>Points needing revision</h2>';
    if (!items.length) body += '<p class="muted" style="margin:0">This result has the total only. The point-by-point sheet was not saved.</p>';
    else if (!weak.length) body += '<p class="muted" style="margin:0">Every point was Full.</p>';
    else body += `<div class="list">${weak.map((item) => osceWeakHtml(item, station)).join('')}</div>`;
    body += '</section>';
    body += '<section class="panel"><h2>Points scored Full</h2>';
    if (!full.length) body += '<p class="muted" style="margin:0">No point was scored Full.</p>';
    else body += `<div class="list">${full.map((item) => osceFullHtml(item, station)).join('')}</div>`;
    body += '</section>';
    if (station) body += osceContent().suggestionListHtml(osceSuggestOpts(station), 'station_general', '');
    return body;
  }
  function pageOsceHistory() {
    const who = osceExaminee();
    const rows = osceAttempts(who.id).slice().reverse();
    const topics = osceTopics().filter((t) => osceStations(t.id).length);
    let body = osceSwitcher();
    body += '<section class="panel"><h2>Last and highest by topic</h2>';
    if (!topics.length) body += '<p class="muted" style="margin:0">No topics yet.</p>';
    else body += `<div class="list">${topics.map((t) => {
      const stats = osceTopicStats(who.id, t.id);
      return `<div class="item"><div class="main"><b>${esc(t.title)}</b><span class="small">${stats.count ? stats.count + ' result' + (stats.count === 1 ? '' : 's') : 'No result yet'}</span></div><div class="side"><span class="small">Last ${esc(osceScoreText(stats.last))}</span><span class="small">Highest ${esc(osceScoreText(stats.high))}</span></div></div>`;
    }).join('')}</div>`;
    body += '</section>';
    const latest = osceLatestByStation(who.id);
    const weak = [];
    latest.forEach((attempt) => {
      const station = osceStation(attempt.stationId);
      const topic = station ? osceTopic(station.topicId) : null;
      osceScoreItems(attempt).forEach((item) => {
        if (item.status === 'partial' || item.status === 'missed') weak.push({ attempt, station, topic, item });
      });
    });
    const bare = latest.filter((attempt) => !osceScoreItems(attempt).length).length;
    body += '<section class="panel"><h2>Points needing revision</h2><p class="small muted">Taken from the latest sitting of each station.</p>';
    if (!latest.length) body += '<p class="muted" style="margin:0">No results yet.</p>';
    else if (!weak.length && bare) body += '<p class="muted" style="margin:0">The saved results have the total only. End an exam from the scoring sheet to keep the point-by-point marks.</p>';
    else if (!weak.length) body += '<p class="muted" style="margin:0">The latest sitting of each station has no Partial or Missed point.</p>';
    else body += `<div class="list">${weak.map((row) => `<div class="stack" style="gap:4px"><div class="small muted">${esc(row.station ? row.station.title : 'Station')}${row.topic ? ' · ' + esc(row.topic.title) : ''} · ${esc(osceAttemptWhen(row.attempt.at))}</div>${osceWeakHtml(row.item, row.station)}</div>`).join('')}</div>`;
    if (weak.length && bare) body += '<p class="small muted">Some earlier results stored the total only.</p>';
    body += '</section>';
    if (!rows.length) return body + emptyBox('No results yet', 'A score appears here after a station is marked.');
    body += `<section class="panel"><h2>Past results</h2><div class="list">${rows.map((r) => {
      const station = osceStation(r.stationId);
      const topic = station ? osceTopic(station.topicId) : null;
      return `<button type="button" class="item task" data-act="osce-result" data-id="${esc(r.id)}"><span class="main"><b>${esc(station ? station.title : 'Station')}</b><span class="small">${esc(topic ? topic.title : '')}${r.at ? ' · ' + esc(osceAttemptWhen(r.at)) : ''}</span></span><span class="side"><b>${esc(osceScoreText(r.total))}</b></span></button>`;
    }).join('')}</div></section>`;
    return body;
  }
  function pageOsceResults() {
    if (!isAdmin() && !ME.osceChecked) return head('OSCE Results', '') + '<p class="muted">Checking access…</p>';
    if (!canOsce()) return '';
    const o = D.osce || {};
    let body = head('OSCE Results', '');
    if (o.error) body += trouble(o.error);
    if (!o.ready) return body + '<p class="muted">Loading results…</p>';
    oscePinTrainee();
    if (UI.osce.view === 'result' && UI.osce.attemptId) return body + pageOsceResult(UI.osce.attemptId);
    if (!osceExaminee()) {
      if (ME.role === 'trainee') return body + emptyBox('Your OSCE profile is not ready yet', 'The admin turns OSCE on for this account.');
      return body + '<section class="panel"><h2>Choose the examinee</h2>' + oscePickList() + '</section>';
    }
    return body + pageOsceHistory();
  }

  function bookState() {
    if (!UI.book) UI.book = { page: '', chapter: 0, card: 0, revealed: false, picks: {}, retry: false };
    return UI.book;
  }
  function bookQuestions(book) {
    return ((D.books && D.books.questions) || []).filter((q) => q.book === book).slice().sort((a, b) => a.chapter - b.chapter || a.number - b.number);
  }
  function bookChapters(rows) {
    const map = {};
    rows.forEach((q) => {
      if (!map[q.chapter]) map[q.chapter] = { number: q.chapter, title: q.title, count: 0 };
      map[q.chapter].count += 1;
      if (q.title) map[q.chapter].title = q.title;
    });
    return Object.keys(map).map((key) => map[key]).sort((a, b) => a.number - b.number);
  }
  function bookCards(rows) {
    const cards = [];
    let i = 0;
    while (i < rows.length) {
      const q = rows[i];
      if (q.group && q.grade === 'choice') {
        const card = [q];
        let j = i + 1;
        while (j < rows.length && rows[j].group === q.group && rows[j].grade === 'choice') {
          card.push(rows[j]);
          j += 1;
        }
        cards.push(card);
        i = j;
      } else {
        cards.push([q]);
        i += 1;
      }
    }
    return cards;
  }
  function bookSaved(questionId) {
    const who = mcqWho();
    if (!who) return null;
    return ((D.books && D.books.attempts) || []).find((row) => row.examineeId === who.id && row.questionId === questionId) || null;
  }
  function bookDone(rows) {
    const who = mcqWho();
    if (!who) return 0;
    const ids = {};
    rows.forEach((q) => { ids[q.id] = true; });
    return ((D.books && D.books.attempts) || []).filter((row) => row.examineeId === who.id && ids[row.questionId]).length;
  }
  function bookProblemNote(q) {
    if (!q.problem) return '';
    let text = q.problem;
    if (q.problem === 'empty explanation') text = 'No explanation in the source file.';
    else if (q.problem === 'answer not among options') text = 'The source answer is not one of the choices. Read it, then say whether you knew it.';
    else if (q.problem.indexOf('unparseable matching key') >= 0) text = 'This matching key could not be marked automatically.';
    return `<div class="note warn">${esc(text)}</div>`;
  }
  function bookAnswerText(q) {
    if (q.grade === 'pairs') return (q.pairs || []).map((pair) => pair.item + ': ' + pair.match).join(', ');
    return q.answer || '';
  }
  function bookResult(q) {
    const saved = bookSaved(q.id);
    let verdict = '';
    if (q.grade !== 'show' && saved) verdict = saved.correct ? '<div class="note">Correct.</div>' : '<div class="note warn">Not this time.</div>';
    const expl = q.explanation ? `<div class="book-expl">${esc(q.explanation)}</div>` : (q.problem === 'empty explanation' ? '' : '<p class="small muted">No explanation in the source file.</p>');
    const notes = q.notes ? `<p class="small muted">${esc(q.notes)}</p>` : '';
    return `<div class="note">${verdict}<p><strong>Answer.</strong> ${esc(bookAnswerText(q))}</p>${expl}${notes}</div>`;
  }
  function bookHydrate(card, st) {
    if (st.retry || st.revealed || Object.keys(st.picks).length) return;
    let found = false;
    card.forEach((q) => {
      const saved = bookSaved(q.id);
      if (!saved) return;
      found = true;
      if (q.grade === 'pairs') {
        try { st.picks[q.id] = JSON.parse(saved.selected || '{}'); } catch (e) { st.picks[q.id] = {}; }
      } else if (saved.selected) st.picks[q.id] = saved.selected;
    });
    if (found) st.revealed = true;
  }
  function bookChoiceLabel(opt) {
    if (!opt.text || opt.text === opt.key) return String(opt.key);
    return opt.key + '. ' + opt.text;
  }
  function bookMcqHtml(q, st) {
    const pick = st.picks[q.id] || '';
    const options = q.options.map((opt) => `<label class="item"><input type="radio" name="book-${esc(q.id)}" data-change="book-choose" data-book-q="${esc(q.id)}" value="${esc(opt.key)}" ${pick === opt.key ? 'checked' : ''} ${st.revealed ? 'disabled' : ''}><span class="main"><b>${esc(opt.key)}. ${esc(opt.text)}</b></span></label>`).join('');
    const action = st.revealed ? btn('book-again', 'Answer again', '', 'ghost') : btn('book-check', 'Check answer', '', 'primary');
    return `<section class="panel">${bookProblemNote(q)}<h2 style="margin-top:4px">${q.number}. ${esc(q.stem)}</h2><div class="list" style="margin-top:8px">${options}</div>${st.revealed ? bookResult(q) : ''}<div class="row">${action}</div></section>`;
  }
  function bookGroupHtml(card, st) {
    const first = card[0];
    const directions = first.directions ? `<p>${esc(first.directions)}</p>` : '';
    const list = first.options.map((opt) => `<div>${esc(opt.key)}. ${esc(opt.text)}</div>`).join('');
    const rows = card.map((q) => {
      const pick = st.picks[q.id] || '';
      const select = `<select class="inp" data-change="book-choose" data-book-q="${esc(q.id)}" ${st.revealed ? 'disabled' : ''}><option value="">Choose</option>${q.options.map((opt) => `<option value="${esc(opt.key)}" ${pick === opt.key ? 'selected' : ''}>${esc(opt.key)}</option>`).join('')}</select>`;
      return `<div class="row"><b>${q.number}.</b> <span>${esc(q.stem)}</span> ${select}</div>${bookProblemNote(q)}`;
    }).join('');
    const action = st.revealed ? btn('book-again', 'Answer again', '', 'ghost') : btn('book-check', 'Check answer', '', 'primary');
    return `<section class="panel">${directions}<div class="note">${list}</div>${rows}${st.revealed ? card.map((q) => bookResult(q)).join('') : ''}<div class="row">${action}</div></section>`;
  }
  function bookPairsHtml(q, st) {
    const picks = st.picks[q.id] || {};
    const rows = (q.pairs || []).map((pair) => {
      const pick = picks[pair.item] || '';
      const item = q.options.find((opt) => String(opt.key).toLowerCase() === String(pair.item).toLowerCase());
      const select = `<select class="inp" data-change="book-choose" data-book-q="${esc(q.id)}" data-book-item="${esc(pair.item)}" ${st.revealed ? 'disabled' : ''}><option value="">Choose</option>${(q.choices || []).map((opt) => `<option value="${esc(opt.key)}" ${pick === opt.key ? 'selected' : ''}>${esc(bookChoiceLabel(opt))}</option>`).join('')}</select>`;
      return `<div class="row"><b>${esc(pair.item)}.</b> <span>${esc(item ? item.text : pair.item)}</span> ${select}</div>`;
    }).join('');
    const action = st.revealed ? btn('book-again', 'Answer again', '', 'ghost') : btn('book-check', 'Check answer', '', 'primary');
    return `<section class="panel">${bookProblemNote(q)}<h2 style="margin-top:4px">${q.number}. ${esc(q.stem)}</h2>${rows}${st.revealed ? bookResult(q) : ''}<div class="row">${action}</div></section>`;
  }
  function bookShowHtml(q, st) {
    const options = q.options.map((opt) => `<div>${esc(opt.key)}. ${esc(opt.text)}</div>`).join('');
    const saved = bookSaved(q.id);
    let action = btn('book-reveal', 'Show the answer');
    if (st.revealed) {
      action = `<div class="row">${btn('book-grade', 'I knew it', `data-book-q="${esc(q.id)}" data-status="done_right"`)}${btn('book-grade', 'Needs review', `data-book-q="${esc(q.id)}" data-status="wrong_needs_review"`, 'ghost')}</div>`;
      if (saved) action += `<p class="small muted">${saved.status === 'done_right' ? 'Marked as known.' : 'Saved for review.'}</p>`;
    }
    return `<section class="panel">${bookProblemNote(q)}<h2 style="margin-top:4px">${q.number}. ${esc(q.stem)}</h2><div class="note">${options}</div>${st.revealed ? bookResult(q) : ''}${action}</section>`;
  }
  function bookCardHtml(card, st) {
    const first = card[0];
    if (!first) return '';
    if (first.grade === 'show') return bookShowHtml(first, st);
    if (first.grade === 'pairs') return bookPairsHtml(first, st);
    if (card.length > 1 || first.group) return bookGroupHtml(card, st);
    return bookMcqHtml(first, st);
  }
  function currentBookCard() {
    const st = bookState();
    const rows = bookQuestions(st.page).filter((q) => q.chapter === st.chapter);
    const cards = bookCards(rows);
    if (st.card >= cards.length) st.card = 0;
    return cards[st.card] || [];
  }
  function bookList(label, chapters, rows) {
    let body = head(label, chapters.length + ' chapters.');
    const who = mcqWho();
    if (!who) {
      if (ME.role !== 'admin') return body + emptyBox('Your practice profile is not ready yet', 'Answers are saved on the examinee linked to this account.');
      const people = mcqPeople();
      if (!people.length) return body + emptyBox('No examinee yet', 'Add an examinee on the OSCE page first.');
      return body + `<section class="panel"><h2>Choose the examinee</h2><div class="list">${people.map((r) => `<button type="button" class="item task" data-act="mcq-pick" data-id="${esc(r.id)}"><span class="main"><b>${esc(r.displayName)}</b></span></button>`).join('')}</div></section>`;
    }
    body += `<div class="panel osce-switch"><span class="small">Examinee</span><b>${esc(who.displayName)}</b>${ME.role === 'admin' ? btn('mcq-clear', 'Change', '', 'sm ghost') : ''}</div>`;
    if (!chapters.length) return body + emptyBox('No chapters in this book', 'The questions have not been loaded.');
    body += chapters.map((ch) => {
      const mine = rows.filter((q) => q.chapter === ch.number);
      return `<div class="row" style="margin:6px 0">${btn('book-chapter', 'Chapter ' + ch.number + ' · ' + esc(ch.title), 'data-chapter="' + ch.number + '"', 'book-chapter')}<span class="small muted">${mine.length} questions · ${bookDone(mine)} answered</span></div>`;
    }).join('');
    return body;
  }
  function bookPractice(label, chapters, rows, st) {
    const cards = bookCards(rows);
    if (st.card < 0) st.card = 0;
    if (st.card >= cards.length) st.card = 0;
    const card = cards[st.card] || [];
    bookHydrate(card, st);
    const chapter = chapters.find((ch) => ch.number === rows[0].chapter) || { number: rows[0].chapter, title: rows[0].title };
    let body = head(label, 'Chapter ' + chapter.number + ' · ' + esc(chapter.title));
    body += `<div class="row">${btn('book-back', 'All chapters', '', 'ghost')}<span class="small muted">${st.card + 1} of ${cards.length}</span></div>`;
    body += bookCardHtml(card, st);
    body += `<div class="row">${btn('book-step', 'Previous', 'data-dir="-1"', 'ghost')}${btn('book-step', 'Next', 'data-dir="1"')}</div>`;
    return body;
  }
  function pageBook(book, label) {
    if (!canSee('mcq')) return head(label, '') + emptyBox('This section is closed', 'The admin has not opened the question bank on this account.');
    const bank = D.books || { ready: false, questions: [], error: '' };
    if (!bank.ready) {
      if (S.ensureBookBank) S.ensureBookBank();
      return head(label, '') + '<p class="muted">Loading this book…</p>';
    }
    if (bank.error && !(bank.questions || []).length) return head(label, '') + `<div class="note bad">${esc(bank.error)}</div>` + btn('book-retry', 'Try again');
    const st = bookState();
    if (st.page !== book) {
      st.page = book;
      st.chapter = 0;
      st.card = 0;
      st.revealed = false;
      st.picks = {};
      st.retry = false;
    }
    const rows = bookQuestions(book);
    const chapters = bookChapters(rows);
    if (!st.chapter) return bookList(label, chapters, rows);
    const chapterRows = rows.filter((q) => q.chapter === st.chapter);
    if (!chapterRows.length) {
      st.chapter = 0;
      return bookList(label, chapters, rows);
    }
    return bookPractice(label, chapters, chapterRows, st);
  }

  // ---------------------------------------------------------------- SOE self-training
  let soeClock = null;
  let soeVisit = 0;
  let soeVisitSeen = false;
  let soeAsked = 0;
  function noteSoeVisit() {
    const on = UI.page === 'soe-self-training';
    if (on && !soeVisitSeen) soeVisit += 1;
    soeVisitSeen = on;
  }
  function soeLib() {
    if (!window.SoeContent) throw new Error('The SOE script did not load.');
    return window.SoeContent;
  }
  function soeState() {
    if (!UI.soeRun) {
      UI.soeRun = {
        examineeId: '', phase: 'pick', stationId: '', qIndex: 0, onlyIds: null,
        revealed: false, checks: {}, running: false, startedAt: 0, frozen: 0,
        results: [], saving: false, saved: false, saveError: '',
      };
    }
    return UI.soeRun;
  }
  function soeElapsed() {
    const st = soeState();
    const base = st.frozen || 0;
    if (!st.running) return base;
    return base + Math.max(0, Math.floor((Date.now() - st.startedAt) / 1000));
  }
  function soeSlot(id) {
    const st = soeState();
    if (!st.byId) st.byId = {};
    if (!st.byId[id]) st.byId[id] = { checks: {}, revealed: false, frozen: 0, resume: false, visited: false };
    return st.byId[id];
  }
  function soeSaveCurrent() {
    const st = soeState();
    if (st.phase !== 'question') return;
    const list = soeRunQuestions(soeStation());
    const q = list[st.qIndex];
    if (!q) return;
    const slot = soeSlot(q.id);
    slot.checks = Object.assign({}, st.checks || {});
    slot.revealed = !!st.revealed;
    slot.frozen = soeElapsed();
    slot.resume = !!st.running && !st.revealed;
    slot.visited = true;
    st.frozen = slot.frozen;
    st.running = false;
  }
  function soeMove(index) {
    const st = soeState();
    const list = soeRunQuestions(soeStation());
    if (!list.length || index < 0 || index >= list.length) return;
    if (st.phase === 'question') soeSaveCurrent();
    const q = list[index];
    const prior = !!(st.byId && st.byId[q.id] && st.byId[q.id].visited);
    const slot = soeSlot(q.id);
    if (!prior) {
      slot.checks = {};
      slot.revealed = false;
      slot.frozen = 0;
      slot.resume = true;
      slot.visited = true;
    }
    st.phase = 'question';
    st.qIndex = index;
    st.checks = Object.assign({}, slot.checks || {});
    st.revealed = !!slot.revealed;
    st.frozen = slot.frozen || 0;
    st.startedAt = Date.now();
    st.running = !slot.revealed && !!slot.resume;
    render();
    window.scrollTo(0, 0);
  }
  function soeLiveSlot(q) {
    const st = soeState();
    const list = soeRunQuestions(soeStation());
    const current = list[st.qIndex];
    if (st.phase === 'question' && current && q && current.id === q.id) {
      return { checks: st.checks || {}, revealed: !!st.revealed, frozen: soeElapsed(), visited: true, running: !!st.running };
    }
    const slot = st.byId && q && st.byId[q.id];
    if (!slot || !slot.visited) return null;
    return slot;
  }
  function soeStatus(q) {
    const slot = soeLiveSlot(q);
    if (!slot) return { key: 'new', label: 'Not visited', cls: 'info' };
    if (!slot.revealed) return { key: 'progress', label: 'In progress', cls: 'pending' };
    const pass = soeLib().score(q.answerPoints, slot.checks || {}, q).pass;
    return pass ? { key: 'pass', label: 'Pass', cls: 'approved' } : { key: 'fail', label: 'Fail', cls: 'rejected' };
  }
  function soePreview(text) {
    const s = String(text || '').replace(/\s+/g, ' ').trim();
    return s.length > 72 ? s.slice(0, 69) + '…' : s;
  }
  function soeBuildResults() {
    const list = soeRunQuestions(soeStation());
    const byId = soeState().byId || {};
    return list.map((q, i) => {
      const slot = byId[q.id];
      const revealed = !!(slot && slot.revealed);
      const checks = slot && slot.checks ? slot.checks : {};
      const pass = revealed && soeLib().score(q.answerPoints, checks, q).pass;
      return {
        id: q.id,
        questionNumber: q.questionNumber || (i + 1),
        pass: !!pass,
        seconds: slot ? (slot.frozen || 0) : 0,
      };
    });
  }
  function openSoeQuestions() {
    const st = soeState();
    if (st.phase !== 'question') return;
    const list = soeRunQuestions(soeStation());
    const body = `<div class="list">${list.map((q, i) => {
      const status = soeStatus(q);
      const here = i === st.qIndex ? ' aria-current="true"' : '';
      return `<button type="button" class="item task soe-qitem" data-act="soe-jump" data-index="${i}" data-soe-qstatus="${status.key}"${here}><span class="main"><b>Question ${i + 1}</b><span class="small">${esc(soePreview(q.prompt))}</span></span><span class="pill ${status.cls}">${esc(status.label)}</span></button>`;
    }).join('')}</div>`;
    openModal('Questions', body, { wide: true, intro: 'Open any question. Its ticks, answer, and stopwatch stay as you left them.' });
  }
  function syncSoeClock() {
    const st = UI.soeRun;
    const on = !!(UI.page === 'soe-self-training' && st && st.phase === 'question' && st.running);
    if (on && !soeClock) soeClock = setInterval(soeClockTick, 250);
    if (!on && soeClock) { clearInterval(soeClock); soeClock = null; }
  }
  function soeClockTick() {
    const el = document.querySelector('[data-soe-clock]');
    const st = UI.soeRun;
    if (!el || !st || st.phase !== 'question') return;
    el.textContent = soeLib().clockText(soeElapsed());
    el.setAttribute('data-soe-running', st.running ? '1' : '0');
  }
  function soePack() {
    return D.soe || { ready: false, allow: false, stations: [], attempts: [], error: '' };
  }
  function soeStations() {
    return (soePack().stations || []).slice();
  }
  function soeStation(id) {
    return soeStations().find((s) => s.id === (id || soeState().stationId)) || null;
  }
  function soeRunQuestions(station) {
    const all = (station && station.questions) || [];
    const only = soeState().onlyIds;
    if (!only) return all.slice();
    return all.filter((q) => only.indexOf(q.id) >= 0);
  }
  function soeSyncExaminee() {
    const st = soeState();
    const rows = osceExaminees();
    if (ME.role === 'trainee') {
      const own = rows.find((e) => e.userId && e.userId === ME.uid);
      st.examineeId = own ? own.id : '';
      return;
    }
    if (st.examineeId && !rows.some((e) => e.id === st.examineeId)) st.examineeId = '';
  }
  function soeExaminee() {
    return osceExaminees().find((e) => e.id === soeState().examineeId) || null;
  }
  function soePickList() {
    const rows = osceExaminees();
    if (!rows.length) return emptyBox('No examinee yet', isAdmin() ? 'Add one on OSCE Prep. Access stays off until you turn it on.' : 'Your OSCE profile is not linked yet.');
    return `<div class="list">${rows.map((r) => `<button type="button" class="item task" data-act="soe-pick" data-id="${esc(r.id)}"><span class="main"><b>${esc(r.displayName)}</b><span class="small">${esc(r.hasOsceAccess ? 'Access on' : 'Access off')}</span></span></button>`).join('')}</div>`;
  }
  function soeSwitcher(who) {
    const change = ME.role === 'trainee' ? '' : btn('soe-clear', 'Change', '', 'sm ghost');
    return `<div class="panel osce-switch"><span class="small">Examinee</span><b>${esc(who.displayName)}</b>${change}</div>`;
  }
  function soeAllowControl(on) {
    return `<label class="soe-allow"><input type="checkbox" data-change="soe-allow" ${on ? 'checked' : ''}> Allow all OSCE examinees to access SOE Self-Training</label>`;
  }
  async function soeFinish() {
    const st = soeState();
    soeSaveCurrent();
    st.results = soeBuildResults();
    st.phase = 'summary';
    st.running = false;
    st.saving = true;
    st.saved = false;
    st.saveError = '';
    render();
    const who = soeExaminee();
    try {
      await S.saveSoeAttempt({
        examineeId: st.examineeId,
        examineeName: who ? who.displayName : '',
        stationId: st.stationId,
        questions: st.results.map((r) => ({ id: r.id, questionNumber: r.questionNumber, pass: !!r.pass, seconds: r.seconds })),
      });
      st.saving = false;
      st.saved = true;
    } catch (err) {
      st.saving = false;
      st.saved = false;
      st.saveError = (err && err.message) || 'The attempt could not be saved.';
    }
    render();
  }
  function soeRedo(failedOnly) {
    const st = soeState();
    const failed = (st.results || []).filter((r) => !r.pass).map((r) => r.id);
    if (failedOnly && !failed.length) return;
    st.onlyIds = failedOnly ? failed : null;
    st.results = [];
    st.byId = {};
    st.qIndex = 0;
    st.phase = 'scenario';
    st.revealed = false;
    st.checks = {};
    st.running = false;
    st.startedAt = 0;
    st.frozen = 0;
    st.saving = false;
    st.saved = false;
    st.saveError = '';
    render();
    window.scrollTo(0, 0);
  }
  function soeTopicsHtml(stations) {
    return soeLib().TOPICS.map((topic) => {
      const rows = stations.filter((s) => s.topic === topic);
      const list = rows.length
        ? `<div class="list">${rows.map((s) => `<button type="button" class="item task" data-act="soe-station" data-id="${esc(s.id)}"><span class="main"><b>${esc(s.title)}</b><span class="small">${(s.questions || []).length} ${(s.questions || []).length === 1 ? 'question' : 'questions'}</span></span></button>`).join('')}</div>`
        : '<p class="muted small" style="margin:0">No stations yet.</p>';
      return `<section class="panel"><h2>${esc(topic)}</h2>${list}</section>`;
    }).join('');
  }
  function soeScenarioHtml(station) {
    return `<div data-soe-phase="scenario"><section class="panel"><h2>Scenario</h2><p style="white-space:pre-wrap;margin:0">${esc(station.scenario)}</p></section><div class="row">${btn('soe-back', 'All stations', '', 'ghost')}${btn('soe-begin', 'Next', '', 'primary')}</div></div>`;
  }
  function soeQuestionHtml(station) {
    const st = soeState();
    const list = soeRunQuestions(station);
    const q = list[st.qIndex];
    if (!q) return emptyBox('That question is not on this station', '');
    const clock = soeLib().clockText(soeElapsed());
    const first = st.qIndex <= 0;
    const last = st.qIndex >= list.length - 1;
    let body = `<div data-soe-phase="question"><details class="soe-scenario"><summary>View Scenario</summary><p style="white-space:pre-wrap">${esc(station.scenario)}</p></details>`;
    body += `<div class="row"><p class="small muted" style="margin:12px 0 4px">Question ${st.qIndex + 1} of ${list.length}</p>${btn('soe-back', 'All stations', '', 'sm ghost')}</div>`;
    body += `<div class="row soe-qnav">${btn('soe-prev', 'Previous', first ? 'disabled' : '', 'ghost')}${btn('soe-advance', 'Next', last ? 'disabled' : '', 'ghost')}${btn('soe-questions', 'Questions', '', '')}</div>`;
    body += `<h2 style="margin:0 0 8px">${esc(q.prompt)}</h2>`;
    body += `<div class="soe-clock" data-soe-clock data-soe-running="${st.running ? '1' : '0'}" role="timer" aria-label="Question stopwatch">${esc(clock)}</div>`;
    if (!st.revealed) {
      body += `<div class="row" style="margin-top:12px">${btn('soe-show', 'Show Answer', '', 'primary')}</div>`;
    } else {
      const verdict = soeLib().score(q.answerPoints, st.checks, q);
      const need = soeLib().minToPass(q, (q.answerPoints || []).length);
      if (need) body += `<p class="soe-min" data-soe-min="${need}">Check at least ${need} to pass</p>`;
      body += '<ul class="soe-check">';
      (q.answerPoints || []).forEach((point) => {
        const on = !!st.checks[point.id];
        const must = point.critical === true ? ' <span class="soe-critical">Critical (Must-Say)</span>' : '';
        body += `<li><label><input type="checkbox" data-change="soe-point" data-id="${esc(point.id)}" ${on ? 'checked' : ''}>${esc(point.text)}${must}</label></li>`;
      });
      body += '</ul>';
      body += `<p style="margin:12px 0"><span class="pill ${verdict.pass ? 'approved' : 'rejected'}" data-soe-verdict="${verdict.pass ? 'pass' : 'fail'}">${verdict.pass ? 'Pass' : 'Fail'}</span></p>`;
      if (last) body += `<div class="row">${btn('soe-finish', 'Finish Station', '', 'primary')}</div>`;
    }
    body += '</div>';
    return body;
  }
  function soeSummaryHtml(station) {
    const st = soeState();
    const byId = {};
    ((station && station.questions) || []).forEach((q) => { byId[q.id] = q; });
    const rows = (st.results || []).map((r, i) => {
      const q = byId[r.id];
      const prompt = q ? q.prompt : ('Question ' + (r.questionNumber || (i + 1)));
      return `<div class="item"><div class="main"><b>Question ${i + 1}</b><span class="small">${esc(prompt)}</span></div><span class="pill ${r.pass ? 'approved' : 'rejected'}" data-soe-result="${r.pass ? 'pass' : 'fail'}">${r.pass ? 'Pass' : 'Fail'}</span></div>`;
    }).join('');
    const failed = (st.results || []).filter((r) => !r.pass);
    const save = st.saving
      ? '<p class="small muted">Saving…</p>'
      : (st.saved ? '<p class="small">Saved for this examinee.</p>' : (st.saveError ? `<div class="note bad">${esc(st.saveError)}</div>` : ''));
    const redoFailed = failed.length ? btn('soe-redo-failed', 'Redo Failed Questions Only', '', 'ghost') : '';
    return `<div data-soe-phase="summary"><section class="panel"><h2>Station summary</h2><div class="list" data-soe-summary>${rows}</div></section>${save}<div class="row">${btn('soe-redo', 'Redo Entire Station', '', 'primary')}${redoFailed}${btn('soe-back', 'All stations', '', 'ghost')}</div></div>`;
  }
  function pageSoe() {
    const pending = !isAdmin() && (!ME.osceChecked || !ME.soeChecked);
    const allow = !!(soePack().allow || ME.soeAllow);
    const tools = isAdmin() ? soeAllowControl(allow) : '';
    const title = head('SOE Self-Training', 'One question at a time. The stopwatch starts on its own.', tools);
    if (pending) return title + '<p class="muted">Loading SOE…</p>';
    if (!canSoe()) return title + emptyBox('This section is closed', 'SOE Self-Training stays with the admin until it is opened for OSCE examinees.');
    let pack = soePack();
    if (pack.ready && !pack.stationsLoaded && !pack.stationsLoading && S && typeof S.ensureSoeStations === 'function' && soeAsked !== soeVisit) {
      soeAsked = soeVisit;
      S.ensureSoeStations();
      pack = soePack();
    }
    if (!pack.ready || !pack.stationsLoaded) {
      if (pack.ready && pack.error && !pack.stationsLoading) return title + `<div class="note bad">${esc(pack.error)} ${btn('soe-retry', 'Try again', '', 'sm ghost')}</div>`;
      return title + '<p class="muted">Loading SOE…</p>';
    }
    let body = title;
    if (pack.error) body += trouble(pack.error);
    if (!(D.osce && D.osce.ready)) return body + '<p class="muted">Loading examinees…</p>';
    soeSyncExaminee();
    const who = soeExaminee();
    if (!who) return body + `<section class="panel" data-soe-phase="pick"><h2>Choose the examinee</h2>${soePickList()}</section>`;
    body += soeSwitcher(who);
    const station = soeStation();
    const phase = soeState().phase;
    if (station && (phase === 'scenario' || phase === 'question' || phase === 'summary')) {
      body += `<p class="small muted" style="margin:8px 0">${esc(station.topic)} · ${esc(station.title)}</p>`;
      if (phase === 'scenario') body += soeScenarioHtml(station);
      else if (phase === 'question') body += soeQuestionHtml(station);
      else body += soeSummaryHtml(station);
      return body;
    }
    body += `<div data-soe-phase="topics">${soeTopicsHtml(pack.stations || [])}</div>`;
    return body;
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
  let reopenSlot = null;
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
  function openReason(title, id, accept, kind) {
    openModal(title, F.area('note', 'Reason', '', { req: true }), {
      submitLabel: accept ? 'Accept' : 'Not accept',
      danger: !accept,
      onSubmit: async (v) => {
        if (!v.note) throw new Error('Write the reason.');
        if (kind === 'intake') await S.decideIntake(id, accept, v.note);
        else if (kind === 'panel') await S.decidePanel(id, accept, v.note);
        else await S.decideInref(id, accept, v.note);
        return accept ? 'Accepted' : 'Not accepted';
      },
    });
  }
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
  async function saveEntry(type, payload, existingId) {
    if (isAdmin()) {
      await S.saveRecord(Object.assign({ id: existingId || uuid(), type }, payload));
      return existingId ? 'Saved' : 'Added';
    }
    await S.submit(Object.assign({ id: uuid(), type }, payload, { memberId: ME.memberId }));
    return `Sent to ${adminName()} for approval`;
  }
  function memberField(type, rec, defId) {
    if (!isAdmin()) return '';
    return F.select('memberId', 'Resident', residentOpts(), rec ? rec.memberId : (defId || ''), { req: true, blank: 'Choose…' });
  }
  function delButton(rec) { return rec && isAdmin() ? `<button type="button" class="btn danger" data-act="rec-del" data-id="${esc(rec.id)}">Delete</button>` : ''; }

  function openEntryForm(type, rec, ctx = {}) {
    if (!canSubmit()) { toast(S.kind === 'claude' ? 'Connect your account first (Home page).' : 'Your account cannot submit yet.', true); return; }
    const today = todayISO();
    const editing = !!rec;
    const sendLabel = isAdmin() ? 'Save' : 'Send for approval';
    const intro = isAdmin() ? '' : `This waits for ${adminName()}'s approval.`;
    if (type === 'pick') {
      const types = ['case', 'cl', 'consult', 'clinicnew', 'leave', 'excuse', 'cosign'].filter((t) => canSee(TYPES[t].page));
      openModal('Log something', types.length ? `<div class="row">${types.map((t) => btn('add', esc(TYPES[t].label), `data-type="${t}"`)).join('')}</div>` : '<p class="muted">Nothing on your account can be logged from here.</p>', {});
      return;
    }
    if (TYPES[type] && !isAdmin() && !canSee(TYPES[type].page)) { toast('That page is closed on your account.', true); return; }
    if (type === 'case') {
      const dates = rec ? caseDates(rec) : [today];
      const dateFields = `<div id="case-dates">${dates.map((d, i) => `<div class="field"><label for="f-dates-${i}">${i ? 'Another date' : 'Date seen'}</label><input id="f-dates-${i}" name="dates" type="date" value="${esc(d)}" ${i === 0 ? 'required' : ''}></div>`).join('')}</div>${btn('case-date', 'Add another date', '', 'sm ghost')}`;
      openModal(editing ? 'Edit new case' : 'Log a new case', [
        memberField(type, rec),
        F.text('initials', 'Patient initials', rec ? (rec.initials || '') : '', { req: true, ph: 'e.g. A.M.' }),
        F.select('clinic', 'Clinic', clinicsList().map((c) => [c.key, clinicLabel(c)]), rec ? rec.clinic : '', { req: true, blank: 'Choose…' }),
        dateFields,
        rec && rec.mrn ? F.text('mrn', 'MRN already saved on this log', rec.mrn, { mono: true, hint: 'Older logs used an MRN. Clear this if it should not stay.' }) : '',
        F.area('notes', 'Notes (optional)', rec ? rec.notes : ''),
      ].join(''), {
        intro: editing ? 'This updates the approved log.' : intro,
        submitLabel: sendLabel,
        extra: delButton(rec),
        onSubmit: (v) => {
          const seen = cleanDates(v.dates);
          if (!v.initials && !v.mrn) throw new Error('Write the patient initials.');
          if (v.initials && v.initials.length > 20) throw new Error('Use initials only, not the full name.');
          if (!v.clinic) throw new Error('Choose the clinic.');
          if (!seen.length) throw new Error('Add the date the patient was seen.');
          const payload = { memberId: v.memberId, initials: v.initials, clinic: v.clinic, date: seen[0], dates: seen, notes: v.notes || '' };
          if (v.mrn) payload.mrn = v.mrn;
          return saveEntry('case', payload, rec && rec.id);
        },
      });
      return;
    }
    if (type === 'cl') {
      openModal(editing ? 'Edit CL round case' : 'Add a CL round case', [
        memberField(type, rec),
        `<div class="fgrid">${F.date('date', 'Round date', rec ? rec.date : today, { req: true })}${F.text('mrn', 'MRN', rec ? rec.mrn : '', { req: true, mono: true, inputmode: 'numeric' })}</div>`,
        F.radios('round', 'Admission or consultation', [['admission', 'Admission'], ['consultation', 'Consultation']], clRound(rec), { req: !rec || !!clRound(rec) }),
        F.radios('origin', 'Is this a new round?', [['new', 'New this month'], ['endorsed', 'Endorsed from last month']], rec && rec.origin === 'endorsed' ? 'endorsed' : 'new', { req: true }),
        F.radios('follow', 'Follow-up', [['active', 'Still with us'], ['off', 'Signed off']], rec && rec.follow === 'off' ? 'off' : 'active', { req: true }),
        `<div class="fgrid">${F.text('age', 'Age (years)', rec ? rec.age : '', { inputmode: 'numeric' })}${F.text('ward', 'Referring ward or unit', rec ? rec.ward : '', { ph: 'e.g. PICU, Ward 7B, ER' })}</div>`,
        F.area('referral', 'Reason for referral', rec ? rec.referral : '', { req: true, ph: 'Why the team asked us to see the patient' }),
        `<div class="fgrid">${F.text('dx', 'Working diagnosis', rec ? rec.dx : '')}${F.text('meds', 'Medications', rec ? rec.meds : '')}</div>`,
        F.area('plan', 'Plan / recommendations', rec ? rec.plan : ''),
      ].join(''), { intro: `No patient names or dates of birth, please — the MRN is enough. ${intro}`, submitLabel: sendLabel, extra: delButton(rec), onSubmit: (v) => {
        if (!v.referral) throw new Error('Write the reason for referral.');
        const round = v.round === 'admission' || v.round === 'consultation' ? v.round : '';
        if ((!rec || clRound(rec)) && !round) throw new Error('Choose Admission or Consultation.');
        const payload = { memberId: v.memberId, date: v.date, mrn: v.mrn, age: v.age || '', ward: v.ward || '', referral: v.referral, dx: v.dx || '', meds: v.meds || '', plan: v.plan || '', origin: v.origin === 'endorsed' ? 'endorsed' : 'new', follow: v.follow === 'off' ? 'off' : 'active' };
        if (round) payload.round = round;
        return saveEntry('cl', payload, rec && rec.id);
      } });
      return;
    }
    if (type === 'cosign') {
      if (!ME.memberId) { toast('Your account needs to be connected to your name in the department list first.', true); return; }
      const to = sortMembers((D.members || []).filter((m) => ['consultant', 'fellow'].includes(m.grp) && m.id !== ME.memberId).map((m) => m.id));
      if (!to.length) { toast('There are no consultants in the department list yet.', true); return; }
      openModal('Ask for a co-signature', [
        F.select('toId', 'Send to', to.map((id) => [id, mname(id)]), '', { req: true, blank: 'Choose…' }),
        `<div class="fgrid">${F.date('date', 'Date of the note', today, { req: true })}${F.text('mrn', 'MRN', '', { req: true, mono: true, inputmode: 'numeric' })}</div>`,
        F.select('what', 'What needs signing', COSIGN_DOCS.map((x) => [x, x]), COSIGN_DOCS[0], { req: true }),
        F.area('message', 'Message', '', { ph: 'Anything they should know before signing' }),
      ].join(''), { intro: 'They see this on their Co-sign page the next time they open the hub.', submitLabel: 'Send request', onSubmit: async (v) => {
        if (!v.toId) throw new Error('Choose who should sign it.');
        const who = (D.members || []).find((m) => m.id === v.toId);
        if (!who || (who.grp !== 'consultant' && who.grp !== 'fellow') || who.id === ME.memberId) {
          throw new Error('Send it to a consultant or fellow, not to yourself.');
        }
        await S.submit({ id: uuid(), type: 'cosign', memberId: ME.memberId, toId: v.toId, date: v.date, mrn: v.mrn, what: v.what, message: v.message || '' });
        return `Sent to ${mname(v.toId)}`;
      } });
      return;
    }
    if (type === 'report' && !rec) {
      toast('Reports are assigned by the admin or Dr. Alameera. The resident marks one done when it is written.', true);
      return;
    }
    if (type === 'consult') {
      const t = availableTurn(turnFor(type, UI.month || defaultMonth()), UI.month || defaultMonth());
      const digits = rec && rec.mrn ? String(rec.mrn).replace(/\D/g, '') : '';
      const mrn3 = rec ? (rec.mrn3 || (digits.length >= 3 ? digits.slice(-3) : '')) : '';
      const keptMrn = rec && rec.mrn
        ? F.text('mrn', 'Full MRN already saved', rec.mrn, { mono: true, hint: 'Older logs used the full MRN. Clear this only if it should not stay.' })
        : '';
      openModal(editing ? 'Edit consultation' : (isAdmin() ? 'Add consultation' : 'I took a consultation'), [
        memberField(type, rec, t.nextId),
        F.text('initials', 'Patient initials', rec ? (rec.initials || '') : '', { req: true, ph: 'e.g. A.M.' }),
        F.text('mrn3', 'Last 3 numbers of the MRN', mrn3, { req: true, mono: true, inputmode: 'numeric', hint: 'Exactly 3 numbers' }),
        F.radios('team', 'Our team', [['primary', 'Primary team'], ['consult', 'Consultation team']], rec ? (rec.team || '') : '', { req: true }),
        F.date('date', 'Date', rec ? rec.date : today, { req: true }),
        keptMrn,
        F.area('notes', 'Notes (optional)', rec ? rec.notes : ''),
      ].join(''), { introHtml: (isAdmin() && !editing ? `Next in turn: <b>${esc(mname(t.nextId))}</b>. ` : '') + esc(intro), submitLabel: sendLabel, extra: delButton(rec), onSubmit: (v) => {
        const initials = String(v.initials || '').trim();
        const last3 = String(v.mrn3 || '').trim();
        if (!initials || initials.length > 20) throw new Error('Write the patient initials.');
        if (!/^\d{3}$/.test(last3)) throw new Error('Enter the last 3 numbers of the MRN.');
        if (v.team !== 'primary' && v.team !== 'consult') throw new Error('Choose primary team or consultation team.');
        const payload = { memberId: v.memberId, date: v.date, initials, mrn3: last3, team: v.team, notes: v.notes || '' };
        if (v.mrn) payload.mrn = String(v.mrn).trim();
        return saveEntry('consult', payload, rec && rec.id);
      } });
      return;
    }
    if (type === 'report') {
      const t = availableTurn(turnFor(type, UI.month || defaultMonth()), UI.month || defaultMonth());
      openModal(editing ? 'Edit medical report' : (isAdmin() ? 'Add medical report' : 'I wrote a medical report'), [
        memberField(type, rec, t.nextId),
        `<div class="fgrid">${F.date('date', 'Date', rec ? rec.date : today, { req: true })}${F.text('mrn', 'Patient MRN', rec ? rec.mrn : '', { req: true, mono: true, inputmode: 'numeric' })}</div>`,
        F.area('notes', 'Notes (optional)', rec ? rec.notes : ''),
      ].join(''), { introHtml: isAdmin() && !editing ? `Next in turn: <b>${esc(mname(t.nextId))}</b>.` : esc(intro), submitLabel: sendLabel, extra: delButton(rec), onSubmit: (v) => saveEntry('report', { memberId: v.memberId, date: v.date, mrn: v.mrn, notes: v.notes || '' }, rec && rec.id) });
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
      return;
    }
    if (type === 'excuse') {
      openModal(editing ? 'Edit clinic excuse' : (isAdmin() ? 'Add clinic excuse' : 'Request to be excused from clinic'), [
        memberField(type, rec),
        F.date('date', 'Clinic date', rec ? rec.date : today, { req: true }),
        F.radios('session', 'Which session', SESSIONS, rec ? rec.session : 'AM', { req: true }),
        F.select('clinic', 'Clinic', clinicsList().map((c) => [c.key, clinicLabel(c)]), rec ? rec.clinic : '', { req: true, blank: 'Choose…' }),
        F.radios('reason', 'Reason', EXCUSE_REASONS.map((x) => [x, x]), rec ? rec.reason : 'Post-call', { req: true }),
        F.area('details', 'Details', rec ? rec.details : '', { req: true, ph: 'Write what it is, e.g. on call the night before in the ER', hint: 'Required for every request.' }),
      ].join(''), { intro: isAdmin() ? intro : `This goes to ${adminName()} first. After approval, the consultant of that clinic sees it on their home page.`, submitLabel: sendLabel, extra: delButton(rec), onSubmit: (v) => {
        if (!v.clinic) throw new Error('Choose the clinic.');
        if (!v.details) throw new Error('Write the details of the excuse.');
        return saveEntry('excuse', { memberId: v.memberId, date: v.date, session: v.session, clinic: v.clinic, reason: v.reason, details: v.details }, rec && rec.id);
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
    return { consultant: 'consultant', fellow: 'fellow', resident: 'resident', rotfellow: 'rotfellow', rotresident: 'rotresident', allied: 'allied' }[grp] || 'viewer';
  }
  function grantablePages() {
    const out = [];
    NAV_GROUPS.forEach(([, items]) => items.forEach(([id, label, need]) => {
      if (need === 'admin' || need === 'mcq' || need === 'study' || ADMIN_PAGES.indexOf(id) >= 0) return;
      if (id === 'osce' || id === 'results' || id === 'svc') return;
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
      if (need === 'admin' || need === 'mcq' || need === 'study' || ADMIN_PAGES.indexOf(id) >= 0) return;
      if (id === 'osce' || id === 'results' || id === 'soe-self-training') return;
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
      return !pagesAreSplit() && id === 'clcounts' && m.pages.indexOf('cl') >= 0;
    }
    return checklistPages(roleGuess(m)).indexOf(id) >= 0;
  }
  function openMemberAccess(m) {
    if (!isAdmin() || !m) return;
    const acct = accountOfMember(m.id);
    if (acct && ownerOnlyAccount(acct)) {
      openModal(m.name, '<p style="margin:0">Only the owner can change this account.</p>', {});
      return;
    }
    if (acct && acct.role === 'trainee') {
      openModal(m.name, '<p style="margin:0">A trainee is not given department pages here. OSCE and the question bank follow the switches on the Trainee page.</p>', {});
      return;
    }
    if (acct && acct.role === 'pending') {
      openModal(m.name, '<p style="margin:0">Give this account a role on the Accounts page before changing pages.</p>', {});
      return;
    }
    const linked = !!(acct && acct.user_id && acct.role);
    const boxes = personAccessPages().map(([id, label]) => {
      const adminKeeps = linked && adminLike(acct.role) && (id === 'svc' || id === 'mcq');
      const svcLocked = !linked && id === 'svc';
      const on = adminKeeps || (linked ? !!durableOpen(acct, id) : personPageOn(m, id));
      const dis = (adminKeeps || svcLocked) ? ' disabled' : '';
      const beside = svcLocked ? ' <span class="muted">Service visit needs an account: link one on the Accounts page, then tick it here.</span>' : '';
      return `<label><input type="checkbox" name="pages" value="${esc(id)}"${on ? ' checked' : ''}${dis}>${esc(label)}${beside}</label>`;
    }).join('');
    const note = linked
      ? 'Home stays open. This changes the menu for this account. It does not change the role. Service visit is not one of the usual pages. Tick it to open it for this person, or clear it to close it. OSCE, Results and SOE follow the examinee switch, so they are not listed here.'
      : 'This name has no account yet. The list is saved on the name.';
    const adminNote = linked && adminLike(acct.role) ? '<p class="small muted" style="margin:0">The admin always keeps Service visit.</p>' : '';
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
    if (acct && ownerOnlyAccount(acct)) throw new Error('Only the owner can change this account.');
    if (acct && acct.role === 'trainee') throw new Error('A trainee keeps the OSCE and question-bank switches. Change those on the Trainee page.');
    if (acct && acct.role === 'pending') throw new Error('Give this account a role on the Accounts page first.');
    if (acct && acct.user_id && acct.role) {
      if (!S.setAccess) throw new Error('Access cannot be saved from here.');
      const jobs = [];
      personAccessPages().forEach(([id, label]) => {
        if (adminLike(acct.role) && (id === 'svc' || id === 'mcq')) return;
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
          if (jobs[i].id === 'clcounts' && /unknown page/i.test(message)) message = 'Monthly CL Counts is not its own page in the database yet. Apply the SQL update, then save this tick. Until then it follows CL Round.';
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
      ['consult', 'New Consultation Rotation'], ['report', 'Medical reports Rotation'],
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
      [['consult', v.turn_consult || 'no'], ['report', v.turn_report || 'no'], ['call', v.turn_call || 'no']].forEach(([key, how]) => {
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
      return S.kind === 'claude' ? `Your access to this page is view-only. Ask ${adminName()} to share it with you as an Editor.` : `Your account can't save this. Ask ${adminName()} to check your role.`;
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
    ['consult', 'report', 'call'].forEach((key) => {
      if ((orders[key] || []).indexOf(id) >= 0) { orders[key] = drop(orders[key]); orderChanged = true; }
    });
    Object.keys(orders.clinic || {}).forEach((key) => {
      if ((orders.clinic[key] || []).indexOf(id) >= 0) { orders.clinic[key] = drop(orders.clinic[key]); orderChanged = true; }
    });
    const out = orders.out || {};
    ['consult', 'report', 'call'].forEach((key) => {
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
    if (!accessCatalogReady(UI.page) || switchPage(UI.page)) return;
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
      if (page === 'clcounts' && /unknown page/i.test(message)) message = 'Monthly CL Counts is not its own page in the database yet. Apply the SQL update, then save this tick. Until then it follows CL Round.';
      UI.accessSaving = false;
      UI.accessError = `${done}Not saved for ${failed}: ${message}`;
      render();
    }
  }

  const ACTIONS = {
    go: (el) => {
      if (deptForward(el.dataset.page)) return;
      UI.page = el.dataset.page;
      UI.denied = '';
      UI.accessOpen = false;
      UI.accessEdit = false;
      UI.accessDraft = null;
      UI.accessError = '';
      if (UI.page === 'osce' || UI.page === 'results') {
        UI.osce.view = 'hub';
        UI.osce.sim = null;
        UI.osce.attemptId = '';
        if (UI.page === 'osce') UI.osce.topicId = '';
      }
      shutMenu();
      const g = groupOf(UI.page);
      if (g) UI.navGroup = g;
      LS.set('page', UI.page);
      try { history.replaceState(null, '', '#' + UI.page); } catch { /* ignore */ }
      render();
      window.scrollTo(0, 0);
    },
    'skip-main': () => { const m = document.getElementById('main'); if (m) { m.focus(); m.scrollIntoView({ block: 'start' }); } },
    'osce-people': () => openOscePeople(),
    'osce-timer': () => openOsceTimer(),
    'osce-time': () => {
      if (!osceExaminer() || !UI.osce.live || UI.osce.live.phase === 'completed') return;
      const current = osceShortMinutes((UI.osce.live && UI.osce.live.stationSeconds) || osceStationSeconds());
      openModal('Station time', [
        `<div class="row">${[5, 10, 15, 20].map((m) => btn('osce-minutes', m + ' minutes', `data-minutes="${m}"`, String(m) === String(current) ? 'primary' : 'ghost')).join('')}</div>`,
        F.text('station', 'Other minutes', '', { inputmode: 'decimal', hint: 'Blank or invalid uses 15 minutes.' }),
      ].join(''), {
        intro: 'This time is the countdown, the start button, and the preview for this station.',
        submitLabel: 'Use this time',
        onSubmit: async (v) => {
          await commitStationSeconds(v.station);
          return 'Station time is ' + osceShortMinutes(chosenStationSeconds(v.station)) + ' minutes';
        },
      });
    },
    'osce-minutes': (el) => {
      const minutes = el.dataset.minutes;
      run(async () => {
        await commitStationSeconds(minutes);
        return 'Station time is ' + minutes + ' minutes';
      });
    },
    'osce-import': () => openOsceImport(),
    'osce-suggest': (el) => openOsceSuggest(el.dataset.station, el.dataset.target, el.dataset.item || ''),
    'osce-suggest-del': (el) => {
      if (!isAdmin()) return;
      const id = el.dataset.id;
      run(async () => { await S.deleteOsceSuggestion(id); return 'Suggestion removed'; });
    },
    'osce-edit': (el) => { if (isAdmin()) openOscePeople(el.dataset.id); },
    'osce-access': (el) => {
      if (!isAdmin()) return;
      const row = osceExaminees().find((r) => r.id === el.dataset.id);
      if (!row) return;
      const on = el.dataset.on !== '1';
      run(async () => {
        await S.saveOsceExaminee({ id: row.id, displayName: row.displayName, email: row.email, userId: row.userId, hasOsceAccess: on });
        openOscePeople();
        return on ? 'OSCE access turned on' : 'OSCE access turned off';
      });
    },
    'osce-pick': (el) => { if (ME.role === 'trainee') return; UI.osce.examineeId = el.dataset.id; UI.osce.topicId = ''; render(); },
    'osce-clear': () => { if (ME.role === 'trainee') return; UI.osce.examineeId = ''; UI.osce.topicId = ''; render(); },
    'osce-topic': (el) => { UI.osce.topicId = el.dataset.id; render(); window.scrollTo(0, 0); },
    'osce-topics': () => { UI.osce.topicId = ''; render(); },
    'soe-pick': (el) => {
      if (ME.role === 'trainee') return;
      const st = soeState();
      st.examineeId = el.dataset.id || '';
      st.phase = 'pick';
      st.stationId = '';
      st.running = false;
      render();
    },
    'soe-clear': () => {
      if (ME.role === 'trainee') return;
      const st = soeState();
      st.examineeId = '';
      st.phase = 'pick';
      st.stationId = '';
      st.running = false;
      render();
    },
    'soe-station': (el) => {
      const st = soeState();
      st.stationId = el.dataset.id || '';
      st.phase = 'scenario';
      st.qIndex = 0;
      st.onlyIds = null;
      st.results = [];
      st.byId = {};
      st.revealed = false;
      st.checks = {};
      st.running = false;
      st.frozen = 0;
      st.saved = false;
      st.saveError = '';
      render();
      window.scrollTo(0, 0);
    },
    'soe-back': () => {
      const st = soeState();
      st.phase = 'pick';
      st.stationId = '';
      st.running = false;
      render();
    },
    'soe-begin': () => {
      const st = soeState();
      if (st.phase !== 'scenario') return;
      soeMove(0);
    },
    'soe-prev': () => {
      const st = soeState();
      if (st.phase !== 'question' || st.qIndex <= 0) return;
      soeMove(st.qIndex - 1);
    },
    'soe-questions': () => openSoeQuestions(),
    'soe-jump': (el) => {
      const index = Number(el.dataset.index);
      closeModal();
      soeMove(index);
    },
    'soe-show': () => {
      const st = soeState();
      if (st.phase !== 'question' || st.revealed) return;
      st.frozen = soeElapsed();
      st.running = false;
      st.revealed = true;
      soeSaveCurrent();
      render();
    },
    'soe-advance': () => {
      const st = soeState();
      if (st.phase !== 'question') return;
      const list = soeRunQuestions(soeStation());
      if (st.qIndex >= list.length - 1) return;
      soeMove(st.qIndex + 1);
    },
    'soe-finish': () => {
      const st = soeState();
      if (st.phase !== 'question' || !st.revealed || st.saving) return;
      st.saving = true;
      soeFinish();
    },
    'soe-redo': () => soeRedo(false),
    'soe-redo-failed': () => soeRedo(true),
    'soe-retry': () => { soeAsked = 0; render(); },
    'osce-revision': (el) => openOsceRoute('revision', el.dataset.id),
    'osce-simulation': (el) => openOsceRoute('simulate', el.dataset.id),
    'osce-role': (el) => {
      const role = el.dataset.role === 'examinee' ? 'examinee' : 'examiner';
      UI.osce.role = role;
      if (UI.osce.view === 'simulate') osceWriteSimUrl();
      render();
    },
    'osce-start-prep': () => {
      if (!osceExaminer() || !UI.osce.live || UI.osce.starting) return;
      const live = UI.osce.live;
      if (live.phase !== 'idle') return;
      const prep = live.prepSeconds || oscePrepSeconds();
      const patch = { phase: 'prep', timerStatus: 'running', phaseStartedAt: new Date().toISOString(), prepSeconds: prep, remainingSeconds: prep, examinerId: ME.uid || null };
      UI.osce.starting = true;
      UI.osce.expireSent = false;
      UI.osce.live = Object.assign({}, live, patch);
      scheduleRender();
      run(async () => {
        const saved = await S.updateOsceSession(live.id, patch);
        if (saved && UI.osce && UI.osce.live && UI.osce.live.id === live.id) UI.osce.live = Object.assign({}, UI.osce.live, saved);
      }).then((ok) => {
        if (!UI.osce) return;
        UI.osce.starting = false;
        if (!ok) { UI.osce.live = live; scheduleRender(); }
      });
    },
    'osce-start-station': () => {
      if (!osceExaminer() || !UI.osce.live || UI.osce.starting) return;
      const live = UI.osce.live;
      if (live.phase === 'station' || live.phase === 'completed') return;
      const stationSeconds = live.stationSeconds || osceStationSeconds();
      const patch = { phase: 'station', timerStatus: 'running', phaseStartedAt: new Date().toISOString(), stationSeconds, remainingSeconds: stationSeconds, examinerId: ME.uid || null };
      UI.osce.starting = true;
      UI.osce.expireSent = false;
      UI.osce.live = Object.assign({}, live, patch);
      scheduleRender();
      run(async () => {
        const saved = await S.updateOsceSession(live.id, patch);
        if (saved && UI.osce && UI.osce.live && UI.osce.live.id === live.id) UI.osce.live = Object.assign({}, UI.osce.live, saved);
      }).then((ok) => {
        if (!UI.osce) return;
        UI.osce.starting = false;
        if (!ok) { UI.osce.live = live; scheduleRender(); }
      });
    },
    'osce-reveal': (el) => {
      if (!osceExaminer()) return;
      const id = el.dataset.item;
      if (!UI.osce.reveal) UI.osce.reveal = {};
      UI.osce.reveal[id] = !UI.osce.reveal[id];
      render();
    },
    'osce-mark': (el) => {
      if (!osceExaminer()) return;
      const status = el.dataset.status;
      if (status !== 'full' && status !== 'partial' && status !== 'missed') return;
      if (!UI.osce.marks) UI.osce.marks = {};
      UI.osce.marks[el.dataset.item] = status;
      osceSaveMarks();
      render();
    },
    'osce-end': () => {
      if (!osceExaminer() || !UI.osce.live || UI.osce.ending) return;
      const live = UI.osce.live;
      const station = osceStation(UI.osce.stationId);
      if (!station || live.phase !== 'station') return;
      UI.osce.ending = true;
      run(async () => {
        const items = [].concat(station.checklist || []).map(osceItem);
        if (items.some((item) => !UI.osce.marks || !UI.osce.marks[item.id])) throw new Error('Choose Full, Partial, or Missed for every point.');
        const scoredSheet = osceContent().score(station.checklist || [], UI.osce.marks || {});
        const scored = scoredSheet.scored;
        const total = scoredSheet.total;
        const saved = await S.saveOsceAttempt({ sessionId: live.id, examineeId: UI.osce.examineeId, stationId: station.id, total, items: scored });
        UI.osce.live = Object.assign({}, live, { phase: 'completed', timerStatus: 'stopped', remainingSeconds: 0 });
        UI.osce.result = total;
        openOsceResult(saved && saved.id);
        return 'Result ' + osceScoreText(total);
      }).then(() => { if (UI.osce) UI.osce.ending = false; });
    },
    'osce-back': () => openOsceRoute('osce'),
    'osce-result': (el) => openOsceResult(el.dataset.id),
    'osce-results': () => {
      UI.page = 'results';
      UI.osce.view = 'hub';
      UI.osce.attemptId = '';
      UI.osce.sim = null;
      shutMenu();
      UI.navGroup = 'Learning';
      LS.set('page', 'results');
      try { history.replaceState(null, '', '#results'); } catch { /* ignore */ }
      render();
      window.scrollTo(0, 0);
    },
    'osce-answers': () => { UI.osce.answers = !UI.osce.answers; render(); },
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
    rconfirm: (el) => { if (window.ResourcesConfirm) window.ResourcesConfirm.act(rcHost(), el); },
    ai: (el) => { if (window.AiSettings) window.AiSettings.act(aiHost(), el); },
    aireview: (el) => { if (window.AiReview) window.AiReview.act(aiReviewHost(), el); },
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
    rec: (el) => { const r = findRec(el.dataset.id); if (r && isAdmin()) openEntryForm(r.type, r); },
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
    'mycase-add': () => { if (isAdmin()) openMyCase(null); },
    'mycase-edit': (el) => { const r = (D.myCases || []).find((x) => x.id === el.dataset.id); if (r && isAdmin()) openMyCase(r); },
    'mycase-del': (el) => { if (isAdmin()) confirmBox('Delete this case?', 'It will be removed from your log.', 'Delete', () => S.deleteMyCase(el.dataset.id)); },
    'mytask-add': () => { if (isAdmin()) openMyTask(null); },
    'mytask-edit': (el) => { const r = (D.myTasks || []).find((x) => x.id === el.dataset.id); if (r && isAdmin()) openMyTask(r); },
    'mytask-del': (el) => { if (isAdmin()) confirmBox('Delete this task?', 'It will be removed from your list.', 'Delete', () => S.deleteMyTask(el.dataset.id)); },
    'mytask-status': (el) => {
      if (!isAdmin()) return;
      const r = (D.myTasks || []).find((x) => x.id === el.dataset.id);
      const status = el.dataset.status;
      if (!r || ['pending', 'done'].indexOf(status) < 0) return;
      run(async () => { await S.saveMyTask(Object.assign({}, r, { status })); return status === 'done' ? 'Marked done' : 'Marked pending'; });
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
    'mytask-delay': (el) => {
      if (!isAdmin()) return;
      const r = (D.myTasks || []).find((x) => x.id === el.dataset.id);
      if (!r) return;
      openModal('Move this task', F.date('date', 'New date', r.date, { req: true }), { submitLabel: 'Move', onSubmit: async (v) => {
        if (!v.date) throw new Error('Choose the new date.');
        await S.saveMyTask(Object.assign({}, r, { date: v.date, status: 'delayed' }));
        return 'Moved';
      } });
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
    'cosign-ok': (el) => {
      const s = findSub(el.dataset.id);
      if (!s) return;
      const what = esc(String(s.what || 'note').toLowerCase());
      openModal('Co-sign this note?', `<p style="margin:0">This records that you co-signed the ${what} dated ${esc(fmtDY(s.date))} for MRN ${esc(s.mrn || '')}. ${esc(mname(s.memberId))} will see it.</p>`,
        { submitLabel: 'Co-sign', onSubmit: async () => { await S.cosignDecide(s, true, ''); return 'Co-signed'; } });
    },
    'cosign-no': (el) => {
      const s = findSub(el.dataset.id);
      if (s) openModal('Ask for changes', F.area('note', 'What needs changing?', '', { req: true, ph: 'e.g. Add the mental state examination, then send it again' }), { submitLabel: 'Send back', onSubmit: async (v) => { if (!v.note) throw new Error('Write what needs changing.'); await S.cosignDecide(s, false, v.note); return 'Sent back'; } });
    },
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
      if (ownerOnlyAccount(acct)) { toast('Only the owner can lock or unlock this account.', true); return; }
      const locking = el.dataset.lock === '1';
      confirmBox(locking ? `Lock ${m.name}?` : `Unlock ${m.name}?`, locking ? 'They can still sign in, but the hub stays closed until you unlock it.' : 'They can use the hub again.', locking ? 'Lock' : 'Unlock', () => S.setLock(acct.user_id, locking), locking ? 'Account locked' : 'Account unlocked');
    },
    'access-default': (el) => { if (isAdmin()) openAccessDefault(el.dataset.grp, el.dataset.role); },
    'slot-day': (el) => openSlotDay(el.dataset.clinic, el.dataset.date),
    'slot-counts': (el) => { if (isAdmin()) openSlotCounts(el.dataset.clinic, el.dataset.date || ''); },
    'slot-counts-reset': (el) => {
      if (!isAdmin()) return;
      const clinic = el.dataset.clinic;
      const date = el.dataset.date || '';
      run(async () => {
        await resetSlotCounts(clinic, date);
        reopenSlot = null;
        if (date) openSlotDay(clinic, date);
        return date ? 'This day uses the usual slots' : 'Usual slots restored';
      });
    },
    'slot-extra': (el) => {
      const clinic = el.dataset.clinic;
      const date = el.dataset.date;
      openModal('Extra slot', F.text('approver', 'Who approved this extra slot?', '', { req: true, ph: 'Write their name' }), {
        submitLabel: 'Add the slot',
        onSubmit: async (v) => {
          const approver = String(v.approver || '').trim();
          if (approver.length < 2 || approver.length > 80) throw new Error('Write who approved it.');
          const nos = (D.slots || []).filter((s) => s.clinic === clinic && s.date === date).map((s) => Number(s.no) || 0);
          const no = Math.max(200, ...nos, 199) + 1;
          await S.bookSlot({ id: uuid(), clinic, date, kind: 'extra', no, approver });
          reopenSlot = { clinic, date };
          return 'Extra slot added';
        },
      });
    },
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
    'active-scope': (el) => {
      if (!ownerView()) return;
      UI.activeScope = el.dataset.scope === 'mine' ? 'mine' : 'else';
      render();
    },
    'cl-counts-edit': () => openClCounts(),
    'cl-counts-reset': () => {
      if (!ownerView()) return;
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
    'file-add': () => openModal('Add a file', [
      F.text('title', 'Name of the file', '', { req: true, ph: 'e.g. Vanderbilt parent scale' }),
      F.select('kind', 'Type', FILE_KINDS, 'scale', { req: true }),
      F.text('kindNote', 'If you chose Other, what is it?', '', { ph: 'e.g. Consent form' }),
      F.file('file', 'File', { accept: '.pdf,.ppt,.pptx,.doc,.docx,.xls,.xlsx,.png,.jpg,.jpeg,.webp,.gif,.txt,.csv,.key', hint: 'Up to 50 MB. PDF, Word, PowerPoint, Excel or a picture.' }),
    ].join(''), {
      intro: 'Everyone else sees it only after the admin approves it.',
      submitLabel: isAdmin() ? 'Add' : 'Send for approval',
      onSubmit: async (v) => {
        const f = v.file;
        if (!v.title) throw new Error('Give the file a name.');
        if (v.kind === 'other' && !v.kindNote) throw new Error('Say what this file is.');
        if (!f || !f.name) throw new Error('Choose a file first.');
        if (!FILE_OK.test(f.name)) throw new Error('Use a PDF, Word, PowerPoint, Excel, text or picture file.');
        if (f.size > 50 * 1024 * 1024) throw new Error('That file is larger than 50 MB.');
        await S.addLibrary({ id: uuid(), title: v.title, kind: v.kind, kindNote: v.kind === 'other' ? v.kindNote : '' }, f);
        return isAdmin() ? 'File added' : 'Sent for approval';
      },
    }),
    'file-open': (el) => {
      const row = (D.library || []).find((r) => r.id === el.dataset.id);
      if (!row || !row.filePath || !S.libraryFileUrl) return;
      const w = window.open('', '_blank');
      run(async () => {
        try {
          const url = await S.libraryFileUrl(row.filePath);
          if (w) w.location = url; else window.location.href = url;
        } catch (e) { if (w) w.close(); throw e; }
      });
    },
    'file-approve': (el) => run(async () => { await S.decideLibrary(el.dataset.id, true); return 'Approved — everyone can open it now'; }),
    'file-reject': (el) => run(async () => { await S.decideLibrary(el.dataset.id, false); return 'Marked as not approved'; }),
    'file-del': (el) => {
      const row = (D.library || []).find((r) => r.id === el.dataset.id);
      if (row) confirmBox('Delete this file?', `${esc(row.title || 'The file')} will be removed.`, 'Delete', () => S.deleteLibrary(row));
    },
    'mail-pick': (el) => {
      const role = el.dataset.role || '';
      document.querySelectorAll('#mailform input[name=to]').forEach((box) => { if (!role || box.dataset.role === role) box.checked = true; });
    },
    'mail-clear': () => { document.querySelectorAll('#mailform input[name=to]').forEach((box) => { box.checked = false; }); },
    'inref-add': () => {
      const providers = sortMembers((D.members || []).filter((m) => ['allied', 'consultant', 'fellow'].includes(m.grp)).map((m) => m.id))
        .map((id) => [id, `${MI[id].name}${MI[id].specialty ? ' · ' + MI[id].specialty : ''}`]);
      openModal('Add a referral', [
        F.text('initials', 'Patient initials', '', { req: true, ph: 'A.M.' }),
        F.text('mrn', 'MRN', '', { req: true, mono: true, inputmode: 'numeric' }),
        `<fieldset class="field" style="border:0;padding:0;margin:0"><legend class="lab" style="font-size:13px;font-weight:700;margin-bottom:4px">Services</legend><div class="stack">${SERVICES.map(([k, lab]) => `<label class="row" style="gap:8px;font-weight:400"><input type="checkbox" name="services" value="${esc(k)}">${esc(lab)}</label>`).join('')}</div></fieldset>`,
        F.area('brief', 'Brief', '', { req: true, ph: 'What the service needs to know. No full name.' }),
        F.select('providerId', 'A named person (optional)', providers, '', { blank: 'Anyone in that service' }),
        F.select('clinic', 'From which clinic', clinicsList().map((c) => [c.key, clinicLabel(c)]), '', { req: true, blank: 'Choose…' }),
      ].join(''), {
        wide: true,
        submitLabel: 'Send',
        onSubmit: async (v) => {
          const services = [].concat(v.services || []).filter(Boolean);
          if (!v.initials) throw new Error('Write the initials.');
          if (!v.mrn) throw new Error('Write the MRN.');
          if (!services.length) throw new Error('Choose at least one service.');
          if (!v.brief) throw new Error('Write a short brief.');
          if (!v.clinic) throw new Error('Choose the clinic.');
          const named = v.providerId ? MI[v.providerId] : null;
          if (named && !services.some((k) => serviceMatch(named, k))) throw new Error('That person is not in the services you chose.');
          await S.addInref(services.map((k) => ({
            id: uuid(), initials: v.initials, mrn: v.mrn, services: [k], service: k, brief: v.brief,
            providerId: named && serviceMatch(named, k) ? named.id : '', clinic: v.clinic,
          })));
          return services.length > 1 ? `Sent as ${services.length} requests` : 'Referral sent';
        },
      });
    },
    'inref-yes': (el) => openReason('Accept this referral?', el.dataset.id, true, 'inref'),
    'inref-no': (el) => openReason('Do not accept this referral?', el.dataset.id, false, 'inref'),
    'inref-del': (el) => { const r = (D.inref || []).find((x) => x.id === el.dataset.id); if (r) confirmBox('Delete this referral?', `${esc(r.initials)} · ${esc(r.mrn)}`, 'Delete', () => S.deleteInref(r.id)); },
    'panel-add': () => openPanelForm(null),
    'panel-edit': (el) => openPanelForm((D.panel || []).find((r) => r.id === el.dataset.id)),
    'panel-yes': (el) => { const r = (D.panel || []).find((x) => x.id === el.dataset.id); if (r) confirmBox('Add this patient to the list?', `${esc(r.firstName)} ${esc(r.familyInitial)}.`, 'Add', () => S.decidePanel(r.id, true, ''), 'Added'); },
    'panel-no': (el) => openReason('Do not add this patient?', el.dataset.id, false, 'panel'),
    'panel-del': (el) => { const r = (D.panel || []).find((x) => x.id === el.dataset.id); if (r) confirmBox('Delete this patient?', `${esc(r.firstName)} ${esc(r.familyInitial)}.`, 'Delete', () => S.deletePanel(r.id)); },
    'panel-share': (el) => {
      const r = (D.panel || []).find((x) => x.id === el.dataset.id);
      if (!r) return;
      const opts = sortMembers((D.members || []).filter((m) => ['consultant', 'fellow', 'resident', 'rotfellow', 'rotresident'].includes(m.grp) && m.id !== r.consultantId).map((m) => m.id))
        .map((id) => [id, `${MI[id].name}${MI[id].level ? ' (' + MI[id].level + ')' : ''}`]);
      openModal('Share for 72 hours', F.select('memberId', 'Doctor', opts, '', { req: true, blank: 'Choose…' }), {
        intro: 'They can open this patient until 72 hours from now.',
        submitLabel: 'Share',
        onSubmit: async (v) => {
          if (!v.memberId) throw new Error('Choose a doctor.');
          await S.grantPanel(r.id, v.memberId);
          return 'Shared for 72 hours';
        },
      });
    },
    'panel-unshare': (el) => { const g = (D.panelGrants || []).find((x) => x.id === el.dataset.id); if (g) confirmBox('Remove this access?', esc(mname(g.memberId)), 'Remove', () => S.revokePanel(g.id)); },
    'report-add': () => {
      if (!canAssignReport()) { toast('Only the admin or Dr. Alameera can assign a report.', true); return; }
      const t = availableTurn(turnFor('report', UI.month || defaultMonth()), UI.month || defaultMonth());
      const residents = residentOpts();
      const person = F.select('memberId', 'Resident', residents, t.nextId || '', { req: true, blank: 'Choose…' });
      const minimal = !isAdmin();
      const fields = minimal ? person : [
        person,
        `<div class="fgrid">${F.text('initials', 'Patient initials', '', { hint: 'Optional.' })}${F.text('mrn', 'MRN', '', { mono: true, hint: 'Optional.' })}</div>`,
        F.radios('lang', 'Language', [['en', 'English'], ['ar', 'Arabic']], '', { hint: 'Optional.' }),
        F.area('details', 'What the report needs', '', { hint: 'Optional.' }),
        F.file('file', 'File', { accept: '.pdf,.doc,.docx,.png,.jpg,.jpeg,.webp', hint: 'Optional. PDF, Word or a picture, up to 25 MB.' }),
      ].join('');
      openModal('Assign a report', fields, {
        wide: !minimal,
        introHtml: minimal
          ? `Choose the resident.${t.nextId ? ` Next is <b>${esc(mname(t.nextId))}</b>.` : ''} This uses their turn now.`
          : `Choose the resident. The other fields can be left empty.${t.nextId ? ` Next is <b>${esc(mname(t.nextId))}</b>.` : ''} This uses their turn now. Approving the finished report later does not change the order.`,
        submitLabel: 'Submit',
        onSubmit: async (v) => {
          if (!v.memberId || !residents.some(([id]) => id === v.memberId)) throw new Error('Choose a resident.');
          const initials = String(v.initials || '').trim();
          const mrn = String(v.mrn || '').trim();
          const details = String(v.details || '').trim();
          if (initials && (initials.length < 1 || initials.length > 20)) throw new Error('Keep the initials to 20 characters.');
          if (mrn && !/^[A-Za-z0-9-]{1,20}$/.test(mrn)) throw new Error('The MRN can use letters, numbers, and hyphens, up to 20 characters.');
          if (details.length > 4000) throw new Error('Keep the details under 4000 characters.');
          const lang = v.lang === 'ar' || v.lang === 'en' ? v.lang : null;
          const file = v.file && v.file.size ? v.file : null;
          if (file && file.size > 25 * 1024 * 1024) throw new Error('The file is over 25 MB.');
          await S.addReportReq({
            id: uuid(),
            initials: initials || null,
            mrn: mrn || null,
            lang,
            details,
            memberId: v.memberId,
            assignedOn: todayISO(),
          }, file);
          return 'Report assigned';
        },
      });
    },
    'report-done': (el) => {
      const row = (D.reportReq || []).find((r) => r.id === el.dataset.id);
      if (!row) return;
      openModal('Mark this report done', F.file('file', 'The finished report', { accept: '.pdf,.doc,.docx,.png,.jpg,.jpeg,.webp', hint: 'Optional. PDF, Word or a picture, up to 25 MB.' }), {
        introHtml: `${reportConfirmLine(row)} The admin still approves it. The turn does not change.`,
        submitLabel: 'Done',
        onSubmit: async (v) => {
          const file = v.file && v.file.size ? v.file : null;
          if (file && file.size > 25 * 1024 * 1024) throw new Error('The file is over 25 MB.');
          await S.markReportDone(row, file);
          return 'Marked done';
        },
      });
    },
    'report-yes': (el) => {
      const r = (D.reportReq || []).find((x) => x.id === el.dataset.id);
      if (!r) return;
      openModal('Approve this report?', `<p style="margin:0">${reportConfirmLine(r)}</p>`, {
        submitLabel: 'Approve',
        onSubmit: async () => { await S.decideReport(r.id, true, ''); return 'Approved'; },
      });
    },
    'report-no': (el) => openModal('Do not approve this report?', F.area('note', 'Reason', '', { req: true }), {
      introHtml: reportConfirmLine((D.reportReq || []).find((x) => x.id === el.dataset.id) || {}),
      submitLabel: 'Not approve',
      danger: true,
      onSubmit: async (v) => {
        if (!v.note) throw new Error('Write the reason.');
        await S.decideReport(el.dataset.id, false, v.note);
        return 'Not approved';
      },
    }),
    'report-open': (el) => {
      const row = (D.reportReq || []).find((r) => r.id === el.dataset.id);
      if (!row || !row.filePath || !S.reportFileUrl) return;
      const w = window.open('', '_blank');
      run(async () => {
        try {
          const url = await S.reportFileUrl(row.filePath);
          if (w) w.location = url; else window.location.href = url;
        } catch (e) { if (w) w.close(); throw e; }
      });
    },
    'report-del': (el) => { const r = (D.reportReq || []).find((x) => x.id === el.dataset.id); if (r) confirmBox('Delete this assignment?', reportConfirmLine(r), 'Delete', () => S.deleteReportReq(r)); },
    'wait-edit': (el) => {
      const kind = el.dataset.kind;
      const ref = el.dataset.ref;
      const saved = (D.waits || []).find((w) => w.kind === kind && w.ref === ref) || {};
      const label = kind === 'consultant' ? mname(ref) : serviceLabel(ref);
      openModal('Waiting time', [
        `<p class="small" style="margin:0"><b>${esc(label)}</b></p>`,
        F.text('waitText', 'Expected wait', saved.waitText || '', { ph: 'e.g. 3 weeks' }),
        F.date('nextDate', 'Nearest appointment', saved.nextDate || ''),
      ].join(''), {
        submitLabel: 'Save',
        onSubmit: async (v) => {
          if (String(v.waitText || '').trim().length > 80) throw new Error('Keep the expected wait under 80 characters.');
          await S.saveWait(kind, ref, v.waitText || '', v.nextDate || '');
          return 'Saved';
        },
      });
    },
    'query-add': () => {
      const opts = sortMembers((D.members || []).filter((m) => m.id !== ME.memberId).map((m) => m.id))
        .map((id) => [id, MI[id].name]);
      openModal('Send a query', [
        F.select('toId', 'To', opts, '', { req: true, blank: 'Choose…' }),
        F.text('subject', 'Subject', '', { req: true }),
        F.area('body', 'Question', '', { req: true }),
      ].join(''), {
        submitLabel: 'Send',
        onSubmit: async (v) => {
          if (!v.toId) throw new Error('Choose who this is for.');
          if (!String(v.subject || '').trim()) throw new Error('Write a subject.');
          if (String(v.subject).trim().length > 160) throw new Error('Keep the subject under 160 characters.');
          if (!String(v.body || '').trim()) throw new Error('Write the question.');
          if (String(v.body).trim().length > 4000) throw new Error('Keep the question under 4000 characters.');
          await S.addQuery({ id: uuid(), toId: v.toId, subject: v.subject, body: v.body });
          return 'Query sent';
        },
      });
    },
    'query-reply': (el) => {
      const q = (D.queries || []).find((x) => x.id === el.dataset.id);
      if (!q) return;
      openModal('Reply', F.area('reply', 'Reply', '', { req: true }), {
        submitLabel: 'Send reply',
        onSubmit: async (v) => {
          if (!v.reply) throw new Error('Write the reply.');
          await S.answerQuery(q.id, v.reply);
          return 'Reply sent';
        },
      });
    },
    'query-del': (el) => { const q = (D.queries || []).find((x) => x.id === el.dataset.id); if (q) confirmBox('Delete this query?', esc(q.subject), 'Delete', () => S.deleteQuery(q.id)); },
    'intake-add': () => openModal('Add a patient', [
      `<div class="fgrid">${F.text('firstName', 'First name', '', { req: true, maxlength: 80 })}${F.text('familyName', 'Family name', '', { req: true, maxlength: 80 })}</div>`,
      `<div class="fgrid">${F.text('mrn', 'MRN', '', { req: true, mono: true, maxlength: 20 })}${F.text('age', 'Age', '', { req: true, maxlength: 20 })}</div>`,
      F.text('grade', 'School grade', '', { ph: 'e.g. Grade 3', maxlength: 40 }),
      F.radios('whereLive', 'Lives', [['riyadh', 'In Riyadh'], ['outside', 'Outside Riyadh']], 'riyadh', { req: true }),
      F.area('reason', 'Reason for referral', '', { req: true, maxlength: 1000 }),
      F.area('brief', 'Symptoms and other useful information', '', { maxlength: 2000 }),
      F.text('fromDept', 'Referral department', '', { ph: 'e.g. Pediatrics', maxlength: 120 }),
      `<div class="fgrid">${F.text('filledBy', 'Who is giving this information?', '', { req: true, ph: 'e.g. Mother', maxlength: 80 })}${F.text('phone', 'Contact number', '', { req: true, type: 'tel', maxlength: 24 })}</div>`,
    ].join(''), {
      wide: true,
      intro: 'This goes straight onto the list. The family does not need the code.',
      submitLabel: 'Add to the list',
      onSubmit: (v) => S.addIntake(v).then(() => 'Added to the list'),
    }),
    'intake-yes': (el) => openReason('Accept this referral?', el.dataset.id, true, 'intake'),
    'intake-no': (el) => openReason('Do not accept this referral?', el.dataset.id, false, 'intake'),
    'intake-del': (el) => { const r = (D.intake || []).find((x) => x.id === el.dataset.id); if (r) confirmBox('Delete this referral?', `${esc(r.firstName)} ${esc(r.familyName)}`, 'Delete', () => S.deleteIntake(r.id)); },
    'place-add': () => openModal('Add a place', [
      F.text('center', 'Name of the center', '', { req: true }),
      F.text('location', 'Location or map link', ''),
      F.text('phone', 'Contact number', '', { type: 'tel' }),
      F.text('activity', 'Activity or service', '', { req: true }),
      F.area('extra', 'Anything else', ''),
    ].join(''), {
      submitLabel: 'Add',
      onSubmit: async (v) => {
        if (!v.center) throw new Error('Write the name of the center.');
        if (!v.activity) throw new Error('Write the activity or service.');
        await S.addPlace(v);
        return 'Added';
      },
    }),
    'place-del': (el) => { const r = (D.places || []).find((x) => x.id === el.dataset.id); if (r) confirmBox('Delete this place?', esc(r.center), 'Delete', () => S.deletePlace(r.id)); },
    'resource-del': (el) => {
      if (!isAdmin() || !S.deleteResource) return;
      const rows = (D.resources || []).filter((r) => r.batchId === el.dataset.id);
      if (!rows.length) return;
      const n = rows.length;
      const whoName = String(rows[0].submitterName || '').trim() || 'Not given';
      confirmBox('Delete this reply?', `${n} center${n === 1 ? '' : 's'} from ${esc(whoName)} will be removed.`, 'Delete', () => S.deleteResource(el.dataset.id));
    },
    'slack-hold': (el) => {
      if (!isAdmin()) return;
      const hold = el.dataset.hold === '1';
      const cur = Object.assign({}, cfg().slack || {}, { hold: hold });
      run(async () => {
        await S.saveCfg({ slack: cur });
        return hold ? 'Slack is on hold' : 'Slack is back on';
      });
    },
    'slack-oauth': () => run(async () => { const url = await S.slackConnectUrl(); window.location = url; }),
    'slack-off': () => run(async () => { await S.slackDisconnect(); return 'Disconnected'; }),
    'slack-off-user': (el) => run(async () => { await S.slackDisconnect(el.dataset.uid); return 'Disconnected'; }),
    'slack-yes': (el) => run(async () => { await S.slackDecide(el.dataset.uid, true); return 'Approved'; }),
    'slack-no': (el) => run(async () => { await S.slackDecide(el.dataset.uid, false); return 'Not approved'; }),
    'slack-route': (el) => {
      const input = document.getElementById('ch-' + el.dataset.key);
      run(async () => { await S.slackSetRoute(el.dataset.key, input ? input.value : ''); return 'Channel saved'; });
    },
    'access-toggle': () => { UI.access = !UI.access; render(); },
    'access-open': () => {
      UI.accessOpen = !UI.accessOpen;
      if (!UI.accessOpen) { UI.accessEdit = false; UI.accessDraft = null; UI.accessError = ''; }
      render();
    },
    'access-edit': () => {
      if (ADMIN_PAGES.indexOf(UI.page) >= 0 || UI.page === 'home' || !accessCatalogReady(UI.page)) return;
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
    'nurse-add': () => openModal('New request', [
      F.select('target', 'Clinic or person', deskTargets(), '', { req: true, blank: 'Choose…' }),
      `<div class="fgrid">${F.text('initials', 'Patient initials', '', { req: true, ph: 'e.g. A.M.' })}${F.text('mrn', 'MRN', '', { req: true, mono: true, inputmode: 'numeric' })}</div>`,
      F.radios('kind', 'What is needed', [['refill', 'Refill'], ['renew', 'Appointment order'], ['other', 'Other']], 'refill', { req: true }),
      F.area('comment', 'Comment', '', { ph: 'Anything the clinic should know' }),
    ].join(''), {
      wide: true,
      intro: 'A clinic sends it to everyone covering that clinic. A person sends it only to that person.',
      submitLabel: 'Send the request',
      onSubmit: async (v) => {
        const target = parseDeskTarget(v.target);
        if (!target) throw new Error('Choose a clinic or a person.');
        if (!v.initials) throw new Error('Write the patient initials.');
        if (!v.mrn) throw new Error('Write the MRN.');
        await S.addClinicReq({ initials: v.initials, mrn: v.mrn, kind: v.kind || 'refill', comment: v.comment || '', target: target.target, clinic: target.clinic, toId: target.toId });
        return 'Request sent';
      },
    }),
    'req-send': (el) => {
      const people = sortMembers((D.members || []).map((m) => m.id)).map((id) => [id, mname(id)]);
      openModal('Send this on', [
        F.select('clinic', 'Everyone covering this clinic', clinicsList().map((c) => [c.key, clinicLabel(c)]), '', { blank: '—' }),
        F.select('memberId', 'Or one person', people, '', { blank: '—' }),
      ].join(''), {
        intro: 'Choose a clinic or one person, not both. They will see this request.',
        submitLabel: 'Send on',
        onSubmit: async (v) => {
          if (!!v.clinic === !!v.memberId) throw new Error('Choose a clinic or one person.');
          await S.redirectClinicReq(el.dataset.id, v.clinic || '', v.memberId || '');
          return 'Sent on';
        },
      });
    },
    'req-done': (el) => run(async () => { await S.doneClinicReq(el.dataset.id); return 'Marked done'; }),
    'req-del': (el) => { const r = (D.clinicReq || []).find((x) => x.id === el.dataset.id); if (r) confirmBox('Delete this request?', esc(reqWho(r)), 'Delete', () => S.deleteClinicReq(r.id)); },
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
          if (page === 'clcounts' && /unknown page/i.test(message)) message = 'Monthly CL Counts is not its own page in the database yet. Apply the SQL update, then save this tick. Until then it follows CL Round.';
          throw new Error(message);
        }
        return open ? (pageTitle(page) + ' added') : (pageTitle(page) + ' removed');
      });
    },
    'copy-link': (el) => copyText(el.dataset.text, el),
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
    'link-dismiss': () => { LS.set('linkDismissed', '1'); render(); },
    unlink: (el) => { const m = MI[el.dataset.id]; if (m) confirmBox(`Disconnect ${esc(m.name)}?`, 'Their Claude account will no longer submit as this person.', 'Disconnect', () => S.unlink(m.id)); },
    'acct-save': (el) => {
      const uid = el.dataset.uid;
      const role = document.getElementById('role-' + uid).value;
      const mem = document.getElementById('mem-' + uid).value;
      if (ME.pa && adminLike(role)) { toast('Only the owner can give the admin or personal assistant role.', true); return; }
      if (NEEDS_NAME.includes(role) && !mem) { toast(`Choose the department name for a ${ROLE_LABEL[role].toLowerCase()}.`, true); return; }
      run(async () => { await S.setAccount(uid, role, role === 'trainee' ? null : (mem || null)); return 'Account saved'; });
    },
    'trainee-osce': (el) => {
      const on = el.dataset.on === '1';
      run(async () => { await S.setTraineeAccess(el.dataset.uid, on, el.dataset.mcq === '1'); return on ? 'OSCE opened' : 'OSCE closed'; });
    },
    'trainee-edit': (el) => {
      if (!isAdmin()) return;
      const row = (D.trainees || []).find((item) => item.id === el.dataset.id);
      if (!row) return;
      openModal('Edit trainee', `<div class="field"><label for="f-name">Full name</label><input id="f-name" name="name" value="${esc(row.name)}" required></div><div class="field"><label for="f-institution">Institution or program</label><input id="f-institution" name="institution" value="${esc(row.institution)}"></div><div class="field"><label for="f-email">Email</label><input id="f-email" name="email" value="${esc(row.email)}"></div><div class="field"><label for="f-phone">Phone</label><input id="f-phone" name="phone" value="${esc(row.phone)}"></div><div class="field"><label for="f-notes">Notes</label><input id="f-notes" name="notes" value="${esc(row.notes)}"></div><label class="row"><input type="checkbox" name="active" ${row.active ? 'checked' : ''}> Active</label>`, {
        submitLabel: 'Save',
        onSubmit: async (v) => {
          await S.saveTrainee({ id: row.id, name: v.name, institution: v.institution, email: v.email, phone: v.phone, notes: v.notes, active: !!v.active });
          return 'Trainee saved';
        },
      });
    },
    'trainee-del': (el) => {
      if (!isAdmin()) return;
      confirmBox('Remove this trainee?', 'This removes the roster entry. Unlink the account first if one is linked.', 'Remove', async () => { await S.deleteTrainee(el.dataset.id); });
    },
    'trainee-unlink': (el) => {
      if (!isAdmin()) return;
      confirmBox('Unlink this account?', 'The account goes back to waiting, and OSCE and the question bank turn off.', 'Unlink', async () => { await S.unlinkTrainee(el.dataset.id); });
    },
    'mcq-pick': (el) => { if (ME.role !== 'admin') return; mcqState().examineeId = el.dataset.id; render(); },
    'mcq-clear': () => { if (ME.role !== 'admin') return; mcqState().examineeId = ''; mcqState().picking = true; render(); },
    'mcq-mode': (el) => {
      const state = mcqState();
      state.mode = el.dataset.mode === 'exam' ? 'exam' : 'practice';
      try { sessionStorage.setItem('kkuh-mcq-mode', state.mode); } catch (e) { /* private mode */ }
      render();
    },
    'exam-tab': (el) => { const st = examState(); st.view = el.dataset.view === 'history' ? 'history' : 'setup'; st.error = ''; if (st.view === 'setup' && S.examBank && S.examBank.current && S.examBank.current.status !== 'in_progress') S.examClose(); render(); },
    'exam-sets-all': () => { const cat = S.examBank && S.examBank.catalog; examState().sets = ((cat && cat.sets) || []).map((x) => x.id); render(); },
    'exam-sets-none': () => { examState().sets = []; render(); },
    'exam-preset': (el) => { examState().count = Number(el.dataset.n) || 20; render(); },
    'exam-start': async () => {
      const who = mcqWho();
      const cat = S.examBank && S.examBank.catalog;
      if (!who || !cat) return;
      const st = examState();
      const plan = examSetupState(cat);
      if (!plan.ok || st.busy) return;
      st.busy = true; st.error = ''; render();
      try {
        await S.examStart({ examineeId: who.id, sets: plan.sets, topics: plan.topics, count: plan.count.count, shuffle: st.shuffle });
        st.view = 'take'; st.index = 0; st.confirm = false; st.autoTried[who.id] = true;
      } catch (e) { st.error = friendly(e); }
      st.busy = false; render();
    },
    'exam-open': async (el) => {
      const st = examState();
      try { const view = await S.examOpen(el.dataset.id); st.view = view && view.status === 'in_progress' ? 'take' : 'results'; st.index = (view && view.current_index) || 0; st.confirm = false; st.filter = 'all'; st.error = ''; } catch (e) { st.error = friendly(e); }
      render();
    },
    'exam-go': (el) => {
      const st = examState();
      const cur = S.examBank && S.examBank.current;
      st.index = Number(el.dataset.i) || 0; st.confirm = false; render();
      if (cur && cur.status === 'in_progress') S.examSave({ attemptId: cur.id, current: st.index }).catch(() => {});
      const top = document.querySelector('.exam-card'); if (top && top.scrollIntoView) top.scrollIntoView({ block: 'start' });
    },
    'exam-step': (el) => {
      const st = examState();
      const cur = S.examBank && S.examBank.current;
      if (!cur) return;
      st.index = Math.max(0, Math.min((cur.items || []).length - 1, st.index + Number(el.dataset.step || 0))); st.confirm = false; render();
      if (cur.status === 'in_progress') S.examSave({ attemptId: cur.id, current: st.index }).catch(() => {});
    },
    'exam-flag': () => {
      const st = examState();
      const cur = S.examBank && S.examBank.current;
      const item = cur && (cur.items || [])[st.index];
      if (!item || cur.status !== 'in_progress') return;
      item.flagged = !item.flagged; render();
      examSaveQuiet({ attemptId: cur.id, position: item.position, flagged: item.flagged, current: st.index });
    },
    'exam-clear': () => {
      const st = examState();
      const cur = S.examBank && S.examBank.current;
      const item = cur && (cur.items || [])[st.index];
      if (!item || cur.status !== 'in_progress') return;
      item.selected = null; render();
      examSaveQuiet({ attemptId: cur.id, position: item.position, selected: '', current: st.index });
    },
    'exam-submit-ask': () => { examState().confirm = true; render(); },
    'exam-submit-cancel': () => { examState().confirm = false; render(); },
    'exam-submit': async () => {
      const st = examState();
      const cur = S.examBank && S.examBank.current;
      if (!cur || st.busy) return;
      st.busy = true; render();
      try { await S.examSubmit(cur.id); st.view = 'results'; st.filter = 'all'; st.confirm = false; st.error = ''; } catch (e) { st.error = friendly(e); }
      st.busy = false; render();
    },
    'exam-leave': () => { const st = examState(); st.view = 'setup'; st.confirm = false; S.examClose(); toast('Your answers are saved. Resume the exam any time.'); },
    'exam-abandon': async (el) => {
      if (!window.confirm('End this exam without a score? Its answers stay in the history but it is not marked.')) return;
      const st = examState();
      try { await S.examAbandon(el.dataset.id); st.view = 'setup'; st.error = ''; toast('The exam was ended without a score.'); } catch (e) { st.error = friendly(e); }
      render();
    },
    'exam-new': () => { const st = examState(); st.view = 'setup'; st.error = ''; S.examClose(); },
    'exam-history': () => { const st = examState(); st.view = 'history'; S.examClose(); },
    'exam-filter': (el) => { examState().filter = el.dataset.f || 'all'; render(); },
    'mcq-view': (el) => {
      const state = mcqState();
      state.view = el.dataset.view || 'practice';
      if (el.dataset.form) state.form = el.dataset.form;
      if (state.form !== 'alameera_work' && state.bucket === 'unverified') state.bucket = 'unanswered';
      if (state.form !== 'perplexity_work' && state.form !== 'substance_forensic' && state.bucket === 'not_scored') state.bucket = 'unanswered';
      state.index = 0;
      state.revealed = false;
      state.proposed = false;
      state.pinnedId = '';
      render();
    },
    'mcq-bucket': (el) => {
      const state = mcqState();
      state.view = 'practice';
      state.bucket = el.dataset.bucket;
      state.index = 0;
      state.revealed = false;
      state.proposed = false;
      state.pinnedId = '';
      render();
    },
    // Study page shortcuts. Each one sets the question bank's own state, then opens the page.
    'study-mcq': (el) => {
      const state = mcqState();
      state.mode = el.dataset.mode === 'exam' ? 'exam' : 'practice';
      try { sessionStorage.setItem('kkuh-mcq-mode', state.mode); } catch (e) { /* private mode */ }
      ACTIONS.go({ dataset: { page: 'mcq' } });
    },
    'study-continue': (el) => {
      const state = mcqState();
      if (STUDY_MCQ_FORMS.some((f) => f[0] === el.dataset.form)) state.form = el.dataset.form;
      state.mode = 'practice';
      try { sessionStorage.setItem('kkuh-mcq-mode', 'practice'); } catch (e) { /* private mode */ }
      state.view = 'practice';
      state.bucket = 'unanswered';
      state.topic = '';
      state.batch = '';
      state.index = 0;
      state.revealed = false;
      state.pinnedId = '';
      ACTIONS.go({ dataset: { page: 'mcq' } });
    },
    'study-retry': (el) => { mcqRetryMissed(el.dataset.form, el.dataset.topic); ACTIONS.go({ dataset: { page: 'mcq' } }); },
    'mcq-retry': (el) => { mcqRetryMissed(el.dataset.form || mcqState().form, el.dataset.topic); render(); },
    'study-exam': async (el) => {
      const state = mcqState();
      state.mode = 'exam';
      try { sessionStorage.setItem('kkuh-mcq-mode', 'exam'); } catch (e) { /* private mode */ }
      ACTIONS.go({ dataset: { page: 'mcq' } });
      await ACTIONS['exam-open']({ dataset: { id: el.dataset.id } });
    },
    'study-osce-result': (el) => openOsceResult(el.dataset.id),
    'mcq-step': (el) => {
      if (mcqState().form === 'alameera_work' || mcqState().form === 'perplexity_work' || mcqState().form === 'substance_forensic') return;
      const state = mcqState();
      const step = Number(el.dataset.step || 1);
      const cur = mcqFiltered()[state.index];
      // The pinned question drops out of the list once unpinned, so the next one slides into its place.
      const leaving = !!(cur && cur.id === state.pinnedId && mcqBucket(cur) !== state.bucket);
      state.pinnedId = '';
      const rows = mcqFiltered();
      const target = leaving ? (step > 0 ? state.index : state.index - 1) : state.index + step;
      state.index = Math.max(0, Math.min(rows.length - 1, target));
      state.revealed = false;
      render();
    },
    'mcq-reveal': () => { mcqState().revealed = true; render(); },
    'mcq-check': (el) => {
      if (mcqState().form === 'alameera_work' || mcqState().form === 'perplexity_work' || mcqState().form === 'substance_forensic') return;
      const chosen = document.querySelector('input[name="mcq-option"]:checked');
      if (!chosen) { toast('Choose an option.', true); return; }
      const q = mcqFiltered()[mcqState().index];
      const who = mcqWho();
      if (!q || !who) return;
      const correct = window.McqContent.isCorrect(q, mcqState().form, chosen.value);
      mcqState().pinnedId = q.id;
      run(async () => {
        const saved = await S.saveMcqAttempt({ examineeId: who.id, questionId: q.id, form: mcqState().form, selected: chosen.value, correct, status: correct ? 'done_right' : 'wrong_needs_review' });
        mcqState().revealed = true;
        const stored = saved && saved.status;
        if (stored === 'done_right') return 'That answer is right';
        if (stored === 'wrong_needs_review') return 'Saved for review';
        return correct ? 'That answer is right' : 'Saved for review';
      });
    },
    'book-chapter': (el) => {
      const st = bookState();
      st.chapter = Number(el.dataset.chapter);
      st.card = 0;
      st.revealed = false;
      st.picks = {};
      st.retry = false;
      render();
    },
    'book-back': () => {
      const st = bookState();
      st.chapter = 0;
      st.card = 0;
      st.revealed = false;
      st.picks = {};
      st.retry = false;
      render();
    },
    'book-step': (el) => {
      const st = bookState();
      const rows = bookQuestions(st.page).filter((q) => q.chapter === st.chapter);
      const cards = bookCards(rows);
      const next = st.card + Number(el.dataset.dir || 1);
      st.card = Math.max(0, Math.min(cards.length - 1, next));
      st.revealed = false;
      st.picks = {};
      st.retry = false;
      render();
    },
    'book-again': () => {
      const st = bookState();
      st.revealed = false;
      st.picks = {};
      st.retry = true;
      render();
    },
    'book-reveal': () => { bookState().revealed = true; render(); },
    'book-retry': () => { if (S.retryBookBank) S.retryBookBank(); },
    'book-check': () => {
      const st = bookState();
      const card = currentBookCard();
      if (!card.length) return;
      let missing = false;
      card.forEach((q) => {
        if (q.grade === 'pairs') {
          const picks = Object.assign({}, st.picks[q.id]);
          q.pairs.forEach((pair) => {
            const field = document.querySelector('select[data-book-q="' + q.id + '"][data-book-item="' + pair.item + '"]');
            if (field) picks[pair.item] = field.value;
          });
          st.picks[q.id] = picks;
          if (q.pairs.some((pair) => !picks[pair.item])) missing = true;
        } else {
          const chosen = document.querySelector('input[data-book-q="' + q.id + '"]:checked');
          const menu = document.querySelector('select[data-book-q="' + q.id + '"]');
          const value = chosen ? chosen.value : (menu ? menu.value : (st.picks[q.id] || ''));
          st.picks[q.id] = value;
          if (!value) missing = true;
        }
      });
      if (missing) { toast('Choose an answer for each item.', true); return; }
      const who = mcqWho();
      if (!who) { toast('Choose the examinee first.', true); return; }
      run(async () => {
        let correct = 0;
        for (let i = 0; i < card.length; i++) {
          const q = card[i];
          const selected = q.grade === 'pairs' ? JSON.stringify(st.picks[q.id] || {}) : st.picks[q.id];
          const saved = await S.saveBookAttempt({ examineeId: who.id, questionId: q.id, selected });
          if (saved && (saved.is_correct || saved.correct)) correct += 1;
        }
        st.revealed = true;
        return correct === card.length ? 'That answer is right' : 'Saved for review';
      });
    },
    'book-grade': (el) => {
      const q = currentBookCard()[0];
      const who = mcqWho();
      if (!q || !who) return;
      const right = el.dataset.status === 'done_right';
      run(async () => {
        await S.saveBookAttempt({ examineeId: who.id, questionId: q.id, selected: '', selfStatus: right ? 'done_right' : 'wrong_needs_review' });
        bookState().revealed = true;
        return right ? 'Marked as known' : 'Saved for review';
      });
    },
    'alameera-batch': (el) => {
      const state = mcqState();
      state.batchId = el.dataset.id || '';
      state.index = 0;
      state.revealed = false;
      state.proposed = false;
      state.pinnedId = '';
      render();
    },
    'alameera-show': () => { mcqState().proposed = true; render(); },
    'alameera-check': () => {
      const chosen = document.querySelector('input[name="mcq-option"]:checked');
      if (!chosen) { toast('Choose an option.', true); return; }
      const q = alameeraFiltered()[mcqState().index];
      const who = mcqWho();
      const AC = window.AlameeraContent;
      if (!q || !who || !AC || !AC.canMark(q)) return;
      mcqState().pinnedId = q.id;
      run(async () => {
        const saved = await S.saveAlameeraAttempt({ examineeId: who.id, question: q, selected: chosen.value });
        mcqState().revealed = true;
        const stored = saved && saved.status;
        if (stored === 'done_right') return 'That answer is right';
        if (stored === 'wrong_needs_review') return 'Saved for review';
        return AC.isCorrect(q, chosen.value) ? 'That answer is right' : 'Saved for review';
      });
    },
    'substance-set': (el) => {
      const state = mcqState();
      state.sfSet = el.dataset.id || '';
      state.index = 0;
      state.revealed = false;
      state.proposed = false;
      state.pinnedId = '';
      render();
    },
    'substance-show': () => {
      const q = substanceFiltered()[mcqState().index];
      if (!q) return;
      mcqState().pinnedId = q.question_id;
      mcqState().proposed = true;
      render();
    },
    'substance-check': () => {
      const state = mcqState();
      const SC = window.SubstanceContent;
      const q = substanceFiltered()[state.index];
      const who = mcqWho();
      if (!q || !who || !SC || !SC.canMark(q)) return;
      const kind = SC.kindOf(q);
      let selected = '';
      if (kind === 'single') {
        const chosen = document.querySelector('input[name="mcq-option"]:checked');
        selected = chosen ? chosen.value : '';
      } else if (kind === 'multi') {
        selected = SC.encodeMulti(q, Array.from(document.querySelectorAll('input[name="sf-multi"]:checked')).map((box) => box.value));
      } else if (kind === 'match') {
        const pairs = {};
        document.querySelectorAll('select[data-sf-match]').forEach((sel) => { pairs[sel.getAttribute('data-sf-match')] = sel.value; });
        selected = SC.encodeMatch(q, pairs);
      }
      if (!SC.isComplete(q, selected)) { toast(kind === 'match' ? 'Match every item.' : 'Choose an option.', true); return; }
      const setId = substanceSetId();
      state.pinnedId = q.question_id;
      run(async () => {
        const saved = await S.saveSubstanceAttempt({ examineeId: who.id, setId, question: q, selected });
        state.revealed = true;
        const stored = saved && saved.status;
        if (stored === 'done_right') return 'That answer is right';
        if (stored === 'wrong_needs_review') return 'Saved for review';
        return SC.isCorrect(q, selected) ? 'That answer is right' : 'Saved for review';
      });
    },
    'substance-step': (el) => {
      const state = mcqState();
      const SC = window.SubstanceContent;
      const step = Number(el.dataset.step || 1);
      const cur = substanceFiltered()[state.index];
      const who = mcqWho();
      const bucket = substanceBucket();
      const curBucket = cur && SC && who ? SC.bucketOf(cur, SC.findAttempt(substancePack().attempts || [], who.id, substanceSetId(), cur.question_id)) : '';
      const leaving = !!(cur && cur.question_id === state.pinnedId && curBucket !== bucket);
      state.pinnedId = '';
      const rows = substanceFiltered();
      const target = leaving ? (step > 0 ? state.index : state.index - 1) : state.index + step;
      state.index = Math.max(0, Math.min(Math.max(rows.length - 1, 0), target));
      state.revealed = false;
      state.proposed = false;
      render();
    },
    'perplexity-version': (el) => {
      const state = mcqState();
      state.version = el.dataset.version === 'expanded' ? 'expanded' : 'original';
      state.index = 0;
      state.revealed = false;
      state.pinnedId = '';
      render();
    },
    'perplexity-show': () => {
      const q = perplexityFiltered()[mcqState().index];
      if (!q) return;
      mcqState().pinnedId = q.id;
      mcqState().revealed = true;
      render();
    },
    'perplexity-check': () => {
      const chosen = document.querySelector('input[name="mcq-option"]:checked');
      if (!chosen) { toast('Choose an option.', true); return; }
      const state = mcqState();
      const q = perplexityFiltered()[state.index];
      const who = mcqWho();
      const PC = window.PerplexityContent;
      if (!q || !who || !PC || !PC.canMark(q, state.version)) return;
      state.pinnedId = q.id;
      run(async () => {
        const saved = await S.savePerplexityAttempt({ examineeId: who.id, version: state.version, question: q, selected: chosen.value });
        state.revealed = true;
        const stored = saved && saved.status;
        if (stored === 'done_right') return 'That answer is right';
        if (stored === 'wrong_needs_review') return 'Saved for review';
        return PC.isCorrect(q, state.version, chosen.value) ? 'That answer is right' : 'Saved for review';
      });
    },
    'perplexity-step': (el) => {
      const state = mcqState();
      const PC = window.PerplexityContent;
      const step = Number(el.dataset.dir || 1);
      const cur = perplexityFiltered()[state.index];
      const who = mcqWho();
      const curBucket = cur && PC && who ? PC.bucketOf(cur, state.version, PC.findAttempt(perplexityBank().attempts, who.id, state.version, cur.id)) : '';
      const leaving = !!(cur && cur.id === state.pinnedId && curBucket !== state.bucket);
      state.pinnedId = '';
      const rows = perplexityFiltered();
      const target = leaving ? (step > 0 ? state.index : state.index - 1) : state.index + step;
      state.index = Math.max(0, Math.min(Math.max(rows.length - 1, 0), target));
      state.revealed = false;
      render();
    },
    'alameera-step': (el) => {
      const state = mcqState();
      const AC = window.AlameeraContent;
      const step = Number(el.dataset.step || 1);
      const cur = alameeraFiltered()[state.index];
      const who = mcqWho();
      const bucket = state.bucket === 'done_right' || state.bucket === 'wrong_needs_review' || state.bucket === 'unverified' ? state.bucket : 'unanswered';
      const curBucket = cur && AC && who ? AC.attemptBucket(cur, AC.findAttempt((alameeraPack().attempts) || [], who.id, cur.id)) : '';
      const leaving = !!(cur && cur.id === state.pinnedId && curBucket !== bucket);
      state.pinnedId = '';
      const rows = alameeraFiltered();
      const target = leaving ? (step > 0 ? state.index : state.index - 1) : state.index + step;
      state.index = Math.max(0, Math.min(Math.max(rows.length - 1, 0), target));
      state.revealed = false;
      state.proposed = false;
      render();
    },
    'mcq-grade': (el) => {
      if (mcqState().form === 'alameera_work' || mcqState().form === 'perplexity_work' || mcqState().form === 'substance_forensic') return;
      const q = mcqFiltered()[mcqState().index];
      const who = mcqWho();
      const status = window.McqContent.choiceStatus(el.dataset.status);
      if (!q || !who || !status) return;
      mcqState().pinnedId = q.id;
      run(async () => {
        const saved = await S.saveMcqAttempt({ examineeId: who.id, questionId: q.id, form: mcqState().form, selected: '', selfStatus: status });
        const stored = (saved && saved.status) || status;
        return stored === 'done_right' ? 'Marked as known' : 'Saved for review';
      });
    },
    'mcq-review-del': (el) => {
      if (!isAdmin()) return;
      run(async () => { await S.deleteMcqReview(el.dataset.id); return 'Comment removed'; });
    },
    'mcq-comment': (el) => {
      if (mcqState().form === 'alameera_work' || mcqState().form === 'perplexity_work' || mcqState().form === 'substance_forensic') return;
      const who = mcqWho();
      const comment = (document.getElementById('mcq-comment') || {}).value || '';
      const suggest = (document.getElementById('mcq-suggest') || {}).value || '';
      if (!who) return;
      run(async () => {
        await S.addMcqReview({ examineeId: who.id, questionId: el.dataset.id, form: mcqState().form, comment, suggestedText: suggest });
        return 'Sent to Reviewed by a friend';
      });
    },
    'trainee-mcq': (el) => {
      const on = el.dataset.on === '1';
      run(async () => { await S.setTraineeAccess(el.dataset.uid, el.dataset.osce === '1', on); return on ? 'Question bank opened' : 'Question bank closed'; });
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
    'export-json': () => run(async () => { await S.saveFile(`department-backup-${todayISO()}.json`, JSON.stringify({ exported: new Date().toISOString(), members: D.members, cfg: D.cfg, periods: D.periods, clinicEdits: D.clinicEdits || [], oncall: D.oncall, pres: D.pres, rec: D.rec }, null, 1)); return 'Backup ready'; }),
    signout: () => run(async () => { await S.signOut(); }),
    'delete-own': () => openDeleteAccount(ME.uid, 'your account'),
    'delete-account': (el) => openDeleteAccount(el.dataset.uid, el.dataset.who || 'this account'),
    reload: () => run(async () => { await S.reload(); }),
    'auth-mode': (el) => { UI.auth = el.dataset.mode; render(); },
  };
  function recordsCSV() {
    const cols = ['type', 'date', 'from', 'to', 'resident', 'level', 'mrn', 'clinic', 'answer', 'leave type', 'session', 'reason', 'details / notes',
      'age', 'ward', 'referral', 'diagnosis', 'medications', 'plan', 'sent to', 'document', 'initials', 'dates', 'last 3', 'team', 'CL round'];
    const q = (v) => { const s = String(v == null ? '' : v); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
    const rows = (D.rec || []).slice().sort((a, b) => String(a.date || a.from).localeCompare(String(b.date || b.from))).map((r) => [
      TYPES[r.type] ? TYPES[r.type].label : r.type, r.date || '', r.from || '', r.to || '', mname(r.memberId), (MI[r.memberId] || {}).level || '', r.mrn || '',
      r.clinic ? clinicLabelKey(r.clinic) : '', r.saw || '', r.leaveType || '', r.session ? sessionLabel(r.session) : '', r.reason || '', r.details || r.notes || r.message || '',
      r.age || '', r.ward || '', r.referral || '', r.dx || '', r.meds || '', r.plan || '', r.toId ? mname(r.toId) : '', r.what || '',
      r.initials || '', caseDates(r).join('; '), r.mrn3 || '', r.team === 'primary' ? 'Primary team' : r.team === 'consult' ? 'Consultation team' : '',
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
    else if (k === 'slot-clinic') { UI.slotClinic = el.value; render(); }
    else if (k === 'svc') svcModule().change(svcHost(), el);
    else if (k === 'fellow') fellowModule().change(fellowHost(), el);
    else if (k === 'rc' && window.ResourcesConfirm) window.ResourcesConfirm.change(rcHost(), el);
    else if (/^exam-/.test(k)) examChange(k, el);
    else if (k === 'mcq-topic') { mcqState().topic = el.value; mcqState().index = 0; mcqState().revealed = false; mcqState().pinnedId = ''; render(); }
    else if (k === 'sf-topic') { mcqState().sfTopic = el.value; mcqState().index = 0; mcqState().revealed = false; mcqState().proposed = false; mcqState().pinnedId = ''; render(); }
    else if (k === 'perplexity-topic') { mcqState().pTopic = el.value; mcqState().index = 0; mcqState().revealed = false; mcqState().pinnedId = ''; render(); }
    else if (k === 'mcq-batch') { mcqState().batch = el.value; mcqState().index = 0; mcqState().revealed = false; mcqState().pinnedId = ''; render(); }
    else if (k === 'book-choose') {
      const st = bookState();
      const id = el.getAttribute('data-book-q');
      const item = el.getAttribute('data-book-item');
      if (!id) return;
      if (item) st.picks[id] = Object.assign({}, st.picks[id], { [item]: el.value });
      else st.picks[id] = el.value;
    }
    else if (k === 'pres-swap-preview') paintPresSwapPreview();
    else if (k === 'pres-print-preview') paintPresPrint();
    else if (k === 'member-grp' || k === 'member-staff') syncNewMemberForm();
    else if (k === 'access-tick') {
      if (!UI.accessDraft || !el.dataset.uid || UI.accessSaving) return;
      UI.accessDraft[el.dataset.uid] = !!el.checked;
    }
    else if (k === 'active-page' || k === 'active-group') {
      if (!PA() || !isAdmin()) return;
      const mine = ownerView() && UI.activeScope === 'mine';
      const current = mine ? pagesMineOff() : pagesOff();
      let off;
      if (k === 'active-page') {
        const page = el.dataset.page;
        if (!page || PA().ALWAYS_ON.indexOf(page) >= 0) return;
        off = PA().activeOffList(current, page, !!el.checked);
      } else {
        const ids = String(el.dataset.pages || '').split(',').filter(Boolean);
        off = PA().activeGroupOff(current, ids, !!el.checked);
      }
      const turnedOn = !!el.checked;
      run(async () => {
        if (mine) await S.saveCfg({ activePagesMine: { off } });
        else await S.saveCfg({ activePages: { off } });
        if (k === 'active-group') return turnedOn ? 'Those pages are on again.' : 'Those pages are turned off.';
        return turnedOn ? 'That page is on again.' : 'That page is turned off.';
      }).then((ok) => { if (!ok) scheduleRender(); });
    }
    else if (k === 'access-role') {
      const on = checklistPages(el.value);
      document.querySelectorAll('#access-boxes input').forEach((box) => { box.checked = on.indexOf(box.value) >= 0; });
    }
    else if (k === 'slot-toggle') toggleSlot(el);
    else if (k === 'soe-allow') {
      if (!isAdmin()) return;
      const on = !!el.checked;
      run(async () => {
        await S.saveSoeAllow(on);
        return on ? 'OSCE examinees can open SOE Self-Training' : 'SOE Self-Training is admin only';
      }).then(() => render());
    }
    else if (k === 'soe-point') {
      const st = soeState();
      if (!st.revealed || !el.dataset.id) return;
      st.checks = Object.assign({}, st.checks);
      if (el.checked) st.checks[el.dataset.id] = true;
      else delete st.checks[el.dataset.id];
      const station = soeStation();
      const q = soeRunQuestions(station)[st.qIndex];
      const verdict = q ? soeLib().score(q.answerPoints, st.checks, q) : { pass: false };
      const badge = document.querySelector('[data-soe-verdict]');
      if (badge) {
        badge.textContent = verdict.pass ? 'Pass' : 'Fail';
        badge.setAttribute('data-soe-verdict', verdict.pass ? 'pass' : 'fail');
        badge.className = 'pill ' + (verdict.pass ? 'approved' : 'rejected');
      }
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
    else if (el.dataset && el.dataset.input === 'rc' && window.ResourcesConfirm) window.ResourcesConfirm.input(el);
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
        const r = await modalCtx.onSubmit(formValues(form));
        closeModalBack();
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
    if (kind === 'link') { if (v.memberId) run(async () => { await S.submit({ id: uuid(), type: 'link', memberId: v.memberId }); return `Sent — ${adminName()} will confirm it`; }); return; }
    if (kind === 'request') { run(async () => { await S.requestMember(v.memberId); return 'Sent to the admin'; }); return; }
    if (kind === 'trainee-save') {
      run(async () => {
        await S.saveTrainee({ name: v.name, institution: v.institution, email: v.email, phone: v.phone, notes: v.notes, active: !!v.active });
        return 'Trainee added';
      });
      return;
    }
    if (kind === 'trainee-link') {
      if (!v.traineeId) { toast('Choose a trainee.', true); return; }
      run(async () => { await S.linkTrainee(form.dataset.uid, v.traineeId); return 'Account linked as a trainee'; });
      return;
    }
    if (kind === 'slack-request') { run(async () => { await S.slackRequest(v.email); return 'Request sent'; }); return; }
    if (kind === 'slack-hub') {
      run(async () => {
        const events = {};
        SLACK_DM_EVENTS.forEach(([k]) => { events[k] = !!v['ev_' + k]; });
        await S.saveSlackHubSettings({ dmOn: !!v.dmOn, events, teamId: v.teamId || '', dotUserId: v.dotUserId || '' });
        return v.dmOn ? 'Direct messages are on' : 'Saved. Direct messages are off';
      });
      return;
    }
    if (kind === 'slack-setup') {
      run(async () => {
        await S.slackSaveSetup(v.clientId || '', v.clientSecret || '', v.botToken || '');
        return 'Slack setup saved';
      });
      return;
    }
    if (kind === 'mail') {
      run(async () => {
        const emails = [].concat(v.to || []).filter(Boolean);
        if (!v.subject) throw new Error('Write a subject.');
        if (!v.body) throw new Error('Write a message.');
        if (!emails.length) throw new Error('Choose at least one person.');
        const n = await S.sendMessage(v.subject, v.body, emails);
        return `Sent to ${n} ${Number(n) === 1 ? 'person' : 'people'}`;
      });
      return;
    }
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
  function closeModalBack() {
    const again = reopenSlot;
    const osceAgain = reopenOsce;
    const groups = reopenGroups;
    reopenSlot = null;
    reopenOsce = null;
    reopenGroups = false;
    closeModal();
    if (again) openSlotDay(again.clinic, again.date);
    else if (osceAgain === 'people') openOscePeople();
    else if (groups) openGroupList();
  }
  function onKey(e) {
    if (e.key === 'Escape' && modalCtx !== null && !document.getElementById('modal').hidden) { closeModalBack(); return; }
    if (e.key === 'Escape' && UI.menu) { shutMenu(); render(); return; }
    if (e.key === 'Escape') document.querySelectorAll('details.acts-menu[open]').forEach((d) => { d.open = false; });
    if (UI.page !== 'soe-self-training' || !UI.soeRun || UI.soeRun.phase !== 'question') return;
    if (modalCtx !== null && !document.getElementById('modal').hidden) return;
    const tag = e.target && e.target.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || (e.target && e.target.isContentEditable)) return;
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    e.preventDefault();
    const st = soeState();
    const list = soeRunQuestions(soeStation());
    if (e.key === 'ArrowLeft' && st.qIndex > 0) soeMove(st.qIndex - 1);
    if (e.key === 'ArrowRight' && st.qIndex < list.length - 1) soeMove(st.qIndex + 1);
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
      document.addEventListener('visibilitychange', () => {
        const onSim = UI.page === 'osce' && UI.osce && (UI.osce.view === 'simulate' || UI.osce.view === 'simulation');
        if (document.visibilityState === 'visible' && onSim) osceClockTick();
      });
      window.addEventListener('focus', () => {
        const onSim = UI.page === 'osce' && UI.osce && (UI.osce.view === 'simulate' || UI.osce.view === 'simulation');
        if (onSim) osceClockTick();
      });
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
