import assert from "node:assert/strict";
import { sendViaGmail } from "./smtp.ts";
import { GMAIL_SMTP_HOST, GMAIL_SMTP_PORT, gmailTransportOptions } from "./transport.ts";

Deno.test("transport options are implicit TLS on smtp.gmail.com:465", () => {
  const options = gmailTransportOptions("capfellow2@gmail.com", "app-password");
  assert.equal(options.host, GMAIL_SMTP_HOST);
  assert.equal(options.host, "smtp.gmail.com");
  assert.equal(options.port, GMAIL_SMTP_PORT);
  assert.equal(options.port, 465);
  assert.equal(options.secure, true);
  assert.deepEqual(options.auth, { user: "capfellow2@gmail.com", pass: "app-password" });
});

Deno.test("sendViaGmail uses those options and does not open a connection", async () => {
  let options: ReturnType<typeof gmailTransportOptions> | undefined;
  let sent: { from: { name: string; address: string }; to: string; subject: string; html: string } | undefined;
  let closed = 0;
  await sendViaGmail(
    {
      user: "capfellow2@gmail.com",
      pass: "app-password",
      fromName: "KKUH CAP Dept",
      to: "admin@example.com",
      subject: "[TEST] Presentation in 14 days",
      html: "<p>Hello</p>",
    },
    (next) => {
      options = next;
      return {
        sendMail: (message) => {
          sent = message;
          return Promise.resolve({ messageId: "test" });
        },
        close() {
          closed += 1;
        },
      };
    },
  );
  assert.equal(options?.port, 465);
  assert.equal(options?.secure, true);
  assert.equal(options?.host, "smtp.gmail.com");
  assert.deepEqual(sent, {
    from: { name: "KKUH CAP Dept", address: "capfellow2@gmail.com" },
    to: "admin@example.com",
    subject: "[TEST] Presentation in 14 days",
    html: "<p>Hello</p>",
  });
  assert.equal(closed, 1);
});

Deno.test("sendViaGmail closes the transport when send fails", async () => {
  let closed = 0;
  await assert.rejects(
    () => sendViaGmail(
      {
        user: "capfellow2@gmail.com",
        pass: "app-password",
        fromName: "KKUH CAP Dept",
        to: "admin@example.com",
        subject: "Hello",
        html: "<p>Hello</p>",
      },
      () => ({
        sendMail: () => Promise.reject(new Error("smtp down")),
        close() {
          closed += 1;
        },
      }),
    ),
    /smtp down/,
  );
  assert.equal(closed, 1);
});
