import ExcelJS from 'exceljs';
import { HyperFormula } from 'hyperformula';
import { Readable } from 'node:stream';

import {
  ADD_ON_NAMES,
  type AddOnCode,
  type RatingInput,
  type RatingResult
} from '../pricing/motorRating.js';

type WorkbookValue = string | number | boolean | null;
type NameReference = { name: string; ranges: string[] };

export class WorkbookPricingError extends Error {
  constructor(message: string, readonly status?: string) {
    super(message);
    this.name = 'WorkbookPricingError';
  }
}

export interface WorkbookQuoteInput extends RatingInput {
  make?: string;
  model?: string;
  requestRef?: string;
}

export interface CompiledWorkbook {
  price(input: WorkbookQuoteInput): WorkbookRatingResult;
}

export interface WorkbookRatingResult extends RatingResult {
  pricingVersion: string;
}

const EXCEL_EPOCH = Date.UTC(1899, 11, 30);
const toExcelSerial = (date: Date) => (Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()) - EXCEL_EPOCH) / 86_400_000;

function excelSerialDate(value: unknown): string {
  const serial = Number(value);
  if (!Number.isFinite(serial)) throw new WorkbookPricingError('Workbook returned an invalid out_valid_until value.');
  return new Date(EXCEL_EPOCH + serial * 86_400_000).toISOString().slice(0, 10);
}

function cellValue(value: ExcelJS.CellValue): WorkbookValue {
  if (value === undefined || value === null) return null;
  if (value instanceof Date) return toExcelSerial(value);
  if (value === null || typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') return value;
  if ('formula' in value) return `=${value.formula}`;
  if ('sharedFormula' in value) return `=${value.sharedFormula}`;
  if ('richText' in value) return value.richText.map((item) => item.text).join('');
  if ('text' in value && typeof value.text === 'string') return value.text;
  if ('hyperlink' in value) return value.hyperlink;
  return null;
}

function referenceFormula(range: string): string {
  return `=${range.replace(/^([^!]+)!/, (_match, sheet: string) => `'${sheet.replace(/'/g, '')}'!`)}`;
}

function workbookRef(range: string): string {
  return range.replace(/^([^!]+)!/, (_match, sheet: string) => `'${sheet.replace(/'/g, '')}'!`).replace(/\$/g, '');
}

export class WorkbookEngine {
  async load(fileBuffer: Uint8Array | Readable): Promise<CompiledWorkbook> {
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.read(fileBuffer instanceof Readable ? fileBuffer : Readable.from([fileBuffer]));

    const sheets: Record<string, WorkbookValue[][]> = {};
    workbook.eachSheet((worksheet) => {
      const rows: WorkbookValue[][] = [];
      worksheet.eachRow({ includeEmpty: true }, (row, rowNumber) => {
        const values: WorkbookValue[] = [];
        row.eachCell({ includeEmpty: true }, (cell, columnNumber) => {
          values[columnNumber - 1] = cellValue(cell.value);
        });
        rows[rowNumber - 1] = values;
      });
      sheets[worksheet.name] = rows.map((row) => row ?? []);
    });

    const names = workbook.definedNames.model as NameReference[];
    const hf = HyperFormula.buildEmpty({ licenseKey: 'gpl-v3' });
    for (const sheet of Object.keys(sheets)) hf.addSheet(sheet);
    for (const name of names) {
      const range = name.ranges[0];
      if (!range) continue;
      hf.addNamedExpression(name.name, referenceFormula(range));
    }
    for (const [sheet, rows] of Object.entries(sheets)) {
      hf.setSheetContent(hf.getSheetId(sheet)!, rows);
    }

    const references = new Map(names.filter((name) => name.ranges[0]).map((name) => [
      name.name,
      hf.simpleCellAddressFromString(workbookRef(name.ranges[0]), 0)
    ]));
    const get = (name: string): unknown => {
      const address = references.get(name);
      if (!address) throw new WorkbookPricingError(`Workbook is missing the named range ${name}.`);
      const value = hf.getCellValue(address);
      if (value !== null && typeof value === 'object' && 'type' in value) {
        throw new WorkbookPricingError(`Workbook formula ${name} returned ${String(value.type)}.`);
      }
      return value;
    };
    const set = (name: string, value: WorkbookValue) => {
      const address = references.get(name);
      if (!address) throw new WorkbookPricingError(`Workbook is missing the named range ${name}.`);
      hf.setCellContents(address, [[value]]);
    };

    return {
      price(input) {
        const addons = new Set(input.addOns);
        const values: Record<string, WorkbookValue> = {
          in_request_ref: input.requestRef ?? 'QUOTE',
          in_quote_date: toExcelSerial(new Date(`${input.quoteDate}T00:00:00Z`)),
          in_policy_type: input.policyType,
          in_plan: input.plan,
          in_vehicle_category: input.category,
          in_usage: input.usage === 'Business' ? 'Commercial' : 'Private',
          in_make: input.make ?? '',
          in_model: input.model ?? '',
          in_year: input.yearOfManufacture,
          in_value: input.vehicleValue,
          in_driver_age: input.driverAge,
          in_claims_3yr: input.claimsLast3Years,
          in_addon_srcc: addons.has('SRCC') ? 'Yes' : 'No',
          in_addon_terr: addons.has('TERR') ? 'Yes' : 'No',
          in_addon_flood: addons.has('FLOOD') ? 'Yes' : 'No',
          in_addon_pa: addons.has('PA') ? 'Yes' : 'No',
          in_addon_wind: addons.has('WIND') ? 'Yes' : 'No',
          in_addon_tow: addons.has('TOW') ? 'Yes' : 'No'
        };
        for (const [name, value] of Object.entries(values)) set(name, value);

        const outputNames = [...references.keys()].filter((name) => name.startsWith('out_'));
        const outputs = Object.fromEntries(outputNames.map((name) => [name, get(name)]));
        if (outputs.out_status !== 'OK') {
          throw new WorkbookPricingError(`Workbook pricing failed: ${String(outputs.out_status ?? 'missing out_status')}.`, String(outputs.out_status ?? ''));
        }

        const number = (name: string) => {
          const value = Number(outputs[name]);
          if (!Number.isFinite(value)) throw new WorkbookPricingError(`Workbook returned an invalid ${name} value.`);
          return value;
        };
        const addonOutput: Record<AddOnCode, string> = {
          SRCC: 'out_addon_srcc',
          TERR: 'out_addon_terr',
          FLOOD: 'out_addon_flood',
          PA: 'out_addon_pa',
          WIND: 'out_addon_wind',
          TOW: 'out_addon_tow'
        };
        const addonTaxMultiplier = 1 + numberFromNamed(get, 'rate_vat') + numberFromNamed(get, 'rate_sscl') + numberFromNamed(get, 'rate_rsl');
        const addOnPrices = input.plan === 'COMP'
          ? (Object.keys(addonOutput) as AddOnCode[]).map((code) => {
              const amount = number(addonOutput[code]);
              return { code, name: ADD_ON_NAMES[code], amount, withTaxes: Math.round(amount * addonTaxMultiplier * 100) / 100 };
            })
          : [];
        const wanted = new Set(input.addOns);
        const addOns = addOnPrices.filter((addon) => wanted.has(addon.code));
        const reasons = String(outputs.out_referral_reason ?? '')
          .split(/(?<=\.)\s+/)
          .map((reason) => reason.trim())
          .filter(Boolean);
        const final = number('out_final_premium');
        const validUntil = excelSerialDate(outputs.out_valid_until);
        const base: WorkbookRatingResult = {
          plan: input.plan,
          base: number('out_base_premium'),
          loadings: {
            commercialUse: number('out_usage_loading'),
            vehicleAge: number('out_age_loading'),
            youngDriver: number('out_driver_loading'),
            claims: number('out_claims_adj')
          },
          minimumTopUp: number('out_minimum_topup'),
          addOns,
          addOnTotal: number('out_addon_total'),
          net: number('out_net_premium'),
          policyFee: number('out_policy_fee'),
          vat: number('out_vat'),
          sscl: number('out_sscl'),
          roadSafetyLevy: number('out_rsl'),
          taxes: number('out_taxes_total'),
          final,
          addOnPrices,
          referral: { refer: outputs.out_referral === 'Refer', reasons },
          vehicleAge: number('out_vehicle_age'),
          validUntil: `${validUntil}T23:59:59+05:30`,
          pricingVersion: String(outputs.out_pricing_version ?? '')
        };
        if (!base.pricingVersion) throw new WorkbookPricingError('Workbook returned an empty out_pricing_version value.');
        if (!Number.isFinite(base.final) || base.final <= 0) {
          throw new WorkbookPricingError('Workbook returned a non-positive final premium.');
        }
        return base;
      }
    };
  }
}

export async function makeInsurerWorkbook(
  sample: Uint8Array,
  input: { insurerCode: string; version: string; compPoints?: number; policyFee?: number }
): Promise<Uint8Array> {
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.read(Readable.from([sample]));
  const rates = workbook.getWorksheet('Rates');
  if (!rates) throw new WorkbookPricingError('Workbook is missing the Rates sheet.');
  rates.getCell('B3').value = input.version;
  rates.getCell('B5').value = input.insurerCode;
  if (input.policyFee !== undefined) rates.getCell('B34').value = input.policyFee;
  const change = (input.compPoints ?? 0) / 100;
  if (change) {
    for (let row = 8; row <= 12; row += 1) {
      rates.getCell(`B${row}`).value = Number(rates.getCell(`B${row}`).value) + change;
    }
  }
  return new Uint8Array(await workbook.xlsx.writeBuffer());
}

function numberFromNamed(get: (name: string) => unknown, name: string) {
  const value = Number(get(name));
  if (!Number.isFinite(value)) throw new WorkbookPricingError(`Workbook returned an invalid ${name} value.`);
  return value;
}
