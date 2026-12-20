/* Home-page reminder for a resident whose talk or course still has no topic.
   The window is the Riyadh calendar: today through 7 days from today, inclusive. */
(function (root) {
  'use strict';

  function addDays(iso, n) {
    const parts = String(iso || '').split('-').map(Number);
    if (parts.length !== 3 || parts.some((x) => !x && x !== 0)) return '';
    const dt = new Date(Date.UTC(parts[0], parts[1] - 1, parts[2] + n));
    const y = dt.getUTCFullYear();
    const m = String(dt.getUTCMonth() + 1).padStart(2, '0');
    const d = String(dt.getUTCDate()).padStart(2, '0');
    return y + '-' + m + '-' + d;
  }

  function topicBlank(topic) {
    return !topic || !String(topic).trim();
  }

  function inReminderWindow(presDate, today) {
    const date = String(presDate || '');
    const day = String(today || '');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return false;
    return date >= day && date <= addDays(day, 7);
  }

  function dueTopicReminders(presentations, opts) {
    const today = opts && opts.today;
    const memberId = opts && opts.memberId;
    const role = opts && opts.role;
    if (!memberId || role !== 'resident') return [];
    return (presentations || []).filter((p) => {
      if (!p) return false;
      if (p.kind !== 'talk' && p.kind !== 'course') return false;
      if (p.memberId !== memberId) return false;
      if (!topicBlank(p.topic)) return false;
      return inReminderWindow(p.date, today);
    }).slice().sort((a, b) => String(a.date).localeCompare(String(b.date)) || String(a.id || '').localeCompare(String(b.id || '')));
  }

  root.PresTopicReminder = { addDays, topicBlank, inReminderWindow, dueTopicReminders };
})(typeof globalThis !== 'undefined' ? globalThis : this);
