// The only place the department site stores its Supabase address and anon key.
// The anon key is meant to be public. Row-level security protects the data.
// Never put the service_role / secret key in this file or anywhere under site/.
//
// Day 5: this file points at the department project, ref odlrbcsfmqzzjtmcjvia.
// The publishable key is public by design. Do not put the service_role key here.
window.APP_CONFIG = {
  supabaseUrl: 'https://odlrbcsfmqzzjtmcjvia.supabase.co',
  supabaseAnonKey: 'sb_publishable_S9X-CgGzkBY1M3LJNFlIwQ_nrM2VBrc',
};
