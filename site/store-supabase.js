/* Data store for the standalone website (Supabase).
   Tables (see database/schema.sql): members, config, periods, oncall, presentations, records, profiles.
   Row-level security in the database decides what each role can read and write:
   admin = everything; resident = read approved data, add own pending records; viewer = read only;
   pending (new sign-ups) = nothing until the admin gives them a role. */
(function () {
  'use strict';
  const CFG = window.APP_CONFIG || {};
  const empty = () => ({ members: [], cfg: {}, periods: [], clinicEdits: [], oncall: [], pres: [], rec: [], subs: [], accounts: [], names: [], keptNames: {}, library: [], inref: [], intake: [], places: [], panel: [], panelGrants: [], reportReq: [], queries: [], waits: [], clinicReq: [], slackRoutes: [], slackStatus: {}, myCases: [], myTasks: [], assignedTasks: [], assignedError: '', resources: [], slots: [], fellowLeave: [], fellowConsult: [], fellowReport: [], fellowNames: [], fellowError: '', osce: { ready: true, settings: null, examinees: [], topics: [], stations: [], attempts: [], suggestions: [], error: '' }, soe: { ready: false, allow: false, stations: [], attempts: [], error: '' }, trainees: [], approvedLeave: [], reminderLog: [], reminderLogError: '', mcq: { ready: false, questions: [], attempts: [], reviews: [], examinees: [], error: '' } });
  const S = { kind: 'supabase', me: { ready: false, role: 'none' }, data: empty() };
  const bookBank = { ready: false, questions: [], attempts: [], error: '' };
  let bookOwner = '';
  function resetBooks() {
    bookBank.ready = false;
    bookBank.questions = [];
    bookBank.attempts = [];
    bookBank.error = '';
  }
  let sb = null;
  let notify = () => {};
  let hooks = {};
  let session = null;
  let rev = 0;
  let job = null;
  let again = false;
  let recovering = false;
  let heldReason = '';
  let quietRefresh = false;
  let backgroundLoad = false;
  let catalogPaint = false;
  let clockSkewMs = 0;
  const catalogCache = {};
  const catalogStats = {};
  S.osceHold = false;
  S.paintBackground = false;
  S.diagnostics = [];
  S.setQuietRefresh = (on) => { quietRefresh = !!on; };
  S.setCatalogPaint = (on) => { catalogPaint = !!on; };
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
  const recordFromRow = (r) => Object.assign({}, r.data || {}, { id: r.id, type: r.type, memberId: r.member_id || r.member_key || '', memberName: r.member_name || '', status: r.status, uid: r.submitted_by, at: r.submitted_at, decidedAt: r.decided_at, note: r.decision_note || '' });
  const RESERVED = ['id', 'type', 'memberId', 'memberName', 'status', 'uid', 'at', 'decidedAt', 'note'];
  const dataOf = (o) => { const d = Object.assign({}, o); RESERVED.forEach((k) => { delete d[k]; }); return d; };

  function clearOsceClientState() {
    try {
      const drop = [];
      for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i);
        if (key && key.indexOf('kkuh-osce-timer-explicit') === 0) drop.push(key);
      }
      drop.forEach((key) => localStorage.removeItem(key));
    } catch { /* storage blocked */ }
    try {
      const drop = [];
      for (let i = 0; i < sessionStorage.length; i++) {
        const key = sessionStorage.key(i);
        if (!key) continue;
        if (key === 'kkuh-reload-diag' || key.indexOf('osce-marks:') === 0 || key.indexOf('kkuh-osce-duration:') === 0) drop.push(key);
      }
      drop.forEach((key) => sessionStorage.removeItem(key));
    } catch { /* storage blocked */ }
    S.diagnostics = [];
    Object.keys(catalogCache).forEach((key) => { delete catalogCache[key]; });
  }
  function noteServerClock(iso) {
    const server = Date.parse(iso || '');
    if (!server) return;
    clockSkewMs = server - Date.now();
  }
  function catalogStat(table, kind) {
    if (table !== 'osce_topics' && table !== 'osce_stations' && table !== 'mcq_questions') return;
    if (!catalogStats[table]) catalogStats[table] = { full: 0, probe: 0 };
    catalogStats[table][kind] += 1;
  }
  function localStamp(rows) {
    let top = '';
    (rows || []).forEach((row) => {
      const stamp = String((row && (row.updated_at || row.created_at)) || '');
      if (stamp > top) top = stamp;
    });
    return { count: (rows || []).length, top };
  }
  function catalogMode(reason) {
    if (reason === 'interval' || reason === 'visible' || reason === 'refresh' || reason === 'coalesced') {
      return quietRefresh ? 'reuse' : 'check';
    }
    return 'force';
  }
  function durationPin(userId, stationId, sessionId) {
    const OC = window.OsceContent;
    const key = OC && OC.osceScopedKey ? OC.osceScopedKey('kkuh-osce-duration', userId, stationId, sessionId) : '';
    if (!key) return null;
    try {
      const parsed = JSON.parse(sessionStorage.getItem(key) || 'null');
      if (!parsed || typeof parsed !== 'object') return null;
      return { seconds: parsed.s, at: parsed.at || '' };
    } catch { return null; }
  }
  function noteReload(reason) {
    const row = { at: new Date().toISOString(), reason: String(reason || 'reload').slice(0, 40) };
    S.diagnostics.push(row);
    if (S.diagnostics.length > 30) S.diagnostics.shift();
    if (!session) return;
    try { sessionStorage.setItem('kkuh-reload-diag', JSON.stringify(S.diagnostics)); } catch { /* storage blocked */ }
  }
  function readyCatalog(osce) {
    return !!(osce && osce.ready && Array.isArray(osce.stations) && osce.stations.length);
  }
  function examSeconds(choice, settings, given) {
    const OC = window.OsceContent;
    if (OC && OC.stationExamSeconds) {
      return OC.stationExamSeconds({
        choiceGiven: !!given,
        choiceSeconds: choice,
        settingsSeconds: settings,
      });
    }
    const n = Number(choice);
    if (n >= 60 && n <= 180 * 60) return Math.round(n);
    const settingsSeconds = Number(settings);
    if (settingsSeconds >= 60 && settingsSeconds <= 180 * 60) return Math.round(settingsSeconds);
    return 900;
  }
  function settingsFrom(row) {
    if (!row) return null;
    return {
      id: row.id,
      prepSeconds: Number(row.default_prep_seconds) || 120,
      stationSeconds: Number(row.default_station_seconds) || 0,
      updatedAt: row.updated_at || '',
    };
  }

  async function fetchAll(table, order) {
    catalogStat(table, 'full');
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
  async function catalogRows(table, order, mode) {
    const cached = catalogCache[table];
    if (mode === 'reuse' && cached) return cached.rows;
    if ((mode === 'check' || mode === 'reuse') && cached) {
      catalogStat(table, 'probe');
      let top = '';
      try {
        const rows = must(await sb.from(table).select('updated_at').order('updated_at', { ascending: false }).limit(1)) || [];
        top = String((rows[0] && rows[0].updated_at) || '');
      } catch { top = ''; }
      if (!top || top === cached.top) return cached.rows;
    }
    const rows = await fetchAll(table, order);
    const stamp = localStamp(rows);
    catalogCache[table] = { rows, top: stamp.top, count: stamp.count };
    return rows;
  }

  // True when this account was given Service visits from the Access button.
  // The admin is handled separately. A role default and a saved member page
  // list do not grant it.
  function svcGranted(role, prof) {
    if (!prof || !role || role === 'admin' || role === 'pending' || role === 'trainee' || role === 'locked' || prof.locked) return false;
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

  async function load(reason) {
    const at = rev;
    const stale = () => at !== rev;
    if (!session) {
      S.me = { ready: true, role: 'signedout' };
      resetBooks();
      bookOwner = '';
      if (!stale()) S.data = empty();
      return stale() ? false : { applied: true, quiet: false };
    }
    const prof = must(await sb.from('profiles').select('*').eq('user_id', session.user.id).maybeSingle());
    if (stale()) return false;
    // A personal assistant ('pa') loads as 'admin' with me.pa set. The database
    // does the same in app_role(), and keeps the AI tools and the owner's account
    // away from it.
    const storedRole = (prof && prof.role) || 'pending';
    const role = storedRole === 'pa' ? 'admin' : storedRole;
    const keptOsce = S.me && S.me.uid === session.user.id ? { access: !!S.me.osceAccess, checked: !!S.me.osceChecked } : { access: false, checked: false };
    const keptSoe = S.me && S.me.uid === session.user.id ? { allow: !!S.me.soeAllow, checked: !!S.me.soeChecked } : { allow: false, checked: false };
    S.me = { ready: true, uid: session.user.id, email: session.user.email, role, pa: storedRole === 'pa', memberId: (prof && prof.member_id) || null, requested: (prof && prof.requested_member) || null, requestedAs: (prof && prof.requested_as) || null, accessAdd: (prof && prof.access_add) || [], accessRemove: (prof && prof.access_remove) || [], osceAccess: role === 'admin' || keptOsce.access, osceChecked: role === 'admin' || keptOsce.checked, soeAllow: keptSoe.allow, soeChecked: role === 'admin' || keptSoe.checked, mcqAccess: !!(prof && prof.has_mcq_access), slack: { status: prof && prof.slack_status, name: (prof && prof.slack_name) || '', email: (prof && prof.slack_email) || '', userId: (prof && prof.slack_user_id) || '' } };
    if (prof && prof.locked) {
      S.me.role = 'locked';
      resetBooks();
      bookOwner = '';
      if (!stale()) S.data = empty();
      return stale() ? false : { applied: true, quiet: false };
    }
    if (role === 'pending') {
      resetBooks();
      bookOwner = '';
      const d = empty();
      d.names = must(await sb.rpc('list_member_names')) || [];
      if (stale()) return false;
      S.data = d;
      return { applied: true, quiet: false };
    }
    const adminP = role === 'admin' ? fetchAll('profiles', 'created_at') : Promise.resolve(null);
    // Monthly CL Counts can be open when CL Round is not. The aggregate is empty
    // unless this account may see one of those pages, and it returns no case text.
    // A failed call must not stop the rest of the hub from loading.
    const countP = Promise.all([sb.rpc('cl_new_counts'), sb.rpc('cl_round_counts')]).catch((err) => {
      const error = { message: (err && err.message) || 'The monthly counts are not available.' };
      return [{ data: null, error }, { data: null, error }];
    });
    const [packed, adminRows, countRes, approvedLeave, clinicEditRows] = await Promise.all([
      Promise.all([
        fetchAll('members', 'sort'), fetchAll('config'), fetchAll('periods', 'date_from'), fetchAll('oncall', 'week_start'),
        fetchAll('presentations', 'date'), fetchAll('records', 'submitted_at'),
      ]),
      adminP,
      countP,
      loadApprovedLeave(),
      loadClinicEdits(),
    ]);
    if (stale()) return false;
    const [members, config, periods, oncall, pres, records] = packed;
    const d = empty();
    d.approvedLeave = approvedLeave;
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
    const mode = catalogMode(reason);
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
    return { applied: true, quiet: mode !== 'force' && quietRefresh };
  }
  function traineeFrom(row) {
    return {
      id: row.id,
      name: row.full_name || '',
      institution: row.institution || '',
      email: row.email || '',
      phone: row.phone || '',
      notes: row.notes || '',
      active: row.active !== false,
      userId: row.user_id || '',
    };
  }
  function mcqQuestionFrom(row) {
    return window.McqContent ? window.McqContent.fromDb(row) : row;
  }
  function mcqAttemptFrom(row) {
    return {
      id: row.id,
      examineeId: row.examinee_id,
      questionId: row.question_id,
      form: row.form_type,
      selected: row.selected_option_id || '',
      correct: !!row.is_correct,
      status: row.status,
      at: row.updated_at || '',
    };
  }
  function mcqReviewFrom(row) {
    return {
      id: row.id,
      questionId: row.question_id,
      form: row.form_type,
      examineeId: row.examinee_id || '',
      authorName: row.examinee_name || '',
      suggestedOption: row.suggested_option_id || '',
      suggestedText: row.suggested_answer_text || '',
      comment: row.comment || '',
      at: row.created_at || '',
    };
  }
  function bookQuestionFrom(row) {
    const options = Array.isArray(row.options) ? row.options : [];
    return {
      id: row.id,
      book: row.book,
      chapter: Number(row.chapter_number),
      title: row.chapter_title || '',
      number: Number(row.question_number),
      type: row.question_type,
      group: row.matching_group || '',
      directions: row.group_directions || '',
      stem: row.stem || '',
      options: options.map((opt) => ({ key: String(opt.key), text: opt.text == null ? '' : String(opt.text) })),
      answer: row.correct_answer || '',
      explanation: row.explanation || '',
      notes: row.notes || '',
      grade: row.grade_kind,
      pairs: Array.isArray(row.correct_pairs) ? row.correct_pairs : [],
      choices: Array.isArray(row.pair_choices) ? row.pair_choices : [],
      problem: row.problem || '',
    };
  }
  function alameeraAttemptFrom(row) {
    return {
      id: row.id,
      examineeId: row.examinee_id,
      questionId: row.question_id,
      batchId: row.batch_id || '',
      selected: row.selected_option_id || '',
      correct: !!row.is_correct,
      status: row.status,
      at: row.updated_at || '',
    };
  }
  function bookAttemptFrom(row) {
    return {
      id: row.id,
      examineeId: row.examinee_id,
      questionId: row.question_id,
      selected: row.selected_answer || '',
      correct: !!row.is_correct,
      status: row.status,
      at: row.updated_at || '',
    };
  }
  const backgroundReason = (reason) => reason === 'interval' || reason === 'visible' || reason === 'refresh' || reason === 'coalesced';
  // A paint that happens while a background refresh is still loading keeps the scroll, the focus and typed text.
  function notifyLoad() {
    if (backgroundLoad) S.paintBackground = true;
    notify();
  }
  function tell(opts) {
    if (!opts || !opts.notify) return;
    if (opts.notify === 'always' || catalogPaint) notifyLoad();
  }
  async function fillMcq(d, role, at, opts) {
    const options = opts || {};
    const stale = () => at !== rev || S.data !== d;
    try {
      let access = role === 'admin';
      if (!access) {
        const res = await sb.rpc('user_has_mcq_access');
        if (stale()) return;
        if (res.error) throw res.error;
        access = res.data === true;
      }
      S.me.mcqPage = access;
      if (role === 'trainee') S.me.mcqAccess = !!(S.me.mcqAccess || access);
      if (!access) {
        d.mcq = { ready: true, questions: [], attempts: [], reviews: [], examinees: [], error: '' };
        if (!stale()) tell(options);
        return;
      }
      const mode = options.mode || 'check';
      const packed = await Promise.all([
        catalogRows('mcq_questions', 'question_id', mode),
        fetchAll('mcq_examinee_attempts', 'updated_at'),
        fetchAll('mcq_peer_reviews', 'created_at'),
        fetchAll('osce_examinees', 'display_name'),
      ]);
      if (stale()) return;
      d.mcq = {
        ready: true,
        questions: packed[0].map(mcqQuestionFrom),
        attempts: packed[1].map(mcqAttemptFrom),
        reviews: packed[2].map(mcqReviewFrom),
        examinees: packed[3].map(osceExamineeFrom),
        error: '',
      };
      tell(options);
    } catch (e) {
      if (stale()) return;
      const prev = d.mcq && Array.isArray(d.mcq.questions) ? d.mcq : { questions: [], attempts: [], reviews: [], examinees: [] };
      d.mcq = {
        ready: true,
        questions: prev.questions || [],
        attempts: prev.attempts || [],
        reviews: prev.reviews || [],
        examinees: prev.examinees || [],
        error: e.message || String(e),
      };
      tell(options);
    }
  }
  async function ensureOsceCatalog(at) {
    let tries = 0;
    while (at === rev && tries < 4) {
      tries += 1;
      const d = S.data;
      const role = S.me && S.me.role;
      if (!d || !role || role === 'pending' || role === 'signedout' || role === 'locked') return;
      await fillOsce(d, role, at, { mode: 'force', notify: 'always' });
      if (at !== rev || S.data === d) return;
    }
  }
  function osceTopicFrom(r) {
    if (window.OsceContent) return window.OsceContent.fromDbTopic(r);
    return { id: r.id, slug: r.slug || '', title: r.title || '', description: r.description || '', sort: r.sort_order || 0, prefix: r.prefix || '' };
  }
  function osceStationFrom(r) {
    if (window.OsceContent) return window.OsceContent.fromDbStation(r);
    return {
      id: r.id, topicId: r.topic_id, stationCode: r.station_code || '', title: r.title || '', source: r.source === 'ai_bonus' ? 'ai_bonus' : 'original_file',
      instructions: r.examinee_instructions || '', guidance: r.examiner_guidance || '',
      questions: Array.isArray(r.questions_and_answers) ? r.questions_and_answers : [],
      checklist: Array.isArray(r.scoring_checklist) ? r.scoring_checklist : [],
      notes: typeof r.revision_notes === 'string' ? r.revision_notes : '',
      notesStructured: r.revision_notes_structured && typeof r.revision_notes_structured === 'object' ? r.revision_notes_structured : null,
      at: r.created_at || '',
    };
  }
  function osceExamineeFrom(r) {
    return { id: r.id, userId: r.user_id || '', displayName: r.display_name || '', email: r.email || '', hasOsceAccess: !!r.has_osce_access, at: r.created_at || '' };
  }
  function osceAttemptFrom(r) {
    return {
      id: r.id, examineeId: r.examinee_id, stationId: r.station_id, examinerId: r.examiner_user_id || '',
      total: Number(r.total_score), items: Array.isArray(r.item_scores) ? r.item_scores : [],
      notes: r.examiner_notes || '', at: r.completed_at || '',
    };
  }
  function osceSuggestionFrom(r) {
    return {
      id: r.id,
      stationId: r.station_id,
      targetType: r.target_type || '',
      targetId: r.target_id || '',
      examineeId: r.examinee_id || '',
      authorName: r.author_name || '',
      suggestedAnswer: r.suggested_answer || '',
      comment: r.comment || '',
      at: r.created_at || '',
    };
  }
  async function examineeRows(role) {
    const own = await fetchAll('osce_examinees', 'display_name');
    if (role === 'admin') return own;
    const choice = await sb.rpc('osce_examinee_choices');
    if (choice.error) throw choice.error;
    const byId = {};
    own.forEach((row) => { byId[row.id] = row; });
    (choice.data || []).forEach((row) => {
      if (!byId[row.id]) {
        byId[row.id] = { id: row.id, display_name: row.display_name, has_osce_access: row.has_osce_access, email: '', user_id: '' };
      }
    });
    return Object.keys(byId).map((id) => byId[id]);
  }
  function soeAllowFrom(rows) {
    const row = (rows || []).find((r) => r && r.key === 'soe_allow_osce_examinees');
    if (!row) return false;
    return row.value === true || row.value === 'true';
  }
  function soeAttemptFrom(r) {
    return {
      id: r.id,
      examineeId: r.examinee_id,
      examineeName: r.examinee_name || '',
      stationId: r.station_id || '',
      userId: r.user_id || '',
      questions: Array.isArray(r.questions) ? r.questions : [],
      at: r.completed_at || '',
    };
  }
  let soeStationCache = null;
  let soeStationNote = '';
  let soeStationError = '';
  let soeAttemptError = '';
  let soeStationFlight = null;
  function soePackFrom(base) {
    const stationMsg = soeStationCache ? soeStationNote : soeStationError;
    return {
      ready: !!(base && base.ready),
      allow: !!(base && base.allow),
      attempts: (base && base.attempts) || [],
      stations: soeStationCache || [],
      stationsLoaded: !!soeStationCache,
      stationsLoading: !!soeStationFlight,
      error: [stationMsg, soeAttemptError].filter(Boolean).join(' '),
    };
  }
  function publishSoeStations() {
    if (!S.data) return;
    const cur = S.data.soe || { ready: true, allow: !!(S.me && S.me.soeAllow), attempts: [] };
    S.data.soe = soePackFrom(cur);
    notify();
  }
  S.ensureSoeStations = function () {
    if (soeStationCache) {
      if (S.data) S.data.soe = soePackFrom(S.data.soe);
      return Promise.resolve(S.data && S.data.soe);
    }
    if (soeStationFlight) return soeStationFlight;
    soeStationError = '';
    soeStationFlight = (async () => {
      try {
        if (!window.SoeContent || !window.SoeContent.stationsFromRows) throw new Error('The SOE script did not load.');
        const rows = await fetchAll('soe_stations', 'sort');
        const loaded = window.SoeContent.stationsFromRows(rows);
        soeStationCache = loaded.stations || [];
        soeStationNote = (loaded.errors && loaded.errors.length) ? loaded.errors.join(' ') : '';
        soeStationError = '';
      } catch (e) {
        soeStationCache = null;
        soeStationNote = '';
        soeStationError = (e && e.message) || 'The SOE stations could not be loaded.';
      } finally {
        soeStationFlight = null;
      }
      publishSoeStations();
      return S.data && S.data.soe;
    })();
    if (S.data && S.data.soe) S.data.soe = soePackFrom(S.data.soe);
    return soeStationFlight;
  };
  async function fillSoe(d, role, at) {
    const stale = () => at !== rev || S.data !== d;
    const prev = d.soe && d.soe.ready ? d.soe : null;
    try {
      const settings = await fetchAll('app_settings', 'key');
      if (stale()) return;
      const allow = soeAllowFrom(settings);
      S.me.soeAllow = allow;
      S.me.soeChecked = true;
      let attempts = [];
      let error = '';
      if (role === 'admin' || allow) {
        if (stale()) return;
        try { attempts = (await fetchAll('soe_attempts', 'completed_at')).map(soeAttemptFrom); }
        catch (e) { error = e.message || String(e); }
      }
      if (stale()) return;
      soeAttemptError = error;
      const next = soePackFrom({ ready: true, allow, attempts });
      const changed = !prev || prev.allow !== allow || prev.error !== next.error || !!prev.stationsLoaded !== !!next.stationsLoaded || (prev.stations || []).length !== next.stations.length || (prev.attempts || []).length !== attempts.length || prev.ready !== true;
      d.soe = next;
      if (changed) notifyLoad();
    } catch (e) {
      console.error(e);
      if (stale()) return;
      S.me.soeChecked = true;
      S.me.soeAllow = prev ? !!prev.allow : false;
      soeAttemptError = e.message || String(e);
      d.soe = soePackFrom({
        ready: true,
        allow: prev ? !!prev.allow : false,
        attempts: prev ? (prev.attempts || []) : [],
      });
      notifyLoad();
    }
  }
  async function fillOsce(d, role, at, opts) {
    const options = Object.assign({ mode: 'check', notify: true }, opts || {});
    const stale = () => at !== rev || S.data !== d;
    try {
      let access = role === 'admin';
      if (!access) {
        const res = await sb.rpc('osce_has_access');
        if (stale()) return;
        if (res.error) throw res.error;
        access = res.data === true;
      }
      S.me.osceAccess = access;
      S.me.osceChecked = true;
      if (!access) {
        d.osce = { ready: true, settings: null, examinees: [], topics: [], stations: [], attempts: [], suggestions: [], suggestionsError: '', error: '' };
        if (!stale()) tell(options);
        return;
      }
      const delay = Number(window.__kkuhOsceDelayMs) || 0;
      if (delay > 0) await new Promise((r) => setTimeout(r, Math.min(delay, 20000)));
      if (stale()) return;
      const packed = await Promise.all([
        catalogRows('osce_topics', 'sort_order', options.mode),
        catalogRows('osce_stations', 'created_at', options.mode),
        fetchAll('osce_attempts', 'completed_at'),
        examineeRows(role),
        fetchAll('osce_settings', 'updated_at'),
      ]);
      if (stale()) return;
      const settings = packed[4][0];
      let suggestions = [];
      let suggestionsError = '';
      try { suggestions = (await fetchAll('osce_suggested_answers', 'created_at')).map(osceSuggestionFrom); }
      catch (err) { suggestions = []; suggestionsError = err.message || String(err); }
      if (stale()) return;
      d.osce = {
        ready: true,
        settings: settingsFrom(settings),
        examinees: packed[3].map(osceExamineeFrom),
        topics: packed[0].map(osceTopicFrom),
        stations: packed[1].map(osceStationFrom),
        attempts: packed[2].map(osceAttemptFrom),
        suggestions,
        suggestionsError,
        error: '',
      };
      tell(options);
    } catch (e) {
      console.error(e);
      if (stale()) return;
      S.me.osceChecked = true;
      const prev = d.osce && Array.isArray(d.osce.stations) && d.osce.stations.length ? d.osce : null;
      d.osce = {
        ready: true,
        settings: prev ? prev.settings : null,
        examinees: prev ? prev.examinees : [],
        topics: prev ? prev.topics : [],
        stations: prev ? prev.stations : [],
        attempts: prev ? prev.attempts : [],
        suggestions: prev ? prev.suggestions : [],
        suggestionsError: prev ? prev.suggestionsError || '' : '',
        error: e.message || String(e),
      };
      tell(options);
    }
  }
  // A save shows its own change at once. A refresh that started earlier must not paint over it.
  S.holdOsceCatalog = (on) => {
    const next = !!on;
    const was = !!S.osceHold;
    S.osceHold = next;
    if (was && !next && heldReason) {
      const reason = heldReason;
      heldReason = '';
      S.reload(reason);
    }
  };
  S.reload = (reason) => {
    const plan = window.OsceContent && window.OsceContent.reloadPlan
      ? window.OsceContent.reloadPlan(reason, !!S.osceHold)
      : { run: true, record: String(reason || 'reload').slice(0, 40) };
    noteReload(plan.record);
    if (!plan.run) {
      heldReason = String(plan.record || '').replace(/^held:/, '') || 'reload';
      return Promise.resolve();
    }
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
  // The Slack setup reads a locked secret. Ask for it only when that page is open.
  S.loadSlackSetup = async () => {
    if (!session || S.me.role !== 'admin') return;
    const [slackRes, hubRes] = await Promise.all([sb.rpc('slack_status'), sb.rpc('slack_hub_settings')]);
    if (!S.data) return;
    if (hubRes.error) {
      S.data.slackHub = null;
      S.data.slackHubError = /Could not find the function|does not exist/i.test(hubRes.error.message || '')
        ? 'Not set up yet. The Slack direct-message migration has not been applied.'
        : (hubRes.error.message || 'Not available.');
    } else { S.data.slackHub = hubRes.data || {}; S.data.slackHubError = ''; }
    if (!slackRes.error) S.data.slackStatus = slackRes.data || {};
    notify();
  };
  S.slackHubSettings = async () => must(await sb.rpc('slack_hub_settings'));
  S.saveSlackHubSettings = async (value) => {
    must(await sb.rpc('slack_hub_settings_save', { p: value }));
    if (S.data) S.data.slackHub = must(await sb.rpc('slack_hub_settings'));
    notify();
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

  const SLACK_STATE = 'kkuhcap.slackstate';
  const SLACK_CODE = 'kkuhcap.slackcode';
  // The server puts the same random value in state and in the OpenID nonce.
  // This browser keeps that value only for the tab that started Connect.
  function slackStateOk(state) {
    return /^[0-9a-f]{32}$/.test(state || '');
  }
  S.start = async (cb, h) => {
    notify = cb; hooks = h || {};
    const slackQ = new URLSearchParams(location.search);
    const backState = slackQ.get('state') || '';
    const backCode = slackQ.get('code') || '';
    let expected = '';
    try { expected = sessionStorage.getItem(SLACK_STATE) || ''; } catch { expected = ''; }
    // Only the return from the Connect this tab started is ours. Anything else,
    // including another Slack-looking state or a sign-in code, stays in the address bar.
    if (slackStateOk(expected) && backState === expected) {
      try { sessionStorage.removeItem(SLACK_STATE); } catch { /* ignore */ }
      if (backCode) {
        try { sessionStorage.setItem(SLACK_CODE, backCode); } catch { /* storage blocked */ }
      }
      history.replaceState(null, '', location.pathname + location.hash);
    }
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
      const plan = window.OsceContent && window.OsceContent.authReloadPlan
        ? window.OsceContent.authReloadPlan(event, before, next)
        : { reload: next !== before, reason: 'auth' };
      if (!plan.reload) return;
      if (next !== before) clearOsceClientState();
      S.reload('auth');
    });
    if (fromResetLink) history.replaceState(null, '', location.pathname);
    if (!(fromResetLink && session && askForNewPassword())) await S.reload('start');
    finishSlack();
    setInterval(() => { if (session && !recovering && document.visibilityState === 'visible') S.reload('interval'); }, 60000);
    document.addEventListener('visibilitychange', () => { if (session && !recovering && document.visibilityState === 'visible') S.reload('visible'); });
    window.addEventListener('pageshow', (ev) => {
      let nav = 'unknown';
      try {
        const entry = performance.getEntriesByType('navigation')[0];
        if (entry && entry.type) nav = String(entry.type).slice(0, 20);
      } catch { /* performance API missing */ }
      noteReload(ev.persisted ? 'pageshow-bfcache' : ('pageshow-' + nav));
    });
  };

  // ---------------------------------------------------------------- auth
  S.signIn = async (email, password) => { must(await sb.auth.signInWithPassword({ email, password })); };
  S.signUp = async (email, password) => {
    const data = must(await sb.auth.signUp({ email, password }));
    if (!data.session) throw new Error('Account created. Check your email to confirm it, then sign in.');
  };
  S.signOut = async () => {
    must(await sb.auth.signOut());
    session = null;
    clearOsceClientState();
    await S.reload('signout');
  };
  S.deleteAccount = async (userId) => {
    must(await sb.rpc('delete_account', { target: userId }));
    if (session && session.user && session.user.id === userId) {
      try { await sb.auth.signOut(); } catch (e) { /* the sign-in is already gone */ }
      session = null;
      clearOsceClientState();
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
  // Mirrors the database page list so Add and Remove can update the screen before the refresh returns.
  function roleHasPage(role, memberId, page) {
    if (!role || role === 'pending' || !page) return false;
    if (page === 'svc') return false;
    if (role === 'trainee') return page === 'osce' || page === 'results' || page === 'mcq';
    if (page === 'home') return true;
    const access = (S.data.cfg || {}).access;
    if (access && Object.prototype.hasOwnProperty.call(access, role)) {
      const list = Array.isArray(access[role]) ? access[role] : [];
      const adminOnly = ['approvals', 'mail', 'accounts', 'settings', 'mylog', 'mytask', 'resources'];
      let ok = list.indexOf(page) >= 0;
      if (role !== 'admin' && adminOnly.indexOf(page) >= 0) ok = false;
      if (page === 'mine' && !(role === 'resident' && memberId)) ok = false;
      if (page === 'queries' && !(role === 'admin' || memberId)) ok = false;
      if (page === 'panel' && !(role === 'admin' || role === 'consultant' || role === 'cliniccoord' || ((role === 'fellow' || role === 'resident') && memberId))) ok = false;
      if (ok) return true;
      if (page === 'refill' && role === 'fellow') {
        const named = (S.data.members || []).find((x) => x.id === memberId);
        return !!(named && (named.id === 'f_alahmadi' || /alameera/i.test(named.name || '')));
      }
      return false;
    }
    const lim = {
      rotresident: ['schedule', 'pres', 'files', 'places', 'slack', 'queries'],
      rotfellow: ['schedule', 'pres', 'files', 'places', 'slack', 'queries'],
      allied: ['schedule', 'pres', 'files', 'inref', 'waits', 'queries', 'places', 'slack'],
      cliniccoord: ['schedule', 'oncall', 'cl', 'files', 'inref', 'intake', 'waits', 'queries', 'panel', 'places', 'slack', 'refill'],
      rescoord: ['schedule', 'pres', 'oncall', 'leave', 'files', 'queries', 'places', 'slack'],
      nurse: ['schedule', 'nurse', 'refill'],
      chief: ['schedule', 'pres'],
    };
    if (lim[role]) return lim[role].indexOf(page) >= 0;
    if (['viewer', 'resident', 'admin', 'fellow', 'consultant'].indexOf(role) < 0) return false;
    const base = ['schedule', 'pres', 'oncall', 'leave', 'excuse', 'cases', 'cl', 'clinicnew', 'consults', 'reports', 'cosign', 'inref', 'waits', 'files', 'places', 'slack', 'people', 'rosters'];
    if (base.indexOf(page) >= 0) return true;
    if (page === 'intake' && (role === 'admin' || role === 'consultant')) return true;
    if (page === 'panel' && (role === 'admin' || role === 'consultant' || ((role === 'fellow' || role === 'resident') && memberId))) return true;
    if (page === 'queries' && (role === 'admin' || memberId)) return true;
    if (page === 'mine' && role === 'resident' && memberId) return true;
    if (page === 'refill' && (role === 'admin' || role === 'consultant')) return true;
    if (page === 'nurse' && role === 'admin') return true;
    if (['approvals', 'mail', 'accounts', 'settings', 'mylog', 'mytask', 'resources', 'slots'].indexOf(page) >= 0 && role === 'admin') return true;
    if (['fellow', 'fellowleave', 'fellowconsult', 'fellowreport', 'fellowscreen'].indexOf(page) >= 0 && role === 'admin') return true;
    if (page === 'refill' && role === 'fellow') {
      const m = (S.data.members || []).find((x) => x.id === memberId);
      return !!(m && (m.id === 'f_alahmadi' || /alameera/i.test(m.name || '')));
    }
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
  const fellowConsultFrom = (r) => ({ id: r.id, memberId: r.member_id || r.member_key || '', memberName: r.member_name || '', date: String(r.case_date || '').slice(0, 10), initials: r.initials || '', mrn3: r.mrn3 || '', team: r.team || '', notes: r.notes || '' });
  const fellowConsultTo = (r) => ({ id: r.id, member_id: r.memberId, case_date: r.date, initials: r.initials || '', mrn3: r.mrn3 || '', team: r.team || '', notes: r.notes || '' });
  const fellowReportFrom = (r) => ({ id: r.id, memberId: r.member_id || r.member_key || '', memberName: r.member_name || '', date: String(r.case_date || '').slice(0, 10), mrn: r.mrn || '', notes: r.notes || '' });
  const fellowReportTo = (r) => ({ id: r.id, member_id: r.memberId, case_date: r.date, mrn: r.mrn || '', notes: r.notes || '' });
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
  S.saveMyCase = async (row) => after(await sb.from('admin_case').upsert({
    id: row.id, patient_name: row.patientName, mrn: row.mrn, dx: row.dx || null, clinic: row.clinic || null, seen_on: row.date,
  }), (d) => put(d.myCases, { id: row.id, patientName: row.patientName, mrn: row.mrn, dx: row.dx || '', clinic: row.clinic || '', date: row.date }));
  S.deleteMyCase = async (id) => after(await sb.from('admin_case').delete().eq('id', id), (d) => drop(d.myCases, id));
  S.saveMyTask = async (row) => after(await sb.from('admin_task').upsert({
    id: row.id, task_on: row.date, clinic: row.clinic || null, patient_name: row.patientName, mrn: row.mrn, comment: row.comment || '', status: row.status || 'pending',
  }), (d) => put(d.myTasks, { id: row.id, date: row.date, clinic: row.clinic || '', patientName: row.patientName, mrn: row.mrn, comment: row.comment || '', status: row.status || 'pending' }));
  S.deleteMyTask = async (id) => after(await sb.from('admin_task').delete().eq('id', id), (d) => drop(d.myTasks, id));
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
  S.bookSlot = async (row) => after(await sb.from('clinic_slot').insert({
    id: row.id, clinic_key: row.clinic, slot_date: row.date, kind: row.kind, slot_no: row.no,
    booked_by: session.user.id, approver: row.kind === 'extra' ? row.approver : null,
  }), (d) => put(d.slots, { id: row.id, clinic: row.clinic, date: row.date, kind: row.kind, no: row.no, by: session.user.id, approver: row.kind === 'extra' ? row.approver : '' }));
  S.clearSlot = async (id) => after(await sb.from('clinic_slot').delete().eq('id', id), (d) => drop(d.slots, id));
  S.setAccount = async (userId, role, memberId) => after(await sb.rpc('admin_set_profile', { p_user: userId, p_role: role, p_member: memberId }), (d) => {
    const a = (d.accounts || []).find((x) => x.user_id === userId);
    if (!a) return;
    const was = a.role;
    a.role = role;
    a.member_id = role === 'trainee' ? null : (memberId || null);
    if (was !== role) { a.access_add = []; a.access_remove = []; }
    if (role === 'trainee' && was !== 'trainee') a.has_mcq_access = true;
  });
  S.setTraineeAccess = async (userId, osce, mcq) => after(await sb.rpc('admin_set_trainee_access', { p_user: userId, p_osce: !!osce, p_mcq: !!mcq }), (d) => {
    const a = (d.accounts || []).find((x) => x.user_id === userId);
    if (a) a.has_mcq_access = !!mcq;
    const ex = d.osce && (d.osce.examinees || []).find((e) => e.userId === userId);
    if (ex) ex.hasOsceAccess = !!osce;
  });
  S.saveTrainee = async (row) => {
    must(await sb.rpc('admin_save_trainee', {
      p_id: row.id || null,
      p_name: row.name,
      p_institution: row.institution || '',
      p_email: row.email || '',
      p_phone: row.phone || '',
      p_notes: row.notes || '',
      p_active: row.active !== false,
    }));
    await S.reload();
  };
  S.deleteTrainee = async (id) => { must(await sb.rpc('admin_delete_trainee', { p_id: id })); await S.reload(); };
  S.linkTrainee = async (userId, traineeId) => { must(await sb.rpc('admin_link_trainee', { p_user: userId, p_id: traineeId })); await S.reload(); };
  S.unlinkTrainee = async (id) => { must(await sb.rpc('admin_unlink_trainee', { p_id: id })); await S.reload(); };
  S.setAccess = async (userId, page, open) => after(await sb.rpc('admin_set_access', { p_user: userId, p_page: page, p_open: !!open }), (d) => {
    const a = (d.accounts || []).find((x) => x.user_id === userId);
    if (!a) return;
    let key = page;
    if (key === 'book-red' || key === 'book-dsm' || key === 'book-dulcan') key = 'mcq';
    const member = (d.members || []).find((m) => m.id === a.member_id);
    const ownPages = a.role !== 'admin' && a.role !== 'pa' && member && Array.isArray(member.pages) ? member.pages : null;
    const alameera = key === 'refill' && !!(member && (member.id === 'f_alahmadi' || /alameera/i.test(member.name || '')));
    const pageRole = a.role === 'pa' ? 'admin' : a.role;
    const has = window.PageAccess.grantHeld(pageRole, ownPages, key, ownPages ? false : roleHasPage(pageRole, a.member_id, key), alameera);
    let add = (a.access_add || []).filter((p) => p !== key);
    let rem = (a.access_remove || []).filter((p) => p !== key);
    if (open) { if (!has) add = add.concat([key]); }
    else if (has) rem = rem.concat([key]);
    a.access_add = add;
    a.access_remove = rem;
  });
  S.addClinicReq = async (v) => after(await sb.from('clinic_req').insert({
    id: v.id || (crypto.randomUUID ? crypto.randomUUID() : String(Date.now())),
    source: 'nurse', kind: v.kind, target: v.target, initials: v.initials, mrn: v.mrn,
    comment: v.comment || null, clinic: v.clinic || null, to_id: v.toId || null, status: 'open',
    submitted_by: session.user.id,
  }));
  S.redirectClinicReq = async (id, clinic, memberId) => after(await sb.rpc('redirect_clinic_req', { p_id: id, p_clinic: clinic || '', p_member: memberId || '' }));
  S.doneClinicReq = async (id) => after(await sb.rpc('done_clinic_req', { p_id: id }));
  S.deleteClinicReq = async (id) => after(await sb.from('clinic_req').delete().eq('id', id));

  // ---------------------------------------------------------------- submissions
  S.submit = async (item) => after(await sb.from('records').insert({ id: item.id, type: item.type, member_id: item.memberId, data: dataOf(item), status: 'pending' }), (d) => put(d.subs, Object.assign({}, item, { status: 'pending', uid: session.user.id, at: new Date().toISOString() })));
  S.cancelSub = async (sub) => after(await sb.from('records').delete().eq('id', sub.id), (d) => drop(d.subs, sub.id));
  S.cosignDecide = async (sub, approve, note) => after(await sb.rpc('cosign_decide', { p_id: sub.id, p_approve: !!approve, p_note: note || '' }), (d) => {
    const row = Object.assign({}, sub, { status: approve ? 'approved' : 'rejected', note: note || '' });
    const i = d.subs.findIndex((s) => s.id === sub.id);
    if (i >= 0) d.subs[i] = row;
    if (approve) put(d.rec, row);
  });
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

  // shared files: private bucket, hidden from other people until the admin approves the row
  const LIB = 'library';
  S.addLibrary = async (item, file) => {
    const id = item.id;
    const safe = String(file.name).replace(/[^\w.\- ]+/g, '_').slice(-80);
    const path = `${id}/${Date.now()}-${safe}`;
    const admin = S.me.role === 'admin';
    must(await sb.storage.from(LIB).upload(path, file, { contentType: file.type || 'application/octet-stream' }));
    try {
      must(await sb.from('library').insert({
        id, title: item.title, kind: item.kind, kind_note: item.kindNote || null,
        file_path: path, file_name: file.name,
        status: admin ? 'approved' : 'pending',
        submitted_by: session.user.id,
        member_id: S.me.memberId || null,
        submitted_at: new Date().toISOString(),
        decided_at: admin ? new Date().toISOString() : null,
        decided_by: admin ? session.user.id : null,
      }));
    } catch (e) {
      await sb.storage.from(LIB).remove([path]);
      throw e;
    }
    refresh();
  };
  S.decideLibrary = async (id, approve) => after(await sb.from('library').update({
    status: approve ? 'approved' : 'rejected', decided_at: new Date().toISOString(), decided_by: session.user.id,
  }).eq('id', id));
  S.deleteLibrary = async (row) => {
    must(await sb.from('library').delete().eq('id', row.id));
    if (row.filePath) await sb.storage.from(LIB).remove([row.filePath]);
    refresh();
  };
  S.libraryFileUrl = async (path) => {
    const d = must(await sb.storage.from(LIB).createSignedUrl(path, 120));
    return d.signedUrl;
  };
  S.sendMessage = async (subject, body, emails) => must(await sb.rpc('admin_send_message', {
    p_subject: subject, p_body: body, p_emails: emails,
  }));
  // Schedule send and the member inbox (Supabase only; read on demand, not in the 60 s reload).
  const sendArgs = (a) => ({ p_member: a.member || null, p_scope: a.scope, p_from: a.from, p_to: a.to });
  S.schedulePreview = async (a) => must(await sb.rpc('schedule_send_preview', sendArgs(a)));
  S.scheduleSend = async (a) => must(await sb.rpc('schedule_send', Object.assign({ p_channel: a.channel, p_email: a.email || null }, sendArgs(a))));
  // Service visits send (admin only). Same inbox and log as the clinic schedule send.
  const svcSendArgs = (a) => ({ p_week: a.week, p_filter: a.filter || null });
  S.svcSendPreview = async (a) => must(await sb.rpc('service_visits_send_preview', svcSendArgs(a)));
  S.svcSend = async (a) => must(await sb.rpc('service_visits_send', Object.assign({ p_channel: a.channel, p_member: a.member || null, p_email: a.email || null }, svcSendArgs(a))));
  S.loadInbox = async () => (must(await sb.from('member_inbox').select('id, member_id, subject, body, sent_at, read_at')
    .order('sent_at', { ascending: false }).limit(50)) || []).map((r) => ({ id: r.id, memberId: r.member_id, subject: r.subject, body: r.body, sentAt: r.sent_at, readAt: r.read_at }));
  S.inboxMarkRead = async (id) => must(await sb.rpc('inbox_mark_read', { p_id: id }));
  // AI assistant (admin only; site/ai-settings.js). Loaded on demand, not in the 60-second reload.
  S.loadAi = async () => {
    const settings = must(await sb.rpc('ai_settings_get'));
    const today = must(await sb.rpc('ai_usage_today'));
    const rules = must(await sb.from('schedule_rules').select('key, value, label, kind, updated_at').order('kind').order('key'));
    const usage = must(await sb.from('ai_usage_log').select('at, task, page, provider, model, tokens_in, tokens_out, cost_usd, duration_ms, status, error').order('at', { ascending: false }).limit(20));
    return { settings, today, rules: rules || [], usage: usage || [] };
  };
  S.saveAiSettings = async (value) => must(await sb.rpc('ai_settings_save', { p_value: value }));
  S.saveScheduleRule = async (key, value) => must(await sb.rpc('schedule_rule_save', { p_key: key, p_value: value }));
  const aiProp = (r) => ({ id: r.id, createdAt: r.created_at, task: r.task, page: r.page, status: r.status, proposal: r.proposal, checkResult: r.check_result });
  S.aiProposals = async () => (must(await sb.from('ai_proposals').select('id, created_at, task, page, status, proposal, check_result').order('created_at', { ascending: false }).limit(15)) || []).map(aiProp);
  S.aiProposal = async (id) => aiProp(must(await sb.from('ai_proposals').select('id, created_at, task, page, status, proposal, check_result').eq('id', id).single()));
  S.aiCheckProposal = async (id, accepted) => must(await sb.rpc('ai_proposal_check', { p_id: id, p_accepted: accepted }));
  S.aiApplyProposal = async (id, accepted) => { const r = must(await sb.rpc('ai_proposal_apply', { p_id: id, p_accepted: accepted })); await S.reload('ai-apply'); return r; };
  S.aiUndoProposal = async (id) => { const r = must(await sb.rpc('ai_proposal_undo', { p_id: id })); await S.reload('ai-undo'); return r; };
  S.aiRejectProposal = async (id, note) => must(await sb.rpc('ai_proposal_reject', { p_id: id, p_note: note || '' }));
  S.aiCall = async (task, page, input) => {
    if (S.me && S.me.pa) throw new Error('The AI tools stay with the owner account.');
    const res = await sb.functions.invoke('ai-assistant', { body: { task, page, input } });
    if (res.error) {
      let msg = res.error.message || 'The AI request failed.';
      try { const j = await res.error.context.json(); if (j && j.error) msg = j.error; } catch (e) { /* keep the generic message */ }
      throw new Error(msg);
    }
    return res.data;
  };

  const textOrNull = (v) => { const s = String(v || '').trim(); return s || null; };
  S.addInref = async (items) => after(await sb.from('inref').insert([].concat(items).map((item) => ({
    id: item.id, initials: item.initials, mrn: item.mrn, services: item.services, service: item.service || (item.services || [])[0],
    brief: item.brief, provider_id: item.providerId || null, clinic: item.clinic || null, status: 'pending',
    submitted_by: session.user.id, member_id: S.me.memberId || null, submitted_at: new Date().toISOString(),
  }))));
  S.decideInref = async (id, accept, note) => { must(await sb.rpc('decide_inref', { p_id: id, p_accept: !!accept, p_note: note || '' })); refresh(); };
  S.deleteInref = async (id) => after(await sb.from('inref').delete().eq('id', id));
  S.addIntake = async (v) => after(await sb.from('intake').insert({
    id: v.id || (crypto.randomUUID ? crypto.randomUUID() : String(Date.now())),
    first_name: v.firstName, family_name: v.familyName, mrn: v.mrn, age: v.age, grade: textOrNull(v.grade),
    where_live: v.whereLive === 'outside' ? 'outside' : 'riyadh', reason: v.reason, brief: textOrNull(v.brief),
    from_dept: textOrNull(v.fromDept), filled_by: v.filledBy, phone: v.phone,
    status: 'accepted', source: 'coordinator', submitted_by: session.user.id,
    decision_note: 'Added directly on the hub', decided_at: new Date().toISOString(), decided_by: session.user.id,
  }));
  S.decideIntake = async (id, accept, note) => { must(await sb.rpc('decide_intake', { p_id: id, p_accept: !!accept, p_note: note || '' })); refresh(); };
  S.deleteIntake = async (id) => after(await sb.from('intake').delete().eq('id', id));
  S.addPlace = async (v) => after(await sb.from('places').insert({
    id: v.id || (crypto.randomUUID ? crypto.randomUUID() : String(Date.now())),
    center: v.center, location: textOrNull(v.location), phone: textOrNull(v.phone),
    activity: v.activity, extra: textOrNull(v.extra), hidden: false,
  }));
  S.deletePlace = async (id) => after(await sb.from('places').delete().eq('id', id));
  // Family resources: page-view counts (public form and directory) and suggestions, last 30 days. Admin only.
  S.resourceStats = async () => must(await sb.rpc('page_views_summary', { p_days: 30 }));
  S.deleteResource = async (batchId) => after(await sb.from('family_resource').delete().eq('batch_id', batchId), (d) => {
    d.resources = (d.resources || []).filter((r) => r.batchId !== batchId);
  });
  S.addQuery = async (v) => after(await sb.from('queries').insert({
    id: v.id, to_id: v.toId, subject: v.subject, body: v.body, status: 'open',
    submitted_by: session.user.id, member_id: S.me.memberId, submitted_at: new Date().toISOString(),
  }));
  S.answerQuery = async (id, reply) => { must(await sb.rpc('answer_query', { p_id: id, p_reply: reply })); refresh(); };
  S.deleteQuery = async (id) => after(await sb.from('queries').delete().eq('id', id));
  S.saveWait = async (kind, ref, waitText, nextDate) => {
    must(await sb.rpc('save_wait', { p_kind: kind, p_ref: ref, p_wait: waitText || '', p_date: nextDate || null }));
    refresh();
  };
  S.addPanel = async (v) => {
    const mine = S.me.memberId;
    const direct = S.me.role === 'admin' || (S.me.role === 'consultant' && v.consultantId === mine);
    const now = new Date().toISOString();
    return after(await sb.from('panel').insert({
      id: v.id || (crypto.randomUUID ? crypto.randomUUID() : String(Date.now())),
      first_name: v.firstName, family_initial: v.familyInitial, mrn: v.mrn, assessment: v.assessment,
      consultant_id: v.consultantId, points: textOrNull(v.points), short_plan: textOrNull(v.shortPlan),
      long_plan: textOrNull(v.longPlan), phone1: textOrNull(v.phone1), phone2: textOrNull(v.phone2),
      status: direct ? 'approved' : 'pending',
      decision_note: direct ? (S.me.role === 'admin' ? 'Added by the admin' : 'Added by the consultant') : null,
      submitted_by: session.user.id, member_id: mine, submitted_at: now,
      decided_by: direct ? session.user.id : null, decided_at: direct ? now : null,
    }));
  };
  S.savePanel = async (v) => { must(await sb.rpc('save_panel', {
    p_id: v.id, p_first: v.firstName, p_initial: v.familyInitial, p_mrn: v.mrn, p_assessment: v.assessment,
    p_points: v.points || '', p_short: v.shortPlan || '', p_long: v.longPlan || '', p_phone1: v.phone1 || '', p_phone2: v.phone2 || '',
  })); refresh(); };
  S.decidePanel = async (id, accept, note) => { must(await sb.rpc('decide_panel', { p_id: id, p_accept: !!accept, p_note: note || '' })); refresh(); };
  S.deletePanel = async (id) => after(await sb.from('panel').delete().eq('id', id));
  S.grantPanel = async (id, memberId) => { must(await sb.rpc('grant_panel', { p_id: id, p_member: memberId })); refresh(); };
  S.revokePanel = async (id) => after(await sb.from('panel_grant').delete().eq('id', id));
  const REPORTS = 'reports';
  S.addReportReq = async (item, file) => {
    let path = null;
    if (file) {
      const safe = String(file.name).replace(/[^\w.\- ]+/g, '_').slice(-80);
      path = `${item.id}/${Date.now()}-${safe}`;
      must(await sb.storage.from(REPORTS).upload(path, file, { contentType: file.type || 'application/octet-stream' }));
    }
    try {
      must(await sb.from('report_req').insert({
        id: item.id, initials: item.initials || null, mrn: item.mrn || null, lang: item.lang || null, details: textOrNull(item.details),
        member_id: item.memberId, status: 'assigned', assigned_on: item.assignedOn || null,
        file_path: path, file_name: file ? file.name : null,
        submitted_by: session.user.id, submitted_at: new Date().toISOString(),
      }));
    } catch (e) {
      if (path) await sb.storage.from(REPORTS).remove([path]);
      throw e;
    }
    refresh();
  };
  S.markReportDone = async (row, file) => {
    let path = null;
    if (file) {
      const safe = String(file.name).replace(/[^\w.\- ]+/g, '_').slice(-80);
      path = `${row.id}/${Date.now()}-${safe}`;
      must(await sb.storage.from(REPORTS).upload(path, file, { contentType: file.type || 'application/octet-stream' }));
    }
    const res = await sb.rpc('report_mark_done', { p_id: row.id, p_path: path, p_name: file ? file.name : null });
    if (res.error) {
      if (path) await sb.storage.from(REPORTS).remove([path]);
      must(res);
    }
    if (path && row.filePath) await sb.storage.from(REPORTS).remove([row.filePath]);
    refresh();
  };
  S.decideReport = async (id, approve, note) => {
    must(await sb.rpc('report_decide', { p_id: id, p_accept: !!approve, p_note: note || '' }));
    refresh();
  };
  S.deleteReportReq = async (row) => {
    must(await sb.from('report_req').delete().eq('id', row.id));
    if (row.filePath) await sb.storage.from(REPORTS).remove([row.filePath]);
    refresh();
  };
  S.reportFileUrl = async (path) => {
    const d = must(await sb.storage.from(REPORTS).createSignedUrl(path, 120));
    return d.signedUrl;
  };
  S.slackRequest = async (email) => { must(await sb.rpc('slack_request', { p_email: email })); refresh(); };
  S.slackDisconnect = async (userId) => { must(await sb.rpc('slack_disconnect', { p_user: userId || null })); refresh(); };
  S.slackDecide = async (userId, approve) => {
    must(await sb.rpc('slack_decide', { p_user: userId, p_approve: !!approve }));
    if (approve) {
      for (let i = 0; i < 8; i++) {
        const res = await sb.rpc('slack_collect');
        if (res.error || !res.data || res.data.state !== 'wait') break;
        await new Promise((r) => setTimeout(r, 800));
      }
    }
    refresh();
  };
  S.slackSetRoute = async (key, channel) => {
    must(await sb.rpc('slack_set_route', { p_key: key, p_channel: channel || '' }));
    const ch = String(channel || '').trim().toUpperCase();
    refresh((d) => {
      d.slackRoutes = (d.slackRoutes || []).filter((r) => r.key !== key);
      if (ch) d.slackRoutes.push({ key, channel_id: ch });
    });
  };
  S.slackSaveSetup = async (clientId, clientSecret, botToken) => {
    must(await sb.rpc('slack_save_setup', { p_client_id: clientId, p_client_secret: clientSecret, p_bot_token: botToken }));
    refresh((d) => {
      const cur = Object.assign({}, (d.cfg && d.cfg.slack) || {});
      if (clientId) cur.clientId = String(clientId).trim();
      d.cfg.slack = cur;
    });
    S.loadSlackSetup();
  };
  S.slackConnectUrl = async () => {
    const url = must(await sb.rpc('slack_connect_url'));
    let state = '';
    try { state = new URL(url).searchParams.get('state') || ''; } catch { state = ''; }
    if (!slackStateOk(state)) throw new Error('Slack sign-in did not start. Try again.');
    try { sessionStorage.setItem(SLACK_STATE, state); }
    catch { throw new Error('This browser blocked the Slack sign-in check. Allow site data for this site and try again.'); }
    return url;
  };

  async function finishSlack() {
    let code = null;
    try { code = sessionStorage.getItem(SLACK_CODE); } catch { /* ignore */ }
    if (!code || !session) return;
    try { sessionStorage.removeItem(SLACK_CODE); } catch { /* ignore */ }
    try {
      must(await sb.rpc('slack_exchange', { p_code: code }));
      for (let i = 0; i < 12; i++) {
        await new Promise((r) => setTimeout(r, 1000));
        const res = must(await sb.rpc('slack_collect'));
        if (!res || res.state !== 'wait') {
          if (res && res.state === 'error') throw new Error(res.message || 'Slack could not connect.');
          break;
        }
      }
      await S.reload();
    } catch (e) {
      S.me.slackError = e.message || String(e);
      notify();
    }
  }

  // ---------------------------------------------------------------- exports
  const osceId = () => (window.crypto && crypto.randomUUID ? crypto.randomUUID() : 'osce-' + Date.now().toString(16) + Math.random().toString(16).slice(2));
  S.saveSoeAllow = async (on) => {
    if (!S.me || S.me.role !== 'admin') throw new Error('Only the admin can change this.');
    const value = !!on;
    must(await sb.from('app_settings').upsert({ key: 'soe_allow_osce_examinees', value, updated_at: new Date().toISOString() }));
    if (S.me) S.me.soeAllow = value;
    refresh((d) => {
      if (!d.soe) d.soe = { ready: true, allow: value, stations: [], attempts: [], error: '' };
      d.soe.allow = value;
    });
  };
  S.saveSoeAttempt = async (row) => {
    const id = row.id || (window.crypto && crypto.randomUUID ? crypto.randomUUID() : ('soe-' + Date.now().toString(16)));
    const payload = {
      id,
      examinee_id: row.examineeId,
      examinee_name: String(row.examineeName || '').trim(),
      station_id: String(row.stationId || '').trim(),
      user_id: S.me && S.me.uid,
      questions: (row.questions || []).map((q) => ({
        id: q.id,
        questionNumber: Number(q.questionNumber) || 0,
        pass: !!q.pass,
        seconds: Math.max(0, Math.floor(Number(q.seconds) || 0)),
      })),
      completed_at: new Date().toISOString(),
    };
    if (!payload.examinee_id || !payload.examinee_name || !payload.station_id) throw new Error('Choose the examinee and the station first.');
    must(await sb.from('soe_attempts').insert(payload));
    refresh((d) => {
      if (!d.soe) d.soe = { ready: true, allow: !!(S.me && S.me.soeAllow), stations: [], attempts: [], error: '' };
      d.soe.attempts = (d.soe.attempts || []).concat([soeAttemptFrom(payload)]);
    });
    return id;
  };
  S.saveOsceExaminee = async (row) => {
    const body = {
      user_id: row.userId || null,
      display_name: String(row.displayName || '').trim(),
      email: row.email ? String(row.email).trim() : null,
      has_osce_access: !!row.hasOsceAccess,
    };
    if (!body.display_name) throw new Error('Write the examinee name.');
    if (row.id) must(await sb.from('osce_examinees').update(body).eq('id', row.id));
    else must(await sb.from('osce_examinees').insert(body));
    await fillOsce(S.data, S.me.role, rev);
  };
  S.syncIdleStationDuration = async (stationSeconds) => {
    const rows = must(await sb.from('osce_live_sessions').select('*')) || [];
    const now = new Date().toISOString();
    for (let i = 0; i < rows.length; i++) {
      const row = rows[i];
      if (row.phase !== 'idle' && row.phase !== 'prep') continue;
      if (Number(row.station_duration_seconds) === Number(stationSeconds)) continue;
      must(await sb.from('osce_live_sessions').update({
        station_duration_seconds: stationSeconds,
        updated_at: now,
      }).eq('id', row.id));
    }
  };
  S.saveOsceSettings = async (prepSeconds, stationSeconds) => {
    rev += 1;
    const savedRev = rev;
    try {
      let cur = S.data && S.data.osce && S.data.osce.settings;
      if (!cur || !cur.id) {
        const existing = (must(await sb.from('osce_settings').select('*')) || [])[0] || null;
        if (existing) cur = { id: existing.id };
      }
      const body = {
        default_prep_seconds: prepSeconds,
        default_station_seconds: stationSeconds,
        updated_at: new Date().toISOString(),
      };
      if (cur && cur.id) must(await sb.from('osce_settings').update(body).eq('id', cur.id));
      else must(await sb.from('osce_settings').insert(body));
      const saved = (must(await sb.from('osce_settings').select('*')) || [])[0] || null;
      if (S.data && S.data.osce) {
        S.data.osce.settings = settingsFrom(saved) || {
          id: cur && cur.id, prepSeconds, stationSeconds, explicit: true, updatedAt: body.updated_at,
        };
      }
      await S.syncIdleStationDuration(stationSeconds);
      notify();
    } finally {
      if (savedRev === rev) await ensureOsceCatalog(savedRev);
    }
  };
  S.importOsce = async (bundles) => {
    const topics = ((S.data.osce && S.data.osce.topics) || []).map((t) => Object.assign({}, t));
    const stations = ((S.data.osce && S.data.osce.stations) || []).map((s) => Object.assign({}, s));
    const bySlug = {};
    topics.forEach((t) => { bySlug[t.slug] = t; });
    const counts = { addedTopics: 0, updatedTopics: 0, addedStations: 0, updatedStations: 0 };
    const OC = window.OsceContent;
    if (!OC) throw new Error('The OSCE content script did not load.');
    for (let i = 0; i < bundles.length; i++) {
      const b = bundles[i];
      const topicBody = OC.topicPatch(b);
      let topic = bySlug[b.slug];
      if (!topic) {
        topic = { id: osceId(), slug: topicBody.slug, title: topicBody.title, description: topicBody.description || '', sort: topicBody.sort_order || 0, prefix: topicBody.prefix || '' };
        must(await sb.from('osce_topics').insert(Object.assign({ id: topic.id }, topicBody)));
        topics.push(topic);
        bySlug[topic.slug] = topic;
        counts.addedTopics += 1;
      } else {
        must(await sb.from('osce_topics').update(topicBody).eq('id', topic.id));
        topic.title = topicBody.title;
        topic.sort = topicBody.sort_order;
        if (topicBody.prefix != null) topic.prefix = topicBody.prefix;
        counts.updatedTopics += 1;
      }
      for (let j = 0; j < b.stations.length; j++) {
        const s = b.stations[j];
        const code = String(s.stationCode || '').trim();
        const key = String(s.title || '').trim().toLowerCase();
        let prev = code ? stations.find((x) => String(x.stationCode || '') === code) : null;
        if (!prev && !code) prev = stations.find((x) => x.topicId === topic.id && !x.stationCode && String(x.title || '').trim().toLowerCase() === key);
        const body = Object.assign({ topic_id: topic.id }, OC.stationPatch(s));
        if (prev) {
          const prevCollection = prev.collectionSlug || '';
          const nextCollection = s.collectionSlug || '';
          if (prevCollection !== nextCollection) throw new Error('Station id ' + (code || s.title) + ' already belongs to another section.');
          must(await sb.from('osce_stations').update(body).eq('id', prev.id));
          prev.title = body.title;
          prev.topicId = topic.id;
          prev.stationCode = body.station_code || prev.stationCode || '';
          counts.updatedStations += 1;
        } else {
          const id = osceId();
          must(await sb.from('osce_stations').insert(Object.assign({ id }, body)));
          stations.push({ id, topicId: topic.id, title: body.title, stationCode: body.station_code || '', collectionSlug: body.collection_slug || '' });
          counts.addedStations += 1;
        }
      }
    }
    delete catalogCache.osce_topics;
    delete catalogCache.osce_stations;
    await fillOsce(S.data, S.me.role, rev, { mode: 'force', notify: true });
    return counts;
  };
  S.addOsceSuggestion = async (input) => {
    const who = ((S.data.osce && S.data.osce.examinees) || []).find((e) => e.id === input.examineeId);
    if (!who) throw new Error('Choose the examinee first.');
    if (!who.hasOsceAccess) throw new Error('That examinee does not have OSCE access.');
    const mine = who.userId && S.me && who.userId === S.me.uid;
    if (S.me.role === 'trainee' && !mine) throw new Error('An external trainee uses only their own examinee profile.');
    if (S.me.role !== 'admin' && !mine) throw new Error('A suggestion is saved under your own name.');
    const answer = String(input.suggestedAnswer || '').trim();
    if (!answer) throw new Error('Write the suggested answer.');
    const allowed = { question: true, checklist_item: true, station_general: true };
    if (!allowed[input.targetType]) throw new Error('Choose a question, a checklist point, or the station.');
    must(await sb.from('osce_suggested_answers').insert({
      station_id: input.stationId,
      target_type: input.targetType,
      target_id: input.targetId || null,
      examinee_id: who.id,
      author_name: who.displayName,
      suggested_answer: answer,
      comment: String(input.comment || '').trim() || null,
    }));
    await fillOsce(S.data, S.me.role, rev, { mode: 'check', notify: true });
  };
  S.deleteOsceSuggestion = async (id) => {
    must(await sb.from('osce_suggested_answers').delete().eq('id', id));
    if (S.data && S.data.osce) S.data.osce.suggestions = (S.data.osce.suggestions || []).filter((row) => row.id !== id);
    notify();
  };
  function ownExamineeOrThrow(examineeId) {
    const lists = ((S.data && S.data.mcq && S.data.mcq.examinees) || []).concat((S.data && S.data.osce && S.data.osce.examinees) || []);
    const who = lists.find((e) => e.id === examineeId);
    if (S.me && S.me.role === 'trainee') {
      const own = lists.find((e) => e.userId && e.userId === S.me.uid);
      if (!own || !who || who.id !== own.id) throw new Error('An external trainee uses only their own examinee profile.');
      return own;
    }
    if (!who) throw new Error('Choose the examinee first.');
    return who;
  }
  S.saveMcqAttempt = async (input) => {
    const who = ownExamineeOrThrow(input.examineeId);
    if (S.me.role !== 'admin' && who.userId !== S.me.uid) throw new Error('Answers are saved on your own practice record.');
    const saved = must(await sb.rpc('mcq_save_attempt', {
      p_examinee: who.id,
      p_question: input.questionId,
      p_form: input.form,
      p_selected: input.selected || null,
      p_self_status: input.selfStatus || null,
    }));
    await fillMcq(S.data, S.me.role, rev, { mode: 'check', notify: true });
    return saved;
  };
  let bookJob = null;
  S.ensureBookBank = () => {
    if (S.data) S.data.books = bookBank;
    if (bookBank.ready) return Promise.resolve(bookBank);
    if (bookJob) return bookJob;
    bookJob = (async () => {
      try {
        const packed = await Promise.all([
          fetchAll('mcq_book_questions', 'id'),
          fetchAll('mcq_book_attempts', 'updated_at'),
        ]);
        bookBank.questions = packed[0].map(bookQuestionFrom);
        bookBank.attempts = packed[1].map(bookAttemptFrom);
        bookBank.error = '';
      } catch (e) {
        bookBank.error = (e && e.message) || 'This book could not be loaded.';
      }
      bookBank.ready = true;
      bookJob = null;
      if (S.data) S.data.books = bookBank;
      notify();
      return bookBank;
    })();
    return bookJob;
  };
  S.retryBookBank = () => {
    bookBank.ready = false;
    bookBank.error = '';
    return S.ensureBookBank();
  };
  S.saveBookAttempt = async (input) => {
    const who = ownExamineeOrThrow(input.examineeId);
    if (S.me.role !== 'admin' && who.userId !== S.me.uid) throw new Error('Answers are saved on your own practice record.');
    const saved = must(await sb.rpc('mcq_save_book_attempt', {
      p_examinee: who.id,
      p_question: input.questionId,
      p_selected: input.selected || '',
      p_self_status: input.selfStatus || null,
    })) || {};
    const next = {
      id: saved.id,
      examineeId: who.id,
      questionId: input.questionId,
      selected: input.selected || '',
      correct: !!saved.is_correct,
      status: saved.status,
      at: new Date().toISOString(),
    };
    bookBank.attempts = (bookBank.attempts || []).filter((row) => !(row.examineeId === who.id && row.questionId === input.questionId)).concat(next);
    if (S.data) S.data.books = bookBank;
    notify();
    return saved;
  };
  let alameeraBank = { ready: false, batches: [], attempts: [], saveNotice: '', error: '' };
  let alameeraJob = null;
  function publishAlameera() {
    if (S.data) S.data.alameera = alameeraBank;
    notify();
  }
  async function loadAlameeraFiles() {
    const AC = window.AlameeraContent;
    if (!AC) throw new Error('The Alameera script did not load.');
    const rows = await fetchAll('alameera_batches', 'sort');
    const indexDoc = { batches: rows.map((row) => ({
      file: row.file_name,
      batch_id: row.batch_id,
      label: row.label,
      title: row.title,
      question_count: row.question_count,
    })) };
    const files = {};
    rows.forEach((row) => {
      const label = row.label || 'Batch';
      let name = '';
      try { name = AC.safeFile(row.file_name); }
      catch (e) {
        files[row.file_name] = { error: label + ' has a file name that is not allowed.' };
        return;
      }
      try { files[name] = JSON.parse(row.body); }
      catch (e) { files[name] = { error: label + ' could not be loaded.' }; }
    });
    return AC.loadListed(indexDoc, files);
  }
  S.ensureAlameera = function () {
    if (S.data) S.data.alameera = alameeraBank;
    if (alameeraBank.ready) return Promise.resolve(alameeraBank);
    if (alameeraJob) return alameeraJob;
    alameeraJob = (async () => {
      try {
        const listed = await loadAlameeraFiles();
        alameeraBank.batches = listed.batches;
        const failed = (listed.batches || []).filter((row) => row.error);
        alameeraBank.error = failed.length && failed.length === (listed.batches || []).length ? failed.map((row) => row.error).join(' ') : '';
      } catch (e) {
        alameeraBank.batches = [];
        alameeraBank.error = (e && e.message) || 'Alameera work could not be loaded.';
      }
      try {
        const rows = await fetchAll('alameera_attempts', 'updated_at');
        const loaded = rows.map(alameeraAttemptFrom);
        const session = alameeraBank.attempts || [];
        loaded.forEach((row) => {
          const at = session.findIndex((item) => item.examineeId === row.examineeId && item.questionId === row.questionId);
          if (at >= 0) session[at] = row;
          else session.push(row);
        });
        alameeraBank.attempts = session;
      } catch (e) {
        alameeraBank.saveNotice = window.AlameeraContent ? window.AlameeraContent.saveNotice() : 'Saving is not switched on yet - your marks stay in this session only.';
      }
      alameeraBank.ready = true;
      alameeraJob = null;
      publishAlameera();
      return alameeraBank;
    })();
    return alameeraJob;
  };
  S.saveAlameeraAttempt = async (input) => {
    const AC = window.AlameeraContent;
    const who = ownExamineeOrThrow(input.examineeId);
    if (S.me.role !== 'admin' && who.userId !== S.me.uid) throw new Error('Answers are saved on your own practice record.');
    const question = input.question;
    if (!AC || !AC.canMark(question)) return null;
    const status = AC.isCorrect(question, input.selected) ? 'done_right' : 'wrong_needs_review';
    const row = {
      examineeId: who.id,
      questionId: question.id,
      batchId: question.batch_id || '',
      selected: input.selected || '',
      status,
      at: new Date().toISOString(),
    };
    let rpcOk = false;
    try {
      const res = await sb.rpc('alameera_save_attempt', {
        p_examinee: who.id,
        p_question: question.id,
        p_batch: row.batchId,
        p_selected: row.selected,
        p_status: status,
      });
      if (res.error) throw res.error;
      rpcOk = true;
      if (res.data && res.data.status) row.status = res.data.status;
    } catch (e) {
      rpcOk = false;
    }
    const saved = AC.afterSave(alameeraBank.attempts, question, row, rpcOk);
    alameeraBank.attempts = saved.attempts;
    alameeraBank.saveNotice = saved.notice;
    if (S.data) S.data.alameera = alameeraBank;
    notify();
    return { status: row.status, sessionOnly: !!saved.sessionOnly };
  };
  let perplexityBank = { versions: {}, attempts: [], saveNotice: '', attemptsReady: false };
  const perplexityJobs = {};
  let perplexityAttemptJob = null;
  S.perplexityBank = perplexityBank;
  function perplexityAttemptFrom(row) {
    return {
      id: row.id,
      examineeId: row.examinee_id,
      version: row.version_id,
      questionId: row.question_id,
      selected: row.selected_label || '',
      correct: !!row.is_correct,
      status: row.status,
      at: row.updated_at || '',
    };
  }
  function publishPerplexity() {
    if (S.data) S.data.perplexity = perplexityBank;
    notify();
  }
  async function loadPerplexityVersion(version) {
    const PC = window.PerplexityContent;
    if (!PC) throw new Error('The Perplexity script did not load.');
    const res = await sb.from('perplexity_versions').select('file_name,version_id,label,title,question_count,sort,body').eq('version_id', version).limit(1);
    if (res.error) throw new Error((res.error && res.error.message) || 'This version could not be loaded.');
    const row = (res.data || [])[0];
    if (!row || !row.body) throw new Error((version === 'expanded' ? 'Expanded' : 'Original') + ' is not in the question bank yet.');
    let doc;
    try { doc = JSON.parse(row.body); }
    catch (e) { throw new Error((row.label || 'This version') + ' could not be loaded.'); }
    const problems = PC.validateVersion(doc);
    if (problems.length) throw new Error(problems[0]);
    return { ready: true, error: '', doc: doc, label: row.label || '', title: row.title || '' };
  }
  function loadPerplexityAttempts() {
    if (perplexityBank.attemptsReady) return Promise.resolve();
    if (perplexityAttemptJob) return perplexityAttemptJob;
    const PC = window.PerplexityContent;
    perplexityAttemptJob = (async () => {
      try {
        const rows = await fetchAll('perplexity_attempts', 'updated_at');
        const loaded = rows.map(perplexityAttemptFrom);
        const session = perplexityBank.attempts || [];
        loaded.forEach((row) => {
          const at = session.findIndex((item) => item.examineeId === row.examineeId && item.version === row.version && item.questionId === row.questionId);
          if (at >= 0) session[at] = row;
          else session.push(row);
        });
        perplexityBank.attempts = session;
      } catch (e) {
        perplexityBank.saveNotice = PC ? PC.SAVE_NOTICE : 'Saving is not switched on yet - your marks stay in this session only.';
      }
      perplexityBank.attemptsReady = true;
      perplexityAttemptJob = null;
      publishPerplexity();
    })();
    return perplexityAttemptJob;
  }
  S.ensurePerplexityMarks = function () {
    return loadPerplexityAttempts();
  };
  S.ensurePerplexity = function (version) {
    const id = version === 'expanded' ? 'expanded' : 'original';
    loadPerplexityAttempts();
    const held = perplexityBank.versions[id];
    if (held && held.ready) return Promise.resolve(perplexityBank);
    if (perplexityJobs[id]) return perplexityJobs[id];
    perplexityJobs[id] = (async () => {
      try {
        perplexityBank.versions[id] = await loadPerplexityVersion(id);
      } catch (e) {
        perplexityBank.versions[id] = { ready: true, error: (e && e.message) || 'This version could not be loaded.', doc: null };
      }
      perplexityJobs[id] = null;
      publishPerplexity();
      return perplexityBank;
    })();
    return perplexityJobs[id];
  };
  S.savePerplexityAttempt = async (input) => {
    const PC = window.PerplexityContent;
    const who = ownExamineeOrThrow(input.examineeId);
    if (S.me.role !== 'admin' && who.userId !== S.me.uid) throw new Error('Answers are saved on your own practice record.');
    const question = input.question;
    const version = input.version === 'expanded' ? 'expanded' : 'original';
    if (!PC || !PC.canMark(question, version)) return null;
    const status = PC.isCorrect(question, version, input.selected) ? 'done_right' : 'wrong_needs_review';
    const row = {
      examineeId: who.id,
      version: version,
      questionId: question.id,
      selected: input.selected || '',
      status: status,
      at: new Date().toISOString(),
    };
    let rpcOk = false;
    try {
      const res = await sb.rpc('perplexity_save_attempt', {
        p_examinee: who.id,
        p_version: version,
        p_question: question.id,
        p_selected: row.selected,
        p_status: status,
      });
      if (res.error) throw res.error;
      rpcOk = true;
      if (res.data && res.data.id) row.id = res.data.id;
      if (res.data && res.data.status) row.status = res.data.status;
    } catch (e) {
      rpcOk = false;
    }
    const saved = PC.afterSave(perplexityBank.attempts, question, row, rpcOk);
    perplexityBank.attempts = saved.attempts;
    perplexityBank.saveNotice = saved.notice;
    if (S.data) S.data.perplexity = perplexityBank;
    notify();
    return { status: row.status, sessionOnly: !!saved.sessionOnly };
  };
  // Substance and Forensic: same gate as the other question-bank categories
  // (user_has_mcq_access). Bodies come from substance_forensic_sets.
  let substanceBank = { ready: false, sets: [], attempts: [], saveNotice: '', error: '' };
  let substanceJob = null;
  S.substanceBank = substanceBank;
  function substanceAttemptFrom(row) {
    return {
      id: row.id,
      examineeId: row.examinee_id,
      setId: row.set_id,
      questionId: row.question_id,
      selected: row.selected || '',
      correct: !!row.is_correct,
      status: row.status,
      at: row.updated_at || '',
    };
  }
  function publishSubstance() {
    S.substanceBank = substanceBank;
    if (S.data) S.data.substance = substanceBank;
    notify();
  }
  async function loadSubstanceSets() {
    const SC = window.SubstanceContent;
    if (!SC) throw new Error('The Substance and Forensic script did not load.');
    const rows = await fetchAll('substance_forensic_sets', 'sort');
    return rows.map((row) => {
      const meta = { setId: row.set_id, label: row.label || 'Set', title: row.title || '', questionCount: row.question_count };
      let doc;
      try { doc = JSON.parse(row.body); }
      catch (e) { return { meta, doc: null, error: meta.label + ' could not be loaded.' }; }
      const problems = SC.validateSet(doc);
      if (problems.length) return { meta, doc: null, error: meta.label + ': ' + problems[0] };
      if (row.question_count != null && doc.questions.length !== row.question_count) return { meta, doc: null, error: meta.label + ' question count does not match.' };
      return { meta, doc, error: '' };
    });
  }
  S.ensureSubstance = function () {
    if (S.data) S.data.substance = substanceBank;
    if (substanceBank.ready) return Promise.resolve(substanceBank);
    if (substanceJob) return substanceJob;
    substanceJob = (async () => {
      try {
        substanceBank.sets = await loadSubstanceSets();
        const failed = substanceBank.sets.filter((row) => row.error);
        substanceBank.error = !substanceBank.sets.length ? 'Substance and Forensic is not in the question bank yet.'
          : (failed.length === substanceBank.sets.length ? failed.map((row) => row.error).join(' ') : '');
      } catch (e) {
        substanceBank.sets = [];
        substanceBank.error = (e && e.message) || 'Substance and Forensic could not be loaded.';
      }
      try {
        const rows = await fetchAll('substance_forensic_attempts', 'updated_at');
        const session = substanceBank.attempts || [];
        rows.map(substanceAttemptFrom).forEach((row) => {
          const at = session.findIndex((item) => item.examineeId === row.examineeId && item.setId === row.setId && item.questionId === row.questionId);
          if (at >= 0) session[at] = row;
          else session.push(row);
        });
        substanceBank.attempts = session;
      } catch (e) {
        substanceBank.saveNotice = window.SubstanceContent ? window.SubstanceContent.SAVE_NOTICE : 'Saving is not switched on yet - your marks stay in this session only.';
      }
      substanceBank.ready = true;
      substanceJob = null;
      publishSubstance();
      return substanceBank;
    })();
    return substanceJob;
  };
  S.saveSubstanceAttempt = async (input) => {
    const SC = window.SubstanceContent;
    const who = ownExamineeOrThrow(input.examineeId);
    if (S.me.role !== 'admin' && who.userId !== S.me.uid) throw new Error('Answers are saved on your own practice record.');
    const question = input.question;
    if (!SC || !SC.canMark(question) || !SC.SET_RE.test(String(input.setId || ''))) return null;
    const status = SC.isCorrect(question, input.selected) ? 'done_right' : 'wrong_needs_review';
    const row = {
      examineeId: who.id,
      setId: input.setId,
      questionId: question.question_id,
      selected: input.selected || '',
      status,
      at: new Date().toISOString(),
    };
    let rpcOk = false;
    try {
      const res = await sb.rpc('substance_forensic_save_attempt', {
        p_examinee: who.id,
        p_set: row.setId,
        p_question: row.questionId,
        p_selected: row.selected,
        p_status: status,
      });
      if (res.error) throw res.error;
      rpcOk = true;
      if (res.data && res.data.id) row.id = res.data.id;
      if (res.data && res.data.status) row.status = res.data.status;
    } catch (e) {
      rpcOk = false;
    }
    const saved = SC.afterSave(substanceBank.attempts, question, row, rpcOk);
    substanceBank.attempts = saved.attempts;
    substanceBank.saveNotice = saved.notice;
    if (S.data) S.data.substance = substanceBank;
    notify();
    return { status: row.status, sessionOnly: !!saved.sessionOnly };
  };
  // Exam mode. The database picks and freezes the items and keeps the answer
  // keys until the exam is submitted; this store never sees a key before then.
  let examBank = { catalog: null, catalogError: '', catalogJob: null, history: {}, historyJob: {}, current: null, error: '' };
  S.examBank = examBank;
  function examError(res, fallback) {
    const e = res && res.error;
    if (!e) return null;
    const msg = String(e.message || fallback || 'That did not work.');
    if (/mcq_exam_|function .* does not exist|schema cache/i.test(msg) || e.code === 'PGRST202' || e.code === '42883') {
      return new Error('Exam mode is not switched on yet. The database change has not been applied.');
    }
    return new Error(msg);
  }
  function examAttemptFrom(row) {
    return {
      id: row.id,
      examineeId: row.examinee_id,
      status: row.status,
      settings: row.settings || {},
      itemCount: row.item_count,
      currentIndex: row.current_index || 0,
      scoreCorrect: row.score_correct,
      unanswered: row.unanswered,
      topicBreakdown: row.topic_breakdown || [],
      createdAt: row.created_at || '',
      updatedAt: row.updated_at || '',
      submittedAt: row.submitted_at || '',
    };
  }
  S.ensureExamCatalog = function () {
    if (examBank.catalog || examBank.catalogError) return Promise.resolve(examBank.catalog);
    if (examBank.catalogJob) return examBank.catalogJob;
    examBank.catalogJob = (async () => {
      try {
        const res = await sb.rpc('mcq_exam_catalog');
        const err = examError(res, 'The exam choices could not be loaded.');
        if (err) throw err;
        examBank.catalog = res.data || { sets: [], topics: [], items: [] };
      } catch (e) {
        examBank.catalogError = (e && e.message) || 'The exam choices could not be loaded.';
      }
      examBank.catalogJob = null;
      notify();
      return examBank.catalog;
    })();
    return examBank.catalogJob;
  };
  S.examHistory = function (examineeId) {
    return examBank.history[examineeId] || null;
  };
  S.ensureExamHistory = function (examineeId, force) {
    if (!examineeId) return Promise.resolve([]);
    if (!force && examBank.history[examineeId]) return Promise.resolve(examBank.history[examineeId]);
    if (examBank.historyJob[examineeId]) return examBank.historyJob[examineeId];
    examBank.historyJob[examineeId] = (async () => {
      try {
        const res = await sb.from('mcq_exam_attempts')
          .select('id,examinee_id,status,settings,item_count,current_index,score_correct,unanswered,topic_breakdown,created_at,updated_at,submitted_at')
          .eq('examinee_id', examineeId).order('created_at', { ascending: false }).limit(100);
        const err = examError(res, 'Exam history could not be loaded.');
        if (err) throw err;
        examBank.history[examineeId] = { rows: (res.data || []).map(examAttemptFrom), error: '' };
      } catch (e) {
        examBank.history[examineeId] = { rows: [], error: (e && e.message) || 'Exam history could not be loaded.' };
      }
      examBank.historyJob[examineeId] = null;
      notify();
      return examBank.history[examineeId];
    })();
    return examBank.historyJob[examineeId];
  };
  function examKeep(view) {
    examBank.current = view || null;
    if (view && view.examinee_id) delete examBank.history[view.examinee_id];
    notify();
    return view;
  }
  S.examStart = async (input) => {
    const who = ownExamineeOrThrow(input.examineeId);
    const res = await sb.rpc('mcq_exam_start', {
      p_examinee: who.id,
      p_sets: input.sets || [],
      p_topics: input.topics && input.topics.length ? input.topics : null,
      p_count: Number(input.count) || 0,
      p_shuffle: !!input.shuffle,
    });
    const err = examError(res, 'The exam could not start.');
    if (err) throw err;
    return examKeep(res.data);
  };
  S.examOpen = async (attemptId) => {
    const res = await sb.rpc('mcq_exam_get', { p_attempt: attemptId });
    const err = examError(res, 'That exam could not be opened.');
    if (err) throw err;
    return examKeep(res.data);
  };
  // One answer, flag or place. Returns counts only: no correctness before submit.
  S.examSave = async (input) => {
    const cur = examBank.current;
    if (!cur || cur.id !== input.attemptId) throw new Error('Open the exam first.');
    const res = await sb.rpc('mcq_exam_save', {
      p_attempt: input.attemptId,
      p_position: input.position == null ? null : input.position,
      p_selected: input.selected === undefined ? null : input.selected,
      p_flagged: input.flagged === undefined ? null : !!input.flagged,
      p_current: input.current == null ? null : input.current,
    });
    const err = examError(res, 'That answer was not saved.');
    if (err) throw err;
    const item = (cur.items || []).find((it) => it.position === input.position);
    if (item && res.data) {
      item.selected = res.data.selected == null ? null : res.data.selected;
      item.flagged = !!res.data.flagged;
    }
    if (input.current != null) cur.current_index = input.current;
    notify();
    return res.data;
  };
  S.examSubmit = async (attemptId) => {
    const res = await sb.rpc('mcq_exam_submit', { p_attempt: attemptId });
    const err = examError(res, 'The exam could not be submitted.');
    if (err) throw err;
    return examKeep(res.data);
  };
  S.examAbandon = async (attemptId) => {
    const res = await sb.rpc('mcq_exam_abandon', { p_attempt: attemptId });
    const err = examError(res, 'The exam could not be ended.');
    if (err) throw err;
    const cur = examBank.current;
    if (cur && cur.id === attemptId) examBank.current = null;
    // The page may not hold the attempt open here, so reload every history list.
    examBank.history = {};
    notify();
    return res.data;
  };
  S.examClose = () => { examBank.current = null; notify(); };
  function resourceDecisionFrom(row) {
    return {
      id: row.item_id,
      status: row.status,
      comment: row.comment == null || row.comment === '' ? null : row.comment,
      updatedAt: row.updated_at || null,
      updatedBy: row.updated_by || null,
    };
  }
  function resourceSaveError(error) {
    const msg = String((error && (error.message || error.details)) || error || '');
    const err = new Error(msg);
    err.rc = msg.indexOf('comment_too_long') >= 0 ? 'comment_too_long' : 'save_failed';
    return err;
  }
  // Loaded only when an admin opens the page. Not part of the 60-second reload.
  S.loadResourcesConfirm = async () => {
    if (!S.me || S.me.role !== 'admin') return { items: [], meta: null, decisions: [], error: 'load' };
    try {
      const items = await fetchAll('resources_confirm_items', 'sort');
      const metaRows = await fetchAll('resources_confirm_meta');
      const decisions = await fetchAll('resources_confirm_decisions', 'item_id');
      const meta = metaRows[0] && metaRows[0].metadata ? metaRows[0].metadata : null;
      return {
        items: items.map((row) => Object.assign({}, row.item || {}, { id: row.id })),
        meta: meta,
        decisions: decisions.map(resourceDecisionFrom),
        error: '',
      };
    } catch (e) {
      return { items: [], meta: null, decisions: [], error: 'load' };
    }
  };
  S.saveResourceDecision = async (input) => {
    const res = await sb.rpc('resources_confirm_save', {
      p_id: input.id,
      p_status: input.status,
      p_comment: input.comment == null ? '' : String(input.comment),
    });
    if (res.error) throw resourceSaveError(res.error);
    const row = res.data || {};
    return {
      id: row.id,
      status: row.status,
      comment: row.comment == null || row.comment === '' ? null : row.comment,
      updatedAt: row.updated_at || null,
    };
  };
  S.deleteMcqReview = async (id) => {
    must(await sb.from('mcq_peer_reviews').delete().eq('id', id));
    if (S.data && S.data.mcq) S.data.mcq.reviews = (S.data.mcq.reviews || []).filter((row) => row.id !== id);
    notify();
  };
  S.addMcqReview = async (input) => {
    const who = ownExamineeOrThrow(input.examineeId);
    const comment = String(input.comment || '').trim();
    if (!comment) throw new Error('Write the comment.');
    must(await sb.from('mcq_peer_reviews').insert({
      question_id: input.questionId,
      form_type: input.form,
      examinee_id: who.id,
      examinee_name: who.displayName,
      suggested_option_id: input.suggestedOption || null,
      suggested_answer_text: String(input.suggestedText || '').trim() || null,
      comment,
    }));
    await fillMcq(S.data, S.me.role, rev, { mode: 'check', notify: true });
  };
  function osceSessionFrom(r) {
    if (!r) return null;
    return {
      id: r.id,
      stationId: r.station_id,
      examineeId: r.examinee_id,
      examinerId: r.examiner_user_id || '',
      phase: r.phase || 'idle',
      timerStatus: r.timer_status || 'stopped',
      prepSeconds: Number(r.prep_duration_seconds) || 120,
      stationSeconds: examSeconds(r.station_duration_seconds, null, false),
      phaseStartedAt: r.phase_started_at || '',
      remainingSeconds: r.remaining_seconds_snapshot == null ? null : Number(r.remaining_seconds_snapshot),
      updatedAt: r.updated_at || '',
    };
  }
  function osceSessionPatch(r) {
    if (!r || !r.id) return null;
    if (r.updated_at) noteServerClock(r.updated_at);
    const out = { id: r.id };
    if (r.station_id != null) out.stationId = r.station_id;
    if (r.examinee_id != null) out.examineeId = r.examinee_id;
    if (r.examiner_user_id != null) out.examinerId = r.examiner_user_id || '';
    if (r.phase != null) out.phase = r.phase || 'idle';
    if (r.timer_status != null) out.timerStatus = r.timer_status || 'stopped';
    if (r.prep_duration_seconds != null && r.prep_duration_seconds !== '') out.prepSeconds = Number(r.prep_duration_seconds) || 120;
    if (r.station_duration_seconds != null && r.station_duration_seconds !== '') out.stationSeconds = examSeconds(r.station_duration_seconds, null, false);
    if (r.phase_started_at != null) out.phaseStartedAt = r.phase_started_at || '';
    if (r.remaining_seconds_snapshot != null) out.remainingSeconds = Number(r.remaining_seconds_snapshot);
    if (r.updated_at != null) out.updatedAt = r.updated_at || '';
    return out;
  }
  S.openOsceSession = async (stationId, examineeId) => {
    ownExamineeOrThrow(examineeId);
    const rows = must(await sb.from('osce_live_sessions').select('*').eq('station_id', stationId).eq('examinee_id', examineeId)) || [];
    const open = rows.filter((r) => r.phase !== 'completed').sort((a, b) => String(a.updated_at || '').localeCompare(String(b.updated_at || '')));
    const settings = S.data && S.data.osce && S.data.osce.settings;
    const station = ((S.data.osce && S.data.osce.stations) || []).find((s) => s.id === stationId);
    const timing = station && station.timing && typeof station.timing === 'object' ? station.timing : {};
    const desired = examSeconds(null, settings && settings.stationSeconds);
    if (open.length) {
      const row = open[open.length - 1];
      const waiting = row.phase === 'idle' || row.phase === 'prep';
      if (waiting) {
        const pin = durationPin(S.me && S.me.uid, stationId, row.id);
        const OC = window.OsceContent;
        const chosen = OC && OC.idleStationSeconds ? OC.idleStationSeconds({
          stored: Number(row.station_duration_seconds),
          desired: desired,
          pinSeconds: pin && pin.seconds,
          pinAt: pin && pin.at,
          rowUpdatedAt: row.updated_at || '',
          settingsAt: settings && settings.updatedAt,
        }) : desired;
        if (chosen !== Number(row.station_duration_seconds)) {
          const updatedAt = new Date().toISOString();
          must(await sb.from('osce_live_sessions').update({
            station_duration_seconds: chosen,
            updated_at: updatedAt,
          }).eq('id', row.id));
          row.station_duration_seconds = chosen;
          row.updated_at = updatedAt;
        }
      }
      return osceSessionFrom(row);
    }
    if (S.me.role !== 'admin' && !S.me.osceAccess) return rows.length ? osceSessionFrom(rows[rows.length - 1]) : null;
    const prepSeconds = Number(timing.prep_seconds) || (settings && settings.prepSeconds) || 120;
    const stationSeconds = desired;
    const row = {
      id: osceId(),
      station_id: stationId,
      examinee_id: examineeId,
      examiner_user_id: S.me.uid || null,
      phase: 'idle',
      timer_status: 'stopped',
      prep_duration_seconds: prepSeconds,
      station_duration_seconds: stationSeconds,
      phase_started_at: null,
      remaining_seconds_snapshot: null,
      updated_at: new Date().toISOString(),
    };
    must(await sb.from('osce_live_sessions').insert(row));
    return osceSessionFrom(row);
  };
  S.updateOsceSession = async (id, patch) => {
    const body = { updated_at: new Date().toISOString() };
    const map = {
      phase: 'phase', timerStatus: 'timer_status', prepSeconds: 'prep_duration_seconds',
      stationSeconds: 'station_duration_seconds', phaseStartedAt: 'phase_started_at',
      remainingSeconds: 'remaining_seconds_snapshot', examinerId: 'examiner_user_id',
    };
    Object.keys(map).forEach((key) => {
      if (Object.prototype.hasOwnProperty.call(patch, key)) body[map[key]] = patch[key];
    });
    must(await sb.from('osce_live_sessions').update(body).eq('id', id));
    const row = must(await sb.from('osce_live_sessions').select('*').eq('id', id).maybeSingle());
    noteServerClock(row && row.updated_at);
    return osceSessionFrom(row);
  };
  S.watchOsceSession = (examineeId, onChange) => {
    if (!sb || !examineeId || !sb.channel) return () => {};
    const channel = sb.channel('osce-live-' + examineeId).on('postgres_changes', {
      event: '*', schema: 'public', table: 'osce_live_sessions', filter: 'examinee_id=eq.' + examineeId,
    }, (payload) => {
      const row = payload && payload.new;
      if (row && row.id) onChange(osceSessionPatch(row));
    }).subscribe();
    return () => {
      try { channel.unsubscribe(); } catch { /* already closed */ }
      try { sb.removeChannel(channel); } catch { /* already closed */ }
    };
  };
  S.saveOsceAttempt = async (row) => {
    if (!row.sessionId) throw new Error('End the station from the running exam.');
    ownExamineeOrThrow(row.examineeId);
    const id = must(await sb.rpc('osce_finish', {
      p_session: row.sessionId,
      p_total: row.total,
      p_items: row.items || [],
      p_notes: row.notes || null,
    }));
    const at = new Date().toISOString();
    const mapped = osceAttemptFrom({
      id, examinee_id: row.examineeId, station_id: row.stationId, examiner_user_id: S.me.uid || '',
      total_score: row.total, item_scores: row.items, examiner_notes: row.notes || '', completed_at: at,
    });
    if (S.data && S.data.osce) {
      const list = S.data.osce.attempts || [];
      if (!list.some((item) => item.id === id)) S.data.osce.attempts = list.concat([mapped]);
    }
    return mapped;
  };

  S.saveFile = async (filename, text) => {
    const blob = new Blob([text], { type: filename.endsWith('.csv') ? 'text/csv;charset=utf-8' : 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
  };

  window.__kkuhDiag = {
    note: noteReload,
    reload: (reason) => S.reload(reason),
    entries: () => S.diagnostics.slice(),
    holding: () => !!S.osceHold,
    catalog: () => JSON.parse(JSON.stringify(catalogStats)),
  };
  window.DeptApp.start(S);
})();
