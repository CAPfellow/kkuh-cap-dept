/* Approved leave drawn on the clinic schedule.
   Each row is {memberId, name, from, to}. The database function returns
   approved psychiatry-resident leave and saved fellow leave, with no type and no notes. */
(function () {
  'use strict';
  function iso(s) {
    return typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s);
  }
  function rowOk(r) {
    return !!(r && r.memberId && iso(r.from) && iso(r.to) && r.from <= r.to);
  }
  function covers(r, day) {
    return rowOk(r) && iso(day) && r.from <= day && day <= r.to;
  }
  function inWeek(rows, from, to) {
    if (!iso(from) || !iso(to) || to < from) return [];
    const seen = {};
    const out = [];
    (rows || []).forEach((r) => {
      if (!rowOk(r) || r.from > to || r.to < from) return;
      const key = r.memberId + '|' + r.from + '|' + r.to;
      if (seen[key]) return;
      seen[key] = true;
      out.push({ memberId: r.memberId, name: r.name || '', from: r.from, to: r.to });
    });
    out.sort((a, b) => (
      a.from < b.from ? -1 : a.from > b.from ? 1
        : a.name < b.name ? -1 : a.name > b.name ? 1
          : a.memberId < b.memberId ? -1 : a.memberId > b.memberId ? 1 : 0
    ));
    return out;
  }
  function onDate(rows, id, day) {
    if (!id || !iso(day)) return false;
    return (rows || []).some((r) => r.memberId === id && covers(r, day));
  }
  const DOWS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const MONS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  function parts(s) {
    if (!iso(s)) return null;
    const y = Number(s.slice(0, 4));
    const m = Number(s.slice(5, 7));
    const d = Number(s.slice(8, 10));
    const dt = new Date(y, m - 1, d);
    if (dt.getFullYear() !== y || dt.getMonth() !== m - 1 || dt.getDate() !== d) return null;
    return { y: y, m: m, d: d, dow: DOWS[dt.getDay()], mon: MONS[m - 1] };
  }
  function dayText(s) {
    const a = parts(s);
    return a ? (a.d + ' ' + a.mon) : String(s || '');
  }
  function rangeText(from, to) {
    const a = parts(from);
    const b = parts(to);
    if (!a || !b) return String(from || '') + ' – ' + String(to || '');
    if (from === to) return a.dow + ' ' + a.d + ' ' + a.mon;
    if (a.y === b.y && a.m === b.m) return a.dow + ' ' + a.d + ' – ' + b.dow + ' ' + b.d + ' ' + b.mon;
    if (a.y === b.y) return a.dow + ' ' + a.d + ' ' + a.mon + ' – ' + b.dow + ' ' + b.d + ' ' + b.mon;
    return a.dow + ' ' + a.d + ' ' + a.mon + ' ' + a.y + ' – ' + b.dow + ' ' + b.d + ' ' + b.mon + ' ' + b.y;
  }
  function weekTitle(from, to) {
    const a = parts(from);
    const b = parts(to);
    if (!a || !b) return String(from || '') + ' – ' + String(to || '');
    const right = b.dow + ' ' + b.d + ' ' + b.mon + ' ' + b.y;
    if (a.y === b.y && a.m === b.m) return a.dow + ' ' + a.d + ' – ' + right;
    if (a.y === b.y) return a.dow + ' ' + a.d + ' ' + a.mon + ' – ' + right;
    return a.dow + ' ' + a.d + ' ' + a.mon + ' ' + a.y + ' – ' + right;
  }
  function noteHtml(rows, from, to, esc) {
    const list = inWeek(rows, from, to);
    if (!list.length) return '';
    const safe = typeof esc === 'function' ? esc : function (s) { return String(s == null ? '' : s); };
    const items = list.map(function (r) {
      return '<li class="leave-chip"><b>' + safe(r.name || 'Resident') + '</b> <span class="num">' + safe(rangeText(r.from, r.to)) + '</span></li>';
    }).join('');
    return '<div class="leave-week"><div class="leave-week-h"><b>On leave this week</b><span class="leave-count">' + list.length + '</span></div><ul class="leave-chips">' + items + '</ul></div>';
  }
  window.ScheduleLeave = {
    inWeek: inWeek, onDate: onDate, noteHtml: noteHtml, covers: covers,
    dayText: dayText, rangeText: rangeText, weekTitle: weekTitle,
  };
})();
