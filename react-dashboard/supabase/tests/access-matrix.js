// The matrix of 082: 21 pages x none / view / edit, asked of the database for every table, bucket
// and function, and compared with access-map.js.  Split over four files so they run side by side.
import { expect, it } from "vitest";
import { BUCKETS, FUNCTIONS, MODULES, OTHER_FUNCTIONS, TABLES } from "./access-map.js";
import { callable, fillTables, probe } from "./access-probe.js";
import { liveDb, read, sql, uid } from "./live-db.js";

export const CUSTOM = { sub: uid(20), session_id: uid(70), email: "custom@example.com", app_metadata: { role: "custom" } };
// P0001 WALLET_: the old wallet looked at the (empty) arguments first; users-082.test.js calls those seven with real ones
const REFUSED = /P0001 WALLET_|42501|ADMIN_ONLY|READER|NOT_ALLOWED|NO_ACCESS|PORTAL_ONLY|NOT_SUPERVISOR|not allowed/i;
// how many of the two made-up rows (one FDP, one ADM), or allowed / refused
export const outcome = (key, v) => (REFUSED.test(v) ? 0 : /^read/.test(key) ? Number(/"count":"?(\d+)/.exec(v)?.[1] ?? NaN) : /^\d+ rows$/.test(v) ? Number(v.split(" ")[0]) : 1);
const LIMITED = ["project", "driver", "project+driver"];

// What the map says one page at one level gives.  scope: "all" or a project
export function expected(key, page, level, scope, total) {
  const m = MODULES.find(x => x[0] === page), open = !!level && (scope === "all" || !m[3] || m[3] === "company" || m[3] === scope), edit = open && level === "edit";
  const [verb, ...rest] = key.split(" "), name = rest.join(" ");
  if (verb === "call") {
    const fn = name.split("(")[0], f = FUNCTIONS.find(x => x[0] === fn);
    if (Object.values(OTHER_FUNCTIONS).flat().includes(fn)) return 1;
    if (!f) return 0;
    if (fn === "set_active_status") return +(edit && page === "fleet");      // the probe asks for a vehicle
    if (["driver_activity_after", "set_driver_leaving_details"].includes(fn) && scope !== "all") return 0;      // the probe names no driver
    return +(f[1] === page && (f[2] === "view" ? open : edit));
  }
  if (rest[0] === "file") {
    const b = BUCKETS[rest[1]];
    return +(!!b && (verb === "read" ? open && b[0].includes(page) : verb === "add" && edit && b[1].includes(page)));
  }
  const [r, i = [], u = [], rule] = TABLES[name] || [[]], rows = scope !== "all" && LIMITED.includes(rule) ? 1 : total[name];      // the settings tables hold one row, the others two
  if (verb === "read") return open && r.includes(page) ? rows : 0;
  if (verb === "add") return +(edit && i.includes(page));
  if (verb === "change") return edit && u.includes(page) ? rows : 0;
  return 0;      // delete: never
}

export async function matrixDb() {
  const db = await liveDb({ users: true });
  await db.exec(read("../migrations/082_user_access.sql"));
  const shape = await fillTables(db), functions = await callable(db);
  await sql(db, "update public.fuel_invoice_records set status = 'Being Processed', deduction_code = null"); await sql(db, "update public.reinforcement_requests set status = 'pending'");
  const total = {};
  for (const t of shape.tables) total[t] = (await sql(db, `select count(*)::int as n from public.${t}`))[0].n;
  await sql(db, "insert into auth.users (id, email, raw_app_meta_data) values ($1, 'custom@example.com', '{\"role\": \"custom\"}')", [uid(20)]);
  await sql(db, "insert into public.profiles (id, role, project_scope) values ($1, 'custom', 'all')", [uid(20)]);
  return { db, total, ask: (project = 0) => probe(db, { ...shape, insert: (t) => shape.insert(t, project) }, functions, CUSTOM) };
}

export async function check(x, page, level, scope) {
  await sql(x.db, "delete from public.user_permissions"); await sql(x.db, "update public.profiles set project_scope = $1, project = $2 where id = $3", [scope === "all" ? "all" : "assigned", scope === "all" ? null : scope, uid(20)]);
  if (level) await sql(x.db, "insert into public.user_permissions values ($1, $2, $3)", [uid(20), page, level]);
  const got = await x.ask(scope === "ADM" ? 1 : 0), wrong = [];
  for (const k in got) { const e = expected(k, page, level, scope, x.total); if (outcome(k, got[k]) !== e) wrong.push(`${k}: ${got[k]}, the map says ${e}`); }
  expect(wrong, `${page} ${level} ${scope}`).toEqual([]);
  return Object.keys(got).length;
}

export function matrixPart(part) {
  it(`pages ${MODULES.filter((_, i) => i % 4 === part).map(m => m[0]).join(", ")}: none, view, edit; all projects and one project`, async () => {
    const x = await matrixDb(); let n = 0;
    for (const m of MODULES.filter((_, i) => i % 4 === part)) for (const scope of ["all", "ADM", ...(m[3] === "FDP" ? ["FDP"] : [])]) for (const level of [null, "view", ...(m[2] ? ["edit"] : [])]) n += await check(x, m[0], level, scope);
    console.log(`matrix ${part + 1}: ${n} checks, 0 wrong`);
    await x.db.close();
  }, 300000);
}
