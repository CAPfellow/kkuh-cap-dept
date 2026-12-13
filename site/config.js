// The only place the department site stores its Supabase address and anon key.
// The anon key is meant to be public. Row-level security protects the data.
// Never put the service_role / secret key in this file or anywhere under site/.
//
// Day 5: this file points at the department project, ref odlrbcsfmqzzjtmcjvia.
// PLACEHOLDER: the department publishable/anon key was not in the handoff or
// the connected Supabase account. Replace PASTE_DEPARTMENT_PUBLISHABLE_KEY
// with that project's publishable key before the site is used. Do not put the
// service_role key here.
window.APP_CONFIG = {
  supabaseUrl: 'https://odlrbcsfmqzzjtmcjvia.supabase.co',
  supabaseAnonKey: 'PASTE_DEPARTMENT_PUBLISHABLE_KEY',
};
