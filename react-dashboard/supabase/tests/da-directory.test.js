// DA Directory (migration 072) against a real Postgres (PGlite) with the real invoice trigger
// of 054 (DA Name from the directory, 'N/A' when the NID is not in it): admins only, a new NID
// is 10 digits and unique, a name is required, nothing is deleted, every change is logged,
// invoices get the name only where they show 'N/A' or the old name, nothing else on them
// changes, the import is all or nothing, and the rollback.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import { beforeEach, describe, expect, it } from "vitest";

const here = (p) => fileURLToPath(new URL(p, import.meta.url));
const STUB = readFileSync(here("./supabase-stub.sql"), "utf8");
const M054 = readFileSync(here("../migrations/054_DOC_fuel_invoice_records_before_write.sql"), "utf8");
const MIGRATION = readFileSync(here("../migrations/072_da_directory_edit.sql"), "utf8");
const ROLLBACK = readFileSync(here("../migrations/072_rollback.sql"), "utf8");

const USERS = {
  admin: { sub: "00000000-0000-0000-0000-00000000000a", email: "admin@gbe.sa", app_metadata: { role: "admin" } },
  fleet: { sub: "00000000-0000-0000-0000-00000000000f", email: "fleet@gbe.sa", app_metadata: { role: "fleet_manager" } },
  viewer: { sub: "00000000-0000-0000-0000-0000000000ee", email: "viewer@gbe.sa", app_metadata: { role: "viewer" } },
};

let db;
async function as(user, sql, params = []) {
  await db.query("select set_config('request.jwt.claims', $1, false)", [JSON.stringify(USERS[user])]);
  await db.exec("set role authenticated");
  try { return (await db.query(sql, params)).rows; } finally { await db.exec("reset role"); await db.query("select set_config('request.jwt.claims', '', false)"); }
}
const sqlEditor = async (sql, params = []) => (await db.query(sql, params)).rows;
async function rejects(promise, code) {
  let err;
  try { await promise; } catch (e) { err = e; }
  expect(err, `expected ${code}`).toBeDefined();
  expect(`${err.message} ${err.code}`).toContain(code);
  return err;
}
const save = (nid, name, arabic = null, mode = "add", user = "admin", partner = null) =>
  as(user, "select public.da_directory_save($1, $2, $3, $4, $5::jsonb) as r", [nid, name, arabic, mode, partner && JSON.stringify(partner)]).then(r => r[0].r);
const importRows = (rows, file = "names.xlsx", user = "admin") =>
  as(user, "select public.da_directory_import($1::jsonb, $2) as r", [JSON.stringify(rows), file]).then(r => r[0].r);
const names = (nid) => sqlEditor("select english_name, arabic_name from public.fuel_invoice_da_directory where national_id = $1", [nid]).then(r => r[0] || null);
const invoice = (no) => sqlEditor("select da_name, status, cost::text as cost, updated_at::text as updated_at, deduction_code from public.fuel_invoice_records where invoice_number = $1", [no]).then(r => r[0]);
const log = () => sqlEditor("select national_id, change, field, old_value, new_value, invoices_updated, source, file_name, changed_by_email from public.fuel_invoice_da_directory_history order by id");

// The directory as live (no key on national_id known), the real 054 trigger, and invoices:
// two of a new NID (PetroApp and another source), one of a known person, one with a wrong
// name typed by hand (stays), one without NID.
async function install({ arabicRequired = false, duplicate = false, key = false } = {}) {
  db = new PGlite();
  await db.exec(STUB);
  await db.exec(`create table public.fuel_invoice_da_directory (national_id text, english_name text, arabic_name text${arabicRequired ? " not null" : ""},
    saee_id text, imile_lms_id text, imile_adm_id text, jnt_id text, noon_id text, ajex_id text, naqel_id text, landmark_id text, jdl_id text,
    created_at timestamptz default now()${key ? ", constraint dir_pk primary key (national_id)" : ""});
    alter table public.fuel_invoice_da_directory enable row level security;
    grant select on public.fuel_invoice_da_directory to authenticated;
    create policy "read" on public.fuel_invoice_da_directory for select to authenticated using (private.is_admin() or private.is_fleet_manager());
    insert into public.fuel_invoice_da_directory (national_id, english_name, arabic_name, jnt_id) values ('2000000001', 'Known Driver', 'سواق معروف', 'J-1');`);
  await db.exec(M054);
  await db.exec(`drop trigger fuel_invoice_records_before_write on public.fuel_invoice_records;
    create trigger fuel_invoice_records_before_write before insert or update on public.fuel_invoice_records
      for each row execute function private.fuel_invoice_records_before_write();`);
  const inv = (no, nid, source = "PetroApp", status = "Being Processed") => sqlEditor(
    "insert into public.fuel_invoice_records (data_source, invoice_number, entry_date, cost, status, use_type, nid, updated_at) values ($1, $2, '2026-12-05', 40, $3, 'DA Use', $4, '2026-12-06 10:00+00')",
    [source, no, status, nid]);
  await inv("p1", "2553805140");
  await inv("p2", " 2553805140 ", "PetroApp", "Added");
  await inv("a1", "2553805140", "Aldrees");
  await inv("k1", "2000000001");
  await inv("x1", null);
  if (duplicate) await sqlEditor("insert into public.fuel_invoice_da_directory (national_id, english_name, arabic_name) values ('2000000001', 'Known Again', 'x')");
  else await db.exec(MIGRATION);
}
beforeEach(() => install());

describe("adding a new NID", () => {
  it("before: the new NID's invoices show N/A", async () => {
    expect((await invoice("p1")).da_name).toBe("N/A");
    expect((await invoice("k1")).da_name).toBe("Known Driver");
  });

  it("adds the row, names every N/A invoice of the NID (any source), logs it", async () => {
    const before = await invoice("p2");
    const r = await save("2553805140", "  New   Driver ", "سواق جديد");
    expect(r).toEqual({ national_id: "2553805140", change: "insert", invoices_updated: 3 });
    expect(await names("2553805140")).toEqual({ english_name: "New Driver", arabic_name: "سواق جديد" });
    for (const no of ["p1", "p2", "a1"]) expect((await invoice(no)).da_name).toBe("New Driver");
    expect(await invoice("p2")).toEqual({ ...before, da_name: "New Driver" });   // nothing else changed, not even updated_at
    expect((await invoice("k1")).da_name).toBe("Known Driver");
    expect(await log()).toEqual([
      { national_id: "2553805140", change: "insert", field: "english_name", old_value: null, new_value: "New Driver", invoices_updated: 3, source: "form", file_name: null, changed_by_email: "admin@gbe.sa" },
      { national_id: "2553805140", change: "insert", field: "arabic_name", old_value: null, new_value: "سواق جديد", invoices_updated: 0, source: "form", file_name: null, changed_by_email: "admin@gbe.sa" }]);
  });

  it("a new invoice of the NID gets the name from then on", async () => {
    await save("2553805140", "New Driver");
    await sqlEditor("insert into public.fuel_invoice_records (data_source, invoice_number, entry_date, cost, nid) values ('PetroApp', 'p3', '2026-12-10', 10, '2553805140')");
    expect((await invoice("p3")).da_name).toBe("New Driver");
  });

  it("refused: not 10 digits, name missing, NID already there", async () => {
    await rejects(save("255380514", "X"), "DA_DIRECTORY_NID_INVALID");
    await rejects(save("25538051400", "X"), "DA_DIRECTORY_NID_INVALID");
    await rejects(save("‎2553805140", "X"), "DA_DIRECTORY_NID_INVALID");
    await rejects(save("2553805140", "   "), "DA_DIRECTORY_NAME_REQUIRED");
    await rejects(save("2553805140", "N/A"), "DA_DIRECTORY_NAME_REQUIRED");
    await rejects(save("2000000001", "Someone"), "DA_DIRECTORY_NID_EXISTS");
    expect(await log()).toEqual([]);
    expect((await invoice("p1")).da_name).toBe("N/A");
  });

  it("when the table requires the Arabic name: the page is told, a new NID without it is refused", async () => {
    expect(await as("admin", "select public.da_directory_rules() as r")).toEqual([{ r: { arabic_required: false } }]);
    await install({ arabicRequired: true });
    expect(await as("fleet", "select public.da_directory_rules() as r")).toEqual([{ r: { arabic_required: true } }]);
    await rejects(as("viewer", "select public.da_directory_rules()"), "DA_DIRECTORY_ADMIN_ONLY");
    await rejects(save("2553805140", "New Driver"), "DA_DIRECTORY_ARABIC_REQUIRED");
    expect((await save("2553805140", "New Driver", "سواق")).change).toBe("insert");
    expect((await save("2000000001", "Known Driver Full", null, "edit")).change).toBe("update");   // an edit keeps the Arabic name
  });

  it("partner IDs: saved with the new NID and logged; empty ones are left out", async () => {
    await save("2553805140", "New Driver", null, "add", "admin", { jdl_id: " JDL-77 ", noon_id: "", saee_id: null });
    expect((await sqlEditor("select jdl_id, noon_id, saee_id from public.fuel_invoice_da_directory where national_id = '2553805140'"))[0])
      .toEqual({ jdl_id: "JDL-77", noon_id: null, saee_id: null });
    expect((await log()).filter(l => l.field === "jdl_id").map(l => [l.change, l.old_value, l.new_value])).toEqual([["insert", null, "JDL-77"]]);
  });
});

describe("editing a name", () => {
  it("renames the invoices that had the old name or N/A, not a name typed by hand", async () => {
    await sqlEditor("insert into public.fuel_invoice_records (data_source, invoice_number, entry_date, cost, nid) values ('PetroApp', 'k2', '2026-12-10', 10, '2000000001')");
    await sqlEditor("alter table public.fuel_invoice_records disable trigger fuel_invoice_records_before_write");
    await sqlEditor("update public.fuel_invoice_records set da_name = 'Typed By Hand' where invoice_number = 'k2'");
    await sqlEditor("insert into public.fuel_invoice_records (data_source, invoice_number, entry_date, cost, nid, da_name) values ('PetroApp', 'k3', '2026-12-11', 10, '2000000001', 'N/A')");
    await sqlEditor("alter table public.fuel_invoice_records enable trigger fuel_invoice_records_before_write");
    const r = await save("2000000001", "Known Driver Full", null, "edit");
    expect(r).toEqual({ national_id: "2000000001", change: "update", invoices_updated: 2 });
    expect((await invoice("k1")).da_name).toBe("Known Driver Full");
    expect((await invoice("k3")).da_name).toBe("Known Driver Full");
    expect((await invoice("k2")).da_name).toBe("Typed By Hand");
    expect(await names("2000000001")).toEqual({ english_name: "Known Driver Full", arabic_name: "سواق معروف" });
    expect((await log()).map(l => [l.change, l.field, l.old_value, l.new_value, l.invoices_updated])).toEqual([["update", "english_name", "Known Driver", "Known Driver Full", 2]]);
  });

  it("partner IDs only: set, changed and cleared, each logged; a key not sent is kept", async () => {
    const r = await save("2000000001", "Known Driver", null, "edit", "admin", { jnt_id: "J-2", ajex_id: "A-9" });
    expect(r).toEqual({ national_id: "2000000001", change: "update", invoices_updated: 0 });
    await save("2000000001", "Known Driver", null, "edit", "admin", { ajex_id: "" });
    expect((await sqlEditor("select jnt_id, ajex_id from public.fuel_invoice_da_directory where national_id = '2000000001'"))[0]).toEqual({ jnt_id: "J-2", ajex_id: null });
    expect((await log()).map(l => [l.field, l.old_value, l.new_value])).toEqual([["jnt_id", "J-1", "J-2"], ["ajex_id", null, "A-9"], ["ajex_id", "A-9", null]]);
    await rejects(save("2000000001", "Known Driver", null, "edit", "admin", { jnt_id: "J-2" }), "DA_DIRECTORY_NOTHING_CHANGED");
    expect((await invoice("k1")).da_name).toBe("Known Driver");
  });

  it("Arabic name only: logged, no invoice touched", async () => {
    const r = await save("2000000001", "Known Driver", "اسم جديد", "edit");
    expect(r.invoices_updated).toBe(0);
    expect((await log()).map(l => [l.field, l.old_value, l.new_value])).toEqual([["arabic_name", "سواق معروف", "اسم جديد"]]);
  });

  it("refused: unknown NID, nothing changed, not an admin", async () => {
    await rejects(save("2999999999", "X", null, "edit"), "DA_DIRECTORY_NID_NOT_FOUND");
    await rejects(save("2000000001", "Known Driver", null, "edit"), "DA_DIRECTORY_NOTHING_CHANGED");
    await rejects(save("2553805140", "New", null, "add", "fleet"), "DA_DIRECTORY_ADMIN_ONLY");
    await rejects(save("2553805140", "New", null, "add", "viewer"), "DA_DIRECTORY_ADMIN_ONLY");
    expect(await log()).toEqual([]);
  });
});

describe("import", () => {
  it("adds, changes, skips the same; one batch, the file name logged", async () => {
    const r = await importRows([
      { national_id: "2553805140", english_name: "New Driver" },
      { national_id: "2000000001", english_name: "Known Driver Full" },
      { national_id: "2178003725", english_name: "Another One", arabic_name: "واحد تاني" },
      { national_id: "2000000001 ", english_name: "x" }].slice(0, 3));
    expect(r).toMatchObject({ added: 2, changed: 1, same: 0, invoices_updated: 4 });
    expect((await invoice("a1")).da_name).toBe("New Driver");
    const l = await log();
    expect(new Set(l.map(x => x.source))).toEqual(new Set(["import"]));
    expect(new Set(l.map(x => x.file_name))).toEqual(new Set(["names.xlsx"]));
    expect((await importRows([{ national_id: "2553805140", english_name: "New Driver" }])).same).toBe(1);
  });

  it("one bad row and nothing is saved", async () => {
    await rejects(importRows([{ national_id: "2553805140", english_name: "New Driver" }, { national_id: "123", english_name: "Bad" }]), "DA_DIRECTORY_NID_INVALID");
    expect(await names("2553805140")).toBeNull();
    expect((await invoice("p1")).da_name).toBe("N/A");
    expect(await log()).toEqual([]);
  });

  it("refused: empty, the same NID twice, not an admin", async () => {
    await rejects(importRows([]), "DA_DIRECTORY_IMPORT_EMPTY");
    await rejects(importRows([{ national_id: "2553805140", english_name: "A" }, { national_id: " 2553805140", english_name: "B" }]), "DA_DIRECTORY_IMPORT_DUPLICATE");
    await rejects(importRows([{ national_id: "2553805140", english_name: "A" }], "f.xlsx", "fleet"), "DA_DIRECTORY_ADMIN_ONLY");
  });
});

describe("the log, access and no deletes", () => {
  it("nobody changes or deletes the log; the app cannot write it or the directory", async () => {
    await save("2553805140", "New Driver");
    await rejects(sqlEditor("update public.fuel_invoice_da_directory_history set new_value = 'x'"), "DA_DIRECTORY_APPEND_ONLY");
    await rejects(sqlEditor("delete from public.fuel_invoice_da_directory_history"), "DA_DIRECTORY_APPEND_ONLY");
    await rejects(as("admin", "insert into public.fuel_invoice_da_directory_history (national_id, change, field) values ('1', 'insert', 'english_name')"), "permission denied");
    await rejects(as("admin", "delete from public.fuel_invoice_da_directory where national_id = '2553805140'"), "permission denied");
  });

  it("admin and fleet manager read the log; the viewer does not", async () => {
    await save("2553805140", "New Driver");
    expect(await as("fleet", "select count(*)::int as n from public.fuel_invoice_da_directory_history")).toEqual([{ n: 1 }]);
    expect(await as("viewer", "select count(*)::int as n from public.fuel_invoice_da_directory_history")).toEqual([{ n: 0 }]);
  });
});

describe("install and rollback", () => {
  it("adds a unique index on the NID: a second row for the same NID is refused", async () => {
    await rejects(sqlEditor("insert into public.fuel_invoice_da_directory (national_id, english_name) values ('2000000001', 'Again')"), "duplicate key");
    expect(await sqlEditor("select indexname from pg_indexes where tablename = 'fuel_invoice_da_directory'")).toEqual([{ indexname: "fuel_invoice_da_directory_national_id_uniq" }]);
  });

  it("no second index when the table already has a key on the NID", async () => {
    await install({ key: true });
    expect(await sqlEditor("select indexname from pg_indexes where tablename = 'fuel_invoice_da_directory'")).toEqual([{ indexname: "dir_pk" }]);
    await db.exec(ROLLBACK);
    expect(await sqlEditor("select indexname from pg_indexes where tablename = 'fuel_invoice_da_directory'")).toEqual([{ indexname: "dir_pk" }]);
  });

  it("stops when the directory has duplicate NIDs; nothing is installed", async () => {
    await install({ duplicate: true });
    await rejects(db.exec(MIGRATION), "duplicate NIDs");
    await db.exec("rollback");
    expect((await sqlEditor("select to_regclass('public.fuel_invoice_da_directory_history') as t"))[0].t).toBeNull();
  });

  it("installing twice stops", async () => {
    await rejects(db.exec(MIGRATION), "already installed");
    await db.exec("rollback");
  });

  it("rollback: removes the functions and the log; names added stay", async () => {
    await db.exec(ROLLBACK);
    expect((await sqlEditor("select to_regprocedure('public.da_directory_save(text,text,text,text,jsonb)') as f, to_regprocedure('public.da_directory_rules()') as g"))[0]).toEqual({ f: null, g: null });
    expect(await sqlEditor("select indexname from pg_indexes where tablename = 'fuel_invoice_da_directory'")).toEqual([]);
  });

  it("rollback stops once the log has rows, unless told to drop it", async () => {
    await save("2553805140", "New Driver");
    await rejects(db.exec(ROLLBACK), "change log has rows");
    await db.exec("rollback");
    await db.exec(ROLLBACK.replace("-- select set_config('da_directory.drop_history'", "select set_config('da_directory.drop_history'"));
    expect((await sqlEditor("select to_regclass('public.fuel_invoice_da_directory_history') as t"))[0].t).toBeNull();
    expect(await names("2553805140")).toEqual({ english_name: "New Driver", arabic_name: null });
    expect((await invoice("p1")).da_name).toBe("New Driver");
  });
});
