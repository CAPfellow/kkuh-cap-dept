/* Dated open/closed changes for one clinic. The weekly pattern stays the regular
   schedule. A change covers its dates only; after the end date the pattern shows
   again. An empty end date means from the start date onward.
   Keep supabase/functions/slack-hub/rotation.js in step with covering() and isClosed(). */
(function (root) {
  'use strict';

  const FAR = '9999-12-31';
  const endOf = (row) => (row && row.to ? row.to : FAR);

  function covers(row, date) {
    return !!(row && row.clinicKey && row.from && date && row.from <= date && date <= endOf(row));
  }

  // The change in force on that date. A later start wins. The same start keeps the newer row.
  function covering(rows, key, date) {
    const hits = (rows || []).filter((s) => s && s.clinicKey === key && covers(s, date));
    hits.sort((a, b) => (a.from < b.from ? 1 : a.from > b.from ? -1 : String(b.at || '').localeCompare(String(a.at || ''))));
    return hits[0] || null;
  }

  function isClosed(rows, key, date, patternClosed) {
    const span = covering(rows, key, date);
    if (span) return span.state === 'closed';
    return !!patternClosed;
  }

  // Another change for the same clinic whose dates touch this one, or null.
  function overlaps(rows, row) {
    if (!row || !row.clinicKey || !row.from) return null;
    const start = row.from;
    const end = endOf(row);
    return (rows || []).find((s) => s && s.id !== row.id && s.clinicKey === row.clinicKey && s.from && s.from <= end && start <= endOf(s)) || null;
  }

  function active(row, today) {
    return !!(row && row.from && today && row.from <= today && today <= endOf(row));
  }

  function upcoming(row, today) {
    return !!(row && row.from && today && row.from > today);
  }

  root.ClinicEdits = { endOf, covers, covering, isClosed, overlaps, active, upcoming };
})(typeof window !== 'undefined' ? window : globalThis);
