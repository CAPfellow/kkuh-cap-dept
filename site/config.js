// The only place the department site stores its Supabase address and anon key.
// The anon key is meant to be public. Row-level security protects the data.
// Never put the service_role / secret key in this file or anywhere under site/.
//
// TODO (Day 5): point these two values at the department Supabase project
// ref odlrbcsfmqzzjtmcjvia (URL https://odlrbcsfmqzzjtmcjvia.supabase.co and that
// project's anon / publishable key). Leave the current project values until that
// switch. Do not change the live capsychiatry.org project from this branch.
window.APP_CONFIG = {
  supabaseUrl: 'https://eprpimkbcwjqjoxirngd.supabase.co',
  supabaseAnonKey: 'sb_publishable_OnD1Fs6gqaX_EqBQs3QD0A_ytF2_avI',
};
