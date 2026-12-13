/* Department site: old links that moved to capsychiatry.org.
   Netlify redirects (netlify.toml) cover public paths on kkuh-cap-hub.netlify.app.
   This script covers in-app routes the server never sees (#refill, ?page=places,
   /osce/station/…). Status is a normal navigation; the Netlify rules are 302
   until Day 6, when they become 301. Other hosts (previews, localhost) stay here. */
(function () {
  'use strict';
  var HOST = 'kkuh-cap-hub.netlify.app';
  var DEST = 'https://capsychiatry.org';
  var MOVED = {
    cl: 1, reports: 1, excuse: 1, files: 1, cosign: 1, panel: 1, nurse: 1, refill: 1,
    slots: 1, inref: 1, intake: 1, waits: 1, queries: 1, places: 1, slack: 1, study: 1,
    osce: 1, results: 1, 'soe-self-training': 1, mcq: 1, 'book-red': 1, 'book-dsm': 1,
    'book-dulcan': 1, qbank: 1, mail: 1, mylog: 1, mytask: 1, resources: 1, trainees: 1, rconfirm: 1
  };
  if (location.hostname !== HOST) return;
  function pageOf(raw) {
    var text = String(raw || '').split('?')[0].replace(/^\/+/, '');
    var part = text.split('/')[0];
    return MOVED[part] ? part : '';
  }
  var path = String(location.pathname || '');
  var pathPage = pageOf(path);
  // A real path such as /osce/station/… keeps that path and query. The server
  // redirect does the same. This runs only if the page was still served here.
  if (pathPage && path !== '/' && path !== '/index.html') {
    location.replace(DEST + path + (location.search || '') + (location.hash || ''));
    return;
  }
  var hashPage = pageOf((location.hash || '').replace(/^#\/?/, ''));
  var queryPage = '';
  try { queryPage = pageOf(new URLSearchParams(location.search).get('page') || ''); } catch (e) { queryPage = ''; }
  if (!hashPage && !queryPage) return;
  var hash = location.hash || '';
  if (!hash && queryPage) hash = '#' + queryPage;
  location.replace(DEST + '/' + (location.search || '') + hash);
})();
