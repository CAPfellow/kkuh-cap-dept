/* Send the clinic schedule to one person (admin only), and the in-site inbox on Home.
   The database builds the preview and the message from the same function, so
   the preview is what is sent. Email follows reminder test mode. */
(function (root) {
  'use strict';
  const st = { inbox: null, loading: false, error: '', at: 0 };

  const available = (h) => !!(h.S && h.S.scheduleSend) && h.isAdmin();

  function button(h) {
    if (!available(h)) return '';
    return '<button type="button" class="btn" data-act="schedsend" data-op="open">Send schedule</button>';
  }

  function people(h) {
    const t = h.todayISO();
    return (h.D.members || []).filter((m) => h.activeOn(m.id, t) || (m.from && m.from > t && (!m.to || m.to >= m.from)))
      .slice().sort((a, b) => String(a.name).localeCompare(String(b.name)));
  }

  function formOf() {
    const f = document.querySelector('#modal form');
    if (!f) return {};
    const v = {};
    new FormData(f).forEach((val, k) => { v[k] = typeof val === 'string' ? val.trim() : val; });
    return v;
  }

  function args(v) {
    const member = v.who && v.who !== '_email' ? v.who : null;
    const email = v.who === '_email' ? (v.email || '') : '';
    if (!member && !email) throw new Error('Choose a person or type an email.');
    if (v.scope === 'own' && !member) throw new Error('Own clinics needs a person from the list.');
    if (!v.from || !v.to) throw new Error('Choose the dates.');
    return { channel: v.channel === 'inbox' ? 'inbox' : 'email', member, email, scope: v.scope === 'own' ? 'own' : 'department', from: v.from, to: v.to };
  }

  function open(h) {
    const esc = h.esc;
    const t = h.todayISO();
    const opts = people(h).map((m) => `<option value="${esc(m.id)}">${esc(m.name)}</option>`).join('');
    const body = `
      <label>Send to<select name="who" required><option value="">Choose…</option>${opts}<option value="_email">Someone else (type an email)</option></select></label>
      <label>Email (only for someone else)<input type="email" name="email" autocomplete="off"></label>
      <fieldset class="row" style="gap:12px;border:0;padding:0"><legend class="small">How</legend>
        <label class="row" style="gap:6px;font-weight:400"><input type="radio" name="channel" value="inbox" checked>On the website (needs an account)</label>
        <label class="row" style="gap:6px;font-weight:400"><input type="radio" name="channel" value="email">Email</label></fieldset>
      <fieldset class="row" style="gap:12px;border:0;padding:0"><legend class="small">What</legend>
        <label class="row" style="gap:6px;font-weight:400"><input type="radio" name="scope" value="own" checked>Their own clinics</label>
        <label class="row" style="gap:6px;font-weight:400"><input type="radio" name="scope" value="department">Whole department</label></fieldset>
      <div class="row" style="gap:12px"><label>From<input type="date" name="from" value="${esc(t)}" required></label>
        <label>To<input type="date" name="to" value="${esc(h.addDays(t, 13))}" required></label></div>
      <p><button type="button" class="btn" data-act="schedsend" data-op="preview">Preview</button></p>
      <div id="schedsend-preview" class="small"></div>
      <p class="small muted">Email includes the full department schedule as a PDF for these dates, even when the message covers only their own clinics. If PDF creation fails, the email goes out without it. While reminder test mode is on, emails go only to the admin, marked [TEST], and name the intended person. Every send is logged.</p>`;
    h.openModal('Send clinic schedule', body, {
      wide: true,
      submitLabel: 'Send',
      onSubmit: async (v) => {
        const a = args(v);
        const r = await h.S.scheduleSend(a);
        if (r && r.error) throw new Error('Not sent: ' + r.error);
        if (r.channel === 'inbox') return `Sent to ${r.sentTo} on the website`;
        return (r.test ? `Test mode: queued for ${r.sentTo} instead of ${r.intended}` : `Email queued for ${r.sentTo}`) + '. Preparing the schedule PDF. Delivery shows in the email log.';
      },
    });
  }

  // Same words as the email. A closed clinic is not an empty roster.
  function peopleText(r) {
    if (r && (r.closed === true || r.closed === 'true')) return r.note || 'Closed';
    const names = [].concat((r && r.people) || []).filter((name) => name);
    return names.join(', ') || '—';
  }
  async function preview(h) {
    const box = document.getElementById('schedsend-preview');
    if (!box) return;
    try {
      const a = args(formOf());
      const p = await h.S.schedulePreview(a);
      const rows = p.rows || [];
      box.innerHTML = `<div class="panel"><b>${h.esc(p.subject || '')}</b>${rows.length
        ? `<div class="tablewrap"><table><thead><tr><th>Date</th><th>Half</th><th>Clinic</th><th>People</th></tr></thead><tbody>${rows.map((r) => `<tr>
            <td>${h.esc(r.day + ' ' + r.date)}</td><td>${h.esc(r.half)}</td><td>${h.esc((r.consultant || '') + (r.label ? ' (' + r.label + ')' : ''))}</td>
            <td>${h.esc(peopleText(r))}</td></tr>`).join('')}</tbody></table></div>`
        : '<p class="muted">No clinics in this range.</p>'}</div>`;
    } catch (e) {
      box.innerHTML = `<p class="err">${h.esc(e.message || String(e))}</p>`;
    }
  }

  function load(h) {
    if (st.loading) return;
    st.loading = true;
    h.S.loadInbox().then((rows) => { st.inbox = rows || []; st.error = ''; st.at = Date.now(); })
      .catch((e) => { st.error = e.message || String(e); st.inbox = []; })
      .then(() => { st.loading = false; st.at = Date.now(); h.render(); });
  }

  function inboxPanel(h) {
    if (!h.S || !h.S.loadInbox || !h.ME || !h.ME.memberId) return '';
    if (!st.inbox && !st.error) { load(h); return ''; }
    if (Date.now() - st.at > 60000) load(h);
    const mine = (st.inbox || []).filter((m) => m.memberId === h.ME.memberId);
    if (!mine.length && !st.error) return '';
    const esc = h.esc;
    const unread = mine.filter((m) => !m.readAt).length;
    const shown = mine.filter((m) => !m.readAt).concat(mine.filter((m) => m.readAt).slice(0, 5));
    const items = shown.map((m) => `<details class="item"${m.readAt ? '' : ' open'}>
      <summary><b>${esc(m.subject)}</b> <span class="small muted">${esc(String(m.sentAt || '').slice(0, 10))}${m.readAt ? '' : ' · new'}</span></summary>
      <pre class="small" style="white-space:pre-wrap;margin:6px 0">${esc((m.body && m.body.text) || '')}</pre>
      ${m.readAt ? '' : `<button type="button" class="btn sm ghost" data-act="schedsend" data-op="read" data-id="${esc(m.id)}">Mark as read</button>`}</details>`).join('');
    return `<section class="panel"><h2>Messages from the admin${unread ? ` <span class="pill pending">${unread}</span>` : ''}</h2>
      ${st.error ? `<p class="err">${esc(st.error)}</p>` : ''}<div class="list joined">${items}</div></section>`;
  }

  function act(h, el) {
    const op = el.dataset.op;
    if (op === 'open' && available(h)) return open(h);
    if (op === 'preview' && available(h)) return preview(h);
    if (op === 'read') return h.run(async () => { await h.S.inboxMarkRead(el.dataset.id); st.inbox = null; });
    return undefined;
  }

  root.ScheduleSend = { button, inboxPanel, act, args, available, peopleText, reset: () => { st.inbox = null; st.error = ''; } };
})(typeof window !== 'undefined' ? window : globalThis);
