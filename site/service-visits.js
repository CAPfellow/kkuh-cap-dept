/* Service visits: each R3 resident attends one session with each allied-health service and is
   excused from one of their own clinic half-days for it. The admin can open this page for
   another account. That account can look. Only the admin adds or changes a visit or a session.
   app.js passes its helpers in as `h` (see svcHost there). */
(function (root) {
  'use strict';

  // Dates to avoid booking. Edit this list when the dates change.
  const SVC_AVOID = [{ from: '2027-02-08', to: '2027-03-08', label: 'Ramadan' }];

  const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  const HALF = { AM: 'Morning', PM: 'Afternoon' };
  const STATUS = [['planned', 'Planned'], ['done', 'Done'], ['cancelled', 'Cancelled']];
  const STATUS_PILL = { planned: 'pending', done: 'approved', cancelled: 'rejected' };
  const INDEX_TEXT = {
    resident_service_visits_slot_clinic_uidx: (half) => `Another resident is already excused from that clinic that ${half}.`,
    resident_service_visits_slot_uidx: (half) => `Another resident is already excused from that clinic that ${half}.`,
    resident_service_visits_provider_slot_uidx: (half) => `That provider already has a resident that ${half}.`,
    resident_service_visits_member_service_uidx: () => 'This resident already has a visit for this service. Cancel or delete that one first.',
  };

  // ---------------------------------------------------------------- pure helpers (tested in Node)
  const parse = (d) => { const [y, m, x] = String(d).split('-').map(Number); return new Date(Date.UTC(y, m - 1, x)); };
  const plus = (d, n) => { const dt = parse(d); dt.setUTCDate(dt.getUTCDate() + n); return dt.toISOString().slice(0, 10); };
  const weekday = (d) => DAYS[parse(d).getUTCDay()];
  const sundayOf = (d) => plus(d, -parse(d).getUTCDay());
  const live = (v) => !!v && v.status !== 'cancelled';
  const halfWord = (half) => (HALF[half] || 'session').toLowerCase();
  const isR3 = (m) => !!m && m.grp === 'resident' && m.level === 'R3';

  function avoidOn(date, list) {
    return (list || SVC_AVOID).find((r) => r.from <= date && date <= r.to) || null;
  }

  // The clinic the resident sits in on that date and half, by the weekly pattern in effect.
  function assignedClinic(memberId, date, half, ctx) {
    const p = ctx.periodFor ? ctx.periodFor(date) : null;
    if (!p || !memberId || !date) return '';
    if (ctx.active && !ctx.active(memberId, date)) return '';
    const day = weekday(date);
    const shut = (key) => (ctx.closedOn ? ctx.closedOn(key, date) : (p.closed || []).indexOf(key) >= 0);
    const hit = (ctx.clinics || []).find((c) => c.day === day && c.half === half
      && (!c.from || date >= c.from) && ((p.assign || {})[c.key] || []).indexOf(memberId) >= 0 && !shut(c.key));
    return hit ? hit.key : '';
  }

  // Non-blocking warnings for one visit. ctx: {periodFor, active, clinics, holidays, oncall, sessions, providers, name, clinicName, avoid}
  function warnings(v, ctx) {
    const out = [];
    if (!v || !v.date) return out;
    const name = ctx.name || ((id) => id);
    const clinicName = ctx.clinicName || ((k) => k);
    const dow = parse(v.date).getUTCDay();
    const day = DAYS[dow];
    if (dow >= 5) out.push(`${DAY_NAMES[dow]} is a weekend day.`);
    const hol = (ctx.holidays || []).find((x) => x.date === v.date);
    if (hol) out.push(`Holiday: ${hol.label || v.date}.`);
    const avoid = avoidOn(v.date, ctx.avoid);
    if (avoid) out.push(`${avoid.label}: ${avoid.from} to ${avoid.to}.`);
    if (v.clinic) {
      const c = (ctx.clinics || []).find((x) => x.key === v.clinic);
      const p = ctx.periodFor ? ctx.periodFor(v.date) : null;
      if (!c) out.push(`The clinic "${v.clinic}" is not in the clinic list.`);
      else if (c.day !== day || c.half !== v.half) out.push(`${clinicName(c.key)} runs on ${c.day} ${halfWord(c.half)}, not ${day} ${halfWord(v.half)}.`);
      else if (c.from && v.date < c.from) out.push(`${clinicName(c.key)} starts on ${c.from}.`);
      else if (!p) out.push('No weekly clinic pattern covers this date.');
      else if (ctx.closedOn) { if (ctx.closedOn(c.key, v.date)) out.push(`${clinicName(c.key)} is closed that day.`); }
      else if ((p.closed || []).indexOf(c.key) >= 0) out.push(`${clinicName(c.key)} is closed that week.`);
      else if (ctx.active && !ctx.active(v.memberId, v.date)) out.push(`${name(v.memberId)} is not on the roster for that month.`);
      else if (((p.assign || {})[c.key] || []).indexOf(v.memberId) < 0) out.push(`${name(v.memberId)} is not in ${clinicName(c.key)} on that day.`);
    }
    if (v.providerId) {
      if (v.serviceId && ctx.providers && !ctx.providers.some((l) => l.serviceId === v.serviceId && l.memberId === v.providerId)) {
        out.push(`${name(v.providerId)} does not offer this service.`);
      }
      if (!(ctx.sessions || []).some((s) => s.memberId === v.providerId && s.day === day && s.half === v.half)) {
        out.push(`${name(v.providerId)} has no session on ${day} ${halfWord(v.half)}.`);
      }
    }
    if (v.memberId) {
      const sun = sundayOf(v.date);
      const thu = plus(sun, 4);
      if ((ctx.oncall || []).some((w) => w.memberId === v.memberId && w.from && w.from <= thu && (w.to || w.from) >= sun)) {
        out.push(`${name(v.memberId)} is on call that week.`);
      }
    }
    return out;
  }

  // The same rules as the database's unique indexes, checked before saving. '' means no clash.
  function clashes(v, visits, ctx) {
    if (!live(v)) return '';
    const name = (ctx && ctx.name) || ((id) => id);
    const others = (visits || []).filter((x) => live(x) && x.id !== v.id);
    if (v.clinic && others.some((x) => x.date === v.date && x.half === v.half && x.clinic === v.clinic)) {
      return INDEX_TEXT.resident_service_visits_slot_clinic_uidx(halfWord(v.half));
    }
    if (v.providerId && others.some((x) => x.providerId === v.providerId && x.date === v.date && x.half === v.half)) {
      return `${name(v.providerId)} already has a resident that ${halfWord(v.half)}.`;
    }
    const dup = v.memberId ? others.find((x) => x.memberId === v.memberId && x.serviceId === v.serviceId) : null;
    if (dup) return `${name(v.memberId)} already has this service on ${dup.date}. Cancel or delete that visit first.`;
    return '';
  }

  // Plain words for a database refusal, or '' to let the app's usual message show.
  function errorText(err, v) {
    const code = err && err.code;
    const msg = String((err && err.message) || '') + ' ' + String((err && err.details) || '');
    if (code === '23505' || /duplicate key/i.test(msg)) {
      const key = Object.keys(INDEX_TEXT).find((k) => msg.indexOf(k) >= 0);
      return key ? INDEX_TEXT[key](halfWord(v && v.half)) : 'This visit clashes with another one. Check the date, session and service.';
    }
    if (code === '23503' || /foreign key/i.test(msg)) return 'That resident, service or provider is no longer in the list. Reload and try again.';
    if (code === '23514' || /check constraint/i.test(msg)) return 'Check the session and status, then try again.';
    return '';
  }

  // Allied providers: everyone linked to a service, plus any member whose group is allied.
  function providerIds(links, members) {
    const ids = [];
    const seen = {};
    const add = (id) => { if (id && !seen[id]) { seen[id] = true; ids.push(id); } };
    (links || []).forEach((link) => add(link.memberId));
    (members || []).forEach((m) => { if (m && m.grp === 'allied') add(m.id); });
    return ids;
  }

  // One provider's visits, earliest date first. An empty provider id means every provider.
  // Cancelled rows stay in the list so the page can mark them.
  function providerRows(visits, providerId) {
    const key = (v) => String(v.date || '') + (v.half === 'PM' ? '1' : '0') + String(v.memberId || '') + String(v.id || '');
    return (visits || []).filter((v) => v && (!providerId || v.providerId === providerId)).slice()
      .sort((a, z) => { const ak = key(a); const zk = key(z); return ak < zk ? -1 : ak > zk ? 1 : 0; });
  }

  // members.phone and members.email. There is no extension column.
  function contactHtml(member, esc) {
    const e = esc || ((s) => String(s == null ? '' : s));
    const email = String((member && member.email) || '').trim();
    const phone = String((member && member.phone) || '').trim();
    const parts = [];
    if (email) parts.push('<a href="mailto:' + e(email) + '">' + e(email) + '</a>');
    if (phone) {
      const dial = phone.replace(/[^\d+]/g, '');
      parts.push('<a href="tel:' + e(dial || phone) + '">' + e(phone) + '</a>');
    }
    return parts.length ? '<span class="svc-contact">' + parts.join('<br>') + '</span>' : '—';
  }

  function dateWithWeekday(date) {
    if (!date) return '—';
    const dow = parse(date).getUTCDay();
    const parts = String(date).split('-');
    if (parts.length < 3 || Number.isNaN(dow)) return String(date);
    return DAY_NAMES[dow] + ' ' + parts[2] + '/' + parts[1] + '/' + parts[0];
  }

  function missingServices(memberId, visits, services) {
    const have = (visits || []).filter((v) => live(v) && v.memberId === memberId).map((v) => v.serviceId);
    return (services || []).filter((s) => s.active !== false && have.indexOf(s.id) < 0);
  }

  // The current week, or the week of the first upcoming visit when the current week has none.
  function pickWeek(visits, today) {
    const dow = parse(today).getUTCDay();
    const wk = dow >= 5 ? plus(today, 7 - dow) : sundayOf(today);
    const end = plus(wk, 4);
    const lv = (visits || []).filter(live);
    if (lv.some((v) => v.date >= wk && v.date <= end)) return wk;
    const next = lv.filter((v) => v.date >= today).map((v) => v.date).sort()[0];
    return next ? sundayOf(next) : wk;
  }

  // ---------------------------------------------------------------- page (needs app.js helpers)
  const svcData = (h) => h.D.svc || { services: [], providers: [], sessions: [], visits: [], error: '' };
  const state = (h) => {
    if (!h.UI.svc) h.UI.svc = { week: '', resident: '', view: 'resident', provider: '' };
    if (h.UI.svc.view !== 'provider') h.UI.svc.view = 'resident';
    if (h.UI.svc.provider == null) h.UI.svc.provider = '';
    return h.UI.svc;
  };
  // The department list wins when this account already has it. Otherwise the
  // names come from svc_view(), which is not the full member list.
  function personMap(h) {
    const byId = {};
    (svcData(h).people || []).forEach((m) => { if (m && m.id) byId[m.id] = m; });
    (h.D.members || []).forEach((m) => { if (m && m.id) byId[m.id] = m; });
    return byId;
  }
  const memberOf = (h, id) => personMap(h)[id] || null;
  function nameOf(h, id) {
    const listed = (h.D.members || []).some((m) => m.id === id);
    if (listed) return h.mname(id);
    const m = personMap(h)[id];
    return (m && m.name) || h.mname(id);
  }
  function sortPeople(h, ids) {
    const map = personMap(h);
    const inList = {};
    (h.D.members || []).forEach((m) => { inList[m.id] = true; });
    const known = (ids || []).filter((id) => inList[id]);
    const extra = (ids || []).filter((id) => !inList[id]);
    extra.sort((a, b) => String((map[a] || {}).name || '').localeCompare(String((map[b] || {}).name || '')));
    return h.sortMembers(known).concat(extra);
  }
  function memberList(h) { const map = personMap(h); return Object.keys(map).map((id) => map[id]); }
  function oncallRows(h) {
    const rows = (h.D.oncall || []).slice();
    (svcData(h).onCall || []).forEach((x) => {
      if (!x || !x.memberId || !x.date) return;
      if (rows.some((w) => w.memberId === x.memberId && w.from && w.from <= x.date && (w.to || w.from) >= x.date)) return;
      rows.push({ memberId: x.memberId, from: x.date, to: x.date });
    });
    return rows;
  }
  function clinicText(h, key) {
    const known = h.clinicOf(key);
    const label = known ? h.clinicLabel(known) : '';
    if (label) return label;
    const hit = (svcData(h).clinics || []).find((c) => c.key === key);
    if (hit && hit.label) return hit.label;
    return key || '—';
  }
  const viewSwitch = (h, st) => `<div class="row" id="svc-views">${h.btn('svc', 'By resident', 'data-do="view" data-view="resident"', st.view === 'provider' ? 'ghost' : 'primary')}${h.btn('svc', 'By provider', 'data-do="view" data-view="provider"', st.view === 'provider' ? 'primary' : 'ghost')}</div>`;
  const residents = (h) => sortPeople(h, memberList(h).filter(isR3).map((m) => m.id));
  const serviceName = (sv, id) => { const s = (sv.services || []).find((x) => x.id === id); return s ? s.name : (id || '—'); };
  const clinicShort = (h, key) => { const c = h.clinicOf(key); return c ? `${h.consultantShort(c.consultant)}${c.label ? ' (' + c.label + ')' : ''}` : (key || '—'); };
  const ctxOf = (h, sv) => ({
    periodFor: h.periodFor, active: h.activeOn, clinics: h.clinicsList(), holidays: ((h.D.cfg || {}).settings || {}).holidays || [],
    oncall: oncallRows(h), sessions: sv.sessions || [], providers: sv.providers || [],
    name: (id) => nameOf(h, id), clinicName: (k) => clinicShort(h, k),
  });
  const providersFor = (sv, serviceId) => (sv.providers || []).filter((l) => !serviceId || l.serviceId === serviceId)
    .map((l) => l.memberId).filter((id, i, a) => a.indexOf(id) === i);
  const warnMark = (h, list) => (list.length ? ` <span class="svc-warn" role="img" aria-label="Warning" title="${h.esc(list.join(' '))}">⚠</span>` : '');
  const statusPill = (h, s) => `<span class="pill ${STATUS_PILL[s] || 'info'}">${h.esc((STATUS.find((x) => x[0] === s) || [s, s])[1])}</span>`;

  function residentLabel(h, v) {
    const id = v && v.memberId;
    if (id && personMap(h)[id]) return nameOf(h, id);
    const saved = String((v && v.memberName) || '').trim();
    if (saved) return saved;
    return id ? h.mname(id) : '—';
  }

  function visitBox(h, sv, v, ctx) {
    const w = warnings(v, ctx);
    return `<div class="clinic svc-visit${live(v) ? '' : ' svc-off'}" data-svc-visit="${h.esc(v.id)}"><h3>${h.esc(residentLabel(h, v))}${warnMark(h, w)}</h3>`
      + `<div class="small"><b>${h.esc(serviceName(sv, v.serviceId))}</b></div>`
      + `<div class="small">with ${h.esc(v.providerId && personMap(h)[v.providerId] ? nameOf(h, v.providerId) : (v.providerName || (v.providerId ? nameOf(h, v.providerId) : '—')))}</div>`
      + `<div class="small muted">excused from ${h.esc(clinicShort(h, v.clinic))}</div>`
      + `<div class="row" style="margin-top:4px;gap:6px">${statusPill(h, v.status)}${h.isAdmin() ? h.btn('svc', 'Edit', `data-do="edit" data-id="${h.esc(v.id)}"`, 'sm ghost') : ''}</div></div>`;
  }

  function residentPanel(h, sv, id, ctx) {
    const rows = (sv.visits || []).filter((v) => v.memberId === id).sort((a, z) => (a.date + a.half).localeCompare(z.date + z.half));
    const miss = missingServices(id, sv.visits, sv.services);
    const total = (sv.services || []).filter((s) => s.active !== false).length;
    const booked = total - miss.length;
    const addVisit = h.isAdmin() ? h.btn('svc', 'Add visit', `data-do="add" data-member="${h.esc(id)}"`, 'sm primary') : '';
    let html = `<section class="panel" id="svc-resident-panel"><h2>${h.esc(nameOf(h, id))} <span class="muted">${booked} of ${total} services booked</span>${addVisit}</h2>`;
    const actHead = h.isAdmin() ? '<th></th>' : '';
    html += rows.length ? `<div class="tw"><table class="t"><thead><tr><th>Service</th><th>Provider</th><th>Day</th><th>Date</th><th>Session</th><th>Clinic excused from</th><th>Status</th>${actHead}</tr></thead><tbody>${rows.map((v) => {
      const w = warnings(v, ctx);
      const acts = h.isAdmin() ? `<td class="acts">${h.btn('svc', 'Edit', `data-do="edit" data-id="${h.esc(v.id)}"`, 'sm ghost')}${h.btn('svc', 'Delete', `data-do="del" data-id="${h.esc(v.id)}"`, 'sm danger')}</td>` : '';
      return `<tr><td>${h.esc(serviceName(sv, v.serviceId))}${warnMark(h, w)}</td><td>${h.esc(v.providerId ? nameOf(h, v.providerId) : '—')}</td><td>${h.esc(DAY_NAMES[parse(v.date).getUTCDay()])}</td><td class="num">${h.esc(h.fmtDY(v.date))}</td><td>${h.esc(HALF[v.half] || v.half)}</td><td>${h.esc(clinicText(h, v.clinic))}</td><td>${statusPill(h, v.status)}</td>${acts}</tr>`;
    }).join('')}</tbody></table></div>` : h.emptyBox('No visits yet', h.isAdmin() ? 'Choose Add visit to book the first one.' : 'Nothing is booked yet.');
    html += `<p class="small" style="margin:10px 0 0">${miss.length ? `Still needs: ${miss.map((s) => h.esc(s.name)).join(' · ')}` : 'Every service is booked.'}</p></section>`;
    return html;
  }

  function overviewPanel(h, sv) {
    const ids = residents(h);
    const total = (sv.services || []).filter((s) => s.active !== false).length;
    if (!ids.length) return `<section class="panel"><h2>R3 residents</h2>${h.emptyBox('No R3 residents', 'Set a resident’s level to R3 on the Department page.')}</section>`;
    return `<section class="panel" id="svc-residents"><h2>R3 residents <span class="muted">${ids.length}</span></h2><div class="tw"><table class="t"><thead><tr><th>Resident</th><th>Booked</th><th>Done</th><th>Still needs</th><th></th></tr></thead><tbody>${ids.map((id) => {
      const mine = (sv.visits || []).filter((v) => live(v) && v.memberId === id);
      const miss = missingServices(id, sv.visits, sv.services);
      return `<tr data-svc-resident="${h.esc(id)}"><td>${h.esc(nameOf(h, id))}</td><td class="num">${total - miss.length} of ${total}</td><td class="num">${mine.filter((v) => v.status === 'done').length}</td><td class="small">${miss.length ? miss.map((s) => h.esc(s.name)).join(' · ') : '<span class="muted">—</span>'}</td><td class="acts">${h.btn('svc', 'Show', `data-do="pick" data-id="${h.esc(id)}"`, 'sm ghost')}</td></tr>`;
    }).join('')}</tbody></table></div></section>`;
  }

  function providersPanel(h, sv) {
    const ids = sortPeople(h, providersFor(sv, ''));
    if (!ids.length) return '';
    const actHead = h.isAdmin() ? '<th></th>' : '';
    return `<section class="panel" id="svc-providers"><h2>Providers <span class="muted">weekly sessions</span></h2><div class="tw"><table class="t"><thead><tr><th>Provider</th><th>Services</th><th>Sessions</th>${actHead}</tr></thead><tbody>${ids.map((id) => {
      const servs = (sv.providers || []).filter((l) => l.memberId === id).map((l) => serviceName(sv, l.serviceId));
      const sess = (sv.sessions || []).filter((s) => s.memberId === id)
        .sort((a, z) => (DAYS.indexOf(a.day) * 2 + (a.half === 'PM' ? 1 : 0)) - (DAYS.indexOf(z.day) * 2 + (z.half === 'PM' ? 1 : 0)));
      const pills = sess.map((s) => {
        const remove = h.isAdmin() ? ` <button type="button" class="btn sm ghost" data-act="svc" data-do="sess-del" data-id="${h.esc(s.id)}" aria-label="Remove ${h.esc(s.day + ' ' + s.half)}">×</button>` : '';
        return `<span class="pill info">${h.esc(s.day + ' ' + s.half)}${s.note ? ' · ' + h.esc(s.note) : ''}${remove}</span>`;
      }).join(' ') || '<span class="muted">—</span>';
      const addSession = h.isAdmin() ? `<td class="acts">${h.btn('svc', 'Add session', `data-do="sess-add" data-id="${h.esc(id)}"`, 'sm ghost')}</td>` : '';
      return `<tr><td>${h.esc(nameOf(h, id))}</td><td class="small">${servs.map(h.esc).join('<br>')}</td><td class="small">${pills}</td>${addSession}</tr>`;
    }).join('')}</tbody></table></div></section>`;
  }

  function providerPage(h, sv, st) {
    const ids = sortPeople(h, providerIds(sv.providers, memberList(h)));
    if (st.provider && ids.indexOf(st.provider) < 0) st.provider = '';
    const rows = providerRows(sv.visits, st.provider);
    const pick = `<label class="sr" for="svc-provider">Provider</label><select id="svc-provider" class="inp" data-change="svc" data-svc="provider"><option value="">All providers</option>${ids.map((id) => `<option value="${h.esc(id)}" ${id === st.provider ? 'selected' : ''}>${h.esc(nameOf(h, id))}</option>`).join('')}</select>`;
    let html = h.head('Service visit', 'Allied health providers · earliest date first. Cancelled visits stay listed and are marked.', viewSwitch(h, st) + pick + sendButton(h)) + (h.related || '');
    if (!h.isAdmin()) html += '<p class="small muted" id="svc-readonly">You can look. Only the admin adds or changes visits.</p>';
    if (sv.error) html += `<div class="note warn">Service visits could not be loaded: ${h.esc(sv.error)}. The database change may not be applied yet.</div>`;
    if (!ids.length) return html + h.emptyBox('No allied health providers', 'Link a provider to a service, or set a member’s group to allied.');
    const who = st.provider ? nameOf(h, st.provider) : 'all providers';
    if (!rows.length) return html + `<section class="panel" id="svc-by-provider"><h2>${h.esc(who)}</h2>${h.emptyBox('No visits', 'Nothing is booked for this provider yet.')}</section>`;
    html += `<section class="panel" id="svc-by-provider"><h2>${h.esc(who)} <span class="muted">${rows.length}</span></h2><div class="tw"><table class="t"><thead><tr><th>Date</th><th>Half</th><th>Service</th><th>Resident</th><th>Contact</th><th>Excused clinic</th><th>Status</th></tr></thead><tbody>${rows.map((v) => {
      const off = live(v) ? '' : ' class="svc-off"';
      const line = live(v) ? '' : ' svc-line';
      const clinic = clinicText(h, v.clinic);
      return `<tr${off}><td class="${line.trim()}">${h.esc(dateWithWeekday(v.date))}</td><td class="${line.trim()}">${h.esc(v.half || '—')}</td><td class="${line.trim()}">${h.esc(serviceName(sv, v.serviceId))}</td><td class="${line.trim()}">${h.esc(residentLabel(h, v))}</td><td>${contactHtml(memberOf(h, v.memberId), h.esc)}</td><td class="${line.trim()}">${h.esc(clinic)}</td><td>${statusPill(h, v.status)}</td></tr>`;
    }).join('')}</tbody></table></div></section>`;
    return html;
  }

  function page(h) {
    if (typeof h.canSee === 'function' && !h.canSee('svc')) {
      return h.head('Service visit', 'Closed on this account.') + (h.related || '') + h.emptyBox('This section is closed', 'Your account does not include Service visit.');
    }
    const sv = svcData(h);
    const st = state(h);
    if (st.view === 'provider') return providerPage(h, sv, st);
    const ctx = ctxOf(h, sv);
    const wk = st.week || pickWeek(sv.visits, h.todayISO());
    const days = [0, 1, 2, 3, 4].map((i) => plus(wk, i));
    const ids = residents(h);
    if (st.resident && ids.indexOf(st.resident) < 0) st.resident = '';
    const nav = `<div class="week-nav"><button type="button" class="btn sm ghost" data-act="svc" data-do="week" data-dir="-7">‹ Previous</button><button type="button" class="btn sm ghost" data-act="svc" data-do="week" data-dir="0">This week</button><button type="button" class="btn sm ghost" data-act="svc" data-do="week" data-dir="7">Next ›</button></div>`;
    const pick = `<label class="sr" for="svc-resident">Resident</label><select id="svc-resident" class="inp" data-change="svc" data-svc="resident"><option value="">All residents</option>${ids.map((id) => `<option value="${h.esc(id)}" ${id === st.resident ? 'selected' : ''}>${h.esc(nameOf(h, id))}</option>`).join('')}</select>`;
    const addVisit = h.isAdmin() ? h.btn('svc', 'Add visit', `data-do="add"${st.resident ? ` data-member="${h.esc(st.resident)}"` : ''}`, 'primary') : '';
    const tools = viewSwitch(h, st) + nav + pick + sendButton(h) + addVisit;
    let html = h.head('Service visit', `Week of ${h.esc(h.fmtDY(wk))} – ${h.esc(h.fmtD(plus(wk, 4)))} · R3 allied-health services`, tools) + (h.related || '');
    if (!h.isAdmin()) html += '<p class="small muted" id="svc-readonly">You can look. Only the admin adds or changes visits.</p>';
    if (sv.error) html += `<div class="note warn">Service visits could not be loaded: ${h.esc(sv.error)}. The database change may not be applied yet.</div>`;
    html += `<div class="sched" id="svc-grid"><div class="colh"></div><div class="colh">Morning</div><div class="colh">Afternoon</div>${days.map((d) => {
      const hol = h.holidayOn(d);
      const av = avoidOn(d);
      return `<div class="dayh">${h.esc(DAY_NAMES[parse(d).getUTCDay()])}<small>${d.slice(8, 10)}/${d.slice(5, 7)}</small>${hol ? `<span class="holi">${h.esc(hol.label)}</span>` : ''}${av ? `<span class="holi">${h.esc(av.label)}</span>` : ''}</div>${['AM', 'PM'].map((half) => {
        const list = (sv.visits || []).filter((v) => v.date === d && v.half === half).sort((a, z) => Number(live(z)) - Number(live(a)));
        const add = h.isAdmin() ? h.btn('svc', '+ Add', `data-do="add" data-date="${d}" data-half="${half}"${st.resident ? ` data-member="${h.esc(st.resident)}"` : ''}`, 'sm ghost') : '';
        return `<div class="slot" data-half="${HALF[half]}">${list.map((v) => visitBox(h, sv, v, ctx)).join('')}${add}</div>`;
      }).join('')}`;
    }).join('')}</div>`;
    html += st.resident ? residentPanel(h, sv, st.resident, ctx) : overviewPanel(h, sv);
    html += providersPanel(h, sv);
    return html;
  }

  function formVisit(form) {
    const val = (n) => { const el = form.elements[n]; return el ? String(el.value || '').trim() : ''; };
    const half = form.querySelector('input[name="half"]:checked');
    return { memberId: val('memberId'), serviceId: val('serviceId'), providerId: val('providerId'), date: val('date'), half: half ? half.value : '', clinic: val('clinic'), status: val('status') || 'planned' };
  }

  function openVisit(h, row, preset) {
    const sv = svcData(h);
    const ctx = ctxOf(h, sv);
    const v = Object.assign({ memberId: '', serviceId: '', providerId: '', date: '', half: '', clinic: '', status: 'planned', note: '' }, preset || {}, row || {});
    if (!row && !v.clinic) v.clinic = assignedClinic(v.memberId, v.date, v.half, ctx);
    const provOpts = (serviceId, cur) => `<option value="">Choose</option>${sortPeople(h, providersFor(sv, serviceId)).concat(cur && providersFor(sv, serviceId).indexOf(cur) < 0 ? [cur] : []).map((id) => `<option value="${h.esc(id)}" ${id === cur ? 'selected' : ''}>${h.esc(nameOf(h, id))}</option>`).join('')}`;
    const body = h.F.select('memberId', 'Resident', residents(h).map((id) => [id, nameOf(h, id)]), v.memberId, { req: true, blank: 'Choose' })
      + h.F.select('serviceId', 'Service', (sv.services || []).filter((s) => s.active !== false || s.id === v.serviceId).map((s) => [s.id, s.name]), v.serviceId, { req: true, blank: 'Choose' })
      + `<div class="field"><label for="f-providerId">Provider</label><select id="f-providerId" name="providerId" required>${provOpts(v.serviceId, v.providerId)}</select></div>`
      + h.F.date('date', 'Date', v.date, { req: true })
      + h.F.radios('half', 'Session', [['AM', 'Morning'], ['PM', 'Afternoon']], v.half, { req: true })
      + h.F.select('clinic', 'Clinic excused from', h.clinicsList().map((c) => [c.key, h.clinicLabel(c)]), v.clinic, { req: true, blank: 'Choose' })
      + h.F.select('status', 'Status', STATUS, v.status)
      + h.F.area('note', 'Note', v.note)
      + '<div id="svc-warnings" aria-live="polite"></div>';
    h.openModal(row ? 'Edit service visit' : 'Add service visit', body, {
      extra: row ? h.btn('svc', 'Delete', `data-do="del" data-id="${h.esc(row.id)}"`, 'danger') : '',
      onSubmit: async (f) => {
        const visit = {
          id: row ? row.id : h.uuid(), memberId: f.memberId, serviceId: f.serviceId, providerId: f.providerId || '',
          date: f.date, half: f.half, clinic: f.clinic, status: f.status || 'planned', note: f.note || '',
        };
        if (!visit.memberId || !visit.serviceId || !visit.providerId || !visit.date || !visit.half || !visit.clinic) throw new Error('Fill in the resident, service, provider, date, session and clinic.');
        const clash = clashes(visit, sv.visits, ctx);
        if (clash) throw new Error(clash);
        try {
          await h.S.saveSvcVisit(visit);
        } catch (e) {
          const text = errorText(e, visit);
          throw text ? new Error(text) : e;
        }
        return row ? 'Visit saved' : 'Visit added';
      },
    });
    const form = document.getElementById('mform');
    if (!form) return;
    let clinicTouched = !!row;
    const refresh = (e) => {
      const name = e && e.target && e.target.name;
      if (name === 'serviceId') {
        const sel = form.elements.providerId;
        const keep = providersFor(sv, e.target.value).indexOf(sel.value) >= 0 ? sel.value : '';
        sel.innerHTML = provOpts(e.target.value, keep);
        const only = providersFor(sv, e.target.value);
        if (!keep && only.length === 1) sel.value = only[0];
      }
      if (name === 'clinic') clinicTouched = true;
      const cur = formVisit(form);
      if (!clinicTouched && (name === 'memberId' || name === 'date' || name === 'half')) {
        const k = assignedClinic(cur.memberId, cur.date, cur.half, ctx);
        if (k) { form.elements.clinic.value = k; cur.clinic = k; }
      }
      cur.id = row ? row.id : '';
      const list = warnings(cur, ctx);
      const clash = clashes(cur, sv.visits, ctx);
      const box = document.getElementById('svc-warnings');
      if (box) {
        box.innerHTML = (clash ? `<div class="note warn"><b>This will not save:</b> ${h.esc(clash)}</div>` : '')
          + (list.length ? `<div class="note warn"><b>⚠ Check before saving</b><ul style="margin:4px 0 0 18px;padding:0">${list.map((x) => `<li>${h.esc(x)}</li>`).join('')}</ul></div>` : '');
      }
    };
    form.addEventListener('change', refresh);
    form.addEventListener('input', refresh);
    refresh(null);
  }

  // ---------------------------------------------------------------- send the schedule (admin only)
  // One week of visits, or the clinic schedule, to a member (in-site and/or email) or a typed email.
  // The database builds the preview and the message from the same function (service_visits_send_preview).
  const canSend = (h) => !!(h.isAdmin() && h.S && h.S.svcSend && h.S.svcSendPreview);
  const sendButton = (h) => (canSend(h) ? h.btn('svc', 'Send schedule', 'data-do="send"', '') : '');
  const sendWeek = (h) => state(h).week || pickWeek(svcData(h).visits, h.todayISO());

  function sendArgs(v) {
    const member = v.who && v.who !== '_email' ? v.who : null;
    const email = v.who === '_email' ? (v.email || '') : '';
    if (!member && !email) throw new Error('Choose a person or type an email.');
    if (!v.week) throw new Error('Choose the week.');
    return { channel: v.channel === 'inbox' ? 'inbox' : 'email', member, email, week: v.week, filter: v.filter || null };
  }

  function sendForm() {
    const f = document.querySelector('#modal form');
    const v = {};
    if (f) new FormData(f).forEach((val, k) => { v[k] = typeof val === 'string' ? val.trim() : val; });
    return v;
  }

  function openSendChoice(h) {
    const wk = sendWeek(h);
    h.openModal('Send schedule', `<p class="small muted" style="margin:0">Choose what to send.</p>
      <div class="row" style="gap:10px;flex-wrap:wrap">${h.btn('svc', `Service visit · week of ${h.esc(h.fmtDY(wk))}`, 'data-do="send-visits"', 'primary')}${h.btn('svc', 'Clinic Schedule', 'data-do="send-clinic"', '')}</div>`, {});
  }

  function openSendVisits(h) {
    const st = state(h);
    const sv = svcData(h);
    const byProvider = st.view === 'provider';
    const pool = byProvider ? providerIds(sv.providers, memberList(h)) : residents(h);
    const cur = byProvider ? st.provider : st.resident;
    const filterOpts = `<option value="">${byProvider ? 'All providers' : 'All residents'}</option>${sortPeople(h, pool).map((id) => `<option value="${h.esc(id)}" ${id === cur ? 'selected' : ''}>${h.esc(nameOf(h, id))}</option>`).join('')}`;
    const t = h.todayISO();
    const people = (h.D.members || []).filter((m) => h.activeOn(m.id, t) || (m.from && m.from > t && (!m.to || m.to >= m.from)))
      .slice().sort((a, b) => String(a.name).localeCompare(String(b.name)));
    const body = `
      <label>Send to<select name="who" required><option value="">Choose…</option>${people.map((m) => `<option value="${h.esc(m.id)}">${h.esc(m.name)}</option>`).join('')}<option value="_email">Someone else (type an email)</option></select></label>
      <label>Email (only for someone else)<input type="email" name="email" autocomplete="off"></label>
      <fieldset class="row" style="gap:12px;border:0;padding:0"><legend class="small">How</legend>
        <label class="row" style="gap:6px;font-weight:400"><input type="radio" name="channel" value="inbox" checked>On the website (needs an account)</label>
        <label class="row" style="gap:6px;font-weight:400"><input type="radio" name="channel" value="email">Email</label></fieldset>
      <div class="row" style="gap:12px"><label>Week of (any day in the week)<input type="date" name="week" value="${h.esc(sendWeek(h))}" required></label>
        <label>Show<select name="filter">${filterOpts}</select></label></div>
      <p><button type="button" class="btn" data-act="svc" data-do="send-preview">Preview</button></p>
      <div id="svc-send-preview" class="small"></div>
      <p class="small muted">While reminder test mode is on, emails go only to the admin, marked [TEST], and name the intended person. Every send is logged.</p>`;
    h.openModal('Send service visits', body, {
      wide: true,
      submitLabel: 'Send',
      onSubmit: async (v) => {
        const r = await h.S.svcSend(sendArgs(v));
        if (r && r.error) throw new Error('Not sent: ' + r.error);
        if (r.channel === 'inbox') return `Sent to ${r.sentTo} on the website`;
        return (r.test ? `Test mode: queued for ${r.sentTo} instead of ${r.intended}` : `Email queued for ${r.sentTo}`) + '. Delivery shows in the email log.';
      },
    });
  }

  async function previewSend(h) {
    const box = document.getElementById('svc-send-preview');
    if (!box) return;
    try {
      const v = sendForm();
      if (!v.week) throw new Error('Choose the week.');
      const p = await h.S.svcSendPreview({ week: v.week, filter: v.filter || null });
      const rows = p.rows || [];
      box.innerHTML = `<div class="panel"><b>${h.esc(p.subject || '')}</b>${rows.length
        ? `<div class="tablewrap"><table><thead><tr><th>Date</th><th>Half</th><th>Service</th><th>Resident</th><th>Provider</th><th>Excused clinic</th></tr></thead><tbody>${rows.map((r) => `<tr>
            <td>${h.esc(r.day + ' ' + r.date)}</td><td>${h.esc(r.half)}</td><td>${h.esc(r.service)}</td><td>${h.esc(r.resident)}</td><td>${h.esc(r.provider || '—')}</td><td>${h.esc(r.clinic || '—')}</td></tr>`).join('')}</tbody></table></div>`
        : '<p class="muted">No service visits in this week.</p>'}</div>`;
    } catch (e) {
      box.innerHTML = `<p class="err">${h.esc(e.message || String(e))}</p>`;
    }
  }

  function openSession(h, memberId) {
    const body = h.F.radios('day', 'Day', DAYS.slice(0, 5).map((d) => [d, d]), '', { req: true })
      + h.F.radios('half', 'Session', [['AM', 'Morning'], ['PM', 'Afternoon']], '', { req: true })
      + h.F.text('note', 'Note', '', { ph: 'e.g. new pts' });
    h.openModal(`Add a session for ${nameOf(h, memberId)}`, body, {
      onSubmit: async (f) => {
        if (!f.day || !f.half) throw new Error('Choose the day and session.');
        const sv = svcData(h);
        if ((sv.sessions || []).some((s) => s.memberId === memberId && s.day === f.day && s.half === f.half)) throw new Error('That session is already listed.');
        try {
          await h.S.saveSvcSession({ id: h.uuid(), memberId, day: f.day, half: f.half, note: f.note || '' });
        } catch (e) {
          if (e && (e.code === '23505' || /duplicate key/i.test(String(e.message)))) throw new Error('That session is already listed.');
          throw e;
        }
        return 'Session added';
      },
    });
  }

  function act(h, el) {
    const st = state(h);
    const sv = svcData(h);
    const d = el.dataset || {};
    const find = (id) => (sv.visits || []).find((v) => v.id === id);
    if (d.do === 'week') {
      const n = Number(d.dir);
      st.week = n === 0 ? h.defaultWeek() : plus(st.week || pickWeek(sv.visits, h.todayISO()), n);
      h.render();
      return;
    }
    if (d.do === 'pick') {
      st.resident = d.id || '';
      h.render();
      return;
    }
    if (d.do === 'view') {
      st.view = d.view === 'provider' ? 'provider' : 'resident';
      h.render();
      return;
    }
    if (!h.isAdmin()) return;
    if (d.do === 'send') {
      if (canSend(h)) openSendChoice(h);
    } else if (d.do === 'send-visits') {
      if (canSend(h)) openSendVisits(h);
    } else if (d.do === 'send-clinic') {
      h.closeModal();
      if (root.ScheduleSend) root.ScheduleSend.act(h, { dataset: { op: 'open' } });
    } else if (d.do === 'send-preview') {
      if (canSend(h)) return previewSend(h);
    } else if (d.do === 'add') {
      openVisit(h, null, { memberId: d.member || '', date: d.date || '', half: d.half || '' });
    } else if (d.do === 'edit') {
      const row = find(d.id);
      if (row) openVisit(h, row);
    } else if (d.do === 'del') {
      const row = find(d.id);
      if (!row) return;
      h.confirmBox('Delete visit', `Delete ${h.esc(nameOf(h, row.memberId))}’s ${h.esc(serviceName(sv, row.serviceId))} visit on ${h.esc(h.fmtDY(row.date))}?`, 'Delete', () => h.S.deleteSvcVisit(row.id));
    } else if (d.do === 'sess-add') {
      openSession(h, d.id);
    } else if (d.do === 'sess-del') {
      const s = (sv.sessions || []).find((x) => x.id === d.id);
      if (s) h.confirmBox('Remove session', `Remove ${h.esc(nameOf(h, s.memberId))}’s ${h.esc(s.day + ' ' + s.half)} session?`, 'Remove', () => h.S.deleteSvcSession(s.id));
    }
  }

  function change(h, el) {
    const st = state(h);
    if (el.dataset.svc === 'resident') { st.resident = el.value; h.render(); }
    else if (el.dataset.svc === 'provider') { st.provider = el.value; h.render(); }
  }

  root.ServiceVisits = {
    SVC_AVOID, weekday, sundayOf, avoidOn, assignedClinic, warnings, clashes, errorText, missingServices, pickWeek, isR3,
    providerIds, providerRows, contactHtml, dateWithWeekday, page, act, change, canSend, sendArgs,
  };
})(typeof globalThis !== 'undefined' ? globalThis : this);
