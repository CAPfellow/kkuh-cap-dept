// HTTP handler for reminder-mail. It does not decide test mode or rewrite
// the message. Postgres already applied the template, the [TEST] prefix,
// and the admin recipient override before calling this function.

import { DEFAULT_FROM_NAME, DEFAULT_SMTP_USER, type OutboundMail } from "./transport.ts";

export type EnvGet = (name: string) => string | undefined;

export type ReminderMailDeps = {
  env: EnvGet;
  send: (message: OutboundMail) => Promise<void>;
  log?: (message: string) => void;
};

const EMAIL = /^[^\s@<>"]+@[^\s@<>]+\.[^\s@<>]+$/;
const MAX_SUBJECT = 300;
const MAX_HTML = 200_000;

export function handleReminderMail(deps: ReminderMailDeps) {
  const log = deps.log ?? ((message: string) => console.error(message));

  return async (req: Request): Promise<Response> => {
    if (req.method !== "POST") {
      return json({ error: "POST required" }, 405);
    }

    const allowed = secretKeys(deps.env);
    if (allowed.length === 0) {
      log("reminder-mail refused the caller: no SUPABASE_SECRET_KEYS or SUPABASE_SERVICE_ROLE_KEY is available.");
      return json({ error: "unauthorized" }, 401);
    }
    const presented = presentedKey(req);
    if (!presented || !allowed.some((key) => timingSafeEqual(key, presented))) {
      return json({ error: "unauthorized" }, 401);
    }

    let body: unknown;
    try {
      body = await req.json();
    } catch {
      return json({ error: "expected a JSON body" }, 400);
    }
    if (!body || typeof body !== "object") {
      return json({ error: "expected a JSON object" }, 400);
    }
    const record = body as Record<string, unknown>;
    const to = record.to;
    const subject = record.subject;
    const html = record.html;
    if (typeof to !== "string" || !EMAIL.test(to) || to.length > 320) {
      return json({ error: "to must be one email address" }, 400);
    }
    if (typeof subject !== "string" || subject.length > MAX_SUBJECT || /[\r\n]/.test(subject)) {
      return json({ error: "subject is missing or not a single line" }, 400);
    }
    if (typeof html !== "string" || html.length > MAX_HTML) {
      return json({ error: "html is missing" }, 400);
    }

    const rawPass = deps.env("GMAIL_SMTP_APP_PASSWORD");
    const pass = (rawPass ?? "").replace(/\s+/g, "");
    if (!pass) {
      log("GMAIL_SMTP_APP_PASSWORD is not set; reminder email was not sent.");
      return json({ error: "GMAIL_SMTP_APP_PASSWORD is not set" }, 500);
    }

    const user = oneLine(deps.env("GMAIL_SMTP_USER") ?? "") || DEFAULT_SMTP_USER;
    const fromName = oneLine(deps.env("GMAIL_SMTP_FROM_NAME") ?? "") || DEFAULT_FROM_NAME;
    if (!EMAIL.test(user)) {
      log("GMAIL_SMTP_USER is not an email address; reminder email was not sent.");
      return json({ error: "GMAIL_SMTP_USER is not an email address" }, 500);
    }

    try {
      const mail: OutboundMail = { user, pass, fromName, to, subject, html };
      if (record.attachments !== undefined) {
        const files = record.attachments;
        const file = Array.isArray(files) && files.length === 1 && files[0];
        if (!file || file.filename !== "clinic-schedule.pdf" ||
            typeof file.content !== "string" || file.content.length > 10_000_000 ||
            !/^JVBERi0[A-Za-z0-9+/]*={0,2}$/.test(file.content)) {
          return json({ error: "invalid schedule attachment" }, 400);
        }
        mail.attachments = [{ filename: file.filename, content: file.content, encoding: "base64" }];
      }
      await deps.send(mail);
    } catch (err) {
      const safe = redact(err instanceof Error ? err.message : String(err), [pass, rawPass ?? ""]);
      log(`reminder-mail failed: ${safe}`);
      return json({ error: safe || "gmail smtp failed" }, 500);
    }

    return json({ ok: true }, 200);
  };
}

export function secretKeys(env: EnvGet): string[] {
  const keys: string[] = [];
  const legacy = env("SUPABASE_SERVICE_ROLE_KEY")?.trim();
  if (legacy) keys.push(legacy);
  const raw = env("SUPABASE_SECRET_KEYS");
  if (!raw) return keys;
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (parsed && typeof parsed === "object") {
      for (const value of Object.values(parsed as Record<string, unknown>)) {
        if (typeof value === "string" && value.trim()) keys.push(value.trim());
      }
    }
  } catch {
    // The platform injects a JSON object. A bad value authorizes nobody extra.
  }
  return keys;
}

function presentedKey(req: Request): string {
  const apiKey = req.headers.get("apikey")?.trim() ?? "";
  if (apiKey) return apiKey;
  const header = req.headers.get("authorization")?.trim() ?? "";
  const match = /^Bearer\s+(\S+)$/i.exec(header);
  return match?.[1] ?? "";
}

function oneLine(value: string): string {
  return value.replace(/[\r\n]+/g, " ").trim();
}

export function timingSafeEqual(a: string, b: string): boolean {
  const left = new TextEncoder().encode(a);
  const right = new TextEncoder().encode(b);
  if (left.length !== right.length) return false;
  let diff = 0;
  for (let i = 0; i < left.length; i++) diff |= left[i] ^ right[i];
  return diff === 0;
}

function redact(text: string, secrets: string[]): string {
  let out = text;
  for (const secret of secrets) {
    if (secret) out = out.split(secret).join("[redacted]");
  }
  return out;
}

function json(body: unknown, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}
