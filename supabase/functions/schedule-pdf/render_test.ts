import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { PDFDocument } from "npm:pdf-lib@1.17.1";
import { handle } from "./handler.ts";
import { sample } from "./sample.ts";
import { render } from "./render.ts";

Deno.test("service authentication and valid PDF with separate weeks", async () => {
  const data = structuredClone(sample);
  data.days.push({ ...data.days[0], date: "2026-12-27" });
  data.to = "2026-12-27";
  data.days[5].clinics[0].people.push({ name: "طبيب أ", grp: "resident" });
  const request = (apikey: string) =>
    new Request("https://example.invalid", {
      method: "POST",
      headers: { apikey },
      body: JSON.stringify(data),
    });
  const env = (k: string) =>
    k === "SUPABASE_SECRET_KEYS"
      ? JSON.stringify({ default: "placeholder" })
      : undefined;
  assert.equal((await handle(request("unauthorized"), env)).status, 401);
  const response = await handle(request("placeholder"), env);
  assert.equal(response.status, 200);
  const bytes = Buffer.from((await response.json()).content, "base64");
  assert.equal((await PDFDocument.load(bytes)).getPageCount(), 2);
});

Deno.test("legend is first, grid follows, unrelated panels are excluded", async () => {
  const data = {
    ...sample,
    title: "Page title",
    alliedPanel: "Allied health",
    note: "On leave this week",
  };
  const pdf = await render(data);
  const proc = new Deno.Command("pdftotext", {
    args: ["-layout", "-", "-"],
    stdin: "piped",
    stdout: "piped",
  }).spawn();
  const input = proc.stdin.getWriter();
  await input.write(pdf);
  await input.close();
  const result = await proc.output();
  assert.equal(result.code, 0);
  const text = new TextDecoder().decode(result.stdout).replace(/\s+/g, " ")
    .trim();
  assert.ok(
    text.startsWith(
      "CAP fellow R3 R4 Rotator fellow Rotator resident ★ Supervisee of this consultant On leave Approved leave that day Aa On hold for group therapy Morning Afternoon",
    ),
  );
  for (
    const word of [
      "Sunday",
      "Thursday",
      "Dr. C",
      "Resident A",
      "CLOSED",
      "Holiday",
    ]
  ) assert.ok(text.includes(word));
  assert.doesNotMatch(
    text,
    /Page title|Allied health|On leave this week|Dated changes|Week navigation/i,
  );
});
