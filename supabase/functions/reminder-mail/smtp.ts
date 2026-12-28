// Nodemailer 6.10.1 (latest 6.x) is pinned in the import below.
// Tests pass a fake createTransport and must not open a socket.

import nodemailer from "npm:nodemailer@6.10.1";
import { gmailTransportOptions, type OutboundMail } from "./transport.ts";

export type { OutboundMail };

type SentMessage = {
  from: { name: string; address: string };
  to: string;
  subject: string;
  html: string;
  attachments?: OutboundMail["attachments"];
};

type Transport = {
  sendMail: (message: SentMessage) => Promise<unknown>;
  close: () => void;
};

export type CreateTransport = (options: ReturnType<typeof gmailTransportOptions>) => Transport;

const defaultCreateTransport: CreateTransport = (options) =>
  nodemailer.createTransport(options) as Transport;

export async function sendViaGmail(
  message: OutboundMail,
  createTransport: CreateTransport = defaultCreateTransport,
): Promise<void> {
  const transporter = createTransport(gmailTransportOptions(message.user, message.pass));
  try {
    await transporter.sendMail({
      from: { name: message.fromName, address: message.user },
      to: message.to,
      subject: message.subject,
      html: message.html,
      ...(message.attachments && { attachments: message.attachments }),
    });
  } finally {
    transporter.close();
  }
}
