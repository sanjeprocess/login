# Gateway v2: WorkHub24 IDs to fill in (TODO_FROM_REN)

The gateway runs in mock mode until these are filled in. All of them live in
`backend/config/gateway-wh24.json` (a few views can come from `.env.local` instead; see section 4). With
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

## 2. Task names the backend completes (must match WorkHub24 exactly)

| Workflow | Task | Action posted | Comment |
| --- | --- | --- | --- |
| WF-01 | `Awaiting Consent Send` | `DONE`; after the first `e_consentCode` and `e_consentRound` write | user's name |
| WF-01 | `Awaiting OTP Verification` | `DONE`, with `e_consentResult` = Verified / Failed. On Failed with rounds < 3, `e_consentCode` holds the new code first. | user's name |
| WF-01 | `Binding Approval` | `APPROVED` / `REJECTED`, with `f_coverStart`, `f_bindingNote` | user's name |
| WF-01 | `Awaiting Policy Upload` | `DONE`, with `f_policyNo`, `f_policyStart`, `f_policyEnd`, `f_policyPdf`, `f_insuranceCard`, `f_qrCode` (text URL fields, not file fields) | user's name |
| WF-03 | `Underwriter Review` | `DONE`, with `result` (Approved / Approved with loading / Declined), `loadingPct`, `revisedPremium`, `reason` | user's name |
| WF-04 | `Approve Version` | `APPROVED` / `REJECTED`; the backend blocks approver = uploader | user's name |

## 3. Datastores (`datastores`)

| Key | Written when |
| --- | --- |
| `ds_request` | **New.** One row per WF-01 card, created right after the card (with its `cardId`) and updated on every backend change: status, consent, referral, binding, policy. Request listings read this datastore, because WH24 views cannot read workflow cards. |
| `ds_quote` | The partner submits: the chosen quote only (other insurers' quotes are never stored) |
| `ds_policy` | The insurer uploads the policy |
| `ds_pricing_version` | ASIB uploads a rating workbook |
| `ds_audit_log` | Every write (one row per action) |
| `ds_insurer` | ASIB saves an insurer's settings on Partners & insurers |

## 4. Views (`views`)

WH24 views can read only datastores and the system Tasks History table, not workflow cards.
Datastore views return **every row** and take **no placeholders**.

| Key | Source |
| --- | --- |
| `requests` | `ds_request`: record ID + every `ds_request` field (section 5) |
| `openTasks` | **New.** Tasks History, with placeholders `Workflow_Id` and `Task_Name` (no `Card_id`). Returns `Id`, `Card Id`, `Completed Date`, `Status`. Used to find a referral's WF-03 card. |
| `quotes` | `ds_quote` |
| `policies` | `ds_policy` |
| `pricingVersions` | `ds_pricing_version` |
| `auditLog` | `ds_audit_log` |
| `insurers` | `ds_insurer` (or `.env.local` `WH24_VIEW_INSURERS`) |
| `financeUsers` | finance users, now with a `branch` column (or `WH24_VIEW_FINANCE_USERS`) |
| `insurerUsers` | insurer users (or `WH24_VIEW_INSURER_USERS`) |
| `asibUsers` | `ds_asib_user` (or `WH24_VIEW_ASIB_USERS`) |
| `taskHistory` | the existing task-history view (or `WH24_VIEW_TASKS`). It keeps its `Card_id`, `Task_Name`, `Workflow_Id` placeholders and is never cached. |

The backend handles each view as follows:

- **Cache:** each view is loaded at most once every 30 seconds. Concurrent requests share one load, and failed loads are not cached.
- **Filtering:** rows are filtered in memory by role, `partner_code` + branch, `insurer_code`, request ref, status and date range. This filtering is the security boundary: no unfiltered row leaves the backend, and an insurer never receives another insurer's quote.
- **Invalidation:** after any write the backend makes to a datastore or workflow, that source's cached view is dropped.
- **A single request** is found in the `requests` (`ds_request`) view. Its WF-01 card is fetched with `GET /api/workflows/{tenant}/{WF-01}/cards/{cardId}` only when the card's own fields are needed.
- **A referral's WF-03 card** is found once: the backend queries `openTasks` for open `Underwriter Review` tasks (empty `Completed Date`), GETs each candidate WF-03 card by ID, matches its `requestNo`, and stores the card ID in `ds_request.referralCardId`. Later look-ups read it from there.
- **Completing a task** on a known card still uses `taskHistory` with `Workflow_Id`, `Task_Name` and `Card_id`.

`viewColumns` holds the column names the views return:

| Key | What |
| --- | --- |
| `cardId` | card id column (WF-01 card responses) |
| `recordId` | datastore record id (requests, policies, pricing versions, insurers views) |
| `taskId` | `openTasks` task ID column (default `iD`) |
| `taskCardId` | `openTasks` card ID column (default `Card_id`) |
| `taskCompletedDate` | `openTasks` completed-date column (default `completedDate`) |
| `taskStatus` | `openTasks` status column (default `status`) |

The four `task*` defaults match the existing task-history view. Change them if `openTasks` returns
different column names.

## 5. Field keys (`fields`)

Fill each design ID with the WorkHub24 field key. Views must return the same keys as columns.

- **WF-01**, sections A–F:
  - `requestNo`, `status`, `requestJson`
  - **A:** `a_partnerCode`, `a_partnerName`, `a_branch`, `a_createdBy`, `a_partnerEmail`, `a_partnerMobile`, `a_product`, `a_policyType`
  - **B:** `b_customerName`, `b_customerNic`, `b_customerMobile`, `b_customerEmail`, `b_customerAddress`
  - **C:** `c_vehicleCategory`, `c_make`, `c_model`, `c_year`, `c_value`, `c_usage`, `c_registrationNo`, `c_chassisNo`, `c_engineNo`, `c_financeRef`
  - **D:** `d_insurerCode`, `d_insurerName`, `d_insurerEmail`, `d_bindingMethod`, `d_plan`, `d_premium`, `d_sumInsured`, `d_addOns`, `d_quoteRecordId`, `d_referralReasons`
  - **E:** `e_agreement`, `e_disagreement`, `e_consentCode`, `e_consentRound`, `e_consentResult`
  - **F:** `f_coverStart`, `f_bindingNote`, `f_policyNo`, `f_policyStart`, `f_policyEnd`, `f_policyPdf`, `f_insuranceCard`, `f_qrCode`
- **WF-03:** `requestNo` (the request ref, used to find a request's referral card), `result`, `loadingPct`, `revisedPremium`, `reason`
- **WF-04:** `versionId`, `insurerCode`, `version`, `fileUrl`, `testResult`, `uploadedBy`, `approvedBy`, `versionJson`
- **ds_request:** `requestNo`, `cardId`, `status`, `partnerCode`, `branch`, `insurerCode`, `customerName`, `vehicleSummary` (`<make> <model> <year>`), `plan`, `premium`, `createdAt`, `updatedAt`, `referralCardId`, `requestJson`
- **ds_quote:** `requestNo`, `insurerCode`, `plan`, `premium`, `validUntil`, `pricingVersion`, `breakdownJson`
- **ds_policy:** `policyNo`, `requestNo`, `insurerCode`, `partnerCode`, `branch`, `startDate`, `endDate`, `premium`, `paymentStatus`, `policyJson`
- **ds_pricing_version:** `versionId`, `insurerCode`, `version`, `status`, `versionJson`
- **ds_audit_log:** `at`, `who`, `role`, `action`, `record`, `details`
- **ds_insurer:** `code`, `name`, `active`, `pricingMethod` (API / Macro), `bindingMethod` (API / Portal), `contactEmail`, `quoteApiUrl`, `acceptReferrals`, `referralHours`

`requestJson`, `policyJson`, `versionJson`, and `breakdownJson` are plain-text fields (datastores
have no long-text type); their length limit is not yet known. The gateway:

- writes compact JSON: no whitespace, and nothing derivable or bulky (timeline detail text, insurer
  contact and binding method, exclusions, the add-on price list, add-on names);
- logs a warning, without customer data, when a JSON string is over 2,000 characters (a typical
  request is well under; a test checks this);
- rebuilds a record from its mapped fields (`ds_request`, `ds_quote`, `ds_policy`,
  `ds_pricing_version`) when a JSON value is missing or does not parse, instead of skipping the row.

To measure the limit, run `npm run probe -- jsonlimit`. It writes a 4,000-character `requestJson` to a
WF-01 test card and to a test `ds_request` record, reads both back and prints the stored lengths.
`npm run probe -- dsjsonlimit` runs only the `ds_request` check. Delete the test record it prints
afterwards.

`status` values written to `ds_request` and WF-01 must be exactly: Awaiting consent, Referred,
Binding, Policy issued, Declined, Expired.

## 6. Other `.env.local` keys

| Key | What |
| --- | --- |
| `WH24_WF02_ASIB_PURPOSE` | WF-02 purpose for ASIB sign-in codes (default `ASIB Sign-in`). Please confirm the option exists in WF-02. |
| `GATEWAY_MODE` | `wh24` once everything above is in. |

Partners see only their own organisation **and branch**, so the finance users view needs its
`branch` column.

## 7. Insurers and workbook pricing

Insurer codes, workbook versions, excess and exclusions come from `backend/config/gateway-insurers.json`:

| Insurer | Code | Version | Rates | Policy fee |
| --- | --- | --- | --- | --- |
| Insurer A | `INS-A` | `INS-A-v1` | `docs/pricing/Insurer_A_Motor_Pricing.xlsx` | 500 |
| Insurer B | `INS-B` | `INS-B-v1` | workbook with comprehensive rates +0.2 points | 750 |
| Insurer C | `INS-C` | `INS-C-v1` | workbook with comprehensive rates −0.1 points | 600 |

Workbook formulas are executed by ExcelJS + HyperFormula. Uploads are compiled and tested (the two
known cases and 10 generated cases) before a second ASIB user can approve them. Approved versions
replace the prior Live workbook for that insurer. Uploaded files are stored under
`backend/storage/pricing/`; versions in WorkHub24 keep the file reference in `fileUrl`/`fileRef`.

The starter Live workbooks are made from the sample workbook when first priced. Insurer B and C
variants change the comprehensive rates and policy fee in the workbook's Rates sheet; quotes are
always calculated by the workbook, not by a separate rate table. In WorkHub24 mode, insurer contact,
active, pricing method, binding method, API endpoint, referrals and referral hours come from the
Insurers view. Codes must match `insurerCode` in `ds_insurer` and the insurer users view.

`f_policyPdf`, `f_insuranceCard` and `f_qrCode` are configured as text fields containing URLs.
