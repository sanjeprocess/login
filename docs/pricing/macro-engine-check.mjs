// Feasibility: execute the insurer workbook's formulas in Node (no Excel), via named ranges in_* / out_*.
import ExcelJS from 'exceljs';
import { HyperFormula } from 'hyperformula';

const file = process.argv[2];
const wb = new ExcelJS.Workbook();
await wb.xlsx.readFile(file);

const sheets = {};
wb.eachSheet((ws) => {
  const rows = [];
  ws.eachRow({ includeEmpty: true }, (row, r) => {
    const out = [];
    row.eachCell({ includeEmpty: true }, (cell, c) => {
      const v = cell.value;
      let val = null;
      if (v && typeof v === 'object' && 'formula' in v) val = '=' + v.formula;
      else if (v && typeof v === 'object' && 'sharedFormula' in v) val = '=' + cell.formula;
      else if (v instanceof Date) val = v;
      else if (v && typeof v === 'object' && 'richText' in v) val = v.richText.map((t) => t.text).join('');
      else val = v;
      out[c - 1] = val;
    });
    rows[r - 1] = out;
  });
  sheets[ws.name] = rows.map((r) => (r || []).map((x) => (x === undefined ? null : x)));
});

// Dates -> Excel serials
const serial = (d) => (Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) - Date.UTC(1899, 11, 30)) / 86400000;
for (const k of Object.keys(sheets)) sheets[k] = sheets[k].map((r) => r.map((v) => (v instanceof Date ? serial(v) : v)));

const hf = HyperFormula.buildEmpty({ licenseKey: 'gpl-v3' });
for (const name of Object.keys(sheets)) hf.addSheet(name);
// named ranges first, then content
const names = wb.definedNames.model;
for (const n of names) {
  const ref = n.ranges[0];
  hf.addNamedExpression(n.name, '=' + ref.replace(/^([^!]+)!/, (m, s) => `'${s.replace(/'/g, '')}'!`));
}
for (const name of Object.keys(sheets)) hf.setSheetContent(hf.getSheetId(name), sheets[name]);

const addr = (n) => { const r = names.find((x) => x.name === n).ranges[0]; return hf.simpleCellAddressFromString(r.replace(/^([^!]+)!/, (m, s) => `'${s.replace(/'/g, '')}'!`).replace(/\$/g, ''), 0); };
const setIn = (n, v) => hf.setCellContents(addr(n), [[v]]);
const get = (n) => hf.getCellValue(addr(n));

function run(inputs) {
  for (const [k, v] of Object.entries(inputs)) setIn(k, v);
  const outs = {};
  for (const n of names.map((x) => x.name).filter((x) => x.startsWith('out_'))) outs[n] = get(n);
  return outs;
}

const t0 = Date.now();
const a = run({});
console.log('default inputs ->', { final: a.out_final_premium, net: a.out_net_premium, vat: a.out_vat, referral: a.out_referral, status: a.out_status });
const b = run({ in_year: 2008, in_driver_age: 22, in_claims_3yr: 2 });
console.log('referral case ->', { final: b.out_final_premium, referral: b.out_referral, reasons: b.out_referral_reason });
let n = 0; const t1 = Date.now();
for (const plan of ['COMP', 'TPFT', 'TP']) for (let i = 0; i < 30; i++) { run({ in_plan: plan, in_year: 2019, in_driver_age: 34, in_claims_3yr: 0 }); n++; }
console.log(`load ${t1 - t0} ms; ${n} quotes in ${Date.now() - t1} ms`);
const errs = Object.entries(a).filter(([, v]) => v && typeof v === 'object' && v.type);
console.log('errors:', errs.length ? errs : 'none');
