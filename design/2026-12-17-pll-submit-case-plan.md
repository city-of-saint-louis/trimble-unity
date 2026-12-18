# Permit Case Submission Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add `tu.maintain.permit.submitCase` and its helpers. Together they
validate a submission against its Permit template, create the case, upload and
label its documents, read the case back, cache every submission on disk, and
let developers list, retry, re-queue and rotate cached submissions.

**Architecture:**
- **Pure logic:** validation, intake-payload building and read-back comparison
  live in their own files under `src/maintain/permitSubmission/`.
- **The cache:** file-system work lives in `cache.ts`.
- **Orchestration:** `submit.ts` builds the `submitCase`/`resubmit`/… functions
  from three transport functions that `TrimbleUnityMaintain` provides:
  - a JSON request with an optional timeout;
  - a multipart upload;
  - the existing `getTemplateDefaults`.
- **Tests:** mocha runs on `dist/` against a local HTTP server, as test 08
  does, with a temporary `cacheDir` per test.

**Tech Stack:** TypeScript (tsup), Node ≥18 built-ins (`node:fs/promises`,
`node:path`, `node:crypto`, global `FormData`/`Blob`), axios through the
existing request path, mocha + chai.

**Spec:** `design/2026-12-17-pll-submit-case-design.md`. Read its "What Permit
actually does", "Statuses", "Decided by the user" and "Calls made" sections
before Task 1.

## Global Constraints

- **Public paths:** `tu.maintain.permit.submitCase(submission, options)`, plus
  `listSubmissions`, `getSubmission`, `resubmit`, `resubmitFailed` and
  `rotateSubmissions` on the same `permit` object.
- **`cacheDir` is required on every call.** It must be an absolute path, and
  there is no default. A missing or relative value rejects with a `TypeError`
  before anything touches disk or the network.
- **Cache layout:** `<cacheDir>/<YYYY-MM>/<DD>/<submissionId>/`, with dates in
  UTC, holding `submission.json`, `files/<index>-<safeFileName>`, `status.json`
  and `lock`.
- **Statuses in results:** `invalid`, `failed`, `unknown`, `partial`,
  `complete`, `needsReview`. **Statuses only in the cache:** `pending`, `sending`.
- **Error classification** (create call and uploads):
  - a Permit envelope with `Status !== 0` (a rejected plain object, not a
    `TUError`) means **failed**;
  - anything else means **unknown**: any `TUError`, every HTTP status included,
    and no response or a timeout.
- **Create call timeout:** `createTimeoutMs` defaults to `120000`.
- **Final status precedence:**
  1. `needsReview`: read-back found a missing address, person or detail.
  2. `partial`: any document upload or label is not ok, or a document is
     missing on read-back.
  3. `complete`: otherwise.
- **A label refused with Permit's "No permissions" message** gives
  `LABEL_NOT_PERMITTED`. `resubmitFailed` skips a `partial` submission whose
  only open issues have that code; `resubmit` always tries again.
- **The issue shape:**
  `{ section, dataSet?, index?, field?, code, message, severity, call?, permitMessage? }`.
  - `severity` is `'error'` or `'warning'`. Warnings never block.
- **No new dependencies.** No lint or format tooling changes: the repo has none.
- **Synthetic data only** in tests and fixtures. Never copy sandbox responses:
  they contain real logins.
- **Never log submission contents.** No `console.*` in `src/`.
- **Follow the user's JavaScript style guide:** guard clauses, braces on every
  branch, no nested ternaries, `??` for fallbacks, descriptive names, `const`
  over `let`.
- **Commit messages** end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
  **Commit by path,** never `git add -A`: the working tree has an uncommitted
  `dotenv` edit that must not be committed.
- **Sandbox writes** (Tasks 3, 5 and 9 have one each) need the user's explicit
  yes in chat before they run. They use made-up data, name the case
  `TU-SPIKE …`, and delete it afterwards with `Pll/CaseObject/DeleteCase`.

## Review Focus

1. **A `submissionId` or `fileName` that tries to leave the cache**, e.g.
   `../x`, `a/b`, `C:\x`, a leading dot, or more than 100 characters.
   - `submissionId` must match `/^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/`; anything
     else rejects with a `TypeError`.
   - A file name is reduced to its base name, and characters outside
     `[A-Za-z0-9._ -]` become `_`.
   - Nothing is ever written outside `cacheDir`.
   - Pinned in Task 2.
2. **The same submission run twice at once**, e.g. two `resubmit` calls or a
   double-clicked submit. The second call finds a fresh lock and rejects with
   `SUBMISSION_LOCKED`, and only one create call is sent. Pinned in Task 7.
3. **A `status.json` that is missing or isn't valid JSON** (a crash mid-rename,
   or a manual edit).
   - `listSubmissions` reports the folder with status `unreadable` rather than
     throwing.
   - `resubmit` rejects for it with a clear error.
   - `rotateSubmissions` dates it from its folder path and treats it as
     unfinished.
   - Pinned in Tasks 6 and 8.
4. **A Permit gateway answering HTTP 502/504, or no answer, after the case was
   actually created.** The status is `unknown`. `resubmit` finds the case and
   adopts it instead of creating a second. Pinned in Tasks 3 and 7.
5. **Data details given in the wrong shape**, e.g. a string for `number`, `'yes'`
   for `yesNo`, a list value not in `listValues`, or a plain value for a
   two-input detail. Each gives `INVALID_DETAIL_VALUE` naming the detail code
   and the input, and nothing is sent. Pinned in Task 2.

---

## File Structure

| File | Responsibility |
|---|---|
| `src/maintain/index.ts` (modify) | Add a timeout option to the JSON request path and a public `runUploadRequest`. Pass both into the service modules. |
| `src/maintain/services.ts` (modify) | Attach the submission functions to `permit`. |
| `src/maintain/permitSubmission/types.ts` | All public and cache types. |
| `src/maintain/permitSubmission/validate.ts` | `validateSubmission` (pure). |
| `src/maintain/permitSubmission/intakePayload.ts` | `buildIntakePayload` (pure). |
| `src/maintain/permitSubmission/readBack.ts` | `compareReadBack` (pure). |
| `src/maintain/permitSubmission/cache.ts` | Folder paths, safe names, atomic writes, locks, scanning, removal. |
| `src/maintain/permitSubmission/submit.ts` | `createSubmissionService(transport)` returns every public function. |
| `test/09.maintainPermitSubmitCaseTest.cjs` | Offline suite plus the opt-in live test. |
| `README.md` (modify) | A "Submitting a permit case" section. |

The pure files are tested through the built package, which is the only thing
mocha can load. There is no TypeScript test runner, and adding one would be a
dependency change. Each pure rule therefore gets its own `submitCase` test
against the local server, asserting the returned issues and that no create
call was sent. This replaces the design's "unit-tested without a server";
record it as a ruling.

## Shared Types (`types.ts`, created in Task 2, extended later)

```ts
export type SubmissionStatus =
  'pending' | 'sending' | 'invalid' | 'failed' | 'unknown' | 'partial' | 'complete' | 'needsReview'

export type IssueSection = 'validation' | 'template' | 'case' | 'documents' | 'verification' | 'submission'
export type IssueDataSet = 'addresses' | 'people' | 'dataDetails' | 'documents' | 'case'

export type SubmissionIssue = {
  section: IssueSection; dataSet?: IssueDataSet; index?: number; field?: string
  code: string; message: string; severity: 'error' | 'warning'
  call?: string; permitMessage?: string
}

export type PermitAddressInput = { streetNumber?: string; streetName?: string; streetType?: string;
  streetDirection?: string; suite?: string; city?: string; state?: string; zip?: string; crossStreet?: string }
export type PermitPersonInput = { role: string | number; name?: string; company?: string; address?: string;
  city?: string; state?: string; zip?: string; email?: string; phone?: string; mobile?: string; comment?: string }
export type PermitDocumentInput = { label: string; fileName: string; content?: Buffer | Uint8Array;
  path?: string; contentType?: string; comment?: string }
export type PermitSubmission = { busCaseId: number; caseName?: string; location?: string;
  addresses?: PermitAddressInput[]; people?: PermitPersonInput[];
  dataDetails?: Record<string, unknown>; documents?: PermitDocumentInput[] }

export type SubmitOptions = { cacheDir: string; submissionId?: string; signal?: AbortSignal; createTimeoutMs?: number }

export type DocumentState = { index: number; labelText: string; fileName: string; cachedFile: string;
  caRelDocId: number | null; uploadState: 'pending' | 'ok' | 'failed' | 'unknown';
  labelState: 'pending' | 'ok' | 'failed' | 'notPermitted' }

export type SubmissionStatusFile = { submissionId: string; status: SubmissionStatus;
  createdAt: string; updatedAt: string; attempts: number; attemptStartedAt: string | null;
  caObjectId: number | null; caseNumber: string | null; documents: DocumentState[]; issues: SubmissionIssue[] }

export type SubmissionResult = { submissionId: string; status: Exclude<SubmissionStatus, 'pending' | 'sending'>;
  caObjectId: number | null; caseNumber: string | null;
  sections: { validation: { ok: boolean; issues: SubmissionIssue[] };
    case: { ok: boolean; call: string; issues: SubmissionIssue[] };
    documents: Array<{ index: number; label: string; fileName: string;
      upload: { ok: boolean; caRelDocId: number | null }; label: { ok: boolean } }>;
    verification: { ok: boolean; issues: SubmissionIssue[] } };
  issues: SubmissionIssue[] }
```

Export the public ones (`PermitSubmission`, `SubmitOptions`,
`SubmissionResult`, `SubmissionIssue`, `SubmissionStatus`) as types from
`src/maintain/index.ts`.

**Issue codes** (the stable list; tests assert these strings):

| Area | Codes |
|---|---|
| validation | `REQUIRED_DETAIL_MISSING`, `UNKNOWN_DETAIL`, `INVALID_DETAIL_VALUE`, `RADIO_GROUP_MULTIPLE`, `REQUIRED_DOCUMENT_MISSING`, `UNKNOWN_DOCUMENT_LABEL`, `FILE_TYPE_NOT_ALLOWED`, `EMPTY_FILE`, `REQUIRED_ROLE_MISSING`, `UNKNOWN_ROLE`, `REQUIRED_PERSON_FIELD_MISSING`, `UNKNOWN_REQUIRED_FIELD` (warning), `ADDRESS_INCOMPLETE`, `ADDRESS_REQUIRED` |
| template | `TEMPLATE_LOAD_FAILED` |
| case | `CREATE_FAILED`, `CREATE_UNKNOWN`, `DUPLICATE_AMBIGUOUS` |
| documents | `UPLOAD_FAILED`, `UPLOAD_UNKNOWN`, `LABEL_FAILED`, `LABEL_NOT_PERMITTED` |
| verification | `NOT_SAVED`, `DETAILS_NOT_VERIFIED` (warning) |
| submission | `ABORTED` |

`SUBMISSION_LOCKED`, `SUBMISSION_EXISTS` and `NOT_RESUBMITTABLE` are thrown,
not issues: they reject the call with a `TUError` whose `Message` starts with
the code.

---

### Task 1: Request timeout and multipart upload

**Files:**
- Modify: `src/maintain/index.ts`
- Create: `test/09.maintainPermitSubmitCaseTest.cjs` (harness plus a
  `transport` describe)

**Interfaces:**
- Produces:
  - `sendRequest(path, data, scope, options?: { timeoutMs?: number })`, which
    keeps the 30000 default.
  - `runRequest(service_path, post_data?, options?: { timeoutMs?: number })`
  - `runUploadRequest(service_path: string, form: FormData, options?: { timeoutMs?: number }): Promise<any>`
    is public and exported top level like `runDownloadRequest`. It posts
    `form` to the protected scope with the bearer token and lets axios set the
    multipart boundary. Its default timeout is `60000`. It resolves and
    rejects exactly as `sendRequest` does: a `Status !== 0` body rejects with
    the body, and HTTP or no-response errors become a `TUError`.
  - `createMaintainServiceModules(request, getLogin, upload)`, where
    `request: (path, data?, options?) => Promise<any>` and
    `upload: (path, form, options?) => Promise<any>`.

- [ ] **Step 1: Write the test harness and the failing tests.**
  - Copy test 08's server pattern (lines 1–45) and add:
    - a raw-body capture for multipart;
    - a `hang` override that never answers;
    - a fresh `fs.mkdtemp(os.tmpdir())` cache folder per test, removed in
      `afterEach`.
  - Tests:
    - `it('sends multipart with the file part before the data part')`: the
      captured body contains `name="file"; filename="a.pdf"` before
      `name="data"`, and the data part is `{"CaObjectId":7,"DocName":"a.pdf","LocationType":""}`.
    - `it('rejects an upload with the body when Status is not 0')`: the
      rejection has `.Status === 1` and `.Message` equal to Permit's message.
    - `it('rejects with TUError 7 when a request outlives its timeoutMs')`:
      `runRequest('Pll/Any', {}, { timeoutMs: 200 })` against `hang` gives
      `Code === 7`.
- [ ] **Step 2:** run `npm run build && npx mocha test/09*.cjs -g transport`.
  Expected: FAIL (`runUploadRequest is not a function`).
- [ ] **Step 3:** implement the Interfaces block in `src/maintain/index.ts`
  and thread `upload` through the constructor.
- [ ] **Step 4:** run `npm run build && npx mocha test/0[123589]*.cjs`.
  Expected: PASS, with suites 01, 02, 03, 05 and 08 unchanged.
- [ ] **Step 5:** commit `src/maintain/index.ts` and
  `test/09.maintainPermitSubmitCaseTest.cjs` with the message "Add request
  timeouts and multipart uploads to Maintain".

### Task 2: submitCase checks, caches and validates

**Files:**
- Create: `src/maintain/permitSubmission/types.ts`, `cache.ts`, `validate.ts`,
  `submit.ts`
- Modify: `src/maintain/services.ts`, `src/maintain/index.ts` (type exports),
  `test/09…`

**Interfaces:**
- Consumes: `TemplateDefaults` from `permitTemplateDefaults.ts`, and the
  Task 1 transport.
- Produces:
  - `cache.ts`:
    - `submissionFolder(cacheDir: string, submissionId: string, createdAt: Date): string`
    - `safeFileName(index: number, fileName: string): string`, e.g.
      `'0-site-plan.pdf'`
    - `assertSubmissionId(id: string): void` (throws `TypeError`)
    - `createSubmissionFolder(folder: string): Promise<void>` throws
      `SUBMISSION_EXISTS` if the folder exists. It searches every day folder,
      not only today's, by scanning with `findSubmissionFolder`.
    - `findSubmissionFolder(cacheDir: string, submissionId: string): Promise<string | null>`
    - `writeJsonAtomic(file: string, value: unknown): Promise<void>` writes
      `<file>.<random>.tmp` then renames it.
    - `readJson<T>(file: string): Promise<T>`
    - `acquireLock(folder: string, staleAfterMs = 900000): Promise<() => Promise<void>>`
      uses `open(…,'wx')`. A lock whose mtime is older than `staleAfterMs` is
      replaced; a fresh one throws `SUBMISSION_LOCKED`. It resolves with a
      release function.
  - `validate.ts`:
    `validateSubmission(submission: PermitSubmission, rules: { template: TemplateDefaults; documentLabels: Array<{ labelText: string; required: boolean }>; allowedExtensions: string[]; documentSizes: number[] }): SubmissionIssue[]`.
    It covers every rule in the design's Validation section, using the
    validation codes in the table.
    - Person-field tokens map one to one to `name`, `address`, `city`,
      `state`, `zip`, `email`, `phone`.
    - A `yesNo` input accepts `true`, `false`, `'Y'` and `'N'`.
    - A `date` input accepts a string that `Date.parse` reads.
    - `number`/`currency` accept a finite number.
    - `list` accepts one of `listValues`. `multiList` accepts an array whose
      items are all in `listValues`.
  - `submit.ts`:
    `createSubmissionService({ request, upload, getTemplateDefaults })`
    returns `{ submitCase, listSubmissions, getSubmission, resubmit, resubmitFailed, rotateSubmissions }`.
    In this task only `submitCase` exists; the others are added in later tasks.
- **Rule loading,** run in parallel:
  - `getTemplateDefaults(busCaseId)`;
  - `Pll/BusCaseDocLabel/GetByBusCaseId { BusCaseId }`, mapping
    `RequiredFlag === 'Y'`;
  - `Ams/Designer/GlobalPreference { Element: 'ALLOWEDATTACHMENTEXTENSIONS' }`,
    whose value is split on `|` and lower-cased.

  Any rejection gives status `failed` with one `TEMPLATE_LOAD_FAILED` issue,
  carrying `call` and `permitMessage`.

- [ ] **Step 1: Write failing tests** under
  `describe('Maintain: permit.submitCase (offline)')`. The fixture template
  has:
  - one group `PROJ`, with `DESC` (text, required), `SQFT` (number), `OCC`
    (yesNo+comment) and `WORK` (list A|B);
  - one radio group `SITE`, with `S1` and `S2`;
  - role `APPL` (id 1), required, with `requiredFields: ['name','email']`;
  - the `Case Address` screen;
  - doc label `Site Plan` (required);
  - allowed types `pdf|txt`.

  Tests:
  - `rejects without an absolute cacheDir and sends nothing`: covers
    `undefined`, `'relative/dir'`; a `TypeError`, and server hits equal 0.
  - `rejects a submissionId that could leave the cache`: covers `'../x'`,
    `'a/b'`, `'.hidden'` and `'x'.repeat(101)`.
  - `rejects a document with neither content nor path`: a `TypeError`.
  - `writes submission.json, files and status.json under YYYY-MM/DD/<id>`:
    - `submission.json` has no `content` key;
    - the file bytes equal the input;
    - the folder's month and day equal today's UTC date.
  - `rejects a second submission with the same submissionId`: the message
    starts with `SUBMISSION_EXISTS`.
  - `copies a document given by path into the cache`.
  - `reduces a document file name to a safe base name`: `'../../evil.pdf'`
    becomes `files/0-evil.pdf` inside the folder.
  - One test per validation code, each asserting `status === 'invalid'`, the
    issue's `code`/`dataSet`/`index`/`field`, and that `CreateFromIntake` hits
    equal 0:
    - `REQUIRED_DETAIL_MISSING` (DESC missing);
    - `UNKNOWN_DETAIL` (`NOPE`);
    - `INVALID_DETAIL_VALUE` (`SQFT: 'big'`, `OCC: 'yes'`, `WORK: 'C'`,
      `OCC: true` given as a plain value for a two-input detail);
    - `RADIO_GROUP_MULTIPLE` (S1 and S2);
    - `REQUIRED_DOCUMENT_MISSING`;
    - `UNKNOWN_DOCUMENT_LABEL` (`'Photos'`);
    - `FILE_TYPE_NOT_ALLOWED` (`.exe`);
    - `EMPTY_FILE`;
    - `REQUIRED_ROLE_MISSING`;
    - `UNKNOWN_ROLE` (`'NOPE'` and `99`);
    - `REQUIRED_PERSON_FIELD_MISSING` (no email);
    - `ADDRESS_INCOMPLETE` (no streetName);
    - `ADDRESS_REQUIRED` (no addresses, with the template showing the address
      step).
  - `reports an unknown required-field token as a warning without blocking`:
    `requiredFields: ['fax']` gives `UNKNOWN_REQUIRED_FIELD` with
    `severity: 'warning'`, and the status is not `invalid`. Use a server that
    answers the create call with an error, so the test stops there.
  - `returns failed with TEMPLATE_LOAD_FAILED when a rule request fails`.
- [ ] **Step 2:** run `npm run build && npx mocha test/09*.cjs -g submitCase`.
  Expected: FAIL (`submitCase is not a function`).
- [ ] **Step 3:** implement the Interfaces block.
  - `submitCase` order:
    1. Check the arguments, then acquire the lock.
    2. Write the cache (`status: 'pending'`, `attempts: 0`).
    3. Load the rules, then validate.
  - On any error-severity issue, write `invalid` and return.
  - Wrap each step in `try/finally` so the lock is released.
  - Attach the service functions to `permit` in `services.ts`.
- [ ] **Step 4:** run `npm run build && npx mocha test/0[123589]*.cjs`.
  Expected: PASS.
- [ ] **Step 5:** commit the files listed above with the message "Validate and
  cache permit case submissions".

### Task 3: The create call

**Files:**
- Create: `src/maintain/permitSubmission/intakePayload.ts`
- Modify: `submit.ts`, `test/09…`

**Interfaces:**
- Produces:
  `buildIntakePayload(submission: PermitSubmission, template: TemplateDefaults): { CaseObject; CaseAddresses; CasePeoples; CaseDataGroups; CaseDataDetails }`.
  - `CaseObject`: `{ BusCaseId, CaseTypeId, SubTypeId, CaseStatusId, CaseName, Location }`,
    from `template.caseType.caseTypeId`, `template.subType?.subTypeId` and
    `template.initialStatus.caseStatusId`.
  - Addresses map to `CaAddressItem` names, per the design. Only the first
    address has `MasterFlag: 'Y'`.
  - People map to `CaPeopleItem` names, per the design. `role` resolves
    through `template.roles` by code or ID to `Roles: [{ RoleId, RoleCode }]`.
  - Details: each `detail.raw` from `template.dataGroups` is copied, minus keys
    matching `/Login|^CreatedBy$|^ModifiedBy$|^DateCreated$|^DateModified$/`,
    with values merged.
    - Input-to-field mapping is as in the design's table.
    - `yesNo` booleans become `'Y'`/`'N'`.
    - Every row of every group is sent, except that a `radio` group sends only
      its chosen row, or nothing if no row is chosen.
  - `CaseDataGroups`: one `{ CaseDataGroupId, GroupCode, GroupDesc }` per
    group with at least one row sent.
  - `classifyFailure(error: unknown): 'failed' | 'unknown'` lives in
    `submit.ts`, per Global Constraints.
- [ ] **Step 1: Write failing tests:**
  - `sends the template rows with values merged and stamps stripped`: the
    captured `CaseDataDetails` contains every PROJ row, `DESC.TextValue`
    equals the input, `OCC.YesNoValue === 'N'`, and there is no
    `CreatedByLoginId` key.
  - `sends only the chosen row of a radio group`.
  - `maps addresses and people`: `MasterFlag` only on the first;
    `Roles[0].RoleId === 1` when `role: 'APPL'`.
  - `writes sending before the call and saves caObjectId and caseNumber after`:
    the server reads `status.json` during the create request and sees
    `'sending'`. The fixture reply is
    `Value: { CaObjectId: 42, CaseNumber: '000042' }`; also accept `Value` as
    a one-item array.
  - `returns failed with CREATE_FAILED and Permit's message when Status is 1`.
  - `returns unknown with CREATE_UNKNOWN for HTTP 500, 502 and 504`.
  - `returns unknown when the create call outlives createTimeoutMs`
    (`createTimeoutMs: 200` against `hang`).
  - `stops before the create call when the signal is aborted`: aborting after
    validation gives `ABORTED`, the status is still `pending`, and no create
    hit.
- [ ] **Step 2:** build and run `-g submitCase`. Expected: the new tests FAIL.
- [ ] **Step 3:** implement `buildIntakePayload`, then the create step:
  1. Write `sending` and `attemptStartedAt`, and increment `attempts`.
  2. Call
     `request('Pll/Case/CreateFromIntake', payload, { timeoutMs: createTimeoutMs ?? 120000 })`.
  3. Classify any error and write the status.
- [ ] **Step 4:** build and run the suites. Expected: PASS.
- [ ] **Step 5: Sandbox check.** Ask the user before running. Submit one
  `TU-SPIKE blank-rows` case against BusCaseId 1, with a PROJ detail left
  blank and no radio choice.
  - If it saves, record "confirmed" in the design under "What Permit actually
    does".
  - If it fails, change `buildIntakePayload` to send only rows with values,
    add a test for that, and record the finding.

  Delete the case afterwards.
- [ ] **Step 6:** commit with the message "Create permit cases from validated
  submissions".

### Task 4: Upload and label documents

**Files:**
- Modify: `submit.ts`, `test/09…`

**Interfaces:**
- Produces, inside `submit.ts`:
  - `uploadDocument(caObjectId, doc: DocumentState, bytes: Buffer)` posts
    `FormData` with `file` (a `Blob` named `doc.fileName`) then
    `data = { CaObjectId, DocName: doc.fileName, LocationType: '' }` to
    `Pll/CaseRelDocs/Add`.
    - The `Blob` type is the document's `contentType`, or
      `'application/octet-stream'` if it has none.
    - A document's `comment` is kept in `submission.json` but not sent: no
      tested upload field takes it. `caRelDocId` is `Number(response.files[0].reldocsId)`.
  - `labelDocument(caRelDocId, labelText)` calls
    `request('Pll/CaseRelDocs/Update', { CaRelDocId, LabelText })`.
  - A rejection whose message matches `/no permissions/i` gives
    `labelState: 'notPermitted'` and `LABEL_NOT_PERMITTED`. The issue message
    says: the API user's security role needs the "Related Documents – Edit"
    function.
- [ ] **Step 1: Write failing tests:**
  - `uploads each document then labels it`: the result's `documents[i]` has
    upload `{ ok: true, caRelDocId: 7 }` and label `{ ok: true }`, and the
    label request has `CaRelDocId: 7` and `LabelText: 'Site Plan'`.
  - `records UPLOAD_FAILED and keeps going with the next document`.
  - `records UPLOAD_UNKNOWN for HTTP 502`.
  - `records LABEL_NOT_PERMITTED when Permit answers No permissions`:
    `status.json` has `labelState: 'notPermitted'` and the final status is
    `partial`.
  - `records LABEL_FAILED for other label errors`.
- [ ] **Step 2:** build and run. Expected: FAIL.
- [ ] **Step 3:** implement the step.
  - Process documents one at a time.
  - Write `status.json` after each document.
  - Skip labelling when the upload is not ok.
- [ ] **Step 4:** build and run. Expected: PASS.
- [ ] **Step 5:** commit with the message "Upload and label documents on new
  permit cases".

### Task 5: Read-back and final status

**Files:**
- Create: `src/maintain/permitSubmission/readBack.ts`
- Modify: `submit.ts`, `test/09…`

**Interfaces:**
- Produces:
  `compareReadBack(expected: { payload: ReturnType<typeof buildIntakePayload>; documents: DocumentState[] }, actual: { addresses: any[]; people: any[]; detailRows: any[] | null; documents: any[] }): SubmissionIssue[]`.
  - It compares the address count; the people count; each sent role
    (`RoleId`); each sent detail value, matched on `DetailCode`; and each
    uploaded `caRelDocId`, with its `LabelText`.
  - A missing address, person or detail gives `NOT_SAVED` with `dataSet`
    `addresses`, `people` or `dataDetails`.
  - A missing document or label gives `NOT_SAVED` with `dataSet: 'documents'`.
  - `detailRows === null` gives one `DETAILS_NOT_VERIFIED` warning.
- **Reads,** run in parallel:
  - `Pll/CaseAddress/ByCaObjectId`;
  - `Pll/CasePeople/ByCaObjectId`;
  - `Pll/CaseRelDocs/ByCaObjectId`, read from `files[]` (`reldocsId`,
    `LabelText`);
  - the detail rows.
- **Detail rows:** use the cheapest read the Step 5 probe finds that is
  filtered by case.
  - The fallback is `Pll/CaseDataDetail/SearchObject {}`, filtered to
    `CaObjectId`.
  - If the fallback returns more than
    `DETAIL_READBACK_ROW_LIMIT = 5000` rows, pass `null`.
- **Final status:** per Global Constraints precedence. A read-back request
  that fails gives `partial`, with a `verification` issue carrying `call` and
  `permitMessage`.
- [ ] **Step 1: Write failing tests:**
  - `returns complete when everything reads back`.
  - `returns needsReview when an address is missing on read-back`.
  - `returns needsReview when a detail value differs`.
  - `returns partial when a document is missing on read-back`.
  - `warns DETAILS_NOT_VERIFIED when detail rows exceed the limit`: the
    fixture returns 5001 rows from other cases, and the status is `complete`.
  - `filters detail rows to the case`: rows for other `CaObjectId`s don't
    satisfy the check.
- [ ] **Step 2:** build and run. Expected: FAIL.
- [ ] **Step 3:** implement `compareReadBack` and the read step.
- [ ] **Step 4:** build and run. Expected: PASS.
- [ ] **Step 5: Sandbox probe.** Ask the user before running. Create one
  `TU-SPIKE readback` case, then try:
  - `Pll/CaseDataGroup/ByCaObjectId`, to see whether it nests details;
  - `Pll/CaseDataDetail/SearchObject` and `Search` with `CaDataGroupId`.

  If one is filtered by case, switch the detail read to it, update the
  fixture and tests, and record the finding in the design. Delete the case
  afterwards.
- [ ] **Step 6:** commit with the message "Verify new permit cases by reading
  them back".

### Task 6: List and get submissions, plus the README

**Files:**
- Modify: `cache.ts`, `submit.ts`, `README.md`, `test/09…`

**Interfaces:**
- Produces:
  - `scanSubmissions(cacheDir): Promise<Array<{ folder: string; status: SubmissionStatusFile | null }>>`
    in `cache.ts`. It walks `YYYY-MM/DD/*`, ignores other names, and gives
    `null` for an unreadable `status.json`.
  - `listSubmissions({ cacheDir, status?: SubmissionStatus | SubmissionStatus[], from?: Date, to?: Date })`
    resolves with
    `Array<{ submissionId; status: SubmissionStatus | 'unreadable'; createdAt: string | null; updatedAt: string | null; caObjectId; caseNumber; attempts; folder }>`,
    newest first.
    - A cache-only status is reported as stored, except that a stale-locked
      `pending` is shown as `failed` and a stale-locked `sending` as
      `unknown`.
  - `getSubmission({ cacheDir, submissionId })` resolves with the status file
    plus `submission` (from `submission.json`), or `null` if not found.
- [ ] **Step 1: Write failing tests:**
  - `lists submissions newest first and filters by status`.
  - `filters by UTC date range`.
  - `reports an unreadable status.json as unreadable`.
  - `shows a stale-locked sending submission as unknown`.
  - `getSubmission returns null for an unknown id`.
- [ ] **Step 2:** build and run. Expected: FAIL.
- [ ] **Step 3:** implement.
- [ ] **Step 4:** build and run. Expected: PASS.
- [ ] **Step 5: README.** Add "#### Submitting a permit case" after "Permit
  templates (PLL)". Cover:
  - the call, `cacheDir` and options;
  - the result, the issue shape and the statuses table;
  - the cache layout, with the warning that it holds residents' personal data
    and documents: use a protected folder and rotate it;
  - `CaseRelDocs/Update` being undocumented, and the "Related Documents –
    Edit" permission;
  - `CaseRelDocs/Add` answering in a non-standard shape;
  - the advice to set a unique `caseName`.
- [ ] **Step 6:** commit with the message "List cached permit submissions and
  document submitCase".

### Task 7: resubmit

**Files:**
- Modify: `submit.ts`, `test/09…`

**Interfaces:**
- Produces:
  `resubmit({ cacheDir, submissionId, signal?, createTimeoutMs? }): Promise<SubmissionResult>`.
  - It reads `submission.json` and the cached files, then acquires the lock.
  - Its behaviour depends on the stored status:
    - `pending` with no `caObjectId`, or `failed`: rerun from rule loading.
    - `sending` or `unknown`: run the duplicate check first.
    - `partial`: redo uploads that are not ok, using the unknown-upload
      adoption check, then labels that are not ok, then read-back.
    - `complete`, `invalid`, `needsReview`: reject with
      `NOT_RESUBMITTABLE: <status>`.
  - An unreadable status file rejects.
  - **Duplicate check:**
    1. `Pll/CaseObject/Search { BusCaseId, CaseName }`. Confirm its response
       shape against `src/maintain/apiDefinitions` and the sandbox contract
       fixtures.
    2. `Pll/CaseObject/ByIds`.
    3. Keep the cases whose `CaseName` matches exactly, whose `BusCaseId` is
       equal, and whose `DateCreated` is at or after `attemptStartedAt` minus
       5 minutes.

    The outcome:
    - exactly one match: adopt its `CaObjectId` and `CaseNumber`, then go on
      to documents;
    - no match: send again;
    - several matches, or no `caseName`: `needsReview` with
      `DUPLICATE_AMBIGUOUS`.
  - **Unknown-upload adoption:** read `Pll/CaseRelDocs/ByCaObjectId`. A file
    whose `name` equals `DocName` and whose `reldocsId` is not already
    recorded is adopted. Several such files give `needsReview`.
- [ ] **Step 1: Write failing tests:**
  - `retries a failed submission from the start`.
  - `adopts the one matching case after unknown and sends no create call`.
  - `sends again after unknown when no case matches`.
  - `ignores a partial CaseName match from Search`: Search returns
    "X valid" for "X", the exact match is empty, and it sends again.
  - `marks needsReview when several cases match`.
  - `marks needsReview after unknown when there is no caseName`.
  - `treats a crashed sending submission as unknown`: write
    `status: 'sending'` with a lock aged 16 minutes via `fs.utimes`.
  - `redoes only the failed label on a partial submission`: no create, no
    upload, one label call.
  - `adopts an upload that landed after an unknown upload`.
  - `refuses complete, invalid and needsReview submissions`.
  - `rejects a second concurrent resubmit with SUBMISSION_LOCKED and sends one create`:
    two calls race against a server that delays the create by 300 ms.
- [ ] **Step 2:** build and run. Expected: FAIL.
- [ ] **Step 3:** implement. Reuse the Task 2–5 step functions; don't copy
  them.
- [ ] **Step 4:** build and run. Expected: PASS.
- [ ] **Step 5:** commit with the message "Resubmit failed permit submissions
  without creating duplicates".

### Task 8: resubmitFailed and rotateSubmissions

**Files:**
- Modify: `cache.ts`, `submit.ts`, `README.md`, `test/09…`

**Interfaces:**
- Produces:
  - `resubmitFailed({ cacheDir, statuses = ['failed','unknown','partial'], limit? })`
    resolves with
    `Array<{ submissionId; result?: SubmissionResult; skipped?: string; error?: string }>`.
    - It works one submission at a time, oldest first.
    - It skips a `partial` whose open error issues are all
      `LABEL_NOT_PERMITTED`, with
      `skipped: 'LABEL_NOT_PERMITTED: grant Related Documents – Edit, then call resubmit'`.
    - It skips a locked submission with `skipped: 'SUBMISSION_LOCKED'`.
    - An error from one submission is recorded, and the loop continues.
  - `rotateSubmissions({ cacheDir, olderThanDays, includeUnfinished = false })`
    resolves with `{ removed: string[]; kept: string[] }`.
    - `olderThanDays` must be a non-negative integer, or it throws a
      `TypeError`.
    - Age comes from `createdAt`. An unreadable status file uses its folder's
      `YYYY-MM/DD` and counts as unfinished.
    - Without `includeUnfinished`, it removes only `complete` and `invalid`.
    - It skips a folder with a fresh lock.
    - Afterwards it removes empty day and month folders.
    - It uses `fs.rm(folder, { recursive: true })` only on paths that
      `scanSubmissions` returned.
- [ ] **Step 1: Write failing tests:**
  - `resubmits failed, unknown and partial submissions in turn`.
  - `skips label-permission-only partial submissions with the reason`.
  - `respects limit`.
  - `removes complete and invalid submissions older than the cutoff`.
  - `keeps unfinished submissions unless includeUnfinished is true`.
  - `removes empty day and month folders`.
  - `dates an unreadable submission from its folder and keeps it by default`.
  - `rejects a negative or fractional olderThanDays`.
- [ ] **Step 2:** build and run. Expected: FAIL.
- [ ] **Step 3:** implement, and add both calls to the README section.
- [ ] **Step 4:** build and run. Expected: PASS.
- [ ] **Step 5:** commit with the message "Re-queue and rotate cached permit
  submissions".

### Task 9: Opt-in live test

**Files:**
- Modify: `test/09…`, `README.md` (live-test paragraph)

- [ ] **Step 1:** add
  `describe('Maintain: permit.submitCase (live)')`. It is skipped unless
  `MAINTAIN_HOST`, `MAINTAIN_LOGIN`, `MAINTAIN_PASSWORD`,
  `MAINTAIN_TEMPLATE_BUS_CASE_ID` and `MAINTAIN_ALLOW_WRITES === 'true'` are
  all set. The test:
  1. Submits a made-up `TU-LIVE <timestamp>` case, with values built from the
     template's own required details, roles and a one-line `.txt` per
     required label.
  2. Expects `complete`.
  3. Downloads each document with
     `runDownloadRequest('Pll/CaseRelDocs/Download', { CaRelDocsId })`,
     reading the raw bytes, and compares them.
  4. In `after`, calls `Pll/CaseObject/DeleteCase` and removes its temp
     `cacheDir`.
- [ ] **Step 2:** ask the user before running. Run
  `npm run build && npx mocha test/09*.cjs -g live`. Expected: 1 passing.
  Then confirm the case is gone with `Pll/CaseObject/ByIds`.
- [ ] **Step 3:** run `npm run build && npx mocha test/0[123589]*.cjs`.
  Expected: PASS, with suite 07's Windows path failure on main unrelated.
- [ ] **Step 4:** commit with the message "Add an opt-in live test for
  permit.submitCase".

## Pull requests

Each PR works on its own, carries its own README text, and is based on PR #23,
which must merge first.

1. **Tasks 1–6:** submit, cache, list and get. This makes a complete feature
   without retry tooling.
2. **Tasks 7–8:** resubmit, re-queue and rotate.
3. **Task 9:** the live test.

If PR 1 is too large to review in one sitting, split it after Task 5, and
move Task 6's README step into Task 5 so the first PR documents what it ships.
