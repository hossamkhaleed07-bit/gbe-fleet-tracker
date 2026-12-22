// Fixed sample for the project rule (20 Dec 2026 and the day before): the 9 projects, both
// spellings of GBE-CRD-2, supervisor cards with old mappings saved on them (their own code, or a
// project), LH, and another provider.  Everything in it is placed.  Used by the tests only.
const row = (entry_date, use_type, branch, fuel_type, cost, data_source = "PetroApp") => ({ entry_date, use_type, branch, fuel_type, cost, data_source });

export const MAPPING_SAMPLE = [
  { branch: "JDL Van", project: "JDL" },
  { branch: "Management", project: "ADM" },
  { branch: "GBE-CRD-27", project: "FDP" },
  { branch: "GBE-CRD-23", project: "GBE-CRD-23" },
  { branch: "GBE-CRD-30", project: "GBE-CRD-30" },
  { branch: "GBE-CRD-35", project: "GBE-CRD-35" },
  { branch: "GBE-CRD-39", project: "GBE-CRD-39" },
  { branch: "GBE-CRD-42", project: "GBE-CRD-42" },
  { branch: "G B E-2", project: "G B E-2" },
].map(m => ({ ...m, branch_key: m.branch.toLowerCase() }));

export const DAY_SAMPLE = [
  row("2026-12-20", "SUP Use", "GBE-CRD-23", "91", 101.5),
  row("2026-12-20", "SUP Use", "GBE-CRD-30", "91", 88),
  row("2026-12-20", "SUP Use", "GBE-CRD-35", "91", 120.25),
  row("2026-12-20", "SUP Use", "GBE-CRD-39", "91", 140),
  row("2026-12-20", "SUP Use", "GBE-CRD-27", "95", 95),
  row("2026-12-20", "Management Use", "G B E-2", "95", 150),
  row("2026-12-20", "Management Use", "GBE-CRD-2", "95", 60),
  row("2026-12-20", "Management Use", "GBE-CRD-1", "95", 132.75),
  row("2026-12-20", "Management Use", "Management", "95", 110),
  row("2026-12-20", "Management Use", "GBE-CRD-42", "95", 70),
  row("2026-12-20", "DA Use", "GBE-CRD-27", "91", 64),
  row("2026-12-20", "DA Use", "GBE-CRD-9", "91", 71),
  row("2026-12-20", "DA Use", "GBE-CRD-23", "91", 58.5),
  row("2026-12-20", "DA Use", "LMS", "91", 49),
  row("2026-12-20", "FDP use", "FDP", "Diesel", 240),
  row("2026-12-20", "GBE Vehicle", "LMS", "Diesel", 210),
  row("2026-12-20", "GBE Vehicle", "ADM", "91", 185),
  row("2026-12-20", "JDL Vehicle", "JDL Van", "Diesel", 160),
  row("2026-12-20", "GBE Vehicle", "MGF", "91", 75),
  row("2026-12-20", "GBE Vehicle", "SHC", "91", 55),
  row("2026-12-20", "LH use", "LH", "Diesel", 320),
  row("2026-12-20", "LH use", "GBE-CRD-30", "Diesel", 45), // a supervisor card's LH Use: ADM
  row("2026-12-20", "GBE Vehicle", "ADM", "91", 90, "Futurehub"),
];
export const PREV_SAMPLE = [
  row("2026-12-19", "SUP Use", "GBE-CRD-23", "91", 90),
  row("2026-12-19", "SUP Use", "GBE-CRD-42", "91", 70),
  row("2026-12-19", "SUP Use", "GBE-CRD-27", "91", 85),
  row("2026-12-19", "Management Use", "G B E-2", "95", 100),
  row("2026-12-19", "Management Use", "ADM", "95", 40), // a project, only the day before
  row("2026-12-19", "DA Use", "GBE-CRD-30", "91", 66),
  row("2026-12-19", "GBE Vehicle", "LMS", "Diesel", 205),
  row("2026-12-19", "LH use", "LH", "Diesel", 300),
];
