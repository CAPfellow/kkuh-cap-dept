/* Fellow Tracking. Separate from resident leave, consultations and medical reports.
   app.js passes helpers in as `h`. The pure functions are tested without a browser.

   Case rotations (consultations and medical reports) are independent.
   The fellow with the fewest assigned cases is next. A tie follows the saved order.
   That is the same shape as the resident consultation turn: count, then order.
   On an active day, a fellow on approved fellow leave is skipped and keeps the
   lower count, so the case comes back to them when they are available.
   Before the section start date the plan is shown as upcoming and leave is not applied.

   The screening clinic is one Sunday–Thursday week per fellow, then the next.
   It does not skip leave. Overlapping leave is only a warning, so the week
   stays on the published list. Friday and Saturday stay in the Sunday that
   opened that week. A start date that is not a Sunday moves to the Sunday of
   that working week. Friday and Saturday move forward to the next Sunday,
   so a Friday 1 Jan 2027 start becomes Sunday 3 Jan 2027. */
(function (root) {
  'use strict';

  const PAGES = ['fellow', 'fellowleave', 'fellowconsult', 'fellowreport', 'fellowscreen'];
  const DEFAULTS = {
    leaveStart: '2027-01-01',
    consultStart: '2027-01-01',
    reportStart: '2027-01-01',
    screenStart: '2027-01-03',
    leaveMax: 2,
    leaveRare: 3,
  };
  const LEAVE_TYPES = ['Annual', 'Emergency', 'Sick', 'Educational / conference', 'Other'];
  const TEAMS = [['primary', 'Primary team'], ['consult', 'Consultation team']];
  const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  const DOW = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

  const parse = (d) => {
    const parts = String(d || '').split('-').map(Number);
    return new Date(Date.UTC(parts[0], (parts[1] || 1) - 1, parts[2] || 1));
  };
  const iso = (dt) => dt.toISOString().slice(0, 10);
  const plus = (d, n) => { const dt = parse(d); dt.setUTCDate(dt.getUTCDate() + n); return iso(dt); };
  const dow = (d) => parse(d).getUTCDay();
  const isDate = (d) => /^\d{4}-\d{2}-\d{2}$/.test(String(d || '')) && iso(parse(d)) === d;
  const sundayOf = (d) => plus(d, -dow(d));
  const monthEnd = (m) => {
    const [y, mo] = String(m).split('-').map(Number);
    return iso(new Date(Date.UTC(y, mo, 0)));
  };
  const dayDiff = (a, b) => Math.round((parse(b) - parse(a)) / 86400000);

  function screenAnchor(date) {
    const raw = isDate(date) ? date : DEFAULTS.screenStart;
    const sun = sundayOf(raw);
    const day = dow(raw);
    if (day === 5 || day === 6) return plus(sun, 7);
    return sun;
  }

  function dateOr(value, fallback) {
    return isDate(value) ? value : fallback;
  }
  function wholeOr(value, fallback, min, max) {
    const n = Math.round(Number(value));
    if (!Number.isFinite(n) || n < min || n > max) return fallback;
    return n;
  }
  function allowanceOrNull(value) {
    if (value == null || value === '') return null;
    const n = Number(value);
    if (!Number.isFinite(n) || n < 0 || n > 366) return null;
    return Math.round(n);
  }

  function normalize(raw) {
    const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
    const order = [];
    (Array.isArray(src.order) ? src.order : []).forEach((id) => {
      const s = String(id || '').trim();
      if (s && order.indexOf(s) < 0) order.push(s);
    });
    const allowanceBy = {};
    const rawBy = src.allowanceBy && typeof src.allowanceBy === 'object' ? src.allowanceBy : {};
    Object.keys(rawBy).forEach((id) => {
      const n = allowanceOrNull(rawBy[id]);
      if (id && n != null) allowanceBy[id] = n;
    });
    return {
      order,
      leaveStart: dateOr(src.leaveStart, DEFAULTS.leaveStart),
      consultStart: dateOr(src.consultStart, DEFAULTS.consultStart),
      reportStart: dateOr(src.reportStart, DEFAULTS.reportStart),
      screenStart: screenAnchor(dateOr(src.screenStart, DEFAULTS.screenStart)),
      allowance: allowanceOrNull(src.allowance),
      allowanceBy,
      leaveMax: wholeOr(src.leaveMax, DEFAULTS.leaveMax, 1, 20),
      leaveRare: wholeOr(src.leaveRare, DEFAULTS.leaveRare, 1, 20),
    };
  }

  function workdays(a, b) {
    if (!isDate(a) || !isDate(b) || a > b) return 0;
    let n = 0;
    for (let d = a; d <= b && n < 4000; d = plus(d, 1)) {
      const day = dow(d);
      if (day !== 5 && day !== 6) n += 1;
    }
    return n;
  }

  function onLeaveDate(leaves, id, date) {
    if (!id || !isDate(date)) return false;
    return (leaves || []).some((r) => r && r.memberId === id && isDate(r.from) && isDate(r.to) && r.from <= date && date <= r.to);
  }

  function overlaps(leaves, id, from, to) {
    if (!id || !isDate(from) || !isDate(to)) return false;
    return (leaves || []).some((r) => r && r.memberId === id && isDate(r.from) && isDate(r.to) && r.from <= to && r.to >= from);
  }

  function leaveSplit(leaves, id, month) {
    const start = month + '-01';
    const end = monthEnd(month);
    const before = plus(start, -1);
    let prev = 0;
    let cur = 0;
    (leaves || []).forEach((r) => {
      if (!r || r.memberId !== id || !isDate(r.from) || !isDate(r.to) || r.to < r.from) return;
      if (r.from <= before) prev += workdays(r.from, r.to < before ? r.to : before);
      const a = r.from > start ? r.from : start;
      const b = r.to < end ? r.to : end;
      if (a <= b) cur += workdays(a, b);
    });
    return { prev, cur, total: prev + cur };
  }

  function yearUsed(leaves, id, year) {
    const start = year + '-01-01';
    const end = year + '-12-31';
    let n = 0;
    (leaves || []).forEach((r) => {
      if (!r || r.memberId !== id || !isDate(r.from) || !isDate(r.to)) return;
      const a = r.from > start ? r.from : start;
      const b = r.to < end ? r.to : end;
      if (a <= b) n += workdays(a, b);
    });
    return n;
  }

  function allowanceFor(cfg, id) {
    const book = cfg && cfg.allowanceBy;
    if (book && Object.prototype.hasOwnProperty.call(book, id) && book[id] != null) return book[id];
    return cfg && cfg.allowance != null ? cfg.allowance : null;
  }

  function balance(cfg, leaves, id, month) {
    const year = String(month || '').slice(0, 4);
    const used = yearUsed(leaves, id, year);
    const allowance = allowanceFor(cfg, id);
    return {
      split: leaveSplit(leaves, id, month),
      year,
      used,
      allowance,
      remaining: allowance == null ? null : allowance - used,
    };
  }

  function countedCases(cases, start) {
    return (cases || []).filter((c) => c && c.memberId && isDate(c.date) && (!start || c.date >= start));
  }

  function caseRotation(order, cases, opts) {
    const o = opts || {};
    const start = o.start || '';
    const today = o.today || '';
    const list = Array.isArray(order) ? order : [];
    const counted = countedCases(cases, start);
    const rows = list.map((id, i) => ({
      id,
      i,
      count: counted.filter((c) => c.memberId === id).length,
    }));
    const ranked = rows.slice().sort((a, b) => a.count - b.count || a.i - b.i);
    if (!list.length) return { status: 'unset', current: null, next: null, skipped: [], rows, ranked, counted };
    const upcoming = !today || !start || today < start;
    if (upcoming) {
      return {
        status: 'upcoming',
        current: ranked[0] || null,
        next: ranked[1] || ranked[0] || null,
        skipped: [],
        rows, ranked, counted,
      };
    }
    const leave = typeof o.onLeave === 'function' ? o.onLeave : function () { return false; };
    const skipped = ranked.filter((r) => leave(r.id));
    const available = ranked.filter((r) => !leave(r.id));
    const current = available[0] || null;
    const next = available[1] || (available.length === 1 ? available[0] : null);
    return {
      status: current ? 'active' : 'all-on-leave',
      current, next, skipped, rows, ranked, counted,
    };
  }

  function screenWeek(order, opts) {
    const o = opts || {};
    const list = Array.isArray(order) ? order : [];
    const anchor = screenAnchor(o.screenStart || DEFAULTS.screenStart);
    const today = o.today || '';
    const blank = { status: 'unset', anchor, from: anchor, to: plus(anchor, 4), currentId: '', nextId: '', weekIndex: 0 };
    if (!list.length) return blank;
    if (!today || today < anchor) {
      return {
        status: 'upcoming', anchor, from: anchor, to: plus(anchor, 4),
        currentId: list[0], nextId: list[1] || list[0], weekIndex: 0,
      };
    }
    const sun = sundayOf(today);
    const weekIndex = Math.floor(dayDiff(anchor, sun) / 7);
    const idx = ((weekIndex % list.length) + list.length) % list.length;
    return {
      status: 'active', anchor, from: sun, to: plus(sun, 4), weekIndex,
      currentId: list[idx], nextId: list[(idx + 1) % list.length],
    };
  }

  function screenWeeks(order, opts, count) {
    const first = screenWeek(order, opts);
    const list = Array.isArray(order) ? order : [];
    const out = [];
    if (!list.length) return out;
    const fromIndex = first.status === 'upcoming' ? 0 : first.weekIndex;
    const n = Math.max(1, Number(count) || 1);
    for (let i = 0; i < n; i++) {
      const weekIndex = fromIndex + i;
      const sun = plus(first.anchor, weekIndex * 7);
      const idx = ((weekIndex % list.length) + list.length) % list.length;
      out.push({
        weekIndex, from: sun, to: plus(sun, 4),
        currentId: list[idx], nextId: list[(idx + 1) % list.length],
        status: first.status === 'upcoming' && i === 0 ? 'upcoming' : 'active',
      });
    }
    return out;
  }

  function orderWarning(order) {
    const n = (order || []).length;
    if (!n) return 'No fellows are in the rotation yet. Pick them from the department list.';
    if (n < 4) return 'Fewer than 4 fellows are in the rotation. It still runs, and it wraps around the shorter list.';
    return '';
  }

  function phase(start, today) {
    return today && start && today >= start ? 'active' : 'upcoming';
  }
  function countWord(n, one, many) {
    return n + ' ' + (n === 1 ? one : many);
  }

  // ---------------------------------------------------------------- page
  function cfgOf(h) {
    const raw = h.D && h.D.cfg ? h.D.cfg.fellowTrack : null;
    return normalize(raw);
  }
  function leavesOf(h) { return (h.D && h.D.fellowLeave) || []; }
  function consultsOf(h) { return (h.D && h.D.fellowConsult) || []; }
  function reportsOf(h) { return (h.D && h.D.fellowReport) || []; }
  function fellowsOf(h) {
    const seen = {};
    const out = [];
    const add = (m) => {
      if (!m || !m.id || m.grp !== 'fellow' || seen[m.id]) return;
      seen[m.id] = true;
      out.push(m);
    };
    ((h.D && h.D.members) || []).forEach(add);
    ((h.D && h.D.fellowNames) || []).forEach(add);
    out.sort((a, b) => (a.sort || 0) - (b.sort || 0) || String(a.name || '').localeCompare(String(b.name || '')));
    return out;
  }
  function knownIds(h) {
    const ids = {};
    fellowsOf(h).forEach((m) => { ids[m.id] = true; });
    return ids;
  }
  function activeOrder(h) {
    const ids = knownIds(h);
    return cfgOf(h).order.filter((id) => ids[id]);
  }
  function person(h, id) {
    return ((h.D && h.D.members) || []).find((m) => m.id === id)
      || ((h.D && h.D.fellowNames) || []).find((m) => m.id === id)
      || null;
  }
  function personName(h, id) {
    const m = person(h, id);
    return m && m.name ? m.name : 'A fellow';
  }
  function who(h, id) {
    if (h.whoHTML) return h.whoHTML(id);
    return h.esc(personName(h, id));
  }
  function canWrite(h, page) {
    return !!(h.canSee && h.canSee(page));
  }
  function monthNow(h) {
    const today = h.todayISO();
    return today ? today.slice(0, 7) : '2027-01';
  }
  function viewMonth(h) {
    if (h.UI && isDate((h.UI.fellowMonth || '') + '-01')) return h.UI.fellowMonth;
    const cfg = cfgOf(h);
    const today = h.todayISO();
    if (today && cfg.leaveStart && today < cfg.leaveStart) return cfg.leaveStart.slice(0, 7);
    return monthNow(h);
  }
  function monthChoices(h) {
    const cfg = cfgOf(h);
    const today = h.todayISO() || cfg.leaveStart;
    let start = cfg.leaveStart.slice(0, 7);
    let end = today.slice(0, 7);
    if (end < start) end = start;
    (leavesOf(h) || []).forEach((r) => {
      if (isDate(r.from) && r.from.slice(0, 7) < start) start = r.from.slice(0, 7);
      if (isDate(r.to) && r.to.slice(0, 7) > end) end = r.to.slice(0, 7);
    });
    const last = plus(end + '-01', 370).slice(0, 7);
    const out = [];
    let m = start;
    for (let guard = 0; m <= last && guard < 36; guard += 1) {
      out.push(m);
      const [y, mo] = m.split('-').map(Number);
      const dt = new Date(Date.UTC(y, mo, 1));
      m = iso(dt).slice(0, 7);
    }
    return out;
  }
  function fmtMonth(h, m) {
    if (h.fmtMonth) return h.fmtMonth(m);
    const [y, mo] = String(m || '').split('-').map(Number);
    return MONTHS[(mo || 1) - 1] + ' ' + y;
  }
  function turnBox(h, label, currentId, nextId, when, nextMeta) {
    const awayText = 'everyone in the rotation is on leave today';
    const away = when === awayText;
    if (!currentId && !away) {
      return '<div class="ft-turn" role="status"><div class="now"><div class="lbl">' + h.esc(label) + '</div><div class="small muted">No fellow is in the rotation.</div></div></div>';
    }
    const upcoming = !away && /^First\b/.test(String(label || ''));
    const cls = away ? 'is-away' : (upcoming ? 'is-upcoming' : 'is-live');
    const tag = away
      ? '<span class="pill warn solid">All on leave</span>'
      : (upcoming ? '<span class="pill warn">Upcoming</span>' : '<span class="pill turn solid">Live</span>');
    const whenHtml = when ? '<div class="small muted">' + h.esc(when) + '</div>' : '';
    const name = currentId
      ? '<div class="first"><span class="dot g-f" aria-hidden="true"></span>' + h.esc(personName(h, currentId)) + '</div>'
      : '';
    let nextHtml = '';
    if (nextId) {
      const meta = nextMeta
        ? h.esc(nextMeta)
        : (nextId === currentId ? 'then the same fellow' : 'then ' + h.esc(personName(h, nextId)));
      nextHtml = '<div class="next"><div class="lbl2">Next</div><div class="who"><span class="dot g-f" aria-hidden="true"></span>' + h.esc(personName(h, nextId)) + '</div><div class="small muted">' + meta + '</div></div>';
    }
    return '<div class="ft-turn ' + cls + '" role="status"><div class="now"><div class="lbl">' + h.esc(label) + ' ' + tag + '</div>' + name + whenHtml + '</div>' + nextHtml + '</div>';
  }
  function phaseTag(start, today) {
    return phase(start, today) === 'active'
      ? '<span class="pill turn solid">Live</span>'
      : '<span class="pill warn">Upcoming</span>';
  }
  function openBtn(h, page, label) {
    if (h.canSee && !h.canSee(page)) return '';
    return '<div class="ft-card-foot">' + h.btn('go', label, 'data-page="' + page + '"', 'sm') + '</div>';
  }
  function rotationTag(n) {
    if (!n) return '<span class="pill bad">None picked</span>';
    if (n < 4) return '<span class="pill warn">' + n + ' in rotation</span>';
    return '<span class="pill ok">' + n + ' in rotation</span>';
  }
  function fmtDay(d) {
    const mo = Number(String(d || '').slice(5, 7));
    const day = Number(String(d || '').slice(8, 10));
    if (!mo || !day) return '';
    return day + ' ' + String(MONTHS[mo - 1] || '').slice(0, 3);
  }
  function banner(h, start) {
    const today = h.todayISO();
    if (phase(start, today) === 'active') return '';
    return '<div class="note warn">This starts on ' + h.esc(h.fmtDY(start)) + '. Until then the list below is the plan, not a live turn.</div>';
  }
  function startBanner(h, cfg) {
    const today = h.todayISO();
    const dates = [cfg.leaveStart, cfg.consultStart, cfg.reportStart, cfg.screenStart].filter(isDate);
    if (!dates.some((d) => !today || today < d)) return '';
    const earliest = dates.slice().sort()[0];
    const trio = [cfg.leaveStart, cfg.consultStart, cfg.reportStart].filter(isDate).slice().sort();
    const shared = trio.length && trio.every((d) => d === trio[0]) ? trio[0] : (trio[0] || earliest);
    return '<div class="note warn ft-banner"><span class="pill warn solid">Upcoming</span><span>Fellow tracking starts on ' + h.esc(h.fmtDY(earliest)) + '. Leave, consultations and reports start ' + h.esc(h.fmtDY(shared)) + '; the screening clinic starts ' + h.esc(h.fmtDY(cfg.screenStart)) + '. Until then the lists show the plan, not a live turn.</span></div>';
  }
  function warnHtml(h, order) {
    const text = orderWarning(order);
    return text ? '<div class="note warn">' + h.esc(text) + '</div>' : '';
  }
  function missingHtml(h) {
    const ids = knownIds(h);
    const gone = cfgOf(h).order.filter((id) => !ids[id]);
    if (!gone.length) return '';
    return '<div class="note warn">' + gone.length + (gone.length === 1 ? ' saved name is' : ' saved names are') + ' no longer a fellow on the Department page, so ' + (gone.length === 1 ? 'that name is' : 'those names are') + ' left out of the live order.</div>';
  }
  function linkRow(h) {
    const links = [
      ['fellow', 'Overview'],
      ['fellowleave', 'Leave tracking'],
      ['fellowconsult', 'Consultation rotation'],
      ['fellowreport', 'Medical report rotation'],
      ['fellowscreen', 'Screening clinic'],
    ];
    return '<div class="row">' + links.filter(([id]) => !h.canSee || h.canSee(id)).map(([id, label]) => h.btn('go', label, 'data-page="' + id + '"', 'sm')).join('') + '</div>';
  }
  function dbNote(h) {
    if (h.D && h.D.fellowError) return '<div class="note bad">' + h.esc(h.D.fellowError) + '</div>';
    return '';
  }

  function leaveRotation(h) {
    const cfg = cfgOf(h);
    const order = activeOrder(h);
    const today = h.todayISO();
    return { cfg, order, today, live: phase(cfg.leaveStart, today) === 'active' };
  }

  function caseView(h, kind) {
    const cfg = cfgOf(h);
    const order = activeOrder(h);
    const today = h.todayISO();
    const start = kind === 'report' ? cfg.reportStart : cfg.consultStart;
    const cases = kind === 'report' ? reportsOf(h) : consultsOf(h);
    const turn = caseRotation(order, cases, {
      start,
      today,
      onLeave: (id) => onLeaveDate(leavesOf(h), id, today),
    });
    return { cfg, order, today, start, cases, turn };
  }

  function page(h, which) {
    const err = dbNote(h);
    let body = pageHome(h);
    if (which === 'fellowleave') body = pageLeave(h);
    else if (which === 'fellowconsult') body = pageCases(h, 'consult');
    else if (which === 'fellowreport') body = pageCases(h, 'report');
    else if (which === 'fellowscreen') body = pageScreen(h);
    return '<div class="ft">' + err + body + '</div>';
  }

  function skippedNote(h, view, short) {
    const skipped = view.turn.skipped || [];
    if (!skipped.length) return '';
    const names = skipped.map((r) => h.esc(personName(h, r.id))).join(', ');
    if (short) {
      const verb = skipped.length === 1 ? 'is' : 'are';
      return '<div class="note warn">' + names + ' ' + verb + ' skipped today (approved leave). The next free case comes back to them.</div>';
    }
    return '<div class="note warn">Skipped today because of approved leave: ' + names + '. Their count stays lower, so the next free case comes back to them.</div>';
  }
  function caseWhen(view) {
    if (view.turn.status === 'all-on-leave') return 'everyone in the rotation is on leave today';
    return view.turn.counted.length + ' so far';
  }
  function homeTurn(h, view, liveLabel) {
    const label = (view.turn.status === 'active' || view.turn.status === 'all-on-leave') ? liveLabel : 'First fellow when it starts';
    return turnBox(h, label, view.turn.current && view.turn.current.id, view.turn.next && view.turn.next.id, caseWhen(view));
  }
  function pageHome(h) {
    const cfg = cfgOf(h);
    const order = activeOrder(h);
    const today = h.todayISO();
    const leaves = leavesOf(h);
    let html = h.head('Fellow tracking', '');
    html += startBanner(h, cfg) + warnHtml(h, order) + missingHtml(h);
    const onNow = cfg.leaveStart && today && today >= cfg.leaveStart
      ? order.filter((id) => onLeaveDate(leaves, id, today))
      : [];
    const aheadFrom = today && cfg.leaveStart && today > cfg.leaveStart ? today : cfg.leaveStart;
    const upcoming = leaves.filter((r) => isDate(r.to) && r.to >= aheadFrom)
      .slice().sort((a, b) => String(a.from).localeCompare(String(b.from))).slice(0, 8);
    const consult = caseView(h, 'consult');
    const report = caseView(h, 'report');
    const week = screenWeek(order, { screenStart: cfg.screenStart, today });
    const awayStat = '<div class="stat"><div class="num">' + onNow.length + '</div><div class="label">Fellows away</div></div>';
    const awayBody = onNow.length
      ? '<div class="list joined">' + onNow.map((id) => {
        const row = leaves.find((r) => r && r.memberId === id && isDate(r.from) && isDate(r.to) && r.from <= today && today <= r.to);
        const dates = row ? '<span class="num">' + h.esc(h.fmtDY(row.from)) + ' – ' + h.esc(h.fmtDY(row.to)) + '</span>' : '';
        const type = row && row.leaveType ? ' <span class="pill outline">' + h.esc(row.leaveType) + '</span>' : '';
        return '<div class="item"><div class="main"><div>' + who(h, id) + ' <span class="pill pending">On leave</span></div><div class="ft-meta">' + dates + type + '</div></div></div>';
      }).join('') + '</div>'
      : '<p style="margin:0">' + (phase(cfg.leaveStart, today) === 'active' ? 'Nobody in the rotation.' : 'Leave tracking starts ' + h.esc(h.fmtDY(cfg.leaveStart)) + '.') + '</p>';
    const aheadBody = upcoming.length
      ? '<div class="list joined">' + upcoming.map((r) => {
        const days = workdays(r.from, r.to);
        return '<div class="item"><div class="main"><div>' + who(h, r.memberId) + ' <span class="num">' + h.esc(h.fmtDY(r.from)) + ' – ' + h.esc(h.fmtDY(r.to)) + '</span></div><div class="ft-meta"><span class="pill neutral">' + countWord(days, 'day', 'days') + '</span></div></div></div>';
      }).join('') + '</div>'
      : '<p style="margin:0">None dated ahead.</p>';
    const leaveBtn = openBtn(h, 'fellowleave', 'Open leave tracking');
    html += '<div class="grid2"><section class="panel ft-side"><h2>On leave today</h2>' + awayStat + awayBody + leaveBtn + '</section><section class="panel ft-side"><h2>Upcoming leave <span class="muted">' + upcoming.length + ' dated ahead</span></h2>' + aheadBody + leaveBtn + '</section></div>';
    html += '<div class="ft-cards">';
    html += '<section class="panel ft-card"><h2>Consultations ' + phaseTag(cfg.consultStart, today) + '</h2>' + homeTurn(h, consult, 'Current fellow') + '<p class="small muted">' + h.esc(countWord(consult.turn.counted.length, 'case logged', 'cases logged')) + '</p>' + skippedNote(h, consult, true) + openBtn(h, 'fellowconsult', 'Open consultations') + '</section>';
    html += '<section class="panel ft-card"><h2>Medical reports ' + phaseTag(cfg.reportStart, today) + '</h2>' + homeTurn(h, report, 'Current fellow') + '<p class="small muted">' + h.esc(countWord(report.turn.counted.length, 'report logged', 'reports logged')) + '</p>' + skippedNote(h, report, true) + openBtn(h, 'fellowreport', 'Open medical reports') + '</section>';
    html += '<section class="panel ft-card"><h2>Screening clinic ' + phaseTag(cfg.screenStart, today) + '</h2>' + turnBox(h, week.status === 'active' ? 'This week' : 'First week', week.currentId, week.nextId, h.fmtDY(week.from) + ' – ' + h.fmtDY(week.to)) + '<p class="small muted">Sunday to Thursday. The week does not move when that fellow is on leave.</p>' + openBtn(h, 'fellowscreen', 'Open screening clinic') + '</section>';
    html += '</div>';
    if (h.isAdmin()) html += '<div class="ft-divider"><b>Fellow setup</b><span class="pill outline">Only the admin sees this</span></div>' + setupHtml(h);
    return html;
  }

  function setupHtml(h) {
    const cfg = cfgOf(h);
    const people = fellowsOf(h);
    const selected = {};
    cfg.order.forEach((id) => { selected[id] = true; });
    const ordered = cfg.order.filter((id) => person(h, id));
    const rows = ordered.map((id, i) => {
      const up = i === 0 ? ' disabled' : '';
      const down = i === ordered.length - 1 ? ' disabled' : '';
      return '<li class="item"><span class="ft-badge">' + (i + 1) + '</span><span class="main">' + h.esc(personName(h, id)) + '</span><span class="side">'
        + h.btn('fellow', '↑', 'data-do="move" data-id="' + h.esc(id) + '" data-dir="-1" aria-label="Move up"' + up, 'sm ghost ft-move')
        + h.btn('fellow', '↓', 'data-do="move" data-id="' + h.esc(id) + '" data-dir="1" aria-label="Move down"' + down, 'sm ghost ft-move')
        + '</span></li>';
    }).join('');
    const ticks = people.map((m) => '<label class="row" style="gap:8px;font-weight:400"><input type="checkbox" data-change="fellow" data-do="tick" data-id="' + h.esc(m.id) + '"' + (selected[m.id] ? ' checked' : '') + '>' + h.esc(m.name) + (m.level ? ' <small class="muted">' + h.esc(m.level) + '</small>' : '') + '</label>').join('');
    const sharedPh = cfg.allowance == null || cfg.allowance === '' ? 'shared' : (cfg.allowance + ' · shared');
    const allowanceRows = ordered.map((id) => {
      const own = Object.prototype.hasOwnProperty.call(cfg.allowanceBy, id) ? cfg.allowanceBy[id] : '';
      const input = '<input id="f-af_' + h.esc(id) + '" name="af_' + h.esc(id) + '" type="number" value="' + h.esc(own) + '" min="0" max="366" inputmode="numeric" autocomplete="off" placeholder="' + h.esc(sharedPh) + '">';
      return '<tr><td>' + who(h, id) + '</td><td class="ft-af">' + input + '</td></tr>';
    }).join('');
    const warn = orderWarning(ordered);
    const whoBlock = people.length
      ? '<div class="grid2"><div class="checks">' + ticks + '</div><div><div class="ft-k">Rotation order</div>' + (rows ? '<ol class="list joined">' + rows + '</ol>' : '') + '</div></div>'
      : h.emptyBox('No fellows on the Department page', 'Add them under Department, group CAP fellows.');
    const perFellow = allowanceRows
      ? '<div class="stack"><b>A different allowance for one fellow</b><div class="tw"><table class="t"><tbody>' + allowanceRows + '</tbody></table></div><p class="small muted" style="margin:0">Leave empty to use the shared allowance.</p></div>'
      : '';
    return '<section class="panel"><h2>Who is in the rotation ' + rotationTag(ordered.length) + '</h2>'
      + (warn ? '<p class="small" style="margin:0 0 8px">' + h.esc(warn) + '</p>' : '')
      + whoBlock
      + '</section><section class="panel"><h2>Allowances and start dates</h2><form class="stack" data-form="fellow-setup">'
      + '<fieldset class="block"><legend>Leave allowance</legend><div class="fgrid ft-3">'
      + h.F.text('allowance', 'Shared allowance (working days a year)', cfg.allowance == null ? '' : cfg.allowance, { type: 'number', min: '0', max: '366', inputmode: 'numeric' })
      + h.F.text('leaveMax', 'Usual number on leave together', cfg.leaveMax, { type: 'number', min: '1', max: '20' })
      + h.F.text('leaveRare', 'Rare number on leave together', cfg.leaveRare, { type: 'number', min: '1', max: '20' })
      + '</div></fieldset>'
      + '<fieldset class="block"><legend>Start dates</legend><div class="fgrid ft-4">'
      + h.F.date('leaveStart', 'Leave tracking starts', cfg.leaveStart, { req: true })
      + h.F.date('consultStart', 'Consultations start', cfg.consultStart, { req: true })
      + h.F.date('reportStart', 'Medical reports start', cfg.reportStart, { req: true })
      + h.F.date('screenStart', 'Screening clinic starts', cfg.screenStart, { req: true, hint: 'Sunday to Thursday. A Friday or Saturday start moves to the next Sunday.' })
      + '</div></fieldset>'
      + perFellow
      + '<div class="ft-save"><button class="btn primary" type="submit">Save settings</button></div></form></section>';
  }

  function pageLeave(h) {
    const cfg = cfgOf(h);
    const order = activeOrder(h);
    const month = viewMonth(h);
    const rare = cfg.leaveRare;
    const tools = monthPicker(h, month) + (canWrite(h, 'fellowleave') ? h.btn('fellow', 'Add leave', 'data-do="add-leave"', 'primary') : '');
    let html = h.head('Fellow leave', '', tools);
    html += banner(h, cfg.leaveStart) + warnHtml(h, order);
    const ids = summaryIds(order, leavesOf(h), month);
    const year = month.slice(0, 4);
    const body = ids.map((id) => {
      const bal = balance(cfg, leavesOf(h), id, month);
      const sum = '<div class="ft-sum">This month ' + bal.split.cur + ' · Total ' + bal.split.total + ' · Previous ' + bal.split.prev + '</div>';
      return '<tr><td>' + who(h, id) + sum + '</td><td class="n ft-desk">' + bal.split.prev + '</td><td class="n ft-desk"><b>' + bal.split.cur + '</b></td><td class="tot ft-desk">' + bal.split.total + '</td><td class="ft-used">' + usedHtml(bal) + '</td>' + leftHtml(bal) + '</tr>';
    }).join('');
    html += '<section class="panel ft-balance"><h2>Leave days in ' + h.esc(fmtMonth(h, month)) + '</h2>'
      + (ids.length ? '<div class="tw"><table class="t"><thead><tr><th>Fellow</th><th class="c">From previous months</th><th class="c">This month</th><th class="c">Total so far</th><th class="c">Used in ' + h.esc(year) + '</th><th class="c">Remaining</th></tr></thead><tbody>' + body + '</tbody></table></div>' : h.emptyBox('No fellows in the rotation', 'Set the rotation on the overview.'))
      + '</section>';
    html += '<section class="panel"><h2>Fellows on leave each working day <span class="pill warn">' + rare + ' · rare</span> <span class="pill bad">more than ' + rare + '</span></h2><div class="cal">' + calendar(h, month, rare) + '</div></section>';
    const start = month + '-01';
    const end = monthEnd(month);
    const list = leavesOf(h).filter((r) => isDate(r.from) && isDate(r.to) && r.from <= end && r.to >= start).slice().sort((a, b) => String(a.from).localeCompare(String(b.from)));
    const leaveCount = list.length + (list.length === 1 ? ' leave' : ' leaves');
    html += '<section class="panel"><h2>Leave in ' + h.esc(fmtMonth(h, month)) + ' <span class="muted">' + leaveCount + '</span></h2>' + (list.length ? '<div class="list joined">' + list.map((r) => leaveItem(h, r)).join('') + '</div>' : h.emptyBox('No fellow leave this month', '')) + '</section>';
    return html;
  }

  function usedHtml(bal) {
    if (bal.allowance == null) return '<span class="pill outline">Not set</span>';
    const pct = bal.allowance > 0 ? Math.min(100, Math.round((bal.used / bal.allowance) * 100)) : 0;
    return '<span class="num">' + bal.used + ' of ' + bal.allowance + '</span><span class="ft-bar" aria-hidden="true"><i style="width:' + pct + '%"></i></span>';
  }
  function leftHtml(bal) {
    if (bal.remaining == null) return '<td class="ft-left is-unset"><span class="pill outline">Not set</span></td>';
    const cls = bal.remaining < 0 ? 'is-neg' : 'is-ok';
    return '<td class="tot ft-left ' + cls + '">' + bal.remaining + '</td>';
  }

  function summaryIds(order, leaves, month) {
    const ids = order.slice();
    const start = month + '-01';
    const end = monthEnd(month);
    (leaves || []).forEach((r) => {
      if (!r || !r.memberId || !isDate(r.from) || !isDate(r.to)) return;
      if (r.to >= start && r.from <= end && ids.indexOf(r.memberId) < 0) ids.push(r.memberId);
    });
    return ids;
  }

  function monthPicker(h, month) {
    const months = monthChoices(h);
    const i = months.indexOf(month);
    const prev = h.btn('fellow', '‹', 'data-do="month" data-dir="-1" aria-label="Previous month"' + (i <= 0 ? ' disabled' : ''), 'sm ghost');
    const next = h.btn('fellow', '›', 'data-do="month" data-dir="1" aria-label="Next month"' + (i < 0 || i >= months.length - 1 ? ' disabled' : ''), 'sm ghost');
    const select = '<label class="sr" for="fellow-month">Month</label><select id="fellow-month" class="inp" data-change="fellow" data-do="month">' + months.map((m) => '<option value="' + m + '"' + (m === month ? ' selected' : '') + '>' + h.esc(fmtMonth(h, m)) + '</option>').join('') + '</select>';
    return '<div class="seg month-seg">' + prev + select + next + '</div>';
  }

  function calendar(h, month, rare) {
    const start = month + '-01';
    const end = monthEnd(month);
    const today = h.todayISO();
    let cal = DOW.slice(0, 5).map((d) => '<div class="dh">' + d + '</div>').join('');
    for (let wk = sundayOf(start); wk <= end; wk = plus(wk, 7)) {
      const days = [0, 1, 2, 3, 4].map((i) => plus(wk, i));
      if (!days.some((d) => d.slice(0, 7) === month)) continue;
      days.forEach((d) => {
        if (d.slice(0, 7) !== month) { cal += '<div class="d out"></div>'; return; }
        const on = leavesOf(h).filter((r) => r.from <= d && d <= r.to);
        const n = on.length;
        const cls = n >= rare + 1 ? 'lv4' : (n >= rare ? 'lv3' : '');
        const firsts = on.map((r) => personName(h, r.memberId).split(' ')[0]);
        const hol = h.holidayOn ? h.holidayOn(d) : null;
        const chips = firsts.map((name) => '<span class="pill neutral">' + h.esc(name) + '</span>').join('');
        const dayCls = ['d', cls, d === today ? 'is-today' : ''].filter(Boolean).join(' ');
        cal += '<div class="' + dayCls + '" title="' + h.esc(firsts.join(', ')) + '"><span class="dt">' + fmtDay(d) + (hol ? ' · holiday' : '') + '</span><span class="ct">' + (n || '') + '</span>' + (n ? '<span class="ft-names">' + chips + '</span>' : '') + '</div>';
      });
    }
    return cal;
  }

  function leaveItem(h, r) {
    const days = workdays(r.from, r.to);
    const edit = canWrite(h, 'fellowleave')
      ? h.btn('fellow', 'Edit', 'data-do="edit-leave" data-id="' + h.esc(r.id) + '"', 'sm ghost') + h.btn('fellow', 'Delete', 'data-do="del-leave" data-id="' + h.esc(r.id) + '"', 'sm danger')
      : '';
    const type = r.leaveType ? '<span class="pill outline">' + h.esc(r.leaveType) + '</span>' : '';
    const notes = r.notes ? '<span class="muted">' + h.esc(r.notes) + '</span>' : '';
    return '<div class="item"><div class="main"><div>' + who(h, r.memberId) + ' <span class="num">' + h.esc(h.fmtDY(r.from)) + ' – ' + h.esc(h.fmtDY(r.to)) + '</span></div><div class="ft-meta"><span class="pill neutral">' + days + ' working day' + (days === 1 ? '' : 's') + '</span>' + type + notes + '</div></div><div class="side">' + edit + '</div></div>';
  }

  function pageCases(h, kind) {
    const view = caseView(h, kind);
    const isReport = kind === 'report';
    const title = isReport ? 'Fellow medical reports' : 'Fellow consultations';
    const pageId = isReport ? 'fellowreport' : 'fellowconsult';
    const add = isReport ? 'add-report' : 'add-consult';
    const label = isReport ? 'Add a report' : 'Add a consultation';
    const tools = canWrite(h, pageId) ? h.btn('fellow', label, 'data-do="' + add + '"', 'primary') : '';
    let html = h.head(title, '', tools);
    html += banner(h, view.start) + warnHtml(h, view.order);
    const liveLabel = isReport ? 'Current report' : 'Current consultation';
    const planLabel = isReport ? 'First report when it starts' : 'First consultation when it starts';
    const turnLabel = (view.turn.status === 'active' || view.turn.status === 'all-on-leave') ? liveLabel : planLabel;
    const meta = isReport ? 'fewest reports, then the saved order' : 'fewest cases, then the saved order';
    html += turnBox(h, turnLabel, view.turn.current && view.turn.current.id, view.turn.next && view.turn.next.id, caseWhen(view), meta);
    html += skippedNote(h, view, false);
    if (!view.order.length) return html + h.emptyBox('No fellows in the rotation', 'Set the rotation on the overview.');
    const one = isReport ? 'report' : 'case';
    const many = isReport ? 'reports' : 'cases';
    const rows = view.turn.rows.map((r) => {
      const mine = view.turn.counted.filter((c) => c.memberId === r.id);
      const chips = mine.map((c) => caseChip(h, kind, c)).join('');
      const next = view.turn.current && view.turn.current.id === r.id;
      const away = view.today && onLeaveDate(leavesOf(h), r.id, view.today) ? ' <span class="pill pending">On leave</span>' : '';
      const logged = chips ? '<div class="chipline">' + chips + '</div>' : '<span class="muted small">No ' + many + ' yet</span>';
      return '<tr class="' + (next ? 'is-next' : '') + '"><td class="n ft-ord"><span class="ft-badge">' + (r.i + 1) + '</span></td><td>' + who(h, r.id) + (next ? ' <span class="pill turn solid">Next turn</span>' : '') + away + '</td><td class="n ft-count"><b>' + r.count + '</b><span class="small muted">' + (r.count === 1 ? one : many) + '</span></td><td class="ft-logged">' + logged + '</td></tr>';
    }).join('');
    html += '<section class="panel"><h2>Rotation <span class="muted">' + countWord(view.order.length, 'fellow', 'fellows') + ' · order breaks ties</span></h2><div class="tw ft-rot"><table class="t"><thead><tr><th class="c">Order</th><th>Fellow</th><th class="c">Cases</th><th>Logged</th></tr></thead><tbody>' + rows + '</tbody></table></div>';
    html += '<p class="small muted" style="margin:8px 0 0">Cases dated before ' + h.esc(h.fmtDY(view.start)) + ' are not counted. Changing who a case is assigned to changes whose turn is next.</p></section>';
    return html;
  }

  function caseChip(h, kind, row) {
    const edit = canWrite(h, kind === 'report' ? 'fellowreport' : 'fellowconsult');
    const inner = kind === 'report'
      ? '<span class="small muted">' + h.esc(h.fmtD(row.date)) + '</span><span class="mono">' + h.esc(row.mrn || '—') + '</span>'
      : '<span class="small muted">' + h.esc(h.fmtD(row.date)) + '</span><span>' + h.esc(row.initials || '—') + '</span>' + (row.mrn3 ? '<span class="mono">' + h.esc(row.mrn3) + '</span>' : '');
    if (!edit) return '<span class="entry">' + inner + '</span>';
    const act = kind === 'report' ? 'edit-report' : 'edit-consult';
    return '<button type="button" class="entry" data-act="fellow" data-do="' + act + '" data-id="' + h.esc(row.id) + '">' + inner + '</button>';
  }

  function pageScreen(h) {
    const cfg = cfgOf(h);
    const order = activeOrder(h);
    const today = h.todayISO();
    const week = screenWeek(order, { screenStart: cfg.screenStart, today });
    let html = h.head('Screening clinic', '');
    html += banner(h, cfg.screenStart) + warnHtml(h, order);
    html += turnBox(h, week.status === 'active' ? 'This week' : 'First week', week.currentId, week.nextId, h.fmtDY(week.from) + ' – ' + h.fmtDY(week.to), week.currentId ? ('from ' + h.fmtDY(plus(week.from, 7))) : '');
    html += '<p class="small muted" style="margin:8px 0 0">Approved leave does not move this week. If that fellow is away, the week stays with them.</p>';
    if (week.currentId && overlaps(leavesOf(h), week.currentId, week.from, week.to)) {
      html += '<div class="note warn">' + h.esc(personName(h, week.currentId)) + ' has approved leave during this week. The week stays with them. It is not passed to the next fellow.</div>';
    }
    const weeks = screenWeeks(order, { screenStart: cfg.screenStart, today }, 8);
    const liveList = week.status === 'active';
    const weekRows = weeks.map((w, i) => {
      const highlight = liveList ? i === 0 : w.status === 'upcoming';
      const tag = highlight ? (liveList ? ' <span class="pill turn solid">This week</span>' : ' <span class="pill warn">Upcoming</span>') : '';
      const leaveTag = overlaps(leavesOf(h), w.currentId, w.from, w.to) ? ' <span class="pill warn">Leave this week</span>' : '';
      return '<tr class="' + (highlight ? 'is-next' : '') + '"><td class="num ft-wk"><span class="mono">' + h.esc(h.fmtDY(w.from)) + ' – ' + h.esc(h.fmtDY(w.to)) + '</span>' + tag + '</td><td>' + who(h, w.currentId) + leaveTag + '</td><td class="ft-next">then ' + h.esc(personName(h, w.nextId)) + '</td></tr>';
    }).join('');
    html += '<section class="panel"><h2>Coming weeks' + (weeks.length ? ' <span class="muted">' + countWord(weeks.length, 'week', 'weeks') + ' · Sunday to Thursday</span>' : '') + '</h2>' + (weeks.length ? '<div class="tw ft-weeks"><table class="t"><thead><tr><th>Week</th><th>Fellow</th><th>Next</th></tr></thead><tbody>' + weekRows + '</tbody></table></div>' : h.emptyBox('No fellows in the rotation', 'Set the rotation on the overview.')) + '</section>';
    return html;
  }

  function requireStore(h, name) {
    if (!h.S || !h.S[name]) throw new Error('This list is not connected yet.');
  }
  function fellowChoices(h, selected) {
    const order = activeOrder(h);
    const ids = order.slice();
    if (selected && ids.indexOf(selected) < 0) ids.push(selected);
    return ids.map((id) => [id, personName(h, id)]);
  }

  function openLeave(h, row) {
    if (!canWrite(h, 'fellowleave')) return;
    const cfg = cfgOf(h);
    const opts = fellowChoices(h, row && row.memberId);
    if (!opts.length) { if (h.toast) h.toast('Set the fellow rotation on the overview first.', true); return; }
    const today = h.todayISO();
    const startDefault = today && today >= cfg.leaveStart ? today : cfg.leaveStart;
    h.openModal(row ? 'Edit fellow leave' : 'Add fellow leave', [
      h.F.select('memberId', 'Fellow', opts, row ? row.memberId : (opts[0] && opts[0][0]), { req: true }),
      '<div class="fgrid">' + h.F.date('from', 'From', row ? row.from : startDefault, { req: true }) + h.F.date('to', 'To (last day of leave)', row ? row.to : startDefault, { req: true }) + '</div>',
      h.F.select('leaveType', 'Type of leave', LEAVE_TYPES.map((x) => [x, x]), row ? row.leaveType : 'Annual', { req: true }),
      h.F.area('notes', 'Notes (optional)', row ? row.notes : ''),
    ].join(''), {
      intro: 'Working days from Sunday to Thursday are counted. This does not go on the resident leave list.',
      submitLabel: 'Save',
      extra: row ? '<button type="button" class="btn danger" data-act="fellow" data-do="del-leave" data-id="' + h.esc(row.id) + '">Delete</button>' : '',
      onSubmit: async (v) => {
        if (v.to < v.from) throw new Error('The last day is before the first day.');
        if (v.from < cfg.leaveStart || v.to < cfg.leaveStart) throw new Error('Fellow leave tracking starts on ' + h.fmtDY(cfg.leaveStart) + '.');
        requireStore(h, 'saveFellowLeave');
        await h.S.saveFellowLeave({
          id: row ? row.id : h.uuid(),
          memberId: v.memberId, from: v.from, to: v.to, leaveType: v.leaveType, notes: v.notes || '',
        });
        return 'Saved';
      },
    });
  }

  function teamField(h, selected) {
    const radios = TEAMS.map(([val, lab], i) => {
      const id = 'f-team-' + val;
      const checked = String(selected || '') === val ? ' checked' : '';
      const req = i === 0 ? ' required' : '';
      return '<input type="radio" name="team" id="' + id + '" value="' + h.esc(val) + '"' + checked + req + '><label for="' + id + '">' + h.esc(lab) + '</label>';
    }).join('');
    return '<div class="ft"><fieldset class="field ft-team-field"><legend class="lab">Our team</legend><div class="seg ft-team">' + radios + '</div></fieldset></div>';
  }

  function openCase(h, kind, row) {
    const pageId = kind === 'report' ? 'fellowreport' : 'fellowconsult';
    if (!canWrite(h, pageId)) return;
    const view = caseView(h, kind);
    const opts = fellowChoices(h, row && row.memberId);
    if (!opts.length) { if (h.toast) h.toast('Set the fellow rotation on the overview first.', true); return; }
    const suggested = (view.turn.current && view.turn.current.id) || opts[0][0];
    const today = h.todayISO();
    const startDefault = today && today >= view.start ? today : view.start;
    const del = kind === 'report' ? 'del-report' : 'del-consult';
    const fields = kind === 'report'
      ? [
        h.F.select('memberId', 'Fellow', opts, row ? row.memberId : suggested, { req: true }),
        '<div class="fgrid">' + h.F.date('date', 'Date', row ? row.date : startDefault, { req: true }) + h.F.text('mrn', 'MRN', row ? row.mrn : '', { req: true, mono: true, inputmode: 'numeric' }) + '</div>',
        h.F.area('notes', 'Notes (optional)', row ? row.notes : ''),
      ]
      : [
        h.F.select('memberId', 'Fellow', opts, row ? row.memberId : suggested, { req: true }),
        '<div class="fgrid">' + h.F.text('initials', 'Patient initials', row ? row.initials : '', { req: true, ph: 'e.g. A.M.' }) + h.F.text('mrn3', 'Last 3 numbers of the MRN', row ? row.mrn3 : '', { req: true, mono: true, inputmode: 'numeric', hint: 'Exactly 3 numbers' }) + '</div>',
        teamField(h, row ? (row.team || '') : ''),
        h.F.date('date', 'Date', row ? row.date : startDefault, { req: true }),
        h.F.area('notes', 'Notes (optional)', row ? row.notes : ''),
      ];
    h.openModal(row ? 'Edit case' : (kind === 'report' ? 'Add a report' : 'Add a consultation'), fields.join(''), {
      intro: 'No patient names. The fellow you pick is who this case counts for.',
      submitLabel: 'Save',
      extra: row ? '<button type="button" class="btn danger" data-act="fellow" data-do="' + del + '" data-id="' + h.esc(row.id) + '">Delete</button>' : '',
      onSubmit: async (v) => {
        if (!isDate(v.date)) throw new Error('Enter the date.');
        if (v.date < view.start) throw new Error('This rotation starts on ' + h.fmtDY(view.start) + '.');
        if (kind === 'consult') {
          const initials = String(v.initials || '').trim();
          if (!initials || initials.length > 20) throw new Error('Use initials only, not the full name.');
          if (!/^\d{3}$/.test(String(v.mrn3 || ''))) throw new Error('Enter the last 3 numbers of the MRN.');
          if (v.team !== 'primary' && v.team !== 'consult') throw new Error('Choose the team.');
          requireStore(h, 'saveFellowConsult');
          await h.S.saveFellowConsult({
            id: row ? row.id : h.uuid(),
            memberId: v.memberId, date: v.date, initials, mrn3: v.mrn3, team: v.team, notes: v.notes || '',
          });
        } else {
          const mrn = String(v.mrn || '').trim();
          if (!mrn || mrn.length > 20) throw new Error('Enter the MRN.');
          requireStore(h, 'saveFellowReport');
          await h.S.saveFellowReport({
            id: row ? row.id : h.uuid(),
            memberId: v.memberId, date: v.date, mrn, notes: v.notes || '',
          });
        }
        return 'Saved';
      },
    });
  }

  function act(h, el) {
    const d = el.dataset || {};
    if (d.do === 'month') {
      const months = monthChoices(h);
      const i = months.indexOf(viewMonth(h)) + Number(d.dir || 0);
      if (months[i]) { h.UI.fellowMonth = months[i]; h.render(); }
      return;
    }
    if (d.do === 'add-leave') return openLeave(h, null);
    if (d.do === 'edit-leave') return openLeave(h, leavesOf(h).find((r) => r.id === d.id));
    if (d.do === 'del-leave') {
      const row = leavesOf(h).find((r) => r.id === d.id);
      if (!row || !canWrite(h, 'fellowleave')) return;
      h.confirmBox('Delete this leave?', h.esc(personName(h, row.memberId)) + ' · ' + h.esc(h.fmtDY(row.from)), 'Delete', async () => {
        requireStore(h, 'deleteFellowLeave');
        await h.S.deleteFellowLeave(row.id);
      });
      return;
    }
    if (d.do === 'add-consult') return openCase(h, 'consult', null);
    if (d.do === 'edit-consult') return openCase(h, 'consult', consultsOf(h).find((r) => r.id === d.id));
    if (d.do === 'del-consult') return deleteCase(h, 'consult', d.id);
    if (d.do === 'add-report') return openCase(h, 'report', null);
    if (d.do === 'edit-report') return openCase(h, 'report', reportsOf(h).find((r) => r.id === d.id));
    if (d.do === 'del-report') return deleteCase(h, 'report', d.id);
    if (d.do === 'move') return moveOrder(h, d.id, Number(d.dir));
  }

  function deleteCase(h, kind, id) {
    const rows = kind === 'report' ? reportsOf(h) : consultsOf(h);
    const row = rows.find((r) => r.id === id);
    const pageId = kind === 'report' ? 'fellowreport' : 'fellowconsult';
    if (!row || !canWrite(h, pageId)) return;
    const method = kind === 'report' ? 'deleteFellowReport' : 'deleteFellowConsult';
    h.confirmBox('Delete this case?', 'It will no longer count in the rotation.', 'Delete', async () => {
      requireStore(h, method);
      await h.S[method](row.id);
    });
  }

  function moveOrder(h, id, dir) {
    if (!h.isAdmin()) return;
    const order = cfgOf(h).order.slice();
    const i = order.indexOf(id);
    const j = i + dir;
    if (i < 0 || j < 0 || j >= order.length) return;
    const swap = order[i];
    order[i] = order[j];
    order[j] = swap;
    h.run(async () => {
      await saveTrack(h, { order });
      return 'Order saved';
    });
  }

  function change(h, el) {
    const d = el.dataset || {};
    if (d.do === 'month') {
      h.UI.fellowMonth = el.value;
      h.render();
      return;
    }
    if (d.do === 'tick') {
      if (!h.isAdmin()) { el.checked = !el.checked; return; }
      const id = d.id;
      let order = cfgOf(h).order.slice();
      if (el.checked) { if (order.indexOf(id) < 0) order.push(id); }
      else order = order.filter((x) => x !== id);
      h.run(async () => {
        await saveTrack(h, { order });
        return orderWarning(order) || 'Rotation saved';
      });
    }
  }

  async function saveSetup(h, v) {
    if (!h.isAdmin()) throw new Error('Only the admin can change these settings.');
    const allowance = v.allowance === '' || v.allowance == null ? null : Number(v.allowance);
    if (allowance != null && (!Number.isFinite(allowance) || allowance < 0 || allowance > 366)) {
      throw new Error('The allowance is a number of working days from 0 to 366, or leave it empty.');
    }
    const leaveMax = Number(v.leaveMax);
    const leaveRare = Number(v.leaveRare);
    if (!Number.isInteger(leaveMax) || leaveMax < 1 || leaveMax > 20) throw new Error('The usual limit is a whole number from 1 to 20.');
    if (!Number.isInteger(leaveRare) || leaveRare < 1 || leaveRare > 20) throw new Error('The rare limit is a whole number from 1 to 20.');
    if (leaveRare < leaveMax) throw new Error('The rare limit cannot be below the usual limit.');
    ['leaveStart', 'consultStart', 'reportStart', 'screenStart'].forEach((key) => {
      if (!isDate(v[key])) throw new Error('Enter each start date.');
    });
    const allowanceBy = {};
    cfgOf(h).order.forEach((id) => {
      const raw = v['af_' + id];
      if (raw == null || raw === '') return;
      const n = Number(raw);
      if (!Number.isFinite(n) || n < 0 || n > 366) throw new Error('Each fellow allowance is a number of working days from 0 to 366, or leave it empty.');
      allowanceBy[id] = Math.round(n);
    });
    const snapped = screenAnchor(v.screenStart);
    await saveTrack(h, {
      allowance: allowance == null ? null : Math.round(allowance),
      allowanceBy, leaveMax, leaveRare,
      leaveStart: v.leaveStart, consultStart: v.consultStart, reportStart: v.reportStart,
      screenStart: snapped,
    });
    if (snapped !== v.screenStart) return 'Saved. Screening weeks run Sunday to Thursday, so the start is ' + h.fmtDY(snapped) + '.';
    return 'Fellow tracking settings saved';
  }

  function saveTrack(h, patch) {
    if (!h.S || !h.S.saveCfg) throw new Error('This list is not connected yet.');
    const next = normalize(Object.assign({}, cfgOf(h), patch));
    return h.S.saveCfg({ fellowTrack: next });
  }

  root.FellowTracking = {
    PAGES, DEFAULTS, LEAVE_TYPES,
    normalize, screenAnchor, sundayOf, workdays, plus, dow, isDate,
    leaveSplit, yearUsed, balance, allowanceFor,
    onLeaveDate, overlaps, caseRotation, screenWeek, screenWeeks, orderWarning, phase,
    page, act, change, saveSetup,
  };
})(typeof window !== 'undefined' ? window : globalThis);
