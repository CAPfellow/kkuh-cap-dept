// Gmail SMTP settings for reminder-mail.
// Supabase Edge Functions block outbound ports 25 and 587.
// smtp.gmail.com:465 is implicit TLS (secure from the first byte).

export const GMAIL_SMTP_HOST = "smtp.gmail.com";
export const GMAIL_SMTP_PORT = 465;
export const DEFAULT_SMTP_USER = "capfellow2@gmail.com";
export const DEFAULT_FROM_NAME = "KKUH CAP Dept";

export type OutboundMail = {
  user: string;
  pass: string;
  fromName: string;
  to: string;
  subject: string;
  html: string;
  attachments?: { filename: string; content: string; encoding: "base64" }[];
};

export type GmailTransportOptions = {
  host: typeof GMAIL_SMTP_HOST;
  port: typeof GMAIL_SMTP_PORT;
  secure: true;
  auth: { user: string; pass: string };
};

export function gmailTransportOptions(user: string, pass: string): GmailTransportOptions {
  return {
    host: GMAIL_SMTP_HOST,
    port: GMAIL_SMTP_PORT,
    secure: true,
    auth: { user, pass },
  };
}
