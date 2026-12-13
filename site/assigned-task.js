/* Homepage task assignments. The database decides who can read and change a row.
   Dates are the Asia/Riyadh calendar date so a UTC clock does not show a task a day early. */
(function (root) {
  'use strict';

  function riyadhToday(now) {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Riyadh',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).formatToParts(now || new Date());
    const pick = (type) => {
      const part = parts.find((item) => item.type === type);
      return part ? part.value : '';
    };
    return pick('year') + '-' + pick('month') + '-' + pick('day');
  }

  function visibleOnHome(task, today) {
    if (!task || task.status === 'done') return false;
    const day = String(today || '');
    return !!task.visibleFrom && String(task.visibleFrom) <= day;
  }

  function badge(task, today) {
    if (!task) return { cls: 'info', label: '' };
    if (task.status === 'awaiting_admin_verification') return { cls: 'pending', label: 'Waiting for admin' };
    if (task.status === 'done') return { cls: 'approved', label: 'Done' };
    if (String(task.visibleFrom || '') < String(today || '')) return { cls: 'rejected', label: 'Overdue' };
    return { cls: 'info', label: 'To do' };
  }

  root.AssignedTask = { riyadhToday, visibleOnHome, badge };
})(typeof globalThis !== 'undefined' ? globalThis : this);
