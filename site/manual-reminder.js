/* Manual presentation reminder helpers. The server still resolves who is mailed. */
(function (root) {
  'use strict';

  const EVERYONE_GROUPS = ['resident', 'fellow', 'consultant', 'rotresident', 'rotfellow'];
  const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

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

  function defaultSubject(pres, presenterName) {
    const name = presenterName || 'The presenter';
    return 'Reminder: ' + name + ' is presenting on ' + longDate(pres && pres.date);
  }

  function defaultMessage(pres, presenterName) {
    const name = presenterName || 'The presenter';
    const when = longDate(pres && pres.date);
    const time = pres && pres.startTime ? ' at ' + pres.startTime : '';
    return 'This is a reminder that ' + name + ' is presenting on ' + when + time + '.\n\nPlease keep that time free.';
  }

  function defaultsNeedRefresh(edited) {
    return !edited;
  }

  function fieldNeedsRefresh(edited) {
    return !edited;
  }

  function staleTextNote(editedSubject, editedMessage) {
    if (editedSubject || editedMessage) {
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
      if (!email) skipped.push({ id: m.id, name: m.name, reason: 'no email address' });
      else recipients.push({ id: m.id, name: m.name });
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

  root.ManualReminder = {
    EVERYONE_GROUPS,
    longDate,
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
  };
})(typeof globalThis !== 'undefined' ? globalThis : this);
