import assert from "node:assert/strict";
import { handleReminderMail } from "./handler.ts";
import { sendViaGmail } from "./smtp.ts";

Deno.test("schedule PDF reaches nodemailer as base64, with no network", async () => {
  const file = { filename: "clinic-schedule.pdf", content: "JVBERi0xLjc=" };
  let sent: unknown;
  const handler = handleReminderMail({
    env: (key) =>
      key === "GMAIL_SMTP_USER" ? "sender@example.invalid" : "placeholder",
    send: (mail) =>
      sendViaGmail(mail, () => ({
        sendMail: async (msg) => {
          sent = msg.attachments;
        },
        close: () => {},
      })),
  });
  const request = (filename: string) =>
    new Request("https://example.invalid", {
      method: "POST",
      headers: { apikey: "placeholder" },
      body: JSON.stringify({
        to: "admin@example.invalid",
        subject: "[TEST] Week",
        html: "<p>Week</p>",
        attachments: [{ ...file, filename }],
      }),
    });
  assert.equal((await handler(request("bad.txt"))).status, 400);
  assert.equal((await handler(request(file.filename))).status, 200);
  assert.deepEqual(sent, [{ ...file, encoding: "base64" }]);
});
