/* Schedule check (admin only): deterministic preflight and leave impact.
   The code finds every problem. An optional AI note only explains the list it is given. */
(function (root) {
  'use strict';
  const DOW = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const ISO = /^\d{4}-\d{2}-\d{2}$/;
  const st = { result: null, ai: null, aiBusy: false };

  function addDays(s, n) {
    const d = new Date(s + 'T12:00:00Z');
    d.setUTCDate(d.getUTCDate() + n);
    return d.toISOString().slice(0, 10);
  }
  const dow = (s) => DOW[new Date(s + 'T12:00:00Z').getUTCDay()];
  function workDays(from, to) {
    const out = [];
    if (!ISO.test(from || '') || !ISO.test(to || '') || to < from) return out;
    for (let d = from; d <= to && out.length < 400; d = addDays(d, 1)) if (DOW.indexOf(dow(d)) <= 4) out.push(d);
    return out;
  }
  const onLeave = (leave, id, d) => (leave || []).some((r) => r && r.memberId === id && r.from <= d && d <= r.to);

  /* ctx: {clinics, periodFor(d), holidayOn(d), activeOn(id, d), members: {id: member}, leave, fixed, leaveMax, leaveRare}
     Returns findings [{kind, severity: 'block'|'warn'|'info', date, half, clinic, member, text}]. */
  function preflight(ctx, from, to) {
    const out = [];
    const name = (id) => (ctx.members[id] && ctx.members[id].name) || id || '—';
    const add = (f) => out.push(f);
    const noPattern = {};
    workDays(from, to).forEach((d) => {
      const hol = ctx.holidayOn(d);
      if (hol) { add({ kind: 'holiday', severity: 'info', date: d, text: `${d}: holiday (${hol.label || 'holiday'}), no clinics` }); return; }
      const p = ctx.periodFor(d);
      const todays = (ctx.clinics || []).filter((c) => c.day === dow(d) && (!c.from || d >= c.from));
      if (!p) {
        if (todays.length && !noPattern[d]) { noPattern[d] = 1; add({ kind: 'no-pattern', severity: 'block', date: d, text: `${d}: no weekly pattern covers this day` }); }
        return;
      }
      const seen = {};
      todays.forEach((c) => {
        if (ctx.closedOn ? ctx.closedOn(c.key, d) : (p.closed || []).indexOf(c.key) >= 0) return;
        const label = `${d} ${c.half} ${name(c.consultant)}${c.label ? ' (' + c.label + ')' : ''}`;
        const fixed = (ctx.fixed || {})[c.day + ' ' + c.half];
        if (fixed) add({ kind: 'fixed-slot', severity: 'warn', date: d, half: c.half, clinic: c.key, text: `${label}: runs at the same time as ${fixed}` });
        if (c.consultant && (!ctx.activeOn(c.consultant, d) || onLeave(ctx.leave, c.consultant, d))) {
          add({ kind: 'consultant-away', severity: 'warn', date: d, half: c.half, clinic: c.key, member: c.consultant, text: `${label}: the consultant is away or not active` });
        }
        const listed = ((p.assign || {})[c.key] || []);
        const active = listed.filter((id) => ctx.activeOn(id, d));
        const present = active.filter((id) => !onLeave(ctx.leave, id, d));
        active.filter((id) => present.indexOf(id) < 0).forEach((id) => add({ kind: 'leave', severity: 'info', date: d, half: c.half, clinic: c.key, member: id, text: `${label}: ${name(id)} is on leave` }));
        if (!present.length) add({ kind: 'uncovered', severity: 'block', date: d, half: c.half, clinic: c.key, text: `${label}: no one left in this clinic` });
        const cons = c.consultant && ctx.activeOn(c.consultant, d) && !onLeave(ctx.leave, c.consultant, d) ? [c.consultant] : [];
        present.concat(cons.filter((id) => present.indexOf(id) < 0)).forEach((id) => {
          const k = id + '|' + c.half;
          if (seen[k] && seen[k] !== c.key) add({ kind: 'double', severity: 'block', date: d, half: c.half, clinic: c.key, member: id, text: `${d} ${c.half}: ${name(id)} is in two clinics at once` });
          seen[k] = seen[k] || c.key;
        });
      });
      const res = Object.keys(ctx.members).filter((id) => ctx.members[id].grp === 'resident' && ctx.activeOn(id, d) && onLeave(ctx.leave, id, d));
      const max = Number(ctx.leaveMax) || 2;
      const rare = Number(ctx.leaveRare) || max + 1;
      if (res.length > max) {
        add({ kind: 'leave-count', severity: res.length > rare ? 'block' : 'warn', date: d,
          text: `${d}: ${res.length} residents on leave (${res.map(name).join(', ')}); the usual limit is ${max}` });
      }
    });
    const rank = { block: 0, warn: 1, info: 2 };
    return out.sort((a, b) => rank[a.severity] - rank[b.severity] || (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  }

  /* What changes if `member` is away from..to: a preflight with that leave added, minus what was already wrong. */
  function leaveImpact(ctx, member, from, to) {
    const before = preflight(ctx, from, to);
    const after = preflight(Object.assign({}, ctx, { leave: (ctx.leave || []).concat([{ memberId: member, from, to }]) }), from, to);
    const key = (f) => [f.kind, f.date, f.half, f.clinic, f.member, f.text].join('|');
    const had = {};
    before.forEach((f) => { had[key(f)] = 1; });
    const added = after.filter((f) => !had[key(f)]);
    const missed = added.filter((f) => f.kind === 'leave' && f.member === member);
    return { findings: added, missed: missed.length, problems: added.filter((f) => f.severity !== 'info') };
  }

  // ---------------------------------------------------------------- UI
  const available = (h) => h.isAdmin();

  function button(h) {
    return available(h) ? '<button type="button" class="btn" data-act="schedcheck" data-op="open">Check schedule</button>' : '';
  }

  function ctxOf(h) {
    const ST = (h.D.cfg && h.D.cfg.settings) || {};
    return { clinics: h.clinicsList(), periodFor: h.periodFor, holidayOn: h.holidayOn, activeOn: h.activeOn, members: h.MI,
      closedOn: h.closedOn, leave: h.D.approvedLeave || [], fixed: (h.D.cfg && h.D.cfg.fixed) || {}, leaveMax: ST.leaveMax, leaveRare: ST.leaveRare };
  }

  function formOf() {
    const f = document.querySelector('#modal form');
    const v = {};
    if (f) new FormData(f).forEach((val, k) => { v[k] = typeof val === 'string' ? val.trim() : val; });
    return v;
  }

  function open(h) {
    const esc = h.esc;
    const wk = h.UI.week || h.todayISO();
    const t = h.todayISO();
    const people = Object.keys(h.MI).map((id) => h.MI[id]).filter((m) => ['resident', 'fellow', 'consultant', 'rotresident', 'rotfellow'].indexOf(m.grp) >= 0 && (h.activeOn(m.id, t) || !m.to || m.to >= t))
      .sort((a, b) => String(a.name).localeCompare(String(b.name)));
    st.result = null; st.ai = null;
    const body = `
      <div class="row" style="gap:12px"><label>From<input type="date" name="from" value="${esc(wk)}"></label>
        <label>To<input type="date" name="to" value="${esc(addDays(wk, 27))}"></label></div>
      <label>Leave impact (optional): who would be away<select name="member"><option value="">Nobody: just check the schedule</option>${people.map((m) => `<option value="${esc(m.id)}">${esc(m.name)}</option>`).join('')}</select></label>
      <p class="small muted">With a name, the dates above are that person's leave and you see only what the leave would change.</p>
      <p><button type="button" class="btn primary" data-act="schedcheck" data-op="run">Check</button></p>
      <div id="schedcheck-out"></div>`;
    h.openModal('Check schedule', body, { wide: true, submitLabel: 'Close', onSubmit: async () => '' });
  }

  function draw(h) {
    const box = document.getElementById('schedcheck-out');
    if (!box || !st.result) return;
    const esc = h.esc;
    const r = st.result;
    const word = { block: 'Problem', warn: 'Check', info: 'Note' };
    const cls = { block: 'bad', warn: 'warn', info: '' };
    const head = r.member
      ? `<p><b>${esc(h.MI[r.member] ? h.MI[r.member].name : r.member)}</b> away ${esc(r.from)} to ${esc(r.to)}: misses ${r.missed} clinic session${r.missed === 1 ? '' : 's'}; ${r.problems} new problem${r.problems === 1 ? '' : 's'}.</p>`
      : `<p>${r.findings.filter((f) => f.severity === 'block').length} problems, ${r.findings.filter((f) => f.severity === 'warn').length} to check, ${r.findings.filter((f) => f.severity === 'info').length} notes.</p>`;
    const list = r.findings.length
      ? `<div class="list joined">${r.findings.map((f) => `<div class="item"><span class="pill ${cls[f.severity]}">${word[f.severity]}</span> ${esc(f.text)}</div>`).join('')}</div>`
      : '<p class="muted">Nothing found.</p>';
    const canAi = h.S && typeof h.S.aiCall === 'function' && (!h.aiAllowed || h.aiAllowed()) && r.findings.length;
    const ai = st.ai
      ? `<div class="note"><b>AI-generated draft</b> (explains the list above; the list is the check)<p>${esc(st.ai.summary || '')}</p>${(st.ai.items || []).map((x) => `<p class="small">• ${esc(x.text)}</p>`).join('')}</div>`
      : (canAi ? `<p><button type="button" class="btn" data-act="schedcheck" data-op="ai"${st.aiBusy ? ' disabled' : ''}>${st.aiBusy ? 'Asking…' : 'Explain with AI (optional)'}</button></p>` : '');
    box.innerHTML = head + list + ai;
  }

  function runCheck(h) {
    const v = formOf();
    const box = document.getElementById('schedcheck-out');
    if (!ISO.test(v.from || '') || !ISO.test(v.to || '') || v.to < v.from) { if (box) box.innerHTML = '<p class="err">Choose a From date on or before the To date.</p>'; return; }
    if (workDays(v.from, v.to).length > 130) { if (box) box.innerHTML = '<p class="err">Check at most six months at a time.</p>'; return; }
    const ctx = ctxOf(h);
    st.ai = null;
    if (v.member) {
      const li = leaveImpact(ctx, v.member, v.from, v.to);
      st.result = { member: v.member, from: v.from, to: v.to, findings: li.findings, missed: li.missed, problems: li.problems.length, task: 'explain_leave_impact' };
    } else {
      st.result = { from: v.from, to: v.to, findings: preflight(ctx, v.from, v.to), task: 'explain_preflight' };
    }
    draw(h);
  }

  async function explain(h) {
    if (!st.result || st.aiBusy) return;
    st.aiBusy = true; draw(h);
    try {
      const findings = st.result.findings.slice(0, 200).map((f) => ({ kind: f.kind, severity: f.severity, text: f.text, member: f.member, clinic: f.clinic, date: f.date }));
      const r = await h.S.aiCall(st.result.task, 'schedule', { findings });
      st.ai = (r && r.output) || { summary: 'No answer.' };
    } catch (e) {
      st.ai = { summary: 'The AI note is not available: ' + (e.message || String(e)) };
    } finally {
      st.aiBusy = false; draw(h);
    }
  }

  function act(h, el) {
    if (!available(h)) return undefined;
    const op = el.dataset.op;
    if (op === 'open') return open(h);
    if (op === 'run') return runCheck(h);
    if (op === 'ai') return explain(h);
    return undefined;
  }

  root.ScheduleCheck = { preflight, leaveImpact, workDays, button, act };
})(typeof window !== 'undefined' ? window : globalThis);
