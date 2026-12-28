// deno run --allow-read --allow-write sample.ts /path/to/sample.pdf
import { render, type Schedule } from "./render.ts";
const people = [
  { name: "Fellow B", grp: "fellow", star: true },
  { name: "Resident A", grp: "resident", level: "R3", leave: true, hold: true },
  { name: "Resident D", grp: "resident", level: "R4" },
  { name: "Fellow E", grp: "rotfellow", hold: true },
  { name: "Resident F", grp: "rotresident" },
];
export const sample: Schedule = {
  from: "2026-12-20",
  to: "2026-12-24",
  days: [0, 1, 2, 3, 4].map((i) => ({
    date: "2026-12-" + (20 + i),
    holiday: i === 4 ? "Holiday" : undefined,
    clinics: i === 4 ? [] : [
      {
        half: "AM",
        consultant: "Dr. C",
        label: "New patients",
        people: i === 0 ? people : people.slice(2, 5),
      },
      ...(i === 1
        ? [{
          half: "AM",
          consultant: "Dr. G",
          label: "Follow-up",
          people: people.slice(0, 1),
        }]
        : []),
      {
        half: "PM",
        consultant: "Dr. H",
        label: "Follow-up",
        closed: i === 2,
        people: i === 2 ? [] : people.slice(0, 2),
      },
    ],
  })),
};
if (import.meta.main) await Deno.writeFile(Deno.args[0], await render(sample));
