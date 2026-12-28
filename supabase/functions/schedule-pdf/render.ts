import { PDFDocument, rgb, StandardFonts } from "npm:pdf-lib@1.17.1";
import * as fontkit from "npm:fontkit@2.0.4";

type Person = {
  name: string;
  grp: string;
  level?: string;
  star?: boolean;
  leave?: boolean;
  hold?: boolean;
};
type Clinic = {
  half: string;
  consultant: string;
  label?: string;
  closed?: boolean;
  people: Person[];
};
type Day = {
  date: string;
  holiday?: string;
  AM?: string;
  PM?: string;
  clinics: Clinic[];
};
export type Schedule = { days: Day[]; from: string; to: string };
const colors: Record<string, string> = {
  fellow: "3d7a52",
  R3: "3e5c48",
  R4: "6e8f62",
  rotfellow: "c58a12",
  rotresident: "8a4fb0",
  consultant: "6a5a8c",
  allied: "3f6f66",
  staff: "8c4a3a",
};
const color = (hex: string) =>
  rgb(
    ...[0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255) as [
      number,
      number,
      number,
    ],
  );
const ink = "193b37", teal = "215f54", muted = "486561", gold = "996209";
const width = 1060, column = 454;
const weekdays = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday"];
const dateOf = (d: Day) => new Date(d.date + "T00:00:00Z");

export async function render(data: Schedule) {
  const doc = await PDFDocument.create();
  doc.registerFontkit(fontkit);
  const font = await doc.embedFont(
    await Deno.readFile(new URL("./schedule.ttf", import.meta.url)),
  );
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const weeks = new Map<number, Day[]>();
  for (const d of data.days) {
    const dt = dateOf(d);
    const key = dt.getTime() - dt.getUTCDay() * 86400000;
    if (!weeks.has(key)) weeks.set(key, []);
    weeks.get(key)!.push(d);
  }
  if (!weeks.size) weeks.set(0, []);
  const measure = (t: string, size = 12) => font.widthOfTextAtSize(t, size);
  for (const days of weeks.values()) {
    // Measure and queue drawing operations in top-down coordinates so dense
    // weeks grow vertically without clipping or shrinking other weeks.
    const draw: (() => void)[] = [];
    const box = (
      x: number,
      y: number,
      w: number,
      h: number,
      fill: string,
      border?: string,
    ) =>
      draw.push(() =>
        page.drawRectangle({
          x,
          y: height - y - h,
          width: w,
          height: h,
          color: color(fill),
          borderWidth: border ? 1 : 0,
          borderColor: border ? color(border) : undefined,
        })
      );
    const text = (
      t: string,
      x: number,
      y: number,
      size = 12,
      c = ink,
      strong = false,
    ) => {
      t = t.replace(/[\u0000-\u001f]/g, " ");
      const face = strong && /^[ -~]+$/.test(t) ? bold : font;
      draw.push(() =>
        page.drawText(t, {
          x,
          y: height - y,
          font: face,
          size,
          color: color(c),
        })
      );
    };
    const dot = (x: number, y: number, c: string) =>
      draw.push(() =>
        page.drawCircle({ x, y: height - y, size: 4, color: color(c) })
      );
    function tag(x: number, y: number) {
      box(x, y - 12, 55, 16, "fff2d9", "d9a24e");
      text("On leave", x + 6, y, 10, gold, true);
    }
    function ring(x: number, y: number, w: number) {
      const right = w - 9;
      const path = [
        "M9 0 H",
        right,
        "q9 0 9 9 q0 9 -9 9 H9 Q0 18 0 9 Q0 0 9 0 Z",
      ].join(" ");
      draw.push(() =>
        page.drawSvgPath(path, {
          x,
          y: height - y + 13,
          color: color("f7f2ff"),
          borderColor: color("835aa0"),
          borderWidth: 1,
        })
      );
    }
    function lines(t: string, max: number, size = 12) {
      if (measure(t, size) <= max) return [t];
      const parts: string[] = [];
      let row = "";
      for (const word of t.split(/\s+/)) {
        if (row && measure(row + " " + word, size) > max) {
          parts.push(row);
          row = "";
        }
        if (row) row += " ";
        for (const ch of word) {
          if (measure(row + ch, size) > max) {
            parts.push(row);
            row = "";
          }
          row += ch;
        }
      }
      return [...parts, row];
    }
    box(18, 14, 1024, 40, "f0f6f2", "ceded5");
    let x = 33;
    for (
      const [group, label] of Object.entries({
        fellow: "CAP fellow",
        R3: "R3",
        R4: "R4",
        rotfellow: "Rotator fellow",
        rotresident: "Rotator resident",
      })
    ) {
      dot(x, 34, colors[group]);
      text(label, x + 9, 38, 11);
      x += measure(label, 11) + 25;
    }
    text("★", x, 39, 15, gold);
    text("Supervisee of this consultant", x + 18, 38, 11);
    x += measure("Supervisee of this consultant", 11) + 35;
    tag(x, 38);
    text("Approved leave that day", x + 62, 38, 11);
    x += measure("Approved leave that day", 11) + 80;
    ring(x, 38, 24);
    text("Aa", x + 5, 38, 11);
    text("On hold for group therapy", x + 31, 38, 11);
    box(18, 64, 1024, 32, teal);
    text("Morning", 148, 85, 14, "ffffff", true);
    text("Afternoon", 602, 85, 14, "ffffff", true);
    function slot(day: Day, half: "AM" | "PM", left: number, top: number) {
      let y = top;
      const clinics = day.clinics.filter((c) => c.half === half);
      if (!clinics.length) {
        for (const line of lines(day[half] || "—", 415)) {
          text(line, left + 12, y + 23, 12, muted);
          y += 17;
        }
        return y + 12;
      }
      for (const c of clinics) {
        const start = y;
        const idx = draw.length;
        y += 21;
        for (
          const line of lines(
            [c.consultant, c.label].filter(Boolean).join("  ·  "),
            c.closed ? 330 : 412,
            13,
          )
        ) {
          text(line, left + 12, y, 13, teal);
          y += 17;
        }
        if (c.closed) {
          text("CLOSED", left + 369, start + 21, 11, "9a432b", true);
        }
        if (!c.people.length && !c.closed) {
          text("No one assigned", left + 12, y + 4, 11, muted);
          y += 19;
        }
        let px = left + 16;
        for (const p of c.people) {
          const chunks = lines(p.name, 309);
          const w = Math.max(...chunks.map((t) => measure(t)));
          const advance = w + 34 + (p.star ? 19 : 0) + (p.leave ? 63 : 0);
          if (px > left + 16 && px + advance > left + 439) {
            px = left + 16;
            y += 25;
          }
          dot(px, y + 2, colors[p.grp] || colors[p.level || ""] || colors.R3);
          for (const [i, line] of chunks.entries()) {
            if (i) y += 23;
            if (p.hold) ring(px + 8, y + 6, measure(line) + 10);
            text(line, px + 13, y + 6);
          }
          if (p.star) text("★", px + w + 21, y + 7, 15, gold);
          if (p.leave) tag(px + w + (p.star ? 41 : 21), y + 6);
          px += advance;
        }
        y += c.people.length ? 25 : 2;
        box(
          left,
          start,
          440,
          y - start,
          c.closed ? "fff6ef" : "ffffff",
          c.closed ? "e0bbaa" : "d2e2dc",
        );
        draw.splice(idx, 0, draw.pop()!);
        y += 6;
      }
      return y;
    }
    let top = 96;
    for (const day of days) {
      const dt = dateOf(day);
      const end = Math.max(
        top + 88,
        slot(day, "AM", 141, top + 7),
        slot(day, "PM", 141 + column, top + 7),
      );
      let y = top + 24;
      text(weekdays[dt.getUTCDay()], 29, y, 14, teal, true);
      text(
        dt.toLocaleDateString("en-GB", {
          day: "numeric",
          month: "short",
          year: "numeric",
          timeZone: "UTC",
        }),
        29,
        y + 20,
        12,
        muted,
      );
      y += 41;
      if (day.holiday) {
        for (const l of lines(day.holiday, 96, 11)) {
          text(l, 29, y, 11, gold);
          y += 15;
        }
      }
      top = Math.max(end + 1, y + 7);
      box(18, top - 1, 1024, 1, "d2e2dc");
    }
    if (!days.length) {
      text(data.from + " — " + data.to + "   No working days", 30, 130);
      top = 160;
    }
    const height = top + 18;
    const page = doc.addPage([width, height]);
    for (const paint of draw) paint();
  }
  return doc.save();
}
