/* Manual presentation reminder helpers. The server still resolves who is mailed. */
(function (root) {
  'use strict';

  const EVERYONE_GROUPS = ['resident', 'fellow', 'consultant', 'rotresident', 'rotfellow'];
  const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const MONTHS_LONG = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  const KNOWN_PLACEHOLDERS = ['name', 'role', 'presenter', 'date', 'time'];
  const TEMPLATE_LIMIT = 20;
  const BUILTIN_ID = 'builtin';

  const BUILTIN_SUBJECT = 'Reminder: Dr. [Presenter] is presenting on [Date]';
  const BUILTIN_MESSAGE = [
    'Dear Dr. [Name],',
    '',
    'This is a kind reminder that Dr. [Presenter] is scheduled to present during the Child and Adolescent Psychiatry academic activity on [Date], at [Time].',
    '',
    'You are receiving this reminder as [Role].',
    '',
    'Best regards,',
    'Chief Fellow',
    'Child and Adolescent Psychiatry',
  ].join('\n');

  function parseISO(iso) {
    const parts = String(iso || '').split('-').map(Number);
    if (parts.length !== 3 || parts.some((n) => !n && n !== 0)) return null;
    return new Date(Date.UTC(parts[0], parts[1] - 1, parts[2]));
  }

  function longDate(iso) {
    const dt = parseISO(iso);
    if (!dt) return String(iso || '');
    return DAYS[dt.getUTCDay()] + ' ' + dt.getUTCDate() + ' ' + MONTHS[dt.getUTCMonth()] + ' ' + dt.getUTCFullYear();
  }

  function reminderDate(iso) {
    const dt = parseISO(iso);
    if (!dt) return String(iso || '');
    return DAYS[dt.getUTCDay()] + ', ' + dt.getUTCDate() + ' ' + MONTHS_LONG[dt.getUTCMonth()] + ' ' + dt.getUTCFullYear();
  }

  function reminderTime(startTime) {
    const match = String(startTime || '').match(/^(\d{1,2}):(\d{2})/);
    if (!match) return '';
    let hour = Number(match[1]);
    const minute = match[2];
    const suffix = hour >= 12 ? 'PM' : 'AM';
    hour = hour % 12;
    if (hour === 0) hour = 12;
    return hour + ':' + minute + ' ' + suffix;
  }

  function titledName(raw) {
    let name = String(raw || '').trim().replace(/\s+/g, ' ');
    name = name.replace(/^(dr\.\s*|dr\s+)/i, '');
    const prof = /^(prof\.\s*|prof\s+|prof\.?$)/i.test(name);
    return { text: name, prof: prof };
  }

  function dropMissingTime(text) {
    return String(text || '')
      .replace(/,\s*at\s*\[time\]/gi, '')
      .replace(/\s+at\s*\[time\]/gi, '');
  }

  function fillReminderText(text, values, opts) {
    const keep = opts || {};
    let src = String(text || '');
    const time = values && values.time ? String(values.time) : '';
    if (!time && keep.fillTime !== false) src = dropMissingTime(src);
    const nameInfo = titledName(values && values.name);
    const presenterInfo = titledName(values && values.presenter);
    return src.replace(/(Dr\.?)(\s*)\[(name|presenter)\]|\[(name|role|presenter|date|time)\]/gi, (all, dr, sp, titledKey, plainKey) => {
      const key = String(titledKey || plainKey || '').toLowerCase();
      if ((key === 'name' || key === 'role') && keep.keepPersonal) return all;
      if (key === 'name') {
        if (!titledKey) return nameInfo.text;
        return nameInfo.prof ? nameInfo.text : dr + sp + nameInfo.text;
      }
      if (key === 'presenter') {
        if (!titledKey) return presenterInfo.text;
        return presenterInfo.prof ? presenterInfo.text : dr + sp + presenterInfo.text;
      }
      if (key === 'role') return String((values && values.role) || '');
      if (key === 'date') return String((values && values.date) || '');
      if (key === 'time') return time;
      return all;
    });
  }

  function fillPresentationFields(text, pres, presenterName) {
    return fillReminderText(text, {
      presenter: presenterName || '',
      date: reminderDate(pres && pres.date),
      time: reminderTime(pres && pres.startTime),
    }, { keepPersonal: true });
  }

  function unknownPlaceholders(text) {
    const found = [];
    const seen = {};
    String(text || '').replace(/\[([^\[\]]+)\]/g, (all, inner) => {
      const key = String(inner || '').trim().toLowerCase();
      if (KNOWN_PLACEHOLDERS.indexOf(key) >= 0) return all;
      if (!seen[key]) {
        seen[key] = true;
        found.push(all);
      }
      return all;
    });
    return found;
  }

  function roleWording(member, presenterId, supervisorId) {
    if (!member) return '';
    if (presenterId && member.id === presenterId) return 'the presenter';
    if (supervisorId && member.id === supervisorId) return 'the assigned supervisor for the presenter';
    if (member.grp === 'resident' || member.grp === 'rotresident') return 'a resident in the department';
    if (member.grp === 'fellow' || member.grp === 'rotfellow') return 'a fellow in the department';
    if (member.grp === 'consultant') return 'a consultant in the department';
    return '';
  }

  function builtinTemplate() {
    return {
      id: BUILTIN_ID,
      name: 'Presentation reminder',
      subject: BUILTIN_SUBJECT,
      message: BUILTIN_MESSAGE,
      builtin: true,
    };
  }

  function cleanTemplate(raw, builtin) {
    if (!raw || typeof raw !== 'object') return null;
    const name = String(raw.name || '').trim();
    const subject = String(raw.subject || '').replace(/[\r\n]+/g, ' ').trim();
    const message = String(raw.message || '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
    if (!name || name.length > 80) return null;
    if (!subject || subject.length > 180) return null;
    if (!message.trim() || message.length > 8000) return null;
    const id = builtin ? BUILTIN_ID : String(raw.id || '').trim();
    if (!builtin && !/^[A-Za-z0-9._-]{1,40}$/.test(id)) return null;
    return { id: id, name: name, subject: subject, message: message, builtin: !!builtin };
  }

  function readTemplates(saved) {
    const builtin = builtinTemplate();
    const fallback = { templates: [builtin], defaultId: BUILTIN_ID, malformed: false };
    if (saved == null) return fallback;
    if (typeof saved !== 'object' || Array.isArray(saved)) {
      fallback.malformed = true;
      return fallback;
    }
    const templates = [];
    const override = cleanTemplate(saved.builtin, true);
    templates.push(override || builtin);
    const items = Array.isArray(saved.items) ? saved.items : null;
    if (saved.items != null && !items) {
      fallback.malformed = true;
      return fallback;
    }
    (items || []).forEach((item) => {
      if (templates.length >= TEMPLATE_LIMIT) return;
      const cleaned = cleanTemplate(item, false);
      if (!cleaned || cleaned.id === BUILTIN_ID) return;
      if (templates.some((row) => row.id === cleaned.id)) return;
      templates.push(cleaned);
    });
    let defaultId = String(saved.defaultId || BUILTIN_ID);
    if (!templates.some((row) => row.id === defaultId)) defaultId = BUILTIN_ID;
    return { templates: templates, defaultId: defaultId, malformed: false };
  }

  function templateById(book, id) {
    const list = (book && book.templates) || [builtinTemplate()];
    return list.find((row) => row.id === id) || list.find((row) => row.id === ((book && book.defaultId) || BUILTIN_ID)) || builtinTemplate();
  }

  function packTemplates(book) {
    const templates = (book && book.templates) || [];
    const builtin = templates.find((row) => row.id === BUILTIN_ID) || builtinTemplate();
    const original = builtinTemplate();
    const overridden = builtin.subject !== original.subject || builtin.message !== original.message || builtin.name !== original.name;
    return {
      defaultId: (book && book.defaultId) || BUILTIN_ID,
      builtin: overridden ? { name: builtin.name, subject: builtin.subject, message: builtin.message } : null,
      items: templates.filter((row) => row.id !== BUILTIN_ID).map((row) => ({
        id: row.id, name: row.name, subject: row.subject, message: row.message,
      })),
    };
  }

  function validateTemplateDraft(draft, book, editingId) {
    const name = String((draft && draft.name) || '').trim();
    const subject = String((draft && draft.subject) || '').replace(/[\r\n]+/g, ' ').trim();
    const message = String((draft && draft.message) || '');
    if (!name) return 'Write a name for this template.';
    if (name.length > 80) return 'The name is too long.';
    if (!subject) return 'Write a subject.';
    if (subject.length > 180) return 'The subject is too long.';
    if (!message.trim()) return 'Write a message.';
    if (message.length > 8000) return 'The message is too long.';
    const others = ((book && book.templates) || []).filter((row) => row.id !== editingId);
    if (others.some((row) => row.name.toLowerCase() === name.toLowerCase())) return 'Another template already uses that name.';
    if (!editingId && ((book && book.templates) || []).length >= TEMPLATE_LIMIT) return 'There are already ' + TEMPLATE_LIMIT + ' templates.';
    return '';
  }

  function upcomingPresentations(list, today) {
    return (list || []).filter((p) => {
      if (!p) return false;
      if (p.kind !== 'talk' && p.kind !== 'course') return false;
      if (!p.memberId) return false;
      return String(p.date || '') >= String(today || '');
    }).slice().sort((a, b) => String(a.date).localeCompare(String(b.date))
      || String(a.startTime || '').localeCompare(String(b.startTime || ''))
      || String(a.id || '').localeCompare(String(b.id || '')));
  }

  function presentationLabel(p, nameOf) {
    const who = nameOf ? nameOf(p.memberId) : (p.memberId || '');
    const topic = p.topic ? ' · ' + p.topic : '';
    const time = p.startTime ? ' · ' + p.startTime : '';
    return longDate(p.date) + time + ' · ' + who + topic;
  }

  function defaultSubject(pres, presenterName, template) {
    const source = (template && template.subject) || BUILTIN_SUBJECT;
    return fillPresentationFields(source, pres, presenterName);
  }

  function defaultMessage(pres, presenterName, template) {
    const source = (template && template.message) || BUILTIN_MESSAGE;
    return fillPresentationFields(source, pres, presenterName);
  }

  function defaultsNeedRefresh(edited) {
    return !edited;
  }

  function fieldNeedsRefresh(edited) {
    return !edited;
  }

  function staleTextNote(editedSubject, editedMessage, reason) {
    if (editedSubject || editedMessage) {
      if (reason === 'template') return 'The text may still be from the previous template.';
      return 'The text may still name the previous presentation.';
    }
    return '';
  }

  function previewIsCurrent(seq, current) {
    return seq === current;
  }

  function progressLabel(handled, total) {
    return 'Sending ' + (Number(handled) || 0) + ' of ' + (Number(total) || 0);
  }

  function resultMessage(status) {
    const sent = Number(status && status.sent) || 0;
    const skipped = Number(status && status.skipped) || 0;
    const failed = Number(status && status.failed) || 0;
    const pending = Number(status && status.pending) || 0;
    const parts = [];
    if (status && status.testMode) {
      if (sent > 0) parts.push('The test copy was handed to Gmail for the admin.');
      else if (failed > 0) parts.push('The test copy failed.');
    } else if (sent > 0) {
      parts.push('Reminder handed to Gmail for ' + sent + (sent === 1 ? ' person.' : ' people.'));
    }
    if (failed > 0 && !(status && status.testMode)) parts.push(failed + ' failed.');
    if (skipped > 0) parts.push(skipped + ' skipped.');
    if (pending > 0) parts.push('Some emails are still being sent. The result will show in Settings, Reminder emails.');
    return parts.join(' ') || 'No emails were queued.';
  }

  function defaultAudience() {
    return { presenter: true, supervisor: false, residents: false, consultants: false, everyone: false };
  }

  function audienceChosen(audience) {
    const a = audience || {};
    return !!(a.presenter || a.supervisor || a.residents || a.consultants || a.everyone);
  }

  function memberActive(member, today, rosterIds, rosterMonthsExist) {
    if (!member) return false;
    if (member.grp === 'resident') {
      if (!rosterMonthsExist) return true;
      return (rosterIds || []).indexOf(member.id) >= 0;
    }
    if (member.from && today < member.from) return false;
    if (member.to && today > member.to) return false;
    return true;
  }

  function resolveRecipients(opts) {
    const members = opts.members || [];
    const byId = {};
    members.forEach((m) => { if (m && m.id) byId[m.id] = m; });
    const pres = opts.presentation;
    const audience = opts.audience || defaultAudience();
    const today = opts.today;
    const rosterIds = opts.rosterIds || [];
    const rosterMonthsExist = !!opts.rosterMonthsExist;
    const chosen = {};
    const add = (id) => {
      const m = byId[id];
      if (!m || !memberActive(m, today, rosterIds, rosterMonthsExist)) return;
      chosen[m.id] = m;
    };

    if (audience.everyone) {
      members.forEach((m) => {
        if (m && EVERYONE_GROUPS.indexOf(m.grp) >= 0) add(m.id);
      });
    }
    if (audience.residents) members.forEach((m) => { if (m && m.grp === 'resident') add(m.id); });
    if (audience.consultants) members.forEach((m) => { if (m && m.grp === 'consultant') add(m.id); });
    if (audience.presenter && pres && pres.memberId) add(pres.memberId);
    const presenter = pres && pres.memberId ? byId[pres.memberId] : null;
    if (audience.supervisor && presenter && presenter.supervisorId) add(presenter.supervisorId);

    const recipients = [];
    const skipped = [];
    Object.keys(chosen).sort((a, b) => {
      const A = chosen[a], B = chosen[b];
      return (A.sort ?? 50) - (B.sort ?? 50) || String(A.name || '').localeCompare(String(B.name || '')) || a.localeCompare(b);
    }).forEach((id) => {
      const m = chosen[id];
      const email = String(m.email || '').trim();
      const role = roleWording(m, pres && pres.memberId, presenter && presenter.supervisorId);
      if (!email) skipped.push({ id: m.id, name: m.name, reason: 'no email address', role: role });
      else recipients.push({ id: m.id, name: m.name, role: role });
    });
    return { recipients, skipped, count: recipients.length };
  }

  function supervisorState(presentation, members, today, rosterIds, rosterMonthsExist) {
    const byId = {};
    (members || []).forEach((m) => { if (m && m.id) byId[m.id] = m; });
    const presenter = presentation && presentation.memberId ? byId[presentation.memberId] : null;
    if (!presenter || !presenter.supervisorId) {
      return { enabled: false, reason: 'This presenter has no supervisor.' };
    }
    const supervisor = byId[presenter.supervisorId];
    if (!supervisor || !memberActive(supervisor, today, rosterIds, rosterMonthsExist)) {
      return { enabled: false, reason: 'Their supervisor is no longer active.' };
    }
    return { enabled: true, reason: '' };
  }

  function sendButtonLabel(count, testMode) {
    if (testMode) return 'Send test copy to the admin';
    const n = Number(count) || 0;
    return 'Send to ' + n + (n === 1 ? ' person' : ' people');
  }

  function missingRpcMessage(err) {
    const msg = String((err && err.message) || err || '');
    if (/admin_manual_reminder_|schema cache|does not exist|PGRST202|404/i.test(msg)) {
      return 'The send reminder database update is not installed yet. Ask for that update before sending.';
    }
    return '';
  }

  function oldDatabaseMessage(preview) {
    if (preview && preview.supportsPlaceholders) return '';
    return 'This page needs a newer database update before it can fill in each person\'s name. Ask for that update before sending.';
  }

  root.ManualReminder = {
    EVERYONE_GROUPS,
    KNOWN_PLACEHOLDERS,
    TEMPLATE_LIMIT,
    BUILTIN_ID,
    BUILTIN_SUBJECT,
    BUILTIN_MESSAGE,
    longDate,
    reminderDate,
    reminderTime,
    titledName,
    fillReminderText,
    fillPresentationFields,
    unknownPlaceholders,
    roleWording,
    builtinTemplate,
    readTemplates,
    templateById,
    packTemplates,
    validateTemplateDraft,
    upcomingPresentations,
    presentationLabel,
    defaultSubject,
    defaultMessage,
    defaultsNeedRefresh,
    fieldNeedsRefresh,
    staleTextNote,
    previewIsCurrent,
    progressLabel,
    resultMessage,
    pendingPollMs: 1000,
    pendingWaitMs: 15000,
    defaultAudience,
    audienceChosen,
    memberActive,
    resolveRecipients,
    supervisorState,
    sendButtonLabel,
    missingRpcMessage,
    oldDatabaseMessage,
  };
})(typeof globalThis !== 'undefined' ? globalThis : this);
