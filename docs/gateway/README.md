# Gateway implementation notes

Motor quotes use each insurer's uploaded Excel workbook. The workbook contract is documented on
its README sheet: defined names beginning with `in_` are inputs and names beginning with `out_`
are outputs. ExcelJS reads `.xlsx`/`.xlsm` uploads and HyperFormula evaluates their formulas
without running Excel or VBA. Each pricing version has one compiled model cached in memory; failed
workbook outputs are queued for ASIB review and are never returned as quotes.

## Licensing

HyperFormula is distributed under **GPL-3.0**. Its GPL-v3 license key configures the engine mode;
it does not alter HyperFormula's license terms. Review the GPL-v3 obligations before distributing
the gateway together with HyperFormula.

ExcelJS is used to load and prepare insurer workbooks. Uploads are tested before approval, and an
approved workbook becomes the insurer's Live pricing version.
