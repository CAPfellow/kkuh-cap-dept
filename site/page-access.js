/* Page-access helpers shared by the hub and the node tests.
   The screen rules stay in app.js. This file only groups people and
   decides which ticks would change. */
(function (root) {
  'use strict';

  var ADMIN_ONLY = ['approvals', 'accounts', 'settings'];
  // The pages app_page ignores inside a saved members.pages list. Same array as the database.
  var PAGE_ADMIN = ['approvals', 'accounts', 'settings', 'svc'];
  // One list, matched to database/schema.sql. A page is in exactly one group.
  // home: Home cannot be closed. It reads the signed-in person's own member row.
  // database: closing the page blocks its rows. A shared table stays readable
  //   while any page that needs it is still open. See the page-to-table map in
  //   database/2026-11-29-true-page-lock.sql.
  // switch: user_has_osce_access and user_has_soe_access ignore added and removed pages.
  //   SOE station files follow user_has_soe_access. The question bank, including
  //   Alameera work, follows user_has_mcq_access.
  // admin: the rows are limited to the admin role, or the page stays with that role.
  //   The settings and access config keys stay readable, because Home uses them.
  // PARTIAL and MENU_ONLY are empty. Those pages are locked in the database now.
  var HOME = ['home'];
  var DATABASE = [
    'oncall', 'cases', 'clcounts', 'clinicnew', 'consults', 'leave',
    'schedule', 'pres', 'people', 'rosters', 'mine', 'svc',
    'fellow', 'fellowleave', 'fellowconsult', 'fellowreport', 'fellowscreen',
  ];
  var PARTIAL = [];
  var SWITCH = [];
  var MENU_ONLY = [];
  var CATS = [
    ['consultant', 'Consultants', ['consultant']],
    ['fellow', 'Fellows', ['fellow']],
    ['resident', 'Residents', ['resident']],
    ['rotator', 'Rotators', ['rotfellow', 'rotresident']],
    ['other', 'Other', ['admin', 'chief', 'cliniccoord', 'rescoord', 'viewer']],
    ['all', 'All', null],
  ];

  function grantKey(page) {
    if (page === 'book-red' || page === 'book-dsm' || page === 'book-dulcan') return 'mcq';
    // Monthly CL Counts is its own page. It does not open CL case rows.
    return page;
  }

  function lockKind(page) {
    var key = grantKey(page);
    if (key === 'home') return 'home';
    if (SWITCH.indexOf(key) >= 0) return 'switch';
    if (ADMIN_ONLY.indexOf(key) >= 0) return 'admin';
    if (DATABASE.indexOf(key) >= 0) return 'database';
    return 'menu';
  }

  function lockLabel(page) {
    var kind = lockKind(page);
    if (kind === 'home') return 'Home stays open';
    if (kind === 'database') return 'Locked in database';
    if (kind === 'switch') return 'Follows the examinee switch';
    if (kind === 'admin') return 'Admin only';
    return 'Menu only';
  }

  function lockNote(page) {
    var key = grantKey(page);
    if (key === 'home') return 'Home stays open for every account. It shows your own name. Today\'s clinics stay with Clinic schedule.';
    if (key === 'reports') return 'Closing this page blocks report rows, including your own. Report assignments follow this page.';
    if (key === 'refill') return 'Closing this page blocks refill requests. The nursing desk still shows a request that came from nursing, when that page is open.';
    if (key === 'mine') return 'Closing this page hides your own list. A row stays on its own page. A topic you sent needs Monday activities.';
    if (key === 'pres') return 'Closing this page blocks the programme, the slides, and a topic you sent.';
    if (key === 'schedule') return 'Closing this page blocks the clinic pattern and who is in clinic. Home no longer shows today\'s clinics.';
    if (key === 'people') return 'Closing this page blocks the directory. Home still shows your own name.';
    if (key === 'rosters') return 'Closing this page blocks the monthly roster editor. Clinic schedule still reads who is present when that page is open.';
    if (key === 'slack') return 'Closing this page blocks connecting Slack. The connection saved on your own account stays on your profile.';
    if (key === 'nurse') return 'Closing this page blocks the nursing desk. Refill requests stay on their own page.';
    if (key === 'clcounts') return 'Closing this page blocks the monthly counts.';
    if (['cases', 'cl', 'clinicnew', 'consults', 'leave', 'excuse', 'cosign'].indexOf(key) >= 0) return 'Closing this page blocks those rows, including your own.';
    if (key === 'soe-self-training') return 'This follows the examinee switch and the SOE setting. Station files follow the same switch. It is not changed here.';
    if (SWITCH.indexOf(key) >= 0) return 'This follows the examinee switch. It is not changed here.';
    if (key === 'settings') return 'Only the admin opens this page. The department name and the menu list stay readable, because Home uses them.';
    if (ADMIN_ONLY.indexOf(key) >= 0) return 'Only the admin can read these rows.';
    if (key === 'svc') return 'Closing this page blocks the service visit view. Only the admin adds or changes visits. This tick does not open the on-call rota or the department list, and it is not a role default.';
    if (key === 'fellow') return 'Closing this page blocks the fellow overview. Each other fellow section stays on its own page.';
    if (key === 'fellowleave') return 'Closing this page blocks fellow leave records. Resident leave stays on its own page.';
    if (key === 'fellowconsult') return 'Closing this page blocks fellow consultation cases. Resident consultations stay on their own page.';
    if (key === 'fellowreport') return 'Closing this page blocks fellow medical-report cases. Resident reports stay on their own page.';
    if (key === 'fellowscreen') return 'Closing this page blocks the screening clinic week. The saved plan stays readable on any other fellow page that is still open.';
    if (key === 'files') return 'Closing this page blocks the file list and the download.';
    if (key === 'mcq') return 'For anyone except the admin, closing this page blocks the questions, including Alameera work. The admin keeps them.';
    if (DATABASE.indexOf(key) >= 0) return 'Closing this page blocks its rows.';
    return 'Closing this page hides it in the menu. The rows stay readable.';
  }

  function lockEmpty(page) {
    var kind = lockKind(page);
    if (kind === 'home') return 'Home stays open for every account.';
    if (kind === 'menu' || kind === 'partial') return 'Nobody with an account has this in the menu.';
    return 'Nobody with an account can open this page.';
  }

  // The baseline app_page uses, before added and removed pages.
  // pages is the saved members.pages array, or null when the role default applies.
  // roleHas is that role default. alameera is the refill name grant, for any role.
  function grantHeld(role, pages, page, roleHas, alameera) {
    var personal = role !== 'admin' && Array.isArray(pages);
    if (page === 'home') return true;
    if (personal) {
      if (page === 'refill' && alameera) return true;
      if (PAGE_ADMIN.indexOf(page) >= 0) return false;
      return pages.indexOf(page) >= 0;
    }
    return !!roleHas || (page === 'refill' && !!alameera);
  }

  function categoryOf(role) {
    for (var i = 0; i < CATS.length; i++) {
      var roles = CATS[i][2];
      if (roles && roles.indexOf(role) >= 0) return CATS[i][0];
    }
    return 'other';
  }

  function inCategory(role, cat) {
    if (cat === 'all') return true;
    return categoryOf(role) === cat;
  }

  // rows are { userId, open }. draft is { userId: boolean }.
  // Only a tick that differs from the current grant is returned.
  function changes(rows, draft) {
    var out = [];
    (rows || []).forEach(function (row) {
      if (!row || !row.userId) return;
      var want = !!(draft && draft[row.userId]);
      if (want !== !!row.open) out.push({ userId: row.userId, open: want });
    });
    return out;
  }

  // Settings stays on so the admin can always reach this switch.
  // Accounts is a normal page: turning it off hides the account list,
  // and Settings does not need it.
  var ALWAYS_ON = ['settings'];

  // Public HTML pages. They are not in the hub page list and have no sign-in gate,
  // so this switch cannot hide them.
  var PUBLIC_PAGES = [];

  // off is the saved list of page ids that are turned off. A missing list means every page is on.
  function pageActive(off, page) {
    if (!page || ALWAYS_ON.indexOf(page) >= 0) return true;
    var list = Array.isArray(off) ? off : [];
    return list.indexOf(page) < 0;
  }

  // The list to save after one tick. Settings is never stored as off.
  // wantOn true removes the page. wantOn false adds it.
  function activeOffList(off, page, wantOn) {
    var list = [];
    (Array.isArray(off) ? off : []).forEach(function (id) {
      if (!id || ALWAYS_ON.indexOf(id) >= 0 || id === page || list.indexOf(id) >= 0) return;
      list.push(id);
    });
    if (!wantOn && page && ALWAYS_ON.indexOf(page) < 0 && list.indexOf(page) < 0) list.push(page);
    return list;
  }

  // One tick for a whole category. Settings is never stored as off.
  function activeGroupOff(off, pages, wantOn) {
    var list = Array.isArray(off) ? off.slice() : [];
    (pages || []).forEach(function (id) {
      list = activeOffList(list, id, !!wantOn);
    });
    return list;
  }

  // 'on' when every switchable page is on, 'off' when every one is off, 'mixed' otherwise.
  // Settings does not count: it cannot be turned off.
  function groupTickState(off, pages) {
    var ids = [];
    (pages || []).forEach(function (id) {
      if (!id || ALWAYS_ON.indexOf(id) >= 0 || ids.indexOf(id) >= 0) return;
      ids.push(id);
    });
    if (!ids.length) return 'on';
    var on = 0;
    ids.forEach(function (id) { if (pageActive(off, id)) on += 1; });
    if (on === 0) return 'off';
    if (on === ids.length) return 'on';
    return 'mixed';
  }

  // Who a saved off-list hides.
  // everyoneOff is config.activePages (Everyone else). It keeps its old meaning.
  // mineOff is config.activePagesMine (Only me), and it applies only to the owner.
  // ownerExempt is true only after the database update is applied. Until then the
  // owner stays on the everyone list too, so the menu and the rows still match.
  function viewHidden(page, everyoneOff, mineOff, viewer, ownerExempt) {
    if (!page || ALWAYS_ON.indexOf(page) >= 0) return false;
    var everyone = !pageActive(everyoneOff, page);
    if (viewer === 'owner' && ownerExempt) return !pageActive(mineOff, page);
    if (viewer === 'owner') return everyone || !pageActive(mineOff, page);
    return everyone;
  }

  function wholeNumber(value) {
    var text = String(value == null ? '' : value).trim();
    if (!/^\d+$/.test(text)) return null;
    var n = Number(text);
    if (!isFinite(n) || n > 100000) return null;
    return n;
  }

  function adjustPart(value) {
    var n = Number(value);
    if (!isFinite(n)) return 0;
    n = Math.trunc(n);
    if (n > 100000) return 100000;
    if (n < -100000) return -100000;
    return n;
  }

  // Shown number = cases counted for that month + the admin's adjustment.
  // The adjustment is stored on its own. It never adds a case row.
  function clShown(raw, adjust) {
    var rawA = adjustPart(raw && raw.admission);
    var rawC = adjustPart(raw && raw.consultation);
    var dA = adjustPart(adjust && adjust.admission);
    var dC = adjustPart(adjust && adjust.consultation);
    function add(base, delta) {
      var n = base + delta;
      return n < 0 ? 0 : n;
    }
    return {
      admission: add(rawA, dA),
      consultation: add(rawC, dC),
      unspecified: adjustPart(raw && raw.unspecified),
      rawAdmission: rawA,
      rawConsultation: rawC,
      deltaAdmission: dA,
      deltaConsultation: dC,
      manual: dA !== 0 || dC !== 0,
    };
  }

  // The number the admin typed, minus the cases, is what gets stored.
  function clDelta(rawCount, entered) {
    var typed = wholeNumber(entered);
    if (typed == null) return null;
    return typed - adjustPart(rawCount);
  }

  // A field that still shows the number already on the page keeps its stored
  // adjustment. The shown total can be clamped to zero, so saving it unchanged
  // must not replace a negative adjustment with a smaller one.
  function clKeptDelta(shown, raw, stored, typed) {
    var n = wholeNumber(typed);
    if (n == null) return null;
    if (n === adjustPart(shown)) return adjustPart(stored);
    return n - adjustPart(raw);
  }

  var api = {
    ADMIN_ONLY: ADMIN_ONLY,
    PAGE_ADMIN: PAGE_ADMIN,
    HOME: HOME,
    DATABASE: DATABASE,
    PARTIAL: PARTIAL,
    SWITCH: SWITCH,
    MENU_ONLY: MENU_ONLY,
    CATS: CATS,
    grantKey: grantKey,
    lockKind: lockKind,
    lockLabel: lockLabel,
    lockNote: lockNote,
    lockEmpty: lockEmpty,
    grantHeld: grantHeld,
    categoryOf: categoryOf,
    inCategory: inCategory,
    changes: changes,
    ALWAYS_ON: ALWAYS_ON,
    PUBLIC_PAGES: PUBLIC_PAGES,
    pageActive: pageActive,
    activeOffList: activeOffList,
    activeGroupOff: activeGroupOff,
    groupTickState: groupTickState,
    viewHidden: viewHidden,
    wholeNumber: wholeNumber,
    clShown: clShown,
    clDelta: clDelta,
    clKeptDelta: clKeptDelta,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.PageAccess = api;
})(typeof window !== 'undefined' ? window : globalThis);
