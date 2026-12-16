import { handleReminderMail } from "./handler.ts";
import { sendViaGmail } from "./smtp.ts";

Deno.serve(handleReminderMail({
  env: (name) => Deno.env.get(name),
  send: sendViaGmail,
  log: (message) => console.error(message),
}));
