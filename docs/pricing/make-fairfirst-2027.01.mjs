// Builds Fairfirst_Motor_Pricing_2027.01.xlsx from Insurer_A_Motor_Pricing.xlsx:
// INS-A version "INS-A-2027.01", every comprehensive rate +0.25 points, policy fee LKR 600.
// Standard case (Private Car COMP 2019, LKR 8.0M, driver 34, SRCC+TERR+PA) prices at 263,771 (240,565 before).
// Run from backend/: node ../docs/pricing/make-fairfirst-2027.01.mjs
import ExcelJS from 'exceljs';
import { fileURLToPath } from 'node:url';

const here = (f) => fileURLToPath(new URL(f, import.meta.url));
const wb = new ExcelJS.Workbook();
await wb.xlsx.readFile(here('./Insurer_A_Motor_Pricing.xlsx'));
const rates = wb.getWorksheet('Rates');
rates.getCell('A1').value = 'Fairfirst Insurance rate tables';
rates.getCell('B3').value = 'INS-A-2027.01';
rates.getCell('B4').value = new Date('2027-01-01T00:00:00.000Z');
for (let row = 8; row <= 12; row++) {
  const cell = rates.getCell(`B${row}`);
  cell.value = Math.round((Number(cell.value) + 0.0025) * 10_000) / 10_000;
}
rates.getCell('B34').value = 600;
await wb.xlsx.writeFile(here('./Fairfirst_Motor_Pricing_2027.01.xlsx'));
console.log('Wrote Fairfirst_Motor_Pricing_2027.01.xlsx');
