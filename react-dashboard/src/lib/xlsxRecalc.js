// A small formula engine for tests: recalculates an exceljs workbook's formulas from its data
// cells, so a test can check that every formula gives the value cached next to it, and that
// the check cells say OK.  It knows only what the wallet workbook uses: + − * / & comparisons,
// cell and range references (other sheets too), SUM, SUMIFS, COUNTIFS, COUNT, SUBTOTAL(9),
// IF, AND, ROUND, ABS, N, TEXT(x, "#,##0.000").

const EPOCH = Date.UTC(1899, 11, 30);
const colNum = (s) => [...s].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0);
const EMPTY = Symbol("empty");

function tokenize(src) {
  const out = []; let i = 0;
  while (i < src.length) {
    const ch = src[i];
    if (ch === " ") { i++; continue; }
    if (ch === '"') {
      let s = ""; i++;
      while (i < src.length) { if (src[i] === '"') { if (src[i + 1] === '"') { s += '"'; i += 2; continue; } i++; break; } s += src[i++]; }
      out.push({ t: "str", v: s }); continue;
    }
    // a reference: [sheet!]A1[:B2], with $ and 'quoted sheet names'
    const ref = /^(?:('(?:[^']|'')+'|[A-Za-z_][\w.]*)!)?\$?([A-Z]{1,3})\$?(\d+)(?::\$?([A-Z]{1,3})\$?(\d+))?/.exec(src.slice(i));
    if (ref && !/^[A-Z]+\(/.test(src.slice(i))) {
      const sheet = ref[1] ? ref[1].replace(/^'|'$/g, "").replace(/''/g, "'") : null;
      out.push({ t: "ref", sheet, c1: colNum(ref[2]), r1: +ref[3], c2: ref[4] ? colNum(ref[4]) : colNum(ref[2]), r2: ref[5] ? +ref[5] : +ref[3], range: !!ref[4] });
      i += ref[0].length; continue;
    }
    const num = /^\d+(\.\d+)?/.exec(src.slice(i));
    if (num) { out.push({ t: "num", v: Number(num[0]) }); i += num[0].length; continue; }
    const fn = /^[A-Z][A-Z0-9.]*(?=\()/.exec(src.slice(i));
    if (fn) { out.push({ t: "fn", v: fn[0] }); i += fn[0].length; continue; }
    const op = /^(<>|<=|>=|[-+*/&=<>(),])/.exec(src.slice(i));
    if (op) { out.push({ t: "op", v: op[0] }); i += op[0].length; continue; }
    throw new Error(`Cannot read formula at "${src.slice(i)}" in ${src}`);
  }
  return out;
}

// Excel precedence: comparison < & < + − < * / < unary − < primary
function parse(tokens) {
  let p = 0;
  const peek = () => tokens[p]; const next = () => tokens[p++];
  const isOp = (v) => peek()?.t === "op" && peek().v === v;
  const expr = () => {
    let a = concat();
    while (peek()?.t === "op" && ["=", "<>", "<", ">", "<=", ">="].includes(peek().v)) { const op = next().v; a = { k: "bin", op, a, b: concat() }; }
    return a;
  };
  const concat = () => { let a = add(); while (isOp("&")) { next(); a = { k: "bin", op: "&", a, b: add() }; } return a; };
  const add = () => { let a = mul(); while (isOp("+") || isOp("-")) { const op = next().v; a = { k: "bin", op, a, b: mul() }; } return a; };
  const mul = () => { let a = unary(); while (isOp("*") || isOp("/")) { const op = next().v; a = { k: "bin", op, a, b: unary() }; } return a; };
  const unary = () => { if (isOp("-")) { next(); return { k: "neg", a: unary() }; } if (isOp("+")) { next(); return unary(); } return primary(); };
  const primary = () => {
    const tk = next();
    if (!tk) throw new Error("Formula ends too early");
    if (tk.t === "num") return { k: "lit", v: tk.v };
    if (tk.t === "str") return { k: "lit", v: tk.v };
    if (tk.t === "ref") return { k: "ref", ...tk };
    if (tk.t === "op" && tk.v === "(") { const e = expr(); next(); return e; }
    if (tk.t === "fn") {
      next(); const args = [];
      if (!isOp(")")) { args.push(expr()); while (isOp(",")) { next(); args.push(expr()); } }
      next();
      return { k: "fn", name: tk.v, args };
    }
    throw new Error(`Unexpected ${tk.v}`);
  };
  const e = expr();
  if (p !== tokens.length) throw new Error("Formula has extra tokens");
  return e;
}

const isNum = (v) => typeof v === "number";
const toNum = (v) => (v === EMPTY || v === "" ? 0 : typeof v === "boolean" ? (v ? 1 : 0) : isNum(v) ? v : Number.isNaN(Number(v)) ? NaN : Number(v));
const toStr = (v) => (v === EMPTY ? "" : typeof v === "boolean" ? (v ? "TRUE" : "FALSE") : String(v));
const round = (x, n) => { const f = 10 ** n; return (Math.sign(x) * Math.round(Math.abs(x) * f + 1e-9)) / f || 0; };
const text3 = (x) => (x < 0 ? "-" : "") + Math.abs(round(x, 3)).toLocaleString("en-US", { minimumFractionDigits: 3, maximumFractionDigits: 3 });

function compare(a, b) {
  const av = a === EMPTY ? (isNum(b) ? 0 : "") : a; const bv = b === EMPTY ? (isNum(a) ? 0 : "") : b;
  if (isNum(av) && isNum(bv)) return av === bv ? 0 : av < bv ? -1 : 1;
  if (isNum(av) !== isNum(bv)) return isNum(av) ? -1 : 1; // numbers sort before text
  const x = toStr(av).toLowerCase(); const y = toStr(bv).toLowerCase();
  return x === y ? 0 : x < y ? -1 : 1;
}

// SUMIFS / COUNTIFS criteria: a number, "=" (blank), "op value", or text with * and ?
function matcher(crit) {
  if (isNum(crit)) return (v) => isNum(v) && v === crit;
  const s = toStr(crit);
  const m = /^(<>|<=|>=|=|<|>)(.*)$/.exec(s);
  if (m && m[1] === "=" && m[2] === "") return (v) => v === EMPTY || v === "";
  if (m) {
    const rhs = m[2] !== "" && !Number.isNaN(Number(m[2])) ? Number(m[2]) : m[2];
    return (v) => { const c = compare(v, rhs); return { "=": c === 0, "<>": c !== 0, "<": c < 0, ">": c > 0, "<=": c <= 0, ">=": c >= 0 }[m[1]]; };
  }
  if (s !== "" && !Number.isNaN(Number(s))) return (v) => isNum(v) && v === Number(s);
  const re = new RegExp(`^${s.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\?/g, ".")}$`, "i");
  return (v) => v !== EMPTY && !isNum(v) && re.test(toStr(v));
}

export function recalc(wb) {
  const memo = new Map(); const busy = new Set(); const parsed = new Map();
  const sheetOf = (name) => { const ws = wb.getWorksheet(name); if (!ws) throw new Error(`No sheet ${name}`); return ws; };
  const raw = (ws, r, c) => ws.getRow(r).getCell(c).value;
  const isSubtotal = (ws, r, c) => { const v = raw(ws, r, c); return !!(v && typeof v === "object" && v.formula && /^SUBTOTAL\(/i.test(v.formula)); };

  function cellValue(ws, r, c) {
    const key = `${ws.name}!${r}:${c}`;
    if (memo.has(key)) return memo.get(key);
    if (busy.has(key)) throw new Error(`Circular reference at ${key}`);
    const v = raw(ws, r, c);
    let out;
    if (v === null || v === undefined) out = EMPTY;
    else if (v instanceof Date) out = (v.getTime() - EPOCH) / 86400000;
    else if (typeof v === "object" && (v.formula || v.sharedFormula)) {
      if (!v.formula) throw new Error(`Shared formula at ${key}`);
      busy.add(key);
      out = evaluate(v.formula, ws);
      busy.delete(key);
      if (out === EMPTY) out = 0;
    } else if (typeof v === "object" && v.richText) out = v.richText.map(t => t.text).join("");
    else out = v;
    memo.set(key, out);
    return out;
  }
  const cells = (rg, ws) => {
    const sh = rg.sheet ? sheetOf(rg.sheet) : ws; const out = [];
    for (let r = rg.r1; r <= rg.r2; r++) for (let c = rg.c1; c <= rg.c2; c++) out.push({ ws: sh, r, c });
    return out;
  };
  const values = (node, ws) => (node.k === "ref" ? cells(node, ws).map(x => cellValue(x.ws, x.r, x.c)) : [ev(node, ws)]);

  function ev(n, ws) {
    switch (n.k) {
      case "lit": return n.v;
      case "ref": {
        if (n.range) throw new Error("A range where one value is needed");
        return cellValue(n.sheet ? sheetOf(n.sheet) : ws, n.r1, n.c1);
      }
      case "neg": return -toNum(ev(n.a, ws));
      case "bin": {
        const a = ev(n.a, ws); const b = ev(n.b, ws);
        switch (n.op) {
          case "+": return toNum(a) + toNum(b);
          case "-": return toNum(a) - toNum(b);
          case "*": return toNum(a) * toNum(b);
          case "/": return toNum(a) / toNum(b);
          case "&": return toStr(a) + toStr(b);
          default: { const c = compare(a, b); return { "=": c === 0, "<>": c !== 0, "<": c < 0, ">": c > 0, "<=": c <= 0, ">=": c >= 0 }[n.op]; }
        }
      }
      case "fn": return fn(n.name, n.args, ws);
      default: throw new Error(`Unknown node ${n.k}`);
    }
  }
  function ifs(args, ws, sum) {
    const sumCells = sum ? cells(args[0], ws) : null;
    const pairs = [];
    for (let i = sum ? 1 : 0; i < args.length; i += 2) pairs.push({ cells: cells(args[i], ws), match: matcher(ev(args[i + 1], ws)) });
    const n = (sumCells || pairs[0].cells).length;
    let total = 0;
    for (let i = 0; i < n; i++) {
      if (!pairs.every(p => p.match(cellValue(p.cells[i].ws, p.cells[i].r, p.cells[i].c)))) continue;
      if (!sum) { total += 1; continue; }
      const v = cellValue(sumCells[i].ws, sumCells[i].r, sumCells[i].c);
      if (isNum(v)) total += v;
    }
    return total;
  }
  function fn(name, args, ws) {
    switch (name) {
      case "SUM": return args.flatMap(a => values(a, ws)).reduce((s, v) => s + (isNum(v) ? v : 0), 0);
      case "COUNT": return args.flatMap(a => values(a, ws)).filter(isNum).length;
      case "SUMIFS": return ifs(args, ws, true);
      case "COUNTIFS": return ifs(args, ws, false);
      case "SUBTOTAL": {
        if (toNum(ev(args[0], ws)) !== 9) throw new Error("Only SUBTOTAL(9, …)");
        let s = 0;
        for (const a of args.slice(1)) for (const x of cells(a, ws)) { if (isSubtotal(x.ws, x.r, x.c)) continue; const v = cellValue(x.ws, x.r, x.c); if (isNum(v)) s += v; }
        return s;
      }
      case "IF": { const c = ev(args[0], ws); return (typeof c === "boolean" ? c : toNum(c) !== 0) ? ev(args[1], ws) : args.length > 2 ? ev(args[2], ws) : false; }
      case "AND": return args.every(a => { const v = ev(a, ws); return typeof v === "boolean" ? v : toNum(v) !== 0; });
      case "ROUND": return round(toNum(ev(args[0], ws)), toNum(ev(args[1], ws)));
      case "ABS": return Math.abs(toNum(ev(args[0], ws)));
      case "N": { const v = ev(args[0], ws); return isNum(v) ? v : typeof v === "boolean" ? (v ? 1 : 0) : 0; }
      case "TEXT": {
        const fmt = toStr(ev(args[1], ws));
        if (fmt !== "#,##0.000" && fmt !== "0.000") throw new Error(`TEXT format ${fmt}`);
        const x = toNum(ev(args[0], ws));
        return fmt === "0.000" ? round(x, 3).toFixed(3) : text3(x);
      }
      default: throw new Error(`Function ${name} is not known here`);
    }
  }
  function evaluate(formula, ws) {
    if (!parsed.has(formula)) parsed.set(formula, parse(tokenize(formula)));
    return ev(parsed.get(formula), ws);
  }

  // Every formula cell: its cached result and what it recalculates to.
  const formulas = [];
  for (const ws of wb.worksheets) {
    ws.eachRow((row, r) => row.eachCell((cell, c) => {
      const v = cell.value;
      if (v && typeof v === "object" && v.formula) {
        let got = cellValue(ws, r, c);
        if (got === EMPTY) got = "";
        formulas.push({ sheet: ws.name, address: cell.address, formula: v.formula, cached: v.result, value: got });
      }
    }));
  }
  const get = (sheet, address) => { const ws = sheetOf(sheet); const cell = ws.getCell(address); const v = cellValue(ws, Number(cell.row), Number(cell.col)); return v === EMPTY ? null : v; };
  return { formulas, get };
}

// Does a recalculated value equal the cached one?  Money to the thousandth.
export const sameValue = (cached, value) => {
  if (cached === undefined || cached === null || cached === "") return value === "" || value === 0 || value === null;
  if (typeof cached === "number" || typeof value === "number") return Math.abs(Number(cached) - Number(value)) < 0.0005;
  return cached === value;
};
