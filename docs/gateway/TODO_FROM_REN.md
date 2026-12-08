# Gateway v2: WorkHub24 IDs to fill in (TODO_FROM_REN)

The gateway runs in mock mode until these are filled in. All of them live in
`backend/config/gateway-wh24.json` (plus three `.env.local` keys at the end). With
`GATEWAY_MODE=wh24` the backend refuses to start while any `TODO_FROM_REN` is left and names the
first one, so a partly filled file is safe.

`npm run e2e` runs the full flow in mock mode. Once everything below is filled in,
`GATEWAY_MODE=wh24 npm run e2e -- --live` runs the same flow against WorkHub24.

## 1. Workflows (`workflows`)

| Key | What |
| --- | --- |
| `WF-01` | New Business workflow ID |
| `WF-03` | Underwriting Referral workflow ID |
| `WF-04` | Pricing Version workflow ID |

WF-02 (Send OTP) is unchanged and keeps using `WH24_WF02_ID`.

## 2. Task names the backend completes (already filled in; must match WorkHub24 exactly)

| Workflow | Task | Action posted | Comment |
| --- | --- | --- | --- |
| WF-01 | `Awaiting OTP Verification` | `DONE`, with `e_consentResult` = Verified / Failed. On Failed with rounds < 3, `e_consentCode` holds the new code first. | user's name |
| WF-01 | `Binding Approval` | `APPROVED` / `REJECTED`, with `f_coverStart`, `f_bindingNote` | user's name |
| WF-01 | `Awaiting Policy Upload` | `DONE`, with `f_policyNo`, `f_policyStart`, `f_policyEnd`, `f_policyPdf`, `f_insuranceCard`, `f_qrCode` (file URLs) | user's name |
| WF-03 | `Underwriter Review` | `DONE`, with `result` (Approved / Approved with loading / Declined), `loadingPct`, `revisedPremium`, `reason` | user's name |
| WF-04 | `Approve Version` | `APPROVED` / `REJECTED`; the backend blocks approver = uploader | user's name |

Open tasks are found with the task-history view (`views.taskHistory`, placeholders `Task_Name`,
`Card_id`, `Workflow_Id`, open = `completedDate` null). The ID can be the same as `WH24_VIEW_TASKS`.

## 3. Datastores (`datastores`)

| Key | Written when |
| --- | --- |
| `ds_quote` | The partner submits: the chosen quote only (other insurers' quotes are never stored) |
| `ds_policy` | The insurer uploads the policy |
| `ds_pricing_version` | ASIB uploads a rating workbook |
| `ds_audit_log` | Every write (one row per action) |

## 4. Views (`views`): all reads go through these

| Key | Returns | Filtered by (`viewPlaceholders`) |
| --- | --- | --- |
| `requests` | WF-01 cards | `partnerCode` + `branch` (Partner), `insurerCode` (Insurer), none (ASIB) |
| `requestByNo` | one WF-01 card | `requestNo` |
| `referralByRequest` | the WF-03 card for a request | `requestNo` |
| `policies` | `ds_policy` rows | as `requests` |
| `policyByNo` | one `ds_policy` row | `policyNo` |
| `pricingVersions` | `ds_pricing_version` rows | none |
| `auditLog` | `ds_audit_log` rows | none |
| `taskHistory` | task history | `Task_Name`, `Card_id`, `Workflow_Id` |

`viewPlaceholders` holds the placeholder **names** each view takes: `requestNo`, `policyNo`,
`partnerCode`, `branch`, `insurerCode`. The backend also re-checks scope on every row a view
returns, so a view that filters wrongly can never widen access.

`viewColumns` holds the column keys views return: `requestJson`, `cardId`, `quoteRecordId`,
`referralCardId`, `policyJson`, `versionJson`, `versionCardId`.

## 5. Field keys (`fields`)

Fill each design ID with the WorkHub24 field key.

- **WF-01**, sections A–F:
  - `requestNo`, `status`, `requestJson`
  - **A:** `a_partnerCode`, `a_partnerName`, `a_branch`, `a_createdBy`, `a_product`, `a_policyType`
  - **B:** `b_customerName`, `b_customerNic`, `b_customerMobile`, `b_customerEmail`, `b_customerAddress`
  - **C:** `c_vehicleCategory`, `c_make`, `c_model`, `c_year`, `c_value`, `c_usage`, `c_registrationNo`, `c_chassisNo`, `c_engineNo`, `c_financeRef`
  - **D:** `d_insurerCode`, `d_insurerName`, `d_plan`, `d_premium`, `d_sumInsured`, `d_addOns`, `d_quoteRecordId`, `d_referralReasons`
  - **E:** `e_agreement`, `e_disagreement`, `e_consentCode`, `e_consentRound`, `e_consentResult`
  - **F:** `f_coverStart`, `f_bindingNote`, `f_policyNo`, `f_policyStart`, `f_policyEnd`, `f_policyPdf`, `f_insuranceCard`, `f_qrCode`
- **WF-03:** `result`, `loadingPct`, `revisedPremium`, `reason`
- **WF-04:** `versionId`, `insurerCode`, `version`, `fileUrl`, `testResult`, `uploadedBy`, `approvedBy`, `versionJson`
- **ds_quote:** `requestNo`, `insurerCode`, `plan`, `premium`, `validUntil`, `pricingVersion`, `breakdownJson`
- **ds_policy:** `policyNo`, `requestNo`, `insurerCode`, `partnerCode`, `branch`, `startDate`, `endDate`, `premium`, `paymentStatus`, `policyJson`
- **ds_pricing_version:** `versionId`, `insurerCode`, `version`, `status`, `versionJson`
- **ds_audit_log:** `at`, `who`, `role`, `action`, `record`, `details`

`requestJson`, `policyJson`, `versionJson`, `breakdownJson`: long-text fields that hold the
gateway's whole record. Views return it in one column, so the screens need no per-field
mapping on read. The separate fields above are still written for WorkHub24's own steps and reports.

`status` values: Awaiting consent, Referred, Binding, Policy issued, Declined, Expired.

## 6. `.env.local` keys and user views

| Key | What |
| --- | --- |
| `WH24_VIEW_ASIB_USERS` | ASIB staff users view: `userCode`, `name`, `email`, `mobile`, `team`, `active`. While it is empty, ASIB cannot sign in in http mode. |
| `WH24_WF02_ASIB_PURPOSE` | WF-02 purpose for ASIB sign-in codes (default `ASIB Sign-in`). Please confirm the option exists in WF-02. |
| `GATEWAY_MODE` | `wh24` once everything above is in. |

Finance users view: please add a **`branch`** column. Partners only see their own organisation
**and branch**; until the column exists, every partner of an organisation shares one (empty) branch.

## 7. Insurers

Pricing and binding methods come from `backend/config/gateway-insurers.json`:

| Insurer | Code | Pricing | Binding | Version | Rates | Policy fee |
| --- | --- | --- | --- | --- | --- | --- |
| Insurer A | `INSA` | Macro | Portal | `INS-A-v1` | the workbook's rates | 500 |
| Insurer B | `INSB` | Macro | Portal | `INS-B-v1` | comprehensive +0.2 points | 750 |
| Insurer C | `INSC` | Macro | Portal | `INS-C-v1` | comprehensive −0.1 points | 600 |

ASIB changes them on Partners & insurers (`/a/partners`). The codes must match `insurerCode`
in the insurer users view.
