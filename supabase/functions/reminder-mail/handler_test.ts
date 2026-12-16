import assert from "node:assert/strict";
import { handleReminderMail, secretKeys } from "./handler.ts";
import { DEFAULT_FROM_NAME, DEFAULT_SMTP_USER, type OutboundMail } from "./transport.ts";

const SECRET = "sb_secret_test_only";

function envOf(map: Record<string, string | undefined>) {
  return (name: string) => map[name];
}

async function post(
  map: Record<string, string | undefined>,
  body: unknown,
  send: (message: OutboundMail) => Promise<void>,
  extra?: { method?: string; apikey?: string; raw?: string },
) {
  const logs: string[] = [];
  const handler = handleReminderMail({
    env: envOf(map),
    send,
    log: (message) => logs.push(message),
  });
  const headers = new Headers({ "content-type": "application/json" });
  if (extra?.apikey) headers.set("apikey", extra.apikey);
  const res = await handler(new Request("http://localhost/reminder-mail", {
    method: extra?.method ?? "POST",
    headers,
    body: extra?.raw ?? (extra?.method === "GET" ? undefined : JSON.stringify(body)),
  }));
  return { status: res.status, body: await res.json(), logs };
}

const ready = {
  SUPABASE_SECRET_KEYS: JSON.stringify({ default: SECRET }),
  GMAIL_SMTP_APP_PASSWORD: "abcd efgh ijkl mnop",
};

Deno.test("secret keys come from the injected service secrets only", () => {
  assert.deepEqual(
    secretKeys(envOf({
      SUPABASE_SERVICE_ROLE_KEY: "legacy-role",
      SUPABASE_SECRET_KEYS: JSON.stringify({ default: "sb_secret_a", billing: "sb_secret_b" }),
      SUPABASE_PUBLISHABLE_KEYS: JSON.stringify({ default: "sb_publishable_no" }),
    })),
    ["legacy-role", "sb_secret_a", "sb_secret_b"],
  );
});

Deno.test("missing app password is logged and does not send", async () => {
  let called = 0;
  const result = await post(
    { SUPABASE_SECRET_KEYS: JSON.stringify({ default: SECRET }) },
    { to: "admin@example.com", subject: "[TEST] Hello", html: "<p>Hi</p>" },
    () => {
      called += 1;
      return Promise.resolve();
    },
    { apikey: SECRET },
  );
  assert.equal(called, 0);
  assert.equal(result.status, 500);
  assert.equal(result.body.error, "GMAIL_SMTP_APP_PASSWORD is not set");
  assert.equal(
    result.logs.join("\n"),
    "GMAIL_SMTP_APP_PASSWORD is not set; reminder email was not sent.",
  );
});

Deno.test("a caller without the service secret cannot send", async () => {
  let called = 0;
  const result = await post(
    ready,
    { to: "admin@example.com", subject: "Hello", html: "<p>Hi</p>" },
    () => {
      called += 1;
      return Promise.resolve();
    },
    { apikey: "sb_publishable_public" },
  );
  assert.equal(called, 0);
  assert.equal(result.status, 401);
  assert.equal(result.logs.length, 0);
});

Deno.test("the message is handed to SMTP unchanged, with the default sender", async () => {
  const seen: OutboundMail[] = [];
  const html = "<p><b>Test mode.</b> This message would have gone to Ada.</p><p>Hello</p>";
  const result = await post(
    ready,
    { to: "admin@example.com", subject: "[TEST] Service visits next week", html },
    (message) => {
      seen.push(message);
      return Promise.resolve();
    },
    { apikey: SECRET },
  );
  assert.equal(result.status, 200);
  assert.deepEqual(result.body, { ok: true });
  assert.equal(seen.length, 1);
  assert.equal(seen[0].user, DEFAULT_SMTP_USER);
  assert.equal(seen[0].fromName, DEFAULT_FROM_NAME);
  assert.equal(seen[0].pass, "abcdefghijklmnop");
  assert.equal(seen[0].to, "admin@example.com");
  assert.equal(seen[0].subject, "[TEST] Service visits next week");
  assert.equal(seen[0].html, html);
});

Deno.test("sender env overrides replace the defaults", async () => {
  const seen: OutboundMail[] = [];
  await post(
    {
      ...ready,
      GMAIL_SMTP_USER: "other@example.com",
      GMAIL_SMTP_FROM_NAME: "Dept Desk",
    },
    { to: "admin@example.com", subject: "Hello", html: "<p>Hi</p>" },
    (message) => {
      seen.push(message);
      return Promise.resolve();
    },
    { apikey: SECRET },
  );
  assert.equal(seen[0].user, "other@example.com");
  assert.equal(seen[0].fromName, "Dept Desk");
});

Deno.test("an SMTP error is logged without the app password", async () => {
  const result = await post(
    ready,
    { to: "admin@example.com", subject: "Hello", html: "<p>Hi</p>" },
    () => Promise.reject(new Error("535 auth failed for abcdefghijklmnop")),
    { apikey: SECRET },
  );
  assert.equal(result.status, 500);
  assert.equal(result.logs.length, 1);
  assert.match(result.logs[0], /reminder-mail failed:/);
  assert.equal(result.logs[0].includes("abcdefghijklmnop"), false);
  assert.equal(JSON.stringify(result.body).includes("abcdefghijklmnop"), false);
  assert.match(String(result.body.error), /\[redacted\]/);
});

Deno.test("GET and a bad body do not send", async () => {
  let called = 0;
  const send = () => {
    called += 1;
    return Promise.resolve();
  };
  const get = await post(ready, {}, send, { method: "GET", apikey: SECRET });
  const bad = await post(ready, {}, send, { apikey: SECRET, raw: "not-json" });
  assert.equal(get.status, 405);
  assert.equal(bad.status, 400);
  assert.equal(called, 0);
});
