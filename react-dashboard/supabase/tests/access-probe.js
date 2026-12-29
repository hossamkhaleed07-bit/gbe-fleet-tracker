// What an account can do, asked of the database itself: every table (read, add, change, delete),
// every bucket and every function a signed-in account may call.  Used to compare before and after.
const clean = (v) => JSON.stringify(v ?? null).replace(/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/g, "<id>").replace(/\d{4}-\d\d-\d\d[T ][\d:.]+(Z|[+-]\d\d(:\d\d)?)?/g, "<time>").replace(/shift_entries_\w+|_seq\W+\d+/g, "");

// One made-up FDP row and one ADM row in every table (constraints and most triggers off: a test copy only).
// The tables of 081 and 082 stay as they are: they hold the accounts being tested.
const KEEP = ["profiles", "access_audit_log", "departments", "modules", "user_permissions"];
export async function fillTables(db) {
  const q = async (s, p) => (await db.query(s, p)).rows;
  await db.exec(`do $$ declare r record; begin
    for r in select conrelid::regclass t, conname from pg_constraint where (contype = 'f' or (contype = 'c' and connamespace = 'public'::regnamespace)) and conrelid::regclass::text <> all ('{${KEEP}}') loop
      execute format('alter table %s drop constraint if exists %I', r.t, r.conname); end loop;
    for r in select tgrelid::regclass t, tgname from pg_trigger where not tgisinternal and tgname not in ('guard_is_active_change', 'driver_leaving_before_update', 'block_viewer_write', 'petroapp_wallet_entries_guard') and tgrelid::regclass::text <> all ('{${KEEP}}') loop
      execute format('alter table %s disable trigger %I', r.t, r.tgname); end loop; end $$`);
  const cols = {};
  for (const r of await q("select c.* from information_schema.columns c join information_schema.tables t using (table_schema, table_name) where table_schema = 'public' and table_type = 'BASE TABLE' order by table_name, ordinal_position")) (cols[r.table_name] ??= []).push(r);
  const value = (c, i) => {
    const y = c.data_type;
    if (c.column_name === "identity_number") return `'10${i}'`;
    if (c.column_name === "project") return i ? "'ADM'" : "'FDP'";
    if (c.column_name === "id" && y === "boolean") return "true";
    return y === "uuid" ? "gen_random_uuid()" : /int|numeric|double/.test(y) ? `${i + 1}` : y === "boolean" ? "false" : y === "date" ? "date '2026-12-01'" : /timestamp/.test(y) ? "now()"
      : /json|ARRAY/.test(y) ? "'{}'" : `'x${i}'`;
  };
  const insert = (t, i) => {
    const c = cols[t].filter(c => c.is_generated === "NEVER" && c.is_identity === "NO" && ((c.is_nullable === "NO" && !c.column_default) || ["project", "identity_number"].includes(c.column_name) || (c.column_name === "id" && c.data_type === "boolean")));
    return c.length ? `insert into public.${t} (${c.map(x => x.column_name)}) values (${c.map(x => value(x, i))})` : `insert into public.${t} default values`;
  };
  const tables = Object.keys(cols);
  for (const t of tables.filter(t => !KEEP.includes(t))) { await db.exec(`delete from public.${t}`); for (const i of [0, 1]) await db.exec(insert(t, i)).catch(() => {}); }
  const buckets = (await q("select id from storage.buckets order by 1")).map(r => r.id);
  for (const b of buckets) await q("insert into storage.objects (bucket_id, name) values ($1, 'x')", [b]);
  return { tables, buckets, insert, column: (t) => cols[t].find(c => c.is_generated === "NEVER" && c.is_identity === "NO" && c.column_name !== "is_active").column_name };
}

// The functions a signed-in account may call, with null arguments (the role is checked first).
export const callable = async (db, role = "authenticated") => (await db.query(`select p.oid::regprocedure::text as sig, p.proname as name,
  coalesce((select string_agg('null::' || format_type(t, null), ', ' order by i) from unnest(p.proargtypes) with ordinality x (t, i)), '') as args
  from pg_proc p where pronamespace = 'public'::regnamespace and prorettype not in ('trigger'::regtype, 'event_trigger'::regtype) and has_function_privilege($1, p.oid, 'execute') order by 1`, [role])).rows;

export async function probe(db, shape, functions, claims, role = "authenticated") {
  const out = {};
  await db.exec("begin");
  await db.query("select set_config('request.jwt.claims', $1, true)", [JSON.stringify(claims)]);
  await db.exec(`set local role ${role}`);
  const ask = async (key, sql) => {
    await db.exec("savepoint s");
    try { const r = await db.query(sql); out[key] = sql.startsWith("select") ? clean([...r.rows].sort((a, b) => clean(a).localeCompare(clean(b)))) : `${r.affectedRows} rows`; } catch (e) { out[key] = clean(`${e.code} ${e.message}`); }
    await db.exec("rollback to savepoint s");
  };
  for (const t of shape.tables) {
    await ask(`read ${t}`, `select count(*) from public.${t}`); await ask(`add ${t}`, shape.insert(t, 0));
    await ask(`change ${t}`, `update public.${t} set ${shape.column(t)} = ${shape.column(t)}`); await ask(`delete ${t}`, `delete from public.${t}`);
  }
  for (const b of shape.buckets) {
    await ask(`read file ${b}`, `select count(*) from storage.objects where bucket_id = '${b}'`); await ask(`add file ${b}`, `insert into storage.objects (bucket_id, name) values ('${b}', 'y')`);
    await ask(`delete file ${b}`, `delete from storage.objects where bucket_id = '${b}'`);
  }
  for (const f of functions) await ask(`call ${f.sig}`, `select public.${f.name}(${f.name === "set_active_status" ? f.args.replace("null::text", "'vehicle'") : f.args}) as r`);
  await db.exec("rollback");
  return out;
}

export const differences = (a, b) => Object.keys(a).filter(k => a[k] !== b[k]).map(k => `${k}: ${a[k]} -> ${b[k]}`);
