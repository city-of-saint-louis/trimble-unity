# Permit Template Defaults Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add `tu.maintain.permit.getTemplateDefaults(busCaseId)`. It returns a
Permit case template's case type, subtype, initial status, render-ready data
groups and details, fees, roles (with required flags) and public-access screens.

**Architecture:** A pure normaliser, `buildTemplateDefaults`, lives in
`src/maintain/permitTemplateDefaults.ts` and turns five raw responses into the
result. A new `permit` module in `src/maintain/services.ts` validates the ID,
runs the five requests with `Promise.all` and passes the results to the
normaliser. Tests go through the built package against a local HTTP server
that answers by request path, as `test/02.maintainCodeDescriptionsTest.cjs`
does.

**Tech Stack:** TypeScript (tsup build), mocha + chai on `dist/`, axios through
the existing `runRequest`.

**Spec:** `design/2026-12-10-pll-template-defaults-design.md`

## Global Constraints

- The method's public path is `tu.maintain.permit.getTemplateDefaults(busCaseId: number)`.
  It is also exported as top-level `permit` from `src/maintain/index.ts`, like `asset`.
- Requests, with exact bodies:
  - `Pll/Case/GetDefaultItems` `{ BusCaseId }`
  - `Pll/CaseDataGroup/GetWIPDefaultItemsForXml` `{ BusCaseId, CaObjectId: 0 }`
  - `Pll/DefaultRole/Search` `{ BusCaseId }`
  - `Pll/ScreenFlow/GetPAControlsByBusCaseId` `{ BusCaseId }`
  - `Pll/BusCaseReqRole/GetByBusCaseId` `{ BusCaseId }`
- If any request rejects, the method rejects with that same error. It never
  returns a partial result.
- `runRequest` resolves to the envelope. The normaliser reads `.Value`, and
  treats a null `Value` as `[]`, or as `{}` for GetDefaultItems.
- Test fixtures use synthetic values only. Never copy real sandbox responses:
  they contain a real login in `CreatedByLoginId`.
- No new dependencies. No lint or format tooling changes (the repo has none).
- `BusCaseReqRole/GetByBusCaseId` is undocumented. Say so in the method's JSDoc
  and in the README.
- Follow the user's JavaScript style guide: guard clauses, braces on every
  branch, no nested ternaries, `??` rather than `||` for fallbacks, and
  descriptive names.

## Review Focus

1. **Empty template** (every `Value` is null or `[]`): resolves with empty arrays,
   null code and description, `showAddress`/`showAsset` false. Pinned in Task 3.
2. **Detail whose `CaseDataGroupId` is not in `DataGroup`**: the detail still
   appears, under a group built from its own `GroupCode`/`GroupDesc`. Pinned in Task 2.
3. **Help text that is only `"*"` or `"  *  "`**: required is true and
   `helpText` is null, not `""`. Pinned in Task 2.
4. **Required role that is not a default role**: it is listed with
   `required: true`, null code, description and sequence, and empty field lists.
   Pinned in Task 3.
5. **Non-integer or non-positive ID** (`0`, `-1`, `1.5`, `'1'`, `NaN`): rejects
   with a `TypeError` and sends no request. Pinned in Task 1.

---

### Task 1: `permit` module, request fan-out and raw result

**Files:**
- Create: `src/maintain/permitTemplateDefaults.ts`
- Modify: `src/maintain/services.ts` (add `permit` to the returned modules)
- Modify: `src/maintain/index.ts` (class property, constructor assignment, destructure, export)
- Test: `test/06.maintainPermitTemplateDefaultsTest.cjs` (create)
- Test: `test/01.trimbleUnityTest.cjs` (add a `Maintain: permit module` describe)

**Interfaces:**
- Produces:
  - `type TemplateDefaultsResponses = { defaultItems: any; dataDetails: any; roles: any; screens: any; requiredRoles: any }` holds the raw envelopes.
  - `buildTemplateDefaults(busCaseId: number, responses: TemplateDefaultsResponses): TemplateDefaults`.
  - `TemplateDefaults` has the full shape in the spec's "Result" block.
    `raw` is `{ defaultItems, dataDetails, roles, screens, requiredRoles }`
    and holds each envelope's `Value`.
  - `permit.getTemplateDefaults(busCaseId: number): Promise<TemplateDefaults>`.
- In this task `buildTemplateDefaults` fills `busCaseId` and `raw`, and returns
  `[]`/`null`/`false` for the rest. Tasks 2 and 3 fill the remaining fields.

- [ ] **Step 1: Write the test server and failing tests**

  In `06`:
  - Start a local `http.createServer` like the one in `02`. It records each
    request (path and parsed `data` field) and answers from a
    `responses[pathSuffix]` map of `{ Status: 0, Value: ... }` envelopes.
  - Configure `maintain` against it with `gatewayEnabled: true` and token
    `'contract-test-token'`. Restore the host and token in `after`.
  - Define `TEMPLATE_FIXTURE`, a synthetic template that Tasks 2 and 3 reuse:
    - two groups, `PROJ` (id 10) and `SITE` (id 20, `GroupDetailFlag: 'RADIO'`);
    - six details: a text detail with help `'*Describe the work'`, a
      Yes/No + Comment detail, a list detail with `ListValues: ['A', 'B', '']`,
      a currency detail with `Rate: 2.5, DefaultQuantity: 1` and help
      `'* Total cost'`, a date detail with `IntakeFlag: 'Y'` and no help, and a
      date-count detail in `SITE` whose `DateCountFlag` is null;
    - one fee; one default role `APPL` (RoleId 1, `RequiredFields: 'name|address'`,
      `PAFields: 'name|address|city'`, `BusCaseCode: 'TPL'`);
    - screens `Case Address` (`TabPageName: ' Address'`, `BusCaseCode: 'TPL'`,
      `BusCaseDesc: 'Test template'`) and `Case Fees`;
    - required roles `[{ RoleId: 1 }, { RoleId: 2 }]`.

  Tests:
  - `it('posts the five requests with the BusCaseId', ...)` checks that the
    recorded set of paths ends with the five constraint paths. The WIP body
    deep-equals `{ BusCaseId: 7, CaObjectId: 0 }`; each other body deep-equals
    `{ BusCaseId: 7 }`.
  - `it('keeps each response Value on raw', ...)` checks that
    `result.raw.dataDetails` deep-equals the fixture's detail rows, and
    `result.busCaseId === 7`.
  - `it('rejects with the service error when one request fails', ...)` makes
    `ScreenFlow/GetPAControlsByBusCaseId` answer
    `{ Status: 1, Message: 'NoViewPermission', ErrorMessages: [] }`. The call
    rejects with an object whose `Message === 'NoViewPermission'`.
  - `it('rejects a non-positive-integer id without sending', ...)` loops over
    `[0, -1, 1.5, '1', NaN]`. Each rejects with `TypeError`, and the recorded
    request count stays 0.

  In `01`, add `describe('Maintain: permit module')` with
  `it('has getTemplateDefaults method')`, which checks that
  `tu.maintain.permit.getTemplateDefaults` is a function. This mirrors the
  existing module checks.

- [ ] **Step 2: Run to verify it fails**

  Run: `npm run build && npx mocha test/06.maintainPermitTemplateDefaultsTest.cjs test/01.trimbleUnityTest.cjs`
  Expected: FAIL, `Cannot read properties of undefined (reading 'getTemplateDefaults')`.

- [ ] **Step 3: Implement**

  - Write `buildTemplateDefaults` and the types in `permitTemplateDefaults.ts`.
  - Add the `permit.getTemplateDefaults` module in `services.ts`. Guard with
    `Number.isInteger(busCaseId) && busCaseId > 0`, else
    `return Promise.reject(new TypeError('busCaseId must be a positive integer.'))`.
    Then run the five requests in one `Promise.all`.
  - Add a JSDoc on the method. It lists the five calls and notes that
    `BusCaseReqRole/GetByBusCaseId` is not in Trimble's published contracts.
  - Wire `permit` into `index.ts` exactly as `asset` is (the property, the
    constructor assignment, the destructure at line ~304, and the export).

- [ ] **Step 4: Run to verify it passes**

  Run: `npm run build && npm test`
  Expected: all suites pass. Live suites are skipped unless env vars are set.

- [ ] **Step 5: Commit**

  ```bash
  git add design/2026-12-10-pll-template-defaults-design.md design/2026-12-17-pll-template-defaults-plan.md
  git commit -m "Add permit template defaults design and plan"
  git add src/maintain/permitTemplateDefaults.ts src/maintain/services.ts src/maintain/index.ts test/06.maintainPermitTemplateDefaultsTest.cjs test/01.trimbleUnityTest.cjs
  git commit -m "Add maintain.permit.getTemplateDefaults request fan-out"
  ```

### Task 2: Data groups and details

**Files:**
- Modify: `src/maintain/permitTemplateDefaults.ts`
- Test: `test/06.maintainPermitTemplateDefaultsTest.cjs`

**Interfaces:**
- Consumes: `buildTemplateDefaults` and `TEMPLATE_FIXTURE` from Task 1.
- Produces: the `dataGroups` field, with the detail shape from the spec.

- [ ] **Step 1: Write failing tests** (in `describe('dataGroups')`, all using `TEMPLATE_FIXTURE`)

  - `orders groups as DataGroup lists them and details by DetailSequence`:
    group codes are `['PROJ', 'SITE']`. `PROJ` detail codes are in sequence
    order, even though the fixture lists them out of order.
  - `maps ItemValue tokens to inputs in order`: the Yes/No + Comment detail has
    `inputs` deep-equal to `['yesNo', 'comment']`. The date-count detail has
    `['dateCount']`, although its `DateCountFlag` is null.
  - `passes unknown ItemValue tokens through in lower camel case`: a detail with
    `ItemValue: ['MULTI_LIST_VALUE_FLAG']` gives `['multiListValue']`. This
    strips `_FLAG` and camel-cases the rest, which is the same rule the known
    tokens follow, except `LIST_VALUE_FLAG` gives `'list'` and `YES_NO_FLAG`
    gives `'yesNo'`.
  - `drops empty list values`: the list detail has `listValues` `['A', 'B']`;
    the text detail has `[]`.
  - `marks required from a leading asterisk or IntakeFlag`: the text, currency
    and date details have `required === true`. The Yes/No detail has
    `required === false`.
  - `strips the required marker from helpText`: the currency detail gives
    `'Total cost'`; the text detail gives `'Describe the work'`. Help `'*'` and
    `'  *  '` give `helpText === null` and `required === true`. No help gives
    `null`.
  - `lower-cases GroupDetailFlag into selection`: `SITE` gives `'radio'`; `PROJ`
    (`'NONE'`) gives `'none'`. A group with no detail rows gives `'none'`.
  - `reads defaults from Default* then the plain column`: the currency detail
    has `defaultRate === 2.5`, `defaultQuantity === 1` and `defaultValue === null`.
  - `keeps a detail whose group is missing from DataGroup`: a detail row with
    `CaseDataGroupId: 99, GroupCode: 'ORPH', GroupDesc: 'Orphan'` produces a
    trailing group `{ caseDataGroupId: 99, code: 'ORPH', description: 'Orphan' }`
    that contains it.
  - `keeps the source row on raw`: `details[0].raw` is the fixture row object.

- [ ] **Step 2: Run to verify it fails**

  Run: `npm run build && npx mocha test/06.maintainPermitTemplateDefaultsTest.cjs`
  Expected: FAIL in `dataGroups` (empty array).

- [ ] **Step 3: Implement `buildDataGroups(groups: any[], details: any[]): TemplateDataGroup[]`** in `permitTemplateDefaults.ts`

  - Use small helpers `toInputName(token: string): string`,
    `parseHelpText(help: string | null | undefined): { required: boolean; helpText: string | null }`,
    and `firstDefined(...values)`.
  - The required marker regex is `/^\s*\*\s*/`.
  - A detail is required when the marker matches or `IntakeFlag === 'Y'`.

- [ ] **Step 4: Run to verify it passes**

  Run: `npm run build && npm test`
  Expected: PASS.

- [ ] **Step 5: Commit**

  ```bash
  git add src/maintain/permitTemplateDefaults.ts test/06.maintainPermitTemplateDefaultsTest.cjs
  git commit -m "Build render-ready data groups for permit template defaults"
  ```

### Task 3: Template header, fees, roles, screens

**Files:**
- Modify: `src/maintain/permitTemplateDefaults.ts`
- Test: `test/06.maintainPermitTemplateDefaultsTest.cjs`

**Interfaces:**
- Consumes: Tasks 1 and 2.
- Produces: `busCaseCode`, `busCaseDesc`, `caseType`, `subType`,
  `initialStatus`, `fees`, `roles`, `screens`, `showAddress`, `showAsset`.

- [ ] **Step 1: Write failing tests** (`describe('template fields')`)

  - `reads case type, subtype and initial status from GetDefaultItems.Object`:
    - `caseType` deep-equals `{ caseTypeId, code, description }`, built from
      `CaseTypeId`, `CaseType` and `CaseTypeDesc`.
    - `subType` is built from `SubTypeId`, `SubType` and `SubTypeDesc`, and is
      `null` when `SubTypeId` is null.
    - `initialStatus` deep-equals `{ caseStatusId, code }`, built from
      `CaseStatusId` and `StatusCode`.
  - `takes busCaseCode and busCaseDesc from screens, then roles`:
    - The fixture gives `'TPL'` and `'Test template'`.
    - With screens `[]`, the code still comes from the role row (`'TPL'`) and
      the description is `null`.
  - `maps fees`: one fee is returned, deep-equal to
    `{ feeSetupId, feeTypeId, code, description }`.
  - `splits role field lists and flags required roles`:
    - Role `APPL` has `requiredFields` `['name', 'address']`, `visibleFields`
      `['name', 'address', 'city']` and `required === true`.
    - A second entry has `roleId 2`, `required: true`, null
      `code`/`description`/`sequence`, and `[]` for both field lists.
  - `marks a default role not on the required list as not required`: with
    required roles `[]`, `APPL` has `required === false`.
  - `trims screen names and detects address and asset steps`:
    - `screens[0].tabPageName === 'Address'`.
    - `showAddress === true` and `showAsset === false`.
    - Adding a `Case Asset` screen makes `showAsset === true`.
  - `resolves an empty template`: every `Value` is null except the
    `GetDefaultItems` `Object`. The result has empty `dataGroups`, `fees`,
    `roles` and `screens`, null `busCaseCode` and `busCaseDesc`, and both
    show flags false.

- [ ] **Step 2: Run to verify it fails**

  Run: `npm run build && npx mocha test/06.maintainPermitTemplateDefaultsTest.cjs`
  Expected: FAIL in `template fields`.

- [ ] **Step 3: Implement** in `permitTemplateDefaults.ts`

  - Write `buildRoles(defaultRoles: any[], requiredRoles: any[]): TemplateRole[]`.
    Default roles come first, in their `Sequence` order. Required-only role IDs
    follow, in response order.
  - Split pipe lists with `.split('|').map(trim).filter(Boolean)`. A null list
    gives `[]`.
  - Match screens on `FunctionName` with case-insensitive `includes('address')`
    and `includes('asset')`.
  - Keep `buildTemplateDefaults` as the coordinator that calls these helpers.

- [ ] **Step 4: Run to verify it passes**

  Run: `npm run build && npm test`
  Expected: PASS.

- [ ] **Step 5: Commit**

  ```bash
  git add src/maintain/permitTemplateDefaults.ts test/06.maintainPermitTemplateDefaultsTest.cjs
  git commit -m "Add template header, fees, roles and screens to permit template defaults"
  ```

### Task 4: Live check, README and design doc

**Files:**
- Modify: `test/06.maintainPermitTemplateDefaultsTest.cjs` (live describe)
- Modify: `README.md` (a "Permit templates (PLL)" subsection under "Maintain
  modules"; a new env var in "Environment variables")
- Modify: `design/2026-12-10-pll-template-defaults-design.md` ("Tests" paragraph)

**Interfaces:**
- Consumes: the public method.

- [ ] **Step 1: Add the live describe**

  - It runs only when `MAINTAIN_HOST`, `MAINTAIN_LOGIN`, `MAINTAIN_PASSWORD` and
    `MAINTAIN_TEMPLATE_BUS_CASE_ID` are set; otherwise `this.skip()`.
  - It authenticates as the existing live tests do, then calls
    `getTemplateDefaults(Number(process.env.MAINTAIN_TEMPLATE_BUS_CASE_ID))`.
  - It asserts structure only, not values:
    - `caseType.code` is a non-empty string;
    - `dataGroups` is an array, and every detail has `inputs` (an array of
      strings) and a boolean `required`;
    - `roles` is an array, and every role has a boolean `required`.
  - This live call is what shows if the undocumented required-roles endpoint
    disappears.

- [ ] **Step 2: Run it against the sandbox**

  Run: `MAINTAIN_TEMPLATE_BUS_CASE_ID=1 npm run build && npx mocha test/06.maintainPermitTemplateDefaultsTest.cjs`
  (In PowerShell, set `$env:MAINTAIN_TEMPLATE_BUS_CASE_ID='1'` first.)
  Expected: the live test passes against template `TUTBLDGRES`.

- [ ] **Step 3: Update docs**

  - README subsection: one example call, then a short description of the result
    fields. Cover the required rule (leading `*` in Public Access Help Question,
    or "Required at Intake") and `showAddress`/`showAsset`. Note that required
    roles come from an undocumented endpoint.
  - Add `# MAINTAIN_TEMPLATE_BUS_CASE_ID=1` (commented, with a one-line comment)
    to the env block.
  - In the design doc, replace "A live scenario in
    `test/contracts/liveScenarios/pll.cjs`" with "a live test in
    `test/06.maintainPermitTemplateDefaultsTest.cjs`". The pll scenarios must
    map one to one to contract operations, so they cannot host this.

- [ ] **Step 4: Full run**

  Run: `npm run build && npm test`
  Expected: PASS. The live permit test is skipped without the env var.

- [ ] **Step 5: Commit**

  ```bash
  git add test/06.maintainPermitTemplateDefaultsTest.cjs README.md design/2026-12-10-pll-template-defaults-design.md
  git commit -m "Document permit template defaults and add live check"
  ```
