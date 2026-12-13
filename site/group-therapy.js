/* Group therapy holds drawn on the clinic schedule.
   Each saved group is {id, from, to, weeks?, members:[{memberId, clinic}]}.
   from and to are 'YYYY-MM-DD' or empty. Empty dates mean the hold keeps
   going until the group is removed. weeks, when set, already decided those dates.
   A member is on hold in one clinic for that whole span. */
(function () {
  'use strict';
  function iso(s) {
    if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
    const y = Number(s.slice(0, 4));
    const m = Number(s.slice(5, 7));
    const d = Number(s.slice(8, 10));
    const dt = new Date(y, m - 1, d);
    return dt.getFullYear() === y && dt.getMonth() === m - 1 && dt.getDate() === d;
  }
  function addDays(s, n) {
    const y = Number(s.slice(0, 4));
    const m = Number(s.slice(5, 7));
    const d = Number(s.slice(8, 10));
    const dt = new Date(y, m - 1, d + n);
    const pad = (x) => String(x).padStart(2, '0');
    return dt.getFullYear() + '-' + pad(dt.getMonth() + 1) + '-' + pad(dt.getDate());
  }
  function asList(v) {
    if (Array.isArray(v)) return v.map((x) => String(x));
    if (v == null || v === '') return [];
    return [String(v)];
  }
  // A week is 7 days, including the start date.
  // Weeks with no end date set that end. A typed end date that does not match
  // the weeks is a conflict: the dates the admin typed are kept only when weeks is empty.
  function weekEnd(start, weeks) {
    return addDays(start, weeks * 7 - 1);
  }
  function resolveDuration(input, today) {
    const src = input || {};
    const rawWeeks = src.weeks != null ? String(src.weeks).trim() : '';
    let weeks = null;
    if (rawWeeks !== '') {
      if (!/^\d+$/.test(rawWeeks)) return { error: 'Weeks must be a whole number from 1 to 52.' };
      weeks = Number(rawWeeks);
      if (weeks < 1 || weeks > 52) return { error: 'Weeks must be a whole number from 1 to 52.' };
    }
    const fromIn = src.from ? String(src.from).trim() : '';
    const toIn = src.to ? String(src.to).trim() : '';
    if (fromIn && !iso(fromIn)) return { error: 'Check the start date.' };
    if (toIn && !iso(toIn)) return { error: 'Check the end date.' };
    if (weeks) {
      const start = fromIn || String(today || '');
      if (!iso(start)) return { error: 'Check the start date.' };
      const end = weekEnd(start, weeks);
      if (toIn && toIn !== end) return { error: 'The end date does not match the number of weeks. Clear the weeks, or change the end date.' };
      return { from: start, to: end, weeks: weeks };
    }
    if (fromIn && toIn && toIn < fromIn) return { error: 'The end date is before the start date.' };
    return { from: fromIn, to: toIn, weeks: null };
  }
  function entryFromForm(values, today, id, names) {
    const span = resolveDuration(values, today);
    if (span.error) return span;
    const chosen = asList(values && values.gt_on);
    if (!chosen.length) return { error: 'Choose at least one resident or fellow.' };
    const seen = {};
    const members = [];
    for (let i = 0; i < chosen.length; i++) {
      const memberId = String(chosen[i] || '').trim();
      if (!memberId) return { error: 'Choose at least one resident or fellow.' };
      if (seen[memberId]) return { error: 'Each person is listed once. Choose one clinic for them.' };
      seen[memberId] = true;
      const clinic = String((values && values['gt_clinic_' + memberId]) || '').trim();
      if (!clinic) {
        const who = names && names[memberId] ? String(names[memberId]) : 'this person';
        return { error: 'Choose a clinic for ' + who + '.' };
      }
      members.push({ memberId: memberId, clinic: clinic });
    }
    const out = { id: String(id || ''), from: span.from, to: span.to, members: members };
    if (span.weeks) out.weeks = span.weeks;
    return out;
  }
  function clean(raw) {
    if (!Array.isArray(raw)) return [];
    const out = [];
    raw.forEach((e) => {
      if (!e || typeof e !== 'object' || !e.id) return;
      const from = e.from ? String(e.from) : '';
      const to = e.to ? String(e.to) : '';
      if (from && !iso(from)) return;
      if (to && !iso(to)) return;
      if (from && to && from > to) return;
      let weeks = null;
      if (e.weeks != null && String(e.weeks).trim() !== '') {
        const n = Number(e.weeks);
        if (Number.isInteger(n) && n >= 1 && n <= 52) weeks = n;
      }
      const seen = {};
      const members = [];
      (Array.isArray(e.members) ? e.members : []).forEach((m) => {
        if (!m || !m.memberId || !m.clinic) return;
        const memberId = String(m.memberId);
        if (seen[memberId]) return;
        seen[memberId] = true;
        members.push({ memberId: memberId, clinic: String(m.clinic) });
      });
      if (!members.length) return;
      const row = { id: String(e.id), from: from, to: to, members: members };
      if (weeks) row.weeks = weeks;
      out.push(row);
    });
    return out;
  }
  function rows(raw, look) {
    const nameOf = look && look.name;
    const clinicOf = look && look.clinic;
    const out = [];
    clean(raw).forEach((e) => {
      e.members.forEach((m) => {
        out.push({
          id: e.id,
          memberId: m.memberId,
          name: typeof nameOf === 'function' ? (nameOf(m.memberId) || '') : '',
          clinic: m.clinic,
          clinicLabel: typeof clinicOf === 'function' ? (clinicOf(m.clinic) || '') : '',
          from: e.from,
          to: e.to,
        });
      });
    });
    return out;
  }
  function covers(row, day) {
    if (!row || !iso(day)) return false;
    const from = row.from || '';
    const to = row.to || '';
    if (from && !iso(from)) return false;
    if (to && !iso(to)) return false;
    if (from && to && from > to) return false;
    if (from && day < from) return false;
    if (to && day > to) return false;
    return true;
  }
  function onDate(list, memberId, clinic, day) {
    if (!memberId || !clinic || !iso(day)) return false;
    return (list || []).some((r) => r && r.memberId === memberId && r.clinic === clinic && covers(r, day));
  }
  function overlaps(row, from, to) {
    if (!row || !row.memberId || !row.clinic || !iso(from) || !iso(to) || to < from) return false;
    const a = row.from || '';
    const b = row.to || '';
    if (a && !iso(a)) return false;
    if (b && !iso(b)) return false;
    if (a && b && a > b) return false;
    if (a && a > to) return false;
    if (b && b < from) return false;
    return true;
  }
  function inWeek(list, from, to) {
    if (!iso(from) || !iso(to) || to < from) return [];
    const seen = {};
    const out = [];
    (list || []).forEach((r) => {
      if (!overlaps(r, from, to)) return;
      const key = r.memberId + '|' + r.clinic + '|' + (r.from || '') + '|' + (r.to || '');
      if (seen[key]) return;
      seen[key] = true;
      out.push({
        memberId: r.memberId,
        name: r.name || '',
        clinic: r.clinic,
        clinicLabel: r.clinicLabel || '',
        from: r.from || '',
        to: r.to || '',
      });
    });
    out.sort((a, b) => (
      (a.from || '') < (b.from || '') ? -1 : (a.from || '') > (b.from || '') ? 1
        : a.name < b.name ? -1 : a.name > b.name ? 1
          : (a.clinicLabel || '') < (b.clinicLabel || '') ? -1 : (a.clinicLabel || '') > (b.clinicLabel || '') ? 1
            : a.memberId < b.memberId ? -1 : a.memberId > b.memberId ? 1 : 0
    ));
    return out;
  }
  const DOWS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const MONS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  function parts(s) {
    if (!iso(s)) return null;
    const y = Number(s.slice(0, 4));
    const m = Number(s.slice(5, 7));
    const d = Number(s.slice(8, 10));
    const dt = new Date(y, m - 1, d);
    return { y: y, m: m, d: d, dow: DOWS[dt.getDay()], mon: MONS[m - 1] };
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
  function spanText(from, to) {
    const a = from || '';
    const b = to || '';
    if (!a && !b) return 'ongoing';
    if (a && !b) {
      const p = parts(a);
      return p ? (p.dow + ' ' + p.d + ' ' + p.mon + ' – ongoing') : (a + ' – ongoing');
    }
    if (!a && b) {
      const p = parts(b);
      return p ? ('until ' + p.dow + ' ' + p.d + ' ' + p.mon) : ('until ' + b);
    }
    return rangeText(a, b);
  }
  function noteHtml(list, from, to, esc) {
    const shown = inWeek(list, from, to).filter(function (r) { return r.name && r.clinicLabel; });
    if (!shown.length) return '';
    const safe = typeof esc === 'function' ? esc : function (s) { return String(s == null ? '' : s); };
    const items = shown.map(function (r) {
      return '<li class="hold-chip"><b dir="auto">' + safe(r.name) + '</b> <span class="hold-clinic" dir="auto">' + safe(r.clinicLabel) + '</span> <span class="num" dir="ltr">' + safe(spanText(r.from, r.to)) + '</span></li>';
    }).join('');
    return '<div class="hold-week"><div class="hold-week-h"><b>Group therapy this week</b><span class="hold-count">' + shown.length + '</span></div><ul class="hold-chips">' + items + '</ul></div>';
  }
  // Same choice as periodFor: the latest pattern that has started, preferring one
  // that still covers the date, otherwise the latest one carries forward.
  function periodOn(sorted, date) {
    if (!date) return null;
    const started = [];
    for (let i = 0; i < sorted.length; i++) {
      const p = sorted[i];
      if (p && p.from && p.from <= date) started.push(p);
    }
    if (!started.length) return null;
    const covering = started.filter((p) => !p.to || date <= p.to);
    const pick = covering.length ? covering : started;
    return pick[pick.length - 1];
  }
  function patternsForHold(periods, from, to, today) {
    const sorted = (periods || []).filter((p) => p && p.from).slice().sort((a, b) => (
      a.from < b.from ? -1 : a.from > b.from ? 1 : 0
    ));
    // Open-ended or undated: from the start date, or from today, onward.
    const start = from || (!to ? (today || '') : '');
    const end = to || '';
    const open = !to;
    const out = [];
    const seen = {};
    function add(p) {
      if (!p) return;
      const id = p.id || p.from;
      if (seen[id]) return;
      seen[id] = true;
      out.push(p);
    }
    if (!start && !end) return out;
    const dates = [];
    if (start) dates.push(start);
    if (end) dates.push(end);
    sorted.forEach((p) => {
      if (start && p.from > start && (open || p.from <= end)) dates.push(p.from);
      if (!start && end && p.from <= end) dates.push(p.from);
      if (p.to && (!start || p.to >= start) && (open || p.to < end)) {
        const next = addDays(p.to, 1);
        if (open || next <= end) dates.push(next);
      }
    });
    dates.forEach((d) => add(periodOn(sorted, d)));
    return out;
  }
  function assignedClinics(periods, memberId, from, to, today) {
    const keys = [];
    const seen = {};
    if (!memberId) return keys;
    patternsForHold(periods, from || '', to || '', today || '').forEach((p) => {
      const assign = p.assign || {};
      Object.keys(assign).forEach((key) => {
        if (seen[key]) return;
        const list = assign[key];
        if (Array.isArray(list) && list.indexOf(memberId) >= 0) { seen[key] = true; keys.push(key); }
      });
    });
    keys.sort();
    return keys;
  }
  // An unchanged saved clinic may stay when it still exists but is off the pattern.
  // A clinic that is no longer in the clinic list cannot stay. A clinic chosen now
  // has to be one of the assigned keys. existingKeys omitted means every clinic exists.
  function clinicChoice(assignedKeys, clinic, savedClinic, existingKeys) {
    if (!clinic) return 'blank';
    const exists = !existingKeys || existingKeys.indexOf(clinic) >= 0;
    if (savedClinic && clinic === savedClinic) return exists ? 'ok' : 'missing';
    if (!exists) return 'missing';
    if ((assignedKeys || []).indexOf(clinic) < 0) return 'unassigned';
    return 'ok';
  }
  function clinicChoiceOk(assignedKeys, clinic, savedClinic, existingKeys) {
    return clinicChoice(assignedKeys, clinic, savedClinic, existingKeys) === 'ok';
  }
  // A menu the admin has changed keeps its current value, including a blank.
  // An untouched menu falls back to the clinic saved on the group.
  function pickerValue(current, saved, touched) {
    if (touched) return current || '';
    return current || saved || '';
  }
  function rewriteMembers(raw, keep) {
    return clean(raw).map((e) => {
      const members = e.members.filter(keep);
      if (!members.length) return null;
      if (members.length === e.members.length) return e;
      const next = { id: e.id, from: e.from, to: e.to, members: members };
      if (e.weeks) next.weeks = e.weeks;
      return next;
    }).filter(Boolean);
  }
  function dropMember(raw, memberId) {
    if (!memberId) return clean(raw);
    return rewriteMembers(raw, (m) => m.memberId !== memberId);
  }
  function dropClinic(raw, clinicKey) {
    if (!clinicKey) return clean(raw);
    return rewriteMembers(raw, (m) => m.clinic !== clinicKey);
  }
  function withoutEntry(raw, id) {
    return clean(raw).filter((e) => e.id !== id);
  }
  function withoutMember(raw, id, memberId) {
    return clean(raw).map((e) => {
      if (e.id !== id) return e;
      const members = e.members.filter((m) => m.memberId !== memberId);
      if (!members.length) return null;
      const next = { id: e.id, from: e.from, to: e.to, members: members };
      if (e.weeks) next.weeks = e.weeks;
      return next;
    }).filter(Boolean);
  }
  window.GroupTherapy = {
    resolveDuration: resolveDuration,
    entryFromForm: entryFromForm,
    clean: clean,
    rows: rows,
    covers: covers,
    onDate: onDate,
    inWeek: inWeek,
    spanText: spanText,
    rangeText: rangeText,
    noteHtml: noteHtml,
    withoutEntry: withoutEntry,
    withoutMember: withoutMember,
    dropMember: dropMember,
    dropClinic: dropClinic,
    assignedClinics: assignedClinics,
    clinicChoiceOk: clinicChoiceOk,
    clinicChoice: clinicChoice,
    pickerValue: pickerValue,
  };
})();
