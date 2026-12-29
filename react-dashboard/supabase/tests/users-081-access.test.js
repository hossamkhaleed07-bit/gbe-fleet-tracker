// 081 changes nobody's access: every account of live, before and after, on the real migrations.
import { beforeAll, describe, expect, it } from "vitest";
import { callable, differences, fillTables, probe } from "./access-probe.js";
import { ACCOUNTS, ACTIVE, INACTIVE, as, claims, liveDb, read, refused, sql, uid } from "./live-db.js";

const M081 = read("../migrations/081_users.sql"), ROLLBACK = read("../migrations/081_rollback.sql"), EMERGENCY = read("../migrations/081_emergency.sql");
let live, after, db;
beforeAll(async () => { live = await liveDb(); after = await live.clone(); await after.exec(M081); }, 60000);

describe("nobody's access changes", () => {
  it("every table, bucket and function, for the accounts of live, no role and signed-out: before, after, emergency, rollback", async () => {
    db = await live.clone();
    const shapeOf = await fillTables(db), functions = await callable(db);
    const people = [...Object.keys(ACCOUNTS).map(n => [n, claims(n)]), ["no role", claims("nobody")]];
    const all = async () => {
      const out = {};
      for (const [name, c] of people) out[name] = await probe(db, shapeOf, functions, c);
      out.anon = await probe(db, shapeOf, functions, {}, "anon");
      return out;
    };
    const before = await all();
    let n = 0;
    const same = (x, when) => { for (const who in before) { n += Object.keys(before[who]).length; expect(differences(before[who], x[who]), `${when}: ${who}`).toEqual([]); } };
    // the probe sees something: an admin reads invoices, a viewer cannot change them
    expect(before.admin1["read fuel_invoice_records"]).toMatch(/"count":2/); expect(before.viewer["change fuel_invoice_records"]).toBe("0 rows");
    expect(before.ADM["read drivers"]).toMatch(/"count":1/);
    // fillTables switched constraints off; 081 brings its own, and its own check at the end
    await db.exec(M081); same(await all(), "after 081");
    await db.exec(EMERGENCY); same(await all(), "after the emergency block");
    await db.exec(ROLLBACK); same(await all(), "after the rollback");
    console.log(`access: ${n} comparisons, 0 differences`);
    await db.close();
  }, 300000);
  it("a closed account (stopped, temporary password, signed out, old token) gets no more than an account without a role", async () => {
    db = await live.clone();
    const shapeOf = await fillTables(db); await db.exec(M081);
    const functions = (await callable(db)).filter(f => f.name !== "my_account"), none = await probe(db, shapeOf, functions, claims("nobody"));
    let n = 0;
    for (const who of ["admin2", "fleet", "ADM", "viewer"]) for (const [state, set] of [["stopped", "account_status = 'suspended'"], ["change_password", "must_change_password = true"], ["signed_out", "sessions_valid_from = now() + interval '1 minute'"]]) {
      await sql(db, `update public.profiles set ${set} where id = $1`, [uid(ACCOUNTS[who][0])]);
      expect((await as(db, claims(who), "select public.my_account() as a"))[0].a.state).toBe(state);
      const now = await probe(db, shapeOf, functions, claims(who));
      for (const k in now) {
        n += 1;
        if (/^(read|add|change|delete) (stations|vehicles)$/.test(k)) expect(now[k], `${who} ${state} ${k}`).toMatch(/"count":0|"count":"0"|^0 rows|42501/);
        else expect(now[k], `${who} ${state} ${k}`).toBe(none[k]);
      }
      await sql(db, "update public.profiles set account_status = 'active', must_change_password = false, sessions_valid_from = null where id = $1", [uid(ACCOUNTS[who][0])]);
    }
    console.log(`closed accounts: ${n} checks`);
    await db.close();
  }, 300000);
  it("custom opens nothing by itself", async () => {
    db = await live.clone();
    const shapeOf = await fillTables(db); await db.exec(M081);
    const c = claims("custom", { sub: uid(20), app_metadata: { role: "custom" } });
    await sql(db, "insert into public.profiles (id, role) values ($1, 'custom')", [uid(20)]);
    const functions = (await callable(db)).filter(f => f.name !== "my_account");
    const none = await probe(db, shapeOf, functions, claims("nobody")), now = await probe(db, shapeOf, functions, c);
    for (const k in now) if (/ (stations|vehicles)$/.test(k)) expect(now[k]).toMatch(/"count":"?0|^0 rows|42501/); else expect(now[k], k).toBe(none[k]);
    await db.close();
  }, 60000);
  it("the new functions and tables: who may call and read them", async () => {
    const may = await sql(after, `select p.proname as name, has_function_privilege('anon', p.oid, 'execute') as anon, has_function_privilege('authenticated', p.oid, 'execute') as signed_in, has_function_privilege('service_role', p.oid, 'execute') as server
      from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname ~ '^(my_account|user_admin_|user_password_)' order by 1`);
    expect(may).toHaveLength(10);
    for (const f of may) expect(f).toMatchObject({ anon: false, signed_in: !f.name.startsWith("user_password_"), server: f.name.startsWith("user_password_") });
    for (const who of ["admin1", "viewer"]) for (const t of ["profiles", "departments", "access_audit_log"]) expect(await refused(as(after, claims(who), `select * from public.${t}`))).toMatch(/permission denied/);
  });
});

describe("the drivers' form, signed out", () => {
  const form = async (d) => {
    const anon = (s, p) => as(d, null, s, p, "anon"), out = [];
    out.push(await anon("select station_name from public.stations order by station_name"), await anon("select vehicle_plate from public.vehicles where is_active = true order by vehicle_plate"));
    out.push(await anon("select public.get_driver_name($1) as n, public.get_driver_name($2) as gone", [ACTIVE, INACTIVE]));
    out.push(await anon("select allowed, remaining_seconds from public.get_reinforcement_cooldown($1)", [ACTIVE]));
    const fuel = () => anon("select public.submit_reinforcement_request(p_identity_number => $1, p_full_name => 'x', p_vehicle_plate => 'T 1', p_amount => 50) is not null as saved", [ACTIVE]);
    out.push(await refused(fuel()));
    const shift = (nid) => anon("select public.submit_shift_entry(p_identity_number => $1, p_full_name => 'x', p_vehicle_plate => 'T 1', p_station_name => 'S1', p_odo_reading => 100) is not null as saved", [nid]);
    out.push(await shift(ACTIVE), await refused(shift(INACTIVE)), await fuel(), (await refused(fuel())).slice(0, 29));
    for (const s of ["select * from public.drivers", "select model from public.vehicles", "select public.my_account()", "insert into storage.objects (bucket_id, name) values ('shift-media', 'x')"]) out.push(await refused(anon(s)).then(m => (s.includes("my_account") ? "" : m)));
    out.push(await sql(d, "select identity_number, full_name, shift_type from public.shift_entries"), await sql(d, "select full_name, amount::int from public.reinforcement_requests"));
    return out;
  };
  it("gives the same answers before 081, after it, after the emergency block and after the rollback", async () => {
    const seen = [];
    for (const step of [[], [M081], [M081, EMERGENCY], [M081, ROLLBACK]]) {
      db = await live.clone();
      await db.exec(`insert into public.stations (station_name) values ('S1'); insert into public.vehicles (vehicle_plate, is_active) values ('T 1', true), ('T 2', false);
        insert into public.drivers (identity_number, full_name, project, is_active) values ('${ACTIVE}', 'TEST DRIVER ONE', 'FDP', true), ('${INACTIVE}', 'TEST DRIVER TWO', 'FDP', false);`);
      for (const s of step) await db.exec(s);
      seen.push(await form(db)); await db.close();
    }
    expect(seen[0].slice(0, 9)).toEqual([[{ station_name: "S1" }], [{ vehicle_plate: "T 1" }], [{ n: "TEST O.", gone: null }], [{ allowed: true, remaining_seconds: 0 }], "NO_SHIFT_START",
      [{ saved: true }], "هذا السائق غير مفعّل حاليًا، تواصل مع الإدارة", [{ saved: true }], "REINFORCEMENT_COOLDOWN_ACTIVE"]);
    for (const s of seen.slice(1)) expect(s).toEqual(seen[0]);
  }, 60000);
});
