/* Data store for the standalone website (Supabase).
   Tables: members, config, periods, oncall, presentations, records, profiles,
   fellow tracking, assigned tasks, service visits, clinic edits, reminder log.
   Row-level security in the database decides what each role can read and write. */
(function () {
  'use strict';
  const CFG = window.APP_CONFIG || {};
  const empty = () => ({ members: [], cfg: {}, periods: [], clinicEdits: [], oncall: [], pres: [], rec: [], subs: [], accounts: [], names: [], keptNames: {}, assignedTasks: [], assignedError: '', fellowLeave: [], fellowConsult: [], fellowReport: [], fellowNames: [], fellowError: '', approvedLeave: [], svcMarks: [], reminderLog: [], reminderLogError: '', clCounts: {}, clRoundCounts: {}, clRoundError: '', svc: { services: [], providers: [], sessions: [], visits: [], error: '' } });
  const S = { kind: 'supabase', me: { ready: false, role: 'none' }, data: empty() };
  let sb = null;
  let notify = () => {};
  let hooks = {};
  let session = null;
  let rev = 0;
  let job = null;
  let again = false;
  let recovering = false;
  let quietRefresh = false;
  let backgroundLoad = false;
  let clockSkewMs = 0;
  S.paintBackground = false;
  S.setQuietRefresh = (on) => { quietRefresh = !!on; };
  S.serverNow = () => Date.now() + clockSkewMs;
  // The reset-password link brings people back here. Read the mark now: creating the client clears the URL.
  const fromResetLink = /[?&#](recovery=1|type=recovery)\b/.test(location.search + location.hash);

  const must = (res) => { if (res && res.error) throw res.error; return res ? res.data : null; };
  const memberFromRow = (r) => ({ id: r.id, name: r.name, short: r.short || '', grp: r.grp, level: r.level || '', phone: r.phone || '', email: r.email || '', specialty: r.specialty || '', supervisorId: r.supervisor_id || '', from: r.start_date || '', to: r.end_date || '', notes: r.notes || '', sort: r.sort == null ? 50 : r.sort, pages: Array.isArray(r.pages) ? r.pages : null });
  const memberToRow = (m) => ({ id: m.id, name: m.name, short: m.short || null, grp: m.grp, level: m.level || null, phone: m.phone || null, email: m.email || null, specialty: m.specialty || null, supervisor_id: m.supervisorId || null, start_date: m.from || null, end_date: m.to || null, notes: m.notes || null, sort: m.sort == null ? 50 : m.sort, pages: Array.isArray(m.pages) ? m.pages : null });
  const periodFromRow = (r) => ({ id: r.id, label: r.label || '', from: r.date_from || '', to: r.date_to || '', assign: r.assign || {}, closed: r.closed || [], note: r.note || '' });
  const clinicEditFrom = (r) => ({
    id: r.id,
    clinicKey: r.clinic_key || '',
    from: String(r.date_from || '').slice(0, 10),
    to: r.date_to ? String(r.date_to).slice(0, 10) : '',
    state: r.state === 'open' ? 'open' : 'closed',
    reason: r.reason || '',
    at: r.created_at || '',
    createdByName: r.created_by_name || '',
  });
  const hhmm = (t) => (t ? String(t).slice(0, 5) : '');
  const ID_KEY = /mrn|patient|national|iqama|file_no|file_num|hosp_id|medical_record/i;
  function stripIdKeys(value) {
    if (Array.isArray(value)) return value.map(stripIdKeys);
    if (!value || typeof value !== 'object') return value;
    const d = {};
    Object.keys(value).forEach((k) => {
      if (!ID_KEY.test(k)) d[k] = stripIdKeys(value[k]);
    });
    return d;
  }
  const recordFromRow = (r) => Object.assign({}, stripIdKeys(r.data || {}), { id: r.id, type: r.type, memberId: r.member_id || r.member_key || '', memberName: r.member_name || '', status: r.status, uid: r.submitted_by, at: r.submitted_at, decidedAt: r.decided_at, note: r.decision_note || '' });
  const RESERVED = ['id', 'type', 'memberId', 'memberName', 'status', 'uid', 'at', 'decidedAt', 'note'];
  const dataOf = (o) => { const d = stripIdKeys(o); RESERVED.forEach((k) => { delete d[k]; }); return d; };

  function noteServerClock(iso) {
    const server = Date.parse(iso || '');
    if (!server) return;
    clockSkewMs = server - Date.now();
  }
  async function fetchAll(table, order) {
    let out = [];
    for (let from = 0; ; from += 1000) {
      let q = sb.from(table).select('*');
      if (order) q = q.order(order, { ascending: true });
      const rows = must(await q.range(from, from + 999)) || [];
      out = out.concat(rows);
      if (rows.length < 1000) break;
    }
    return out;
  }

  function svcGranted(role, prof) {
    if (!prof || !role || role === 'admin' || role === 'pending' || role === 'locked' || prof.locked) return false;
    const add = prof.access_add || [];
    const rem = prof.access_remove || [];
    return rem.indexOf('svc') < 0 && add.indexOf('svc') >= 0;
  }

  // Missing until the owner runs the dated-changes migration. An empty list keeps the hub on the weekly pattern.
  async function loadClinicEdits() {
    try {
      return await fetchAll('clinic_edits', 'date_from');
    } catch (e) {
      const code = String((e && e.code) || '');
      const msg = String((e && e.message) || '');
      // A missing table means the dated-change migration has not been run yet.
      // Any other failure, including permission denied, has to surface.
      if (code === '42P01' || code === 'PGRST205' || /schema cache/i.test(msg)) return [];
      throw e;
    }
  }
  async function loadApprovedLeave() {
    const y = new Date().getFullYear();
    try {
      const rows = must(await sb.rpc('approved_leave_between', {
        p_from: (y - 1) + '-01-01',
        p_to: (y + 2) + '-12-31',
      })) || [];
      return rows.map((r) => ({
        memberId: r.member_id || '',
        name: r.name || '',
        from: String(r.from_date || '').slice(0, 10),
        to: String(r.to_date || '').slice(0, 10),
      })).filter((r) => r.memberId && /^\d{4}-\d{2}-\d{2}$/.test(r.from) && /^\d{4}-\d{2}-\d{2}$/.test(r.to));
    } catch (e) {
      return [];
    }
  }
  const isoPad = (n) => String(n).padStart(2, '0');
  const isoOfLocal = (d) => d.getFullYear() + '-' + isoPad(d.getMonth() + 1) + '-' + isoPad(d.getDate());
  function addDaysISO(s, n) {
    const [y, m, d] = String(s).split('-').map(Number);
    return isoOfLocal(new Date(y, (m || 1) - 1, (d || 1) + n));
  }
  function defaultMarksRange() {
    const today = isoOfLocal(new Date());
    const dow = new Date().getDay();
    const sun = dow >= 5 ? addDaysISO(today, 7 - dow) : addDaysISO(today, -dow);
    return { from: sun, to: addDaysISO(sun, 4) };
  }
  let marksFrom = '';
  let marksTo = '';
  function svcMarkFrom(r) {
    return {
      date: String(r.visit_date || '').slice(0, 10),
      half: r.half || '',
      memberId: r.member_id || '',
      clinic: r.excused_clinic || '',
      serviceId: r.service_id || '',
    };
  }
  async function loadServiceVisitMarks(from, to) {
    try {
      const rows = must(await sb.rpc('service_visit_clinic_marks', { p_from: from, p_to: to })) || [];
      return rows.map(svcMarkFrom).filter((r) => r.memberId && r.clinic && r.half && /^\d{4}-\d{2}-\d{2}$/.test(r.date));
    } catch (e) {
      return [];
    }
  }
  S.ensureSvcMarks = async (from, to) => {
    if (!session || !from || !to || to < from) return;
    if (marksFrom && marksTo && from >= marksFrom && to <= marksTo) return;
    const nextFrom = marksFrom && marksFrom < from ? marksFrom : from;
    const nextTo = marksTo && marksTo > to ? marksTo : to;
    const rows = await loadServiceVisitMarks(nextFrom, nextTo);
    marksFrom = nextFrom;
    marksTo = nextTo;
    if (S.data) S.data.svcMarks = rows;
    notify();
  };

  async function load(reason) {
    const at = rev;
    const stale = () => at !== rev;
    if (!session) {
      S.me = { ready: true, role: 'signedout' };
      if (!stale()) S.data = empty();
      return stale() ? false : { applied: true, quiet: false };
    }
    const prof = must(await sb.from('profiles').select('*').eq('user_id', session.user.id).maybeSingle());
    if (stale()) return false;
    const storedRole = (prof && prof.role) || 'pending';
    const KEPT_ROLES = ['admin', 'resident', 'fellow', 'consultant', 'viewer', 'rotresident', 'rotfellow', 'cliniccoord', 'rescoord', 'chief', 'pending'];
    const role = KEPT_ROLES.includes(storedRole) ? storedRole : 'pending';
    S.me = { ready: true, uid: session.user.id, email: session.user.email, role, memberId: (prof && prof.member_id) || null, requested: (prof && prof.requested_member) || null, accessAdd: (prof && prof.access_add) || [], accessRemove: (prof && prof.access_remove) || [] };
    if (prof && prof.locked) {
      S.me.role = 'locked';
      if (!stale()) S.data = empty();
      return stale() ? false : { applied: true, quiet: false };
    }
    if (role === 'pending') {
      const d = empty();
      d.names = must(await sb.rpc('list_member_names')) || [];
      if (stale()) return false;
      S.data = d;
      return { applied: true, quiet: false };
    }
    const adminP = role === 'admin' ? fetchAll('profiles', 'created_at') : Promise.resolve(null);
    // Monthly CL Counts uses the aggregate totals. The call returns no case text.
    // A failed call must not stop the rest of the hub from loading.
    const countP = Promise.all([sb.rpc('cl_new_counts'), sb.rpc('cl_round_counts')]).catch((err) => {
      const error = { message: (err && err.message) || 'The monthly counts are not available.' };
      return [{ data: null, error }, { data: null, error }];
    });
    const marksRange = (marksFrom && marksTo) ? { from: marksFrom, to: marksTo } : defaultMarksRange();
    const [packed, adminRows, countRes, approvedLeave, clinicEditRows, svcMarks] = await Promise.all([
      Promise.all([
        fetchAll('members', 'sort'), fetchAll('config'), fetchAll('periods', 'date_from'), fetchAll('oncall', 'week_start'),
        fetchAll('presentations', 'date'), fetchAll('records', 'submitted_at'),
      ]),
      adminP,
      countP,
      loadApprovedLeave(),
      loadClinicEdits(),
      loadServiceVisitMarks(marksRange.from, marksRange.to),
    ]);
    if (stale()) return false;
    marksFrom = marksRange.from;
    marksTo = marksRange.to;
    const [members, config, periods, oncall, pres, records] = packed;
    const d = empty();
    d.approvedLeave = approvedLeave;
    d.svcMarks = svcMarks;
    d.members = members.map(memberFromRow);
    config.forEach((row) => { d.cfg[row.key] = row.value; });
    d.periods = periods.map(periodFromRow);
    d.clinicEdits = (clinicEditRows || []).map(clinicEditFrom);
    d.keptNames = {};
    try {
      const keptRows = must(await sb.from('kept_names').select('member_id, name')) || [];
      keptRows.forEach((r) => { if (r.member_id && r.name) d.keptNames[r.member_id] = r.name; });
    } catch (e) { /* the account-deletion script is not applied yet */ }
    const remember = (id, name) => { if (id && name && !d.keptNames[id]) d.keptNames[id] = name; };
    d.oncall = oncall.map((r) => {
      const id = r.member_id || r.member_key || '';
      remember(id, r.member_name);
      return { id: r.id, from: r.week_start, to: r.week_end, memberId: id, memberName: r.member_name || '', note: r.note || '' };
    });
    d.pres = pres.map((r) => {
      const id = r.member_id || r.member_key || '';
      remember(id, r.member_name);
      return {
        id: r.id, date: r.date, kind: r.kind, memberId: id, memberName: r.member_name || '', topic: r.topic || '', note: r.note || '',
        startTime: hhmm(r.start_time), endTime: hhmm(r.end_time), filePath: r.file_path || '', fileName: r.file_name || '',
      };
    });
    const all = records.map((row) => {
      const rec = recordFromRow(row);
      remember(rec.memberId, row.member_name);
      return rec;
    });
    d.rec = all.filter((r) => r.status === 'approved');
    d.subs = role === 'admin'
      ? all.filter((r) => r.status !== 'approved' || r.uid !== session.user.id)
      : all.filter((r) => r.uid === session.user.id || (r.type === 'leave' && r.status === 'pending'));
    try {
      const [fellowLeave, fellowConsult, fellowReport] = await Promise.all([
        fetchAll('fellow_leave', 'date_from'),
        fetchAll('fellow_consult', 'case_date'),
        fetchAll('fellow_report', 'case_date'),
      ]);
      d.fellowLeave = fellowLeave.map(fellowLeaveFrom);
      d.fellowConsult = fellowConsult.map(fellowConsultFrom);
      d.fellowReport = fellowReport.map(fellowReportFrom);
      [d.fellowLeave, d.fellowConsult, d.fellowReport].forEach((rows) => rows.forEach((r) => remember(r.memberId, r.memberName)));
      d.fellowError = '';
    } catch (e) {
      d.fellowLeave = [];
      d.fellowConsult = [];
      d.fellowReport = [];
      const msg = String((e && e.message) || '');
      d.fellowError = /does not exist|schema cache|fellow_/i.test(msg)
        ? 'Fellow tracking is not switched on in the database yet.'
        : (msg || 'Fellow tracking could not be loaded.');
    }
    try {
      const names = must(await sb.rpc('fellow_names')) || [];
      d.fellowNames = names.map((r) => ({
        id: r.id, name: r.name || '', level: r.level || '', grp: r.grp || 'fellow', sort: r.sort == null ? 50 : r.sort,
      }));
      d.fellowNames.forEach((m) => {
        if (!d.members.some((row) => row.id === m.id)) {
          d.members.push({
            id: m.id, name: m.name, short: '', grp: 'fellow', level: m.level, phone: '', email: '',
            specialty: '', supervisorId: '', from: '', to: '', notes: '', sort: m.sort, pages: null,
          });
        }
      });
    } catch (e) {
      d.fellowNames = [];
    }
    try {
      const assigned = await fetchAll('assigned_task', 'visible_from');
      d.assignedTasks = assigned.map((r) => ({
        id: r.id, assigneeId: r.assignee_id, assignedBy: r.assigned_by || '',
        title: r.title || '', details: r.details || '',
        visibleFrom: String(r.visible_from || '').slice(0, 10), status: r.status || 'open',
        recipientDoneAt: r.recipient_done_at || '', verifiedBy: r.verified_by || '', verifiedAt: r.verified_at || '',
      }));
      d.assignedError = '';
    } catch (e) {
      d.assignedTasks = [];
      d.assignedError = (e && e.message) || 'Assigned tasks could not be loaded.';
    }
    if (adminRows) d.accounts = adminRows;
    if (countRes) {
      const totalRes = countRes[0];
      const roundRes = countRes[1];
      const countError = (res, fallback) => (res && res.error && res.error.message) || (!res ? fallback : '');
      d.clCounts = {};
      d.clRoundCounts = {};
      d.clRoundError = '';
      // Anyone who reads the totals, not only the clinic coordinator, needs the error.
      // Accounts that still count from case rows ignore it.
      if (!totalRes || totalRes.error) {
        d.clRoundError = countError(totalRes, 'The monthly counts are not available.');
      } else {
        (totalRes.data || []).forEach((r) => { d.clCounts[r.ym] = Number(r.n) || 0; });
      }
      if (!roundRes || roundRes.error) {
        d.clRoundError = d.clRoundError || countError(roundRes, 'Admission and consultation counts are not available.');
      } else {
        (roundRes.data || []).forEach((r) => {
          d.clRoundCounts[r.ym] = {
            admission: Number(r.admission) || 0,
            consultation: Number(r.consultation) || 0,
            unspecified: Number(r.unspecified) || 0,
          };
        });
      }
    }
    if (stale()) return false;
    S.data = d;
    if (role === 'admin') {
      try {
        const logged = await fetchAll('reminder_sent', 'sent_at');
        d.reminderLog = logged.map((r) => ({
          id: r.id, at: r.sent_at || '', kind: r.kind || '', status: r.status || '',
          recipient: r.recipient || '', sentTo: r.sent_to || '', subject: r.subject || '', note: r.note || '',
        }));
        d.reminderLogError = '';
      } catch (e) {
        d.reminderLog = [];
        const msg = String((e && e.message) || e || '');
        d.reminderLogError = /reminder_sent|schema cache|does not exist|PGRST|404/i.test(msg)
          ? 'The reminder log is not installed yet. It appears after the database update is applied.'
          : 'The reminder log could not be loaded.';
      }
    }
    d.svc = { services: [], providers: [], sessions: [], visits: [], error: '' };
    // The admin reads the tables, including notes. Another account reads
    // svc_view(), which leaves out notes and created_by, and does not open
    // the member list or the on-call rota. Writes stay with the admin.
    if (role === 'admin') {
      try {
        const [services, links, sessions, visits] = await Promise.all([fetchAll('training_services', 'sort'), fetchAll('training_service_providers', 'service_id'), fetchAll('provider_sessions', 'member_id'), fetchAll('resident_service_visits', 'visit_date')]);
        d.svc = { services: services.map(svcServiceFrom), providers: links.map((r) => ({ serviceId: r.service_id, memberId: r.member_id })), sessions: sessions.map(svcSessionFrom), visits: visits.map(svcVisitFrom), error: '' };
      } catch (e) {
        d.svc.error = e.message || String(e);
      }
    } else if (svcGranted(role, prof)) {
      try {
        d.svc = svcFromView(must(await sb.rpc('svc_view')));
      } catch (e) {
        d.svc.error = e.message || String(e);
      }
    }
    return { applied: true, quiet: quietRefresh };
  }
  const backgroundReason = (reason) => reason === 'interval' || reason === 'visible' || reason === 'refresh' || reason === 'coalesced';
  function notifyLoad() {
    if (backgroundLoad) S.paintBackground = true;
    notify();
  }
  S.reload = (reason) => {
    again = true;
    if (job) return job;
    job = (async () => {
      try {
        while (again) {
          again = false;
          try {
            S.me.error = null;
            backgroundLoad = backgroundReason(reason);
            let applied;
            try { applied = await load(reason); } finally { backgroundLoad = false; }
            if (applied && applied.applied && !again && !applied.quiet) {
              S.paintBackground = backgroundReason(reason);
              notify();
            }
          } catch (e) {
            if (again) continue;
            console.error(e);
            S.me.ready = true;
            S.me.error = e.message || String(e);
            if (!S.me.role || S.me.role === 'none') S.me.role = 'signedout';
            notify();
          }
        }
      } finally {
        job = null;
        if (again) S.reload('coalesced');
      }
    })();
    return job;
  };

  // The reset link signs them in straight away; keep them on "choose a new password" until they set one.
  function askForNewPassword() {
    if (!hooks.setAuthMode) return false;
    recovering = true;
    S.me = { ready: true, role: 'signedout' };
    hooks.setAuthMode('recovery');
    notify();
    return true;
  }

  S.start = async (cb, h) => {
    notify = cb; hooks = h || {};
    if (!window.supabase || !CFG.supabaseUrl || !CFG.supabaseAnonKey || /YOUR-|PASTE/i.test(CFG.supabaseUrl + CFG.supabaseAnonKey)) {
      S.me = { ready: true, role: 'none', reason: 'config' }; notify(); return;
    }
    sb = window.supabase.createClient(CFG.supabaseUrl, CFG.supabaseAnonKey);
    session = must(await sb.auth.getSession()).session;
    sb.auth.onAuthStateChange((event, s) => {
      const before = session && session.user ? session.user.id : null;
      session = s;
      if (event === 'PASSWORD_RECOVERY' && askForNewPassword()) return;
      const next = s && s.user ? s.user.id : null;
      if (next === before) return;
      S.reload('auth');
    });
    if (fromResetLink) history.replaceState(null, '', location.pathname);
    if (!(fromResetLink && session && askForNewPassword())) await S.reload('start');
    setInterval(() => { if (session && !recovering && document.visibilityState === 'visible') S.reload('interval'); }, 60000);
    document.addEventListener('visibilitychange', () => { if (session && !recovering && document.visibilityState === 'visible') S.reload('visible'); });
  };

  S.signIn = async (email, password) => { must(await sb.auth.signInWithPassword({ email, password })); };
  S.signUp = async (email, password) => {
    const data = must(await sb.auth.signUp({ email, password }));
    if (!data.session) throw new Error('Account created. Check your email to confirm it, then sign in.');
  };
  S.signOut = async () => {
    must(await sb.auth.signOut());
    session = null;
    await S.reload('signout');
  };
  S.deleteAccount = async (userId) => {
    must(await sb.rpc('delete_account', { target: userId }));
    if (session && session.user && session.user.id === userId) {
      try { await sb.auth.signOut(); } catch (e) { /* the sign-in is already gone */ }
      session = null;
      await S.reload('signout');
      return;
    }
    await S.reload();
  };
  S.resetPassword = async (email) => { must(await sb.auth.resetPasswordForEmail(email, { redirectTo: location.origin + location.pathname + '?recovery=1' })); };
  S.updatePassword = async (password) => { must(await sb.auth.updateUser({ password })); recovering = false; await S.reload(); };
  S.requestMember = async (memberId) => { must(await sb.rpc('request_member', { p_member: memberId })); await S.reload(); };

  // ---------------------------------------------------------------- admin writes
  const put = (list, row) => {
    const i = list.findIndex((x) => x && x.id === row.id);
    if (i >= 0) list[i] = Object.assign({}, list[i], row);
    else list.push(row);
  };
  const drop = (list, id) => {
    const i = list.findIndex((x) => x && x.id === id);
    if (i >= 0) list.splice(i, 1);
  };
  const asApproved = (d, r) => {
    const prev = (d.rec || []).find((x) => x.id === r.id) || (d.subs || []).find((x) => x.id === r.id) || {};
    put(d.rec, Object.assign({}, prev, r, { status: 'approved' }));
    drop(d.subs, r.id);
  };
  function roleHasPage(role, memberId, page) {
    if (!role || role === 'pending' || !page) return false;
    if (page === 'svc') return false;
    if (page === 'home') return true;
    const access = (S.data.cfg || {}).access;
    if (access && Object.prototype.hasOwnProperty.call(access, role)) {
      const list = Array.isArray(access[role]) ? access[role] : [];
      const adminOnly = ['approvals', 'accounts', 'settings'];
      let ok = list.indexOf(page) >= 0;
      if (role !== 'admin' && adminOnly.indexOf(page) >= 0) ok = false;
      if (page === 'mine' && !(role === 'resident' && memberId)) return false;
      return ok;
    }
    const lim = {
      rotresident: ['schedule', 'pres'],
      rotfellow: ['schedule', 'pres'],
      cliniccoord: ['schedule', 'oncall', 'clcounts'],
      rescoord: ['schedule', 'pres', 'oncall', 'leave'],
      chief: ['schedule', 'pres'],
    };
    if (lim[role]) return lim[role].indexOf(page) >= 0;
    if (['viewer', 'resident', 'admin', 'fellow', 'consultant'].indexOf(role) < 0) return false;
    const base = ['schedule', 'pres', 'oncall', 'clcounts', 'cases', 'leave', 'clinicnew', 'consults', 'people', 'rosters'];
    if (base.indexOf(page) >= 0) return true;
    if (page === 'mine' && role === 'resident' && memberId) return true;
    if (['approvals', 'accounts', 'settings'].indexOf(page) >= 0 && role === 'admin') return true;
    if (['fellow', 'fellowleave', 'fellowconsult', 'fellowreport', 'fellowscreen', 'svc'].indexOf(page) >= 0 && role === 'admin') return true;
    return false;
  }
  function refresh(mutator) {
    rev += 1;
    if (mutator) mutator(S.data);
    notify();
    S.reload('refresh');
  }
  const after = async (res, mutator) => { must(res); refresh(mutator); };
  S.saveMember = async (m) => after(await sb.from('members').upsert(memberToRow(m)), (d) => put(d.members, memberFromRow(memberToRow(m))));
  S.deleteMember = async (id) => after(await sb.from('members').delete().eq('id', id), (d) => drop(d.members, id));
  function stripRoleSvc(patch) {
    if (!patch || !patch.access || typeof patch.access !== 'object' || Array.isArray(patch.access)) return patch;
    const access = {};
    Object.keys(patch.access).forEach((role) => {
      const list = patch.access[role];
      access[role] = Array.isArray(list) ? list.filter((id) => id !== 'svc') : list;
    });
    return Object.assign({}, patch, { access });
  }
  const fellowLeaveFrom = (r) => ({ id: r.id, memberId: r.member_id || r.member_key || '', memberName: r.member_name || '', from: String(r.date_from || '').slice(0, 10), to: String(r.date_to || '').slice(0, 10), leaveType: r.leave_type || '', notes: r.notes || '' });
  const fellowLeaveTo = (r) => ({ id: r.id, member_id: r.memberId, date_from: r.from, date_to: r.to, leave_type: r.leaveType || '', notes: r.notes || '' });
  const fellowConsultFrom = (r) => ({ id: r.id, memberId: r.member_id || r.member_key || '', memberName: r.member_name || '', date: String(r.case_date || '').slice(0, 10), initials: r.initials || '', team: r.team || '', notes: r.notes || '' });
  const fellowConsultTo = (r) => ({ id: r.id, member_id: r.memberId, case_date: r.date, initials: r.initials || '', team: r.team || '', notes: r.notes || '' });
  const fellowReportFrom = (r) => ({ id: r.id, memberId: r.member_id || r.member_key || '', memberName: r.member_name || '', date: String(r.case_date || '').slice(0, 10), notes: r.notes || '' });
  const fellowReportTo = (r) => ({ id: r.id, member_id: r.memberId, case_date: r.date, notes: r.notes || '' });
  S.saveFellowLeave = async (r) => after(await sb.from('fellow_leave').upsert(fellowLeaveTo(r)), (d) => put(d.fellowLeave, fellowLeaveFrom(fellowLeaveTo(r))));
  S.deleteFellowLeave = async (id) => after(await sb.from('fellow_leave').delete().eq('id', id), (d) => drop(d.fellowLeave, id));
  S.saveFellowConsult = async (r) => after(await sb.from('fellow_consult').upsert(fellowConsultTo(r)), (d) => put(d.fellowConsult, fellowConsultFrom(fellowConsultTo(r))));
  S.deleteFellowConsult = async (id) => after(await sb.from('fellow_consult').delete().eq('id', id), (d) => drop(d.fellowConsult, id));
  S.saveFellowReport = async (r) => after(await sb.from('fellow_report').upsert(fellowReportTo(r)), (d) => put(d.fellowReport, fellowReportFrom(fellowReportTo(r))));
  S.deleteFellowReport = async (id) => after(await sb.from('fellow_report').delete().eq('id', id), (d) => drop(d.fellowReport, id));
  S.saveCfg = async (patch) => {
    const body = stripRoleSvc(patch);
    return after(await sb.from('config').upsert(Object.keys(body).map((key) => ({ key, value: body[key] }))), (d) => { Object.keys(body).forEach((k) => { d.cfg[k] = body[k]; }); });
  };
  S.savePeriod = async (p) => after(await sb.from('periods').upsert({ id: p.id, label: p.label || '', date_from: p.from, date_to: p.to || null, assign: p.assign || {}, closed: p.closed || [], note: p.note || null }), (d) => put(d.periods, { id: p.id, label: p.label || '', from: p.from, to: p.to || '', assign: p.assign || {}, closed: p.closed || [], note: p.note || '' }));
  S.deletePeriod = async (id) => after(await sb.from('periods').delete().eq('id', id), (d) => drop(d.periods, id));
  function clinicEditMessage(err) {
    const msg = String((err && err.message) || err || 'Could not save that change.');
    if (/clinic_edits_no_overlap|exclusion constraint/i.test(msg)) {
      return new Error('Those dates overlap another change for this clinic. Edit that one, or pick different dates.');
    }
    return err instanceof Error ? err : new Error(msg);
  }
  S.saveClinicEdit = async (row) => {
    const body = {
      id: row.id,
      clinic_key: row.clinicKey,
      date_from: row.from,
      date_to: row.to || null,
      state: row.state === 'open' ? 'open' : 'closed',
      reason: row.reason || null,
    };
    let res;
    try {
      res = await sb.from('clinic_edits').upsert(body);
      must(res);
    } catch (e) { throw clinicEditMessage(e); }
    return after({ data: res.data, error: null }, (d) => put(d.clinicEdits, clinicEditFrom(Object.assign({}, body, { created_at: row.at || '' }))));
  };
  S.deleteClinicEdit = async (id) => after(await sb.from('clinic_edits').delete().eq('id', id), (d) => drop(d.clinicEdits, id));
  function svcFromView(body) {
    const b = body || {};
    return {
      services: (b.services || []).map(svcServiceFrom),
      providers: (b.providers || []).map((r) => ({ serviceId: r.service_id, memberId: r.member_id })),
      sessions: (b.sessions || []).map((r) => ({ id: r.id, memberId: r.member_id, day: r.day, half: r.half, note: '' })),
      visits: (b.visits || []).map((r) => ({
        id: r.id, memberId: r.member_id || '', memberName: r.member_name || '', serviceId: r.service_id,
        providerId: r.provider_id || '', date: String(r.visit_date || '').slice(0, 10), half: r.half,
        clinic: r.excused_clinic, status: r.status || 'planned', note: '',
      })),
      people: (b.people || []).map((r) => ({
        id: r.id, name: r.name || '', grp: r.grp || '', level: r.level || '',
        sort: r.sort == null ? 50 : r.sort, phone: r.phone || '', email: r.email || '',
      })),
      onCall: (b.on_call || []).map((r) => ({ memberId: r.member_id || '', date: String(r.visit_date || '').slice(0, 10) })),
      clinics: (b.clinics || []).map((r) => ({ key: r.key || '', label: r.label || '' })),
      error: '',
    };
  }
  function svcServiceFrom(r) { return { id: r.id, name: r.name, sort: r.sort || 0, active: r.active !== false }; }
  function svcSessionFrom(r) { return { id: r.id, memberId: r.member_id, day: r.day, half: r.half, note: r.note || '' }; }
  function svcVisitFrom(r) { return { id: r.id, memberId: r.member_id || r.member_key || '', memberName: r.member_name || '', serviceId: r.service_id, providerId: r.provider_id || r.provider_key || '', providerName: r.provider_name || '', date: String(r.visit_date || '').slice(0, 10), half: r.half, clinic: r.excused_clinic, status: r.status || 'planned', note: r.note || '', at: r.created_at || '', updatedAt: r.updated_at || '' }; }
  const svcVisitRow = (v) => ({ id: v.id, member_id: v.memberId, service_id: v.serviceId, provider_id: v.providerId || null, visit_date: v.date, half: v.half, excused_clinic: v.clinic, status: v.status || 'planned', note: v.note || null });
  S.saveSvcVisit = async (v) => after(await sb.from('resident_service_visits').upsert(svcVisitRow(v)), (d) => { if (d.svc) put(d.svc.visits, svcVisitFrom(svcVisitRow(v))); });
  S.deleteSvcVisit = async (id) => after(await sb.from('resident_service_visits').delete().eq('id', id), (d) => { if (d.svc) drop(d.svc.visits, id); });
  S.saveSvcSession = async (x) => after(await sb.from('provider_sessions').upsert({ id: x.id, member_id: x.memberId, day: x.day, half: x.half, note: x.note || null }), (d) => { if (d.svc) put(d.svc.sessions, { id: x.id, memberId: x.memberId, day: x.day, half: x.half, note: x.note || '' }); });
  S.deleteSvcSession = async (id) => after(await sb.from('provider_sessions').delete().eq('id', id), (d) => { if (d.svc) drop(d.svc.sessions, id); });
  S.saveOncall = async (w) => after(await sb.from('oncall').upsert({ id: w.id, week_start: w.from, week_end: w.to, member_id: w.memberId || null, note: w.note || null }), (d) => put(d.oncall, { id: w.id, from: w.from, to: w.to, memberId: w.memberId || '', note: w.note || '' }));
  S.deleteOncall = async (id) => after(await sb.from('oncall').delete().eq('id', id), (d) => drop(d.oncall, id));
  S.savePres = async (p) => after(await sb.from('presentations').upsert({ id: p.id, date: p.date, kind: p.kind, member_id: p.memberId || null, topic: p.topic || null, note: p.note || null, start_time: p.startTime || null, end_time: p.endTime || null }), (d) => {
    const prev = (d.pres || []).find((x) => x.id === p.id) || {};
    put(d.pres, Object.assign({}, prev, { id: p.id, date: p.date, kind: p.kind, memberId: p.memberId || '', topic: p.topic || '', note: p.note || '', startTime: p.startTime || '', endTime: p.endTime || '' }));
  });
  S.deletePres = async (id) => after(await sb.from('presentations').delete().eq('id', id), (d) => drop(d.pres, id));
  S.swapPres = async (leftId, rightId, mode) => after(await sb.rpc('swap_monday_activities', {
    p_left: leftId, p_right: rightId, p_mode: mode === 'presenter' ? 'presenter' : 'slot',
  }), (d) => {
    const left = (d.pres || []).find((p) => p.id === leftId);
    const right = (d.pres || []).find((p) => p.id === rightId);
    if (!left || !right) return;
    if (mode === 'presenter') {
      const member = left.memberId;
      left.memberId = right.memberId;
      right.memberId = member;
      return;
    }
    const slot = { date: left.date, startTime: left.startTime, endTime: left.endTime };
    left.date = right.date;
    left.startTime = right.startTime;
    left.endTime = right.endTime;
    right.date = slot.date;
    right.startTime = slot.startTime;
    right.endTime = slot.endTime;
    const moveTopic = (row) => {
      if (!row || row.type !== 'topic') return;
      if (row.presId === left.id) row.date = left.date;
      else if (row.presId === right.id) row.date = right.date;
    };
    (d.rec || []).forEach(moveTopic);
    (d.subs || []).forEach(moveTopic);
  });
  S.saveRecord = async (r) => after(await sb.from('records').upsert({ id: r.id, type: r.type, member_id: r.memberId, data: dataOf(r), status: 'approved', decided_at: new Date().toISOString(), decided_by: session.user.id }), (d) => asApproved(d, r));
  S.saveRecords = async (rows) => {
    if (!rows.length) return;
    const now = new Date().toISOString();
    await after(await sb.from('records').upsert(rows.map((r) => ({ id: r.id, type: r.type, member_id: r.memberId, data: dataOf(r), status: 'approved', decided_at: now, decided_by: session.user.id }))), (d) => { rows.forEach((r) => asApproved(d, r)); });
  };
  S.deleteRecord = async (id) => after(await sb.from('records').delete().eq('id', id), (d) => { drop(d.rec, id); drop(d.subs, id); });
  function assignedFrom(row) {
    return {
      id: row.id, assigneeId: row.assigneeId, assignedBy: row.assignedBy || (session && session.user.id) || '',
      title: row.title, details: row.details || '', visibleFrom: row.visibleFrom, status: row.status || 'open',
      recipientDoneAt: row.recipientDoneAt || '', verifiedBy: row.verifiedBy || '', verifiedAt: row.verifiedAt || '',
    };
  }
  S.saveAssignedTask = async (row) => {
    const id = row.id || (window.crypto && crypto.randomUUID ? crypto.randomUUID() : ('task-' + Date.now().toString(16)));
    const body = {
      id, assignee_id: row.assigneeId, assigned_by: session.user.id, title: row.title,
      details: row.details || null, visible_from: row.visibleFrom, status: 'open',
    };
    await after(await sb.from('assigned_task').insert(body), (d) => {
      d.assignedTasks = d.assignedTasks || [];
      put(d.assignedTasks, assignedFrom({ id, assigneeId: row.assigneeId, assignedBy: session.user.id, title: row.title, details: row.details || '', visibleFrom: row.visibleFrom, status: 'open' }));
    });
  };
  S.updateAssignedTask = async (id, patch) => {
    const body = {};
    if (patch.title != null) body.title = patch.title;
    if (patch.details != null) body.details = patch.details;
    if (patch.visibleFrom != null) body.visible_from = patch.visibleFrom;
    await after(await sb.from('assigned_task').update(body).eq('id', id), (d) => {
      const cur = (d.assignedTasks || []).find((t) => t.id === id);
      if (cur) put(d.assignedTasks, Object.assign({}, cur, { title: patch.title != null ? patch.title : cur.title, details: patch.details != null ? patch.details : cur.details, visibleFrom: patch.visibleFrom || cur.visibleFrom }));
    });
  };
  S.markAssignedDone = async (id) => after(await sb.from('assigned_task').update({ status: 'awaiting_admin_verification' }).eq('id', id), (d) => {
    const cur = (d.assignedTasks || []).find((t) => t.id === id);
    if (cur) put(d.assignedTasks, Object.assign({}, cur, { status: 'awaiting_admin_verification' }));
  });
  S.completeAssignedTask = async (id) => after(await sb.from('assigned_task').update({ status: 'done' }).eq('id', id), (d) => {
    const cur = (d.assignedTasks || []).find((t) => t.id === id);
    if (cur) put(d.assignedTasks, Object.assign({}, cur, { status: 'done', verifiedBy: session.user.id }));
  });
  S.reopenAssignedTask = async (id) => after(await sb.from('assigned_task').update({ status: 'open' }).eq('id', id), (d) => {
    const cur = (d.assignedTasks || []).find((t) => t.id === id);
    if (cur) put(d.assignedTasks, Object.assign({}, cur, { status: 'open', verifiedBy: '', recipientDoneAt: '' }));
  });
  S.setLock = async (userId, locked) => after(await sb.rpc('admin_set_lock', { p_user: userId, p_locked: !!locked }), (d) => {
    const a = (d.accounts || []).find((x) => x.user_id === userId);
    if (a) a.locked = !!locked;
  });
  S.setAccount = async (userId, role, memberId) => after(await sb.rpc('admin_set_profile', { p_user: userId, p_role: role, p_member: memberId }), (d) => {
    const a = (d.accounts || []).find((x) => x.user_id === userId);
    if (!a) return;
    const was = a.role;
    a.role = role;
    a.member_id = memberId || null;
    if (was !== role) { a.access_add = []; a.access_remove = []; }
  });
  S.setAccess = async (userId, page, open) => after(await sb.rpc('admin_set_access', { p_user: userId, p_page: page, p_open: !!open }), (d) => {
    const a = (d.accounts || []).find((x) => x.user_id === userId);
    if (!a) return;
    const member = (d.members || []).find((m) => m.id === a.member_id);
    const ownPages = a.role !== 'admin' && member && Array.isArray(member.pages) ? member.pages : null;
    const has = window.PageAccess.grantHeld(a.role, ownPages, page, ownPages ? false : roleHasPage(a.role, a.member_id, page));
    let add = (a.access_add || []).filter((p) => p !== page);
    let rem = (a.access_remove || []).filter((p) => p !== page);
    if (open) { if (!has) add = add.concat([page]); }
    else if (has) rem = rem.concat([page]);
    a.access_add = add;
    a.access_remove = rem;
  });

  // ---------------------------------------------------------------- submissions
  S.submit = async (item) => after(await sb.from('records').insert({ id: item.id, type: item.type, member_id: item.memberId, data: dataOf(item), status: 'pending' }), (d) => put(d.subs, Object.assign({}, item, { status: 'pending', uid: session.user.id, at: new Date().toISOString() })));
  S.cancelSub = async (sub) => after(await sb.from('records').delete().eq('id', sub.id), (d) => drop(d.subs, sub.id));
  S.decide = async (sub, approve, note) => {
    if (approve && sub.type === 'topic') must(await sb.from('presentations').update({ topic: sub.topic }).eq('id', sub.presId));
    await after(await sb.from('records').update({ status: approve ? 'approved' : 'rejected', decided_at: new Date().toISOString(), decided_by: session.user.id, decision_note: note || null }).eq('id', sub.id), (d) => {
      if (approve && sub.type === 'topic') {
        const p = (d.pres || []).find((x) => x.id === sub.presId);
        if (p) p.topic = sub.topic;
      }
      const row = Object.assign({}, sub, { status: approve ? 'approved' : 'rejected', note: note || '', decidedAt: new Date().toISOString() });
      const i = d.subs.findIndex((s) => s.id === sub.id);
      if (i >= 0) d.subs[i] = row;
      if (approve) put(d.rec, row);
    });
  };

  // ---------------------------------------------------------------- slide files
  // Private bucket: the row keeps the path, and a short-lived signed link opens the file.
  const BUCKET = 'presentations';
  S.uploadPresFile = async (pres, file) => {
    const safe = String(file.name).replace(/[^\w.\- ]+/g, '_').slice(-80);
    const path = `${pres.id}/${Date.now()}-${safe}`;
    must(await sb.storage.from(BUCKET).upload(path, file, { contentType: file.type || 'application/octet-stream' }));
    try {
      must(await sb.rpc('pres_set_file', { p_id: pres.id, p_path: path, p_name: file.name }));
    } catch (e) {
      await sb.storage.from(BUCKET).remove([path]);
      throw e;
    }
    if (pres.filePath) await sb.storage.from(BUCKET).remove([pres.filePath]);
    refresh();
  };
  S.removePresFile = async (pres) => {
    must(await sb.rpc('pres_set_file', { p_id: pres.id, p_path: null, p_name: null }));
    if (pres.filePath) await sb.storage.from(BUCKET).remove([pres.filePath]);
    refresh();
  };
  S.presFileUrl = async (path) => {
    const d = must(await sb.storage.from(BUCKET).createSignedUrl(path, 120));
    return d.signedUrl;
  };

  const sendArgs = (a) => ({ p_member: a.member || null, p_scope: a.scope, p_from: a.from, p_to: a.to });
  S.schedulePreview = async (a) => must(await sb.rpc('schedule_send_preview', sendArgs(a)));
  S.scheduleSend = async (a) => must(await sb.rpc('schedule_send', Object.assign({ p_channel: a.channel, p_email: a.email || null }, sendArgs(a))));
  const svcSendArgs = (a) => ({ p_week: a.week, p_filter: a.filter || null });
  S.svcSendPreview = async (a) => must(await sb.rpc('service_visits_send_preview', svcSendArgs(a)));
  S.svcSend = async (a) => must(await sb.rpc('service_visits_send', Object.assign({ p_channel: a.channel, p_member: a.member || null, p_email: a.email || null }, svcSendArgs(a))));
  S.loadInbox = async () => (must(await sb.from('member_inbox').select('id, member_id, subject, body, sent_at, read_at')
    .order('sent_at', { ascending: false }).limit(50)) || []).map((r) => ({ id: r.id, memberId: r.member_id, subject: r.subject, body: r.body, sentAt: r.sent_at, readAt: r.read_at }));
  S.inboxMarkRead = async (id) => must(await sb.rpc('inbox_mark_read', { p_id: id }));
  const manualReminderArgs = (a) => ({
    p_pres_id: a.presId,
    p_presenter: !!a.presenter,
    p_supervisor: !!a.supervisor,
    p_residents: !!a.residents,
    p_consultants: !!a.consultants,
    p_everyone: !!a.everyone,
  });
  S.manualReminderPreview = async (a) => must(await sb.rpc('admin_manual_reminder_preview', manualReminderArgs(a)));
  S.manualReminderSend = async (a) => must(await sb.rpc('admin_manual_reminder_send', Object.assign({
    p_send_id: a.sendId, p_subject: a.subject, p_message: a.message, p_test_mode: !!a.testMode,
  }, manualReminderArgs(a))));
  S.manualReminderStatus = async (sendId) => must(await sb.rpc('admin_manual_reminder_status', { p_send_id: sendId }));

  S.saveFile = async (filename, text) => {
    const blob = new Blob([text], { type: filename.endsWith('.csv') ? 'text/csv;charset=utf-8' : 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
  };

  window.DeptApp.start(S);
})();
