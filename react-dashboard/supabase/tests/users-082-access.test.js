// 082 changes nobody's access; the map knows everything; the drivers' form and the portal work.
import { beforeAll, describe, expect, it } from "vitest";
import { BUCKETS, FUNCTIONS, MODULES, OTHER_FUNCTIONS, REFUSED_FUNCTIONS, REFUSED_TABLES, TABLES } from "./access-map.js";
import { callable, differences, fillTables, probe } from "./access-probe.js";
import { ACCOUNTS, claims, driversForm, liveDb, read, sql } from "./live-db.js";

const M = read("../migrations/082_user_access.sql"), ROLLBACK = read("../migrations/082_rollback.sql"), EMERGENCY = read("../migrations/082_emergency.sql"), E081 = read("../migrations/081_emergency.sql");
let live;
beforeAll(async () => { live = await liveDb({ users: true }); }, 60000);

describe("nobody's access changes", () => {
  it("every table, bucket and function, for the accounts of live, no role and signed-out: after 082, each emergency block and the rollback", async () => {
    const db = await live.clone(), shape = await fillTables(db), functions = await callable(db);
    const people = [...Object.keys(ACCOUNTS).map(n => [n, claims(n)]), ["no role", claims("nobody")]];
    const all = async () => {
      const out = {};
      for (const [name, c] of people) out[name] = await probe(db, shape, functions, c);
      out.anon = await probe(db, shape, functions, {}, "anon");
      return out;
    };
    const before = await all(); let n = 0;
    const same = (x, when) => { for (const who in before) { n += Object.keys(before[who]).length; expect(differences(before[who], x[who]), `${when}: ${who}`).toEqual([]); } };
    expect(before.admin1["read fuel_invoice_records"]).toMatch(/"count":2/); expect(before.ADM["read drivers"]).toMatch(/"count":1/); expect(before.viewer["change fuel_invoice_records"]).toBe("0 rows");
    await db.exec(M); same(await all(), "after 082");
    await db.exec(EMERGENCY); same(await all(), "after the emergency block");
    await db.exec(E081); same(await all(), "after the emergency block of 081 too");
    await db.exec("do $$ declare f text; begin for f in select after from private.users_081_saved where after is not null loop execute f; end loop; end $$");
    await db.exec(ROLLBACK); same(await all(), "after the rollback");
    console.log(`access: ${n} comparisons, 0 differences`);
    await db.close();
  }, 300000);
  it("the drivers' form gives the same answers before 082, after it, after the emergency block and after the rollback", async () => {
    const seen = [];
    for (const step of [[], [M], [M, EMERGENCY], [M, ROLLBACK]]) { const db = await live.clone(); for (const s of step) await db.exec(s); seen.push(await driversForm(db)); await db.close(); }
    expect(seen[0].slice(0, 9)).toEqual([[{ station_name: "S1" }], [{ vehicle_plate: "T 1" }], [{ n: "TEST O.", gone: null }], [{ allowed: true, remaining_seconds: 0 }], "NO_SHIFT_START",
      [{ saved: true }], "هذا السائق غير مفعّل حاليًا، تواصل مع الإدارة", [{ saved: true }], "REINFORCEMENT_COOLDOWN_ACTIVE"]);
    for (const s of seen.slice(1)) expect(s).toEqual(seen[0]);
  }, 60000);
});

// Fails when a migration adds a table, view, bucket or function and nobody decided who may use it.
describe("everything is in the map (supabase/tests/access-map.js)", () => {
  const flat = (o) => Object.values(o).flat();
  const holes = async (db) => {
    const tables = new Set([...Object.keys(TABLES), ...flat(REFUSED_TABLES)]), fns = new Set([...FUNCTIONS.map(f => f[0]), ...flat(REFUSED_FUNCTIONS), ...flat(OTHER_FUNCTIONS)]);
    return {
      tables: (await sql(db, "select c.relname as t from pg_class c where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'p', 'v', 'm', 'f') order by 1")).map(r => r.t).filter(t => !tables.has(t)),
      functions: (await callable(db)).map(f => f.name).filter(f => !fns.has(f)),
      buckets: (await sql(db, "select id from storage.buckets")).map(r => r.id).filter(b => !BUCKETS[b] && b !== "shift-media"),
    };
  };
  it("no table, view, function or bucket is missing, and nothing in the map is gone", async () => {
    const db = await live.clone(); await db.exec(M);
    expect(await holes(db)).toEqual({ tables: [], functions: [], buckets: [] });
    const has = new Set((await sql(db, "select tablename as t from pg_tables where schemaname = 'public'")).map(r => r.t)), can = new Set((await callable(db)).map(f => f.name));
    expect([...Object.keys(TABLES), ...flat(REFUSED_TABLES)].filter(t => !has.has(t))).toEqual([]); expect([...FUNCTIONS.map(f => f[0]), ...flat(REFUSED_FUNCTIONS), ...flat(OTHER_FUNCTIONS)].filter(f => !can.has(f))).toEqual([]);
    expect(await sql(db, "select key, menu_group, has_edit, one_project from public.modules order by sort")).toEqual(MODULES.map(([key, g, e, p]) => ({ key, menu_group: g, has_edit: !!e, one_project: p || "limited" })));
    // it does notice something new
    await db.exec("create table public.new_table (id int); create view public.new_view as select 1 as x; create function public.new_function() returns int language sql as 'select 1'; grant execute on function public.new_function() to authenticated; insert into storage.buckets (id) values ('new-files')");
    expect(await holes(db)).toEqual({ tables: ["new_table", "new_view"], functions: ["new_function"], buckets: ["new-files"] });
    await db.close();
  });
  it("every migration of the repo after 080 is in the test database", async () => {
    const { readdirSync } = await import("node:fs");
    const later = readdirSync(new URL("../migrations/", import.meta.url)).filter(f => /^\d{3}_.*\.sql$/.test(f) && +f.slice(0, 3) > 80 && !/_(rollback|verify|emergency)\.sql$/.test(f));
    expect(later, "a new migration: add it to live-db.js, and what it creates to access-map.js").toEqual(["081_users.sql", "082_user_access.sql"]);
  });
});
