# Permit case submission: design

## Why

PR #23 gave developers `permit.getTemplateDefaults(busCaseId)`, which tells an
intake form what to render for a Permit case template. This is the other half:
one call that takes what the form collected and creates the case in Unity
Maintain. That covers core case information, addresses, people roles, data
details and attachments.

Doing this by hand takes five or six Pll operations, some undocumented.
Several of them accept bad data without complaint or drop data silently. The
developer also needs a record of every submission, so that nothing a resident
sent is lost when Permit fails, and a way to retry failed submissions.

## Goals

- **One method, `permit.submitCase`,** creates a case from a template with its
  core information, addresses, people, data details and documents.
- **Checks before sending.** Required data details and required documents must
  be present. Everything else Permit itself would accept wrongly is also
  checked (see Validation).
- **Every submission is saved, with its files,** in a cache folder the developer
  chooses, laid out as `<cacheDir>/<YYYY-MM>/<DD>/<submissionId>/`.
- **A cleanup call** removes submissions older than a given number of days.
- **Tools to list, retry and re-queue** failed submissions.
- **Results per data set and per call:** what was invalid, which call failed,
  and Permit's own message.

## Non-goals

- **Fees, deposits, payments, conditions, contractors, tasks.** Not asked for.
- **Asset types.** No Pll operation adds a case asset, so "assets" means addresses.
- **Storage other than the local file system.** Approach B, a storage plug-in,
  was considered and set aside (see Approaches). It can be added later without
  breaking callers.
- **A background worker or timer.** The developer decides when to retry.

## Anti-goals (failure even if it "works")

- **Reporting success for a case that lost data.** Permit can report success
  while dropping data, so success is decided by reading the case back.
- **Creating a second case** when a retry follows a create call that timed out
  but actually succeeded.
- **Losing a resident's submission** because Permit was down or rejected it.
- **Writing the cache anywhere the developer didn't choose.** There is no
  default folder.

## Constraints

- **Node 18 or later** (from `package.json`). Use `node:fs/promises`,
  `node:path` and `node:crypto` only. No new dependencies; a dependency change
  would need its own PR (see `CLAUDE.md`).
- **Follow the existing module patterns:** a service module built in
  `src/maintain/services.ts` and exposed on `tu.maintain.permit`, like
  `getTemplateDefaults`. The normalising and validating logic stays in pure,
  separately testable files, like `permitTemplateDefaults.ts`.
- **Personal data:** the cache holds residents' names, addresses, contact
  details and documents.
  - The SDK never logs submission contents.
  - The README tells developers to put the cache in a protected folder and to
    run cleanup on a schedule.
  - Tests use made-up data only.
- **Undocumented endpoints:** document labelling uses one that is not in
  Trimble's published contracts. The README and JSDoc must say so, as PR #23
  does for `BusCaseReqRole`.

## Approaches

- **A. One method with a file cache built into the SDK (chosen).**
  `submitCase` saves the submission, runs the steps and records progress in a
  status file. Helpers list, retry and clean up submissions. It returns errors
  per data set straight away. The trade-off is that the SDK now writes to disk.
- **B. Like A, but storage is a plug-in.** The cache would sit behind a
  storage interface, so a database or cloud store could replace the folder
  layout. Set aside: extra design for a need nobody has. A can grow into it.
- **C. Queue first, send later.** `submitCase` would only check and save, and a
  `processQueue()` call would send. Set aside: the caller wouldn't get the case
  number or Permit's errors back from the call.

The user chose A. They also required that **the developer specifies where the
cache lives.**

## What Permit actually does

These facts were verified against the sandbox on 2026-12-17 with made-up data.
The design rests on them.

1. **`Pll/Case/CreateFromIntake`** creates the case, addresses, people and data
   details in one call.
   - **Data details must be the template's full detail rows**, as returned by
     `Pll/CaseDataGroup/GetWIPDefaultItemsForXml` (already in
     `getTemplateDefaults(...).raw.dataDetails`), with the values filled in.
     - Send only the IDs and the details are dropped silently.
     - Send some fields but not all and the call fails with a list such as
       "Detail Sequence is null. Yes No Flag is null. …".
   - Data groups are sent as `{ CaseDataGroupId, GroupCode, GroupDesc }`, one
     per group that has details.
   - It accepts a blank address, a person with no name, and a role ID that
     doesn't exist, with no error.
   - **Attachments sent in this call are dropped,** in every form tried.
   - A failed call left no case behind, but still used up a case number.
2. **Uploading an attachment:** a multipart POST to `Pll/CaseRelDocs/Add`
   (protected scope) with two parts, in order:
   - `file`: the file;
   - `data`: `{"CaObjectId": <id>, "DocName": "<file name>", "LocationType": ""}`.

   The response is not the usual envelope. It has
   `files: [{ name, size, reldocsId, url, … }]` plus `Status`/`Message`.
   - A blocked file type fails with Status 1: "The file type ".exe" is not
     permitted for security reasons."
   - A bad case ID fails with Status 1: "An error occurred while attempting to
     save the attachment."
   - Label fields in `data` are ignored.
3. **Labelling an attachment:** `Pll/CaseRelDocs/Update` with
   `{ CaRelDocId, LabelText }`. **Undocumented.**
   - It needs the "Related Documents – Edit" security function. The sandbox's
     Admin role now has it; production roles may not.
   - Without it, the call fails with "No permissions".
   - Labels are free text: Permit does not check them against the template.
   - A bad document ID gives "Document is not Uploaded / CaObjectId is null".
4. **The template's documents:** `Pll/BusCaseDocLabel/GetByBusCaseId` returns
   `{ LabelId, LabelText, RequiredFlag }`.
   - Required labels have `RequiredFlag: "Y"`.
   - Recommended labels are expected to have "N". Not verified: the sandbox
     template has no recommended label.
5. **Allowed file types:** `Ams/Designer/GlobalPreference` with
   `{ Element: "ALLOWEDATTACHMENTEXTENSIONS" }` returns a pipe-separated
   list, e.g. `gif|jpg|…|pdf|txt|…`.
6. **Reading the case back:**
   - `Pll/CaseObject/ByIds`, `Pll/CaseAddress/ByCaObjectId` and
     `Pll/CasePeople/ByCaObjectId` filter by case.
   - `Pll/CaseRelDocs/ByCaObjectId` filters by case, but returns the `files`
     shape. Its `size` is always 0, so don't use it.
   - `Pll/CaseDataDetail/SearchObject` **ignores its `CaObjectId` filter** and
     returns every detail row in the tenant. Filter the rows by `CaObjectId`
     yourself. This is a performance risk in production (see Left to the
     builder).
7. **Downloading a document:** `Pll/CaseRelDocs/Download` (download scope) with
   `{ CaRelDocsId }` returns the file. `DownloadCaRelDocs` returns a thumbnail.
8. **Deleting a case:** `Pll/CaseObject/DeleteCase` with `{ CaObjectId }`. It
   also removes the case's addresses, people, details and documents. Used by
   live tests only.
9. **Bad template IDs:** `Pll/Case/GetDefaultItems` answers HTTP 500 for a
   BusCaseId with no template, so `getTemplateDefaults` rejects with
   `API error: 500` (PR #23).

## The developer's view

```js
const { maintain } = require('trimble-unity')

const result = await maintain.permit.submitCase({
  busCaseId: 1,
  caseName: 'Rear deck addition',        // optional
  location: '1200 Market St',            // optional
  addresses: [
    { streetNumber: '1200', streetName: 'MARKET', streetType: 'ST',
      city: 'SAINT LOUIS', state: 'MO', zip: '63103' }
  ],
  people: [
    { role: 'TUTAPPL', name: 'Pat Example', address: '1 Main St',
      city: 'SAINT LOUIS', state: 'MO', zip: '63101', email: 'pat@example.com' }
  ],
  dataDetails: {
    TUTDESC: 'Build a rear deck',
    TUTSQFT: 240,
    TUTSTART: '2027-03-01',
    TUTOCC: { yesNo: false, comment: 'Not occupied during work' },
    TUTWORK: 'Addition'
  },
  documents: [
    { label: 'TU Site Plan', fileName: 'site-plan.pdf', content: pdfBuffer }
  ]
}, { cacheDir: '/var/lib/permit-intake/submissions' })
```

`submitCase(submission, options)` resolves with a result in every case that
isn't a programming error. It rejects only for bad arguments, for example a
missing `cacheDir`, a `busCaseId` that isn't a positive integer, or a document
with no content. It also rejects when the cache can't be written: if the
submission can't be saved, nothing is sent.

### Options

- **`cacheDir` (required, every call):** an absolute path. The SDK creates the
  month and day folders under it. There is no default.
- **`submissionId` (optional):** the developer's own ID, e.g. their form's
  record ID. If omitted, a `crypto.randomUUID()` is used. An ID that already
  exists in the cache is rejected, which stops double submits.
- **`signal` (optional):** an `AbortSignal`, to stop between steps.

### The submission

All fields are plain values the form collected.

- **`busCaseId`** (required).
- **`caseName`, `location`** (optional strings).
- **`addresses`** (array, may be empty): `streetNumber`, `streetName`,
  `streetType`, `streetDirection`, `suite`, `city`, `state`, `zip`,
  `crossStreet`. These map to `CaAddressItem` fields (`StreetNumber`,
  `StreetName`, `StreetType`, `StreetDirection`, `Suite`, `CityName`,
  `StateCode`, `ZipCode`, `CrossStreet`). The first address is the master
  address (`MasterFlag: 'Y'`).
- **`people`** (array): `role` (a role code or role ID), `name`, `company`,
  `address`, `city`, `state`, `zip`, `email`, `phone`, `mobile`, plus
  optional `comment`. These map to `CaPeopleItem` (`Name`, `CompanyName`,
  `Address`, `CityName`, `StateCode`, `ZipCode`, `Email`, `PhoneWork`,
  `PhoneMobile`, `CommentText`, `Roles: [{ RoleId, RoleCode }]`).
- **`dataDetails`:** an object keyed by detail code. Each value is either:
  - a plain value, for a detail with one input;
  - an object keyed by input name, e.g. `{ yesNo, comment }`, using the input
    names `getTemplateDefaults` reports.

  Each input name maps to its value field:

  | Input | Field |
  |---|---|
  | `text` | `TextValue` |
  | `number` | `NumberValue` |
  | `currency` | `CurrencyValue` |
  | `date` | `DateValue` |
  | `dateCount` | `DateCountValue` |
  | `yesNo` | `YesNoValue` |
  | `comment` | `CommentValue` |
  | `list` | `ListValue` |
  | `multiList` | `MultiListValue` |
  | `value` | `Value` |

  - Dates are ISO strings, sent as given.
  - `yesNo` accepts a boolean, which becomes `'Y'`/`'N'`.
- **`documents`** (array): `label`, `fileName`, and either `content` (a
  `Buffer` or `Uint8Array`) or `path` (an absolute path to read). Optionally
  `contentType` and `comment`.

### The result

```js
{
  submissionId: '…',
  status: 'complete',      // see Statuses
  caObjectId: 42,          // null until the case exists
  caseNumber: '000042',
  sections: {
    validation: { ok: true, issues: [] },
    case:       { ok: true, call: 'Pll/Case/CreateFromIntake' },
    documents: [
      { index: 0, label: 'TU Site Plan', fileName: 'site-plan.pdf',
        upload: { ok: true, caRelDocId: 7 },
        label:  { ok: true } }
    ],
    verification: { ok: true, issues: [] }
  },
  issues: [ /* every issue above, flattened */ ]
}
```

Every issue has the same shape:

```js
{ section, index, field, code, message, call, permitMessage }
```

- **`section`:** `validation`, `case`, `documents` or `verification`. For
  validation and verification issues it also names the data set: `addresses`,
  `people`, `dataDetails` or `documents`.
- **`index`:** for array items.
- **`field`:** a detail code, or a person or address field.
- **`code`:** a stable string, e.g. `REQUIRED_DETAIL_MISSING`,
  `REQUIRED_DOCUMENT_MISSING`, `FILE_TYPE_NOT_ALLOWED`, `UPLOAD_FAILED`,
  `LABEL_FAILED`, `LABEL_NOT_PERMITTED`, `NOT_SAVED`.
- **`call`, `permitMessage`:** for Permit failures, the operation that failed
  and Permit's own message.

### Statuses

| Status | Meaning |
|---|---|
| `invalid` | Validation failed; nothing was sent. Fix the submission and submit again with a new ID. |
| `failed` | The create call failed and no case exists. `resubmit` retries it. |
| `unknown` | The create call ended without an answer (timeout or network error), so the case may or may not exist. `resubmit` checks before sending. |
| `partial` | The case exists, but one or more document uploads or labels failed. `resubmit` redoes only those. |
| `complete` | The case exists, every document is uploaded and labelled, and read-back found everything. |
| `needsReview` | A person must look; nothing retries it automatically. It is set when:<br>• `resubmit` found zero or several matching cases after an `unknown` result;<br>• read-back found an address, person or data detail missing (`NOT_SAVED`), which the SDK doesn't repair; or<br>• an `unknown` upload matched several documents. |

Two working statuses are only seen in the cache, never in a result:

- **`pending`:** saved, not yet sent.
- **`sending`:** written immediately **before** the create call.

If the process dies, a submission can be left in either. On `resubmit`, and
in `listSubmissions` once its lock is stale, they are treated as follows:

- **`pending`** (with no `caObjectId`) is treated as `failed`.
- **`sending`** is treated as `unknown`, so the duplicate check runs.

An `AbortSignal` stops only between steps, never during a call. The result has
the status of the last completed step, and the last error is `ABORTED`.

### Which errors count as `failed` and which as `unknown` (create call)

- **Permit answered with `Status != 0`** (a validation or business error): `failed`.
- **Anything else is `unknown`,** because the case may have been created:
  - any HTTP error, 500, 502, 503, 504 and 401/403 included;
  - no response (network error or timeout).

The create call gets its own longer timeout. It defaults to 120 seconds and
can be changed with the `createTimeoutMs` option. The builder adds a timeout
parameter to the request path; `runRequest` has a fixed 30 seconds today.

The same rule applies to each upload. A Permit `Status != 0` marks the upload
as failed; anything else marks it `unknown` for that document.

## The steps

`submitCase` runs these in order, saving the status file after each step.

1. **Check arguments and write the cache.**
   - Create `<cacheDir>/<YYYY-MM>/<DD>/<submissionId>/`, using the UTC date.
   - Write `submission.json` (the submission without document content) and
     `files/<index>-<fileName>` for each document.
   - Write `status.json` with status `pending`.
2. **Load the template's rules,** in parallel:
   - `getTemplateDefaults(busCaseId)`;
   - `BusCaseDocLabel/GetByBusCaseId`;
   - the allowed file types.

   If any fails, the status is `failed`, with the call and message.
3. **Validate** against those rules (see Validation). On any issue, the
   status is `invalid` and nothing is sent.
4. **Build and send `CreateFromIntake`:**
   - `CaseObject`: `BusCaseId`, `CaseTypeId`, `SubTypeId` and the initial
     `CaseStatusId` from the template, plus `CaseName` and `Location`;
   - `CaseAddresses`, `CasePeoples`;
   - `CaseDataGroups`, and `CaseDataDetails` as the template's full rows with
     values merged. Fields with logins and created/modified stamps are
     stripped from the rows.
     - **Which rows to send:** every row of every group on the template,
       including rows left blank. That matches the successful sandbox test,
       which sent all six TUTPROJ rows with one left blank.
     - **Exception:** in a `radio` group, only the chosen detail's row is sent,
       or no row if none is chosen.
     - The builder confirms against the sandbox that blank rows and an
       unchosen radio group save without error. If either fails, send only
       rows with values and record the finding in this document.
   - A Permit error gives status `failed`.
   - A timeout or network error gives status `unknown`.
   - Success saves `caObjectId` and `caseNumber` to `status.json` straight away.
5. **For each document,** upload it and then label it.
   - The results are recorded per document in `status.json`.
   - A failure doesn't stop the other documents.
6. **Read the case back** and compare:
   - the address count;
   - the people count, and each role;
   - each sent detail's value, matched on `DetailCode`, from rows filtered to
     this `CaObjectId`;
   - each uploaded document present, with its label.

   Anything missing is a `NOT_SAVED` issue in `verification`.
7. **Set the final status:**
   - `needsReview` if read-back found a missing address, person or data detail;
   - otherwise `partial` if any document upload or label failed, or a document is missing on read-back;
   - otherwise `complete`.

   **Labels that aren't permitted:** if a label call fails with Permit's
   "No permissions" message, the issue code is `LABEL_NOT_PERMITTED`. The
   message tells the developer that the API user's security role needs
   "Related Documents – Edit". The file stays uploaded and the submission is
   `partial`.

## Validation

The template's rules come from step 2. These are checked before anything is
sent:

- **Data details:**
  - Every detail with `required: true` must have a value for each of its
    inputs except `comment`.
  - Unknown detail codes are an issue.
  - A value must suit its input: a number for `number`/`currency`, a valid date
    for `date`, a boolean or `'Y'`/`'N'` for `yesNo`, and one of `listValues`
    for `list`/`multiList`.
  - In a group whose `selection` is `'radio'`, at most one detail may have a
    value.
- **Documents:**
  - Every label with `RequiredFlag: 'Y'` must have at least one document.
  - A document's label must be one of the template's labels, since Permit
    won't check.
  - The file extension must be in the allowed list.
  - The file must not be empty.
- **People:**
  - Every role on the template's required-roles list needs at least one person.
  - A person's role must be one of the template's roles.
  - Each person must have the fields in their role's `requiredFields`. The
    tokens map as `name`→`name`, `address`→`address`, `city`→`city`,
    `state`→`state`, `zip`→`zip`, `email`→`email`, `phone`→`phone`.
  - An unrecognised token produces an issue with code `UNKNOWN_REQUIRED_FIELD`,
    as a warning only (`severity: 'warning'`), so a new admin option doesn't
    block every submission.
- **Addresses:**
  - Each address needs `streetName`, and `streetNumber` or `crossStreet`.
  - If the template shows the address step (`showAddress`), at least one
    address is required.

Warnings are reported but don't block. Errors block.

## The cache

```
<cacheDir>/
  2026-12/
    17/
      <submissionId>/
        submission.json     # the submission, minus document bytes
        files/0-site-plan.pdf
        status.json         # status, timestamps, caObjectId, per-step results
        lock                # present while a call is working on it
```

- **`status.json`** holds:
  - `submissionId`, `status`, `createdAt`, `updatedAt` and `attempts`;
  - `caObjectId` and `caseNumber`;
  - per document: `caRelDocId`, upload and label results;
  - the last result's `issues`.
- **Writes are atomic:** write a temporary file in the same folder, then rename it.
- **The lock** is a file created exclusively (`flag: 'wx'`). A lock older than
  15 minutes is treated as stale and replaced. This stops two processes
  retrying the same submission.

## Retry, re-queue and cleanup

All take `{ cacheDir }` and resolve with plain objects.

- **`permit.listSubmissions({ cacheDir, status, from, to })`:** submissions
  from the status files, filtered by status and by UTC date range. Newest
  first.
- **`permit.getSubmission({ cacheDir, submissionId })`:** one submission's
  status and last result, without document bytes.
- **`permit.resubmit({ cacheDir, submissionId })`:** continues from the status
  file, with the same result shape as `submitCase`.
  - `failed`: runs from step 2, so the template rules are reloaded.
  - `unknown`: first looks for a case created by the earlier attempt (see
    Duplicate check), then continues as for `failed` or `partial`.
  - `partial`: redoes only the failed uploads and labels, then reads the
    case back again. A missing address, person or data detail on that
    read-back makes it `needsReview`.
  - `complete`, `invalid`, `needsReview`: refused, with a clear error.
- **`permit.resubmitFailed({ cacheDir, statuses, limit })`:** the re-queue
  tool. It runs `resubmit` one at a time over matching submissions. Statuses
  default to `['failed', 'unknown', 'partial']`. Returns each result.
  - It **skips** `partial` submissions whose only open issues are
    `LABEL_NOT_PERMITTED`, because retrying can't help until an admin grants
    the permission. It reports them as skipped, with the reason.
  - After the permission is fixed, the developer calls `resubmit` for those
    submissions by hand. `resubmit` always tries again.
- **`permit.rotateSubmissions({ cacheDir, olderThanDays, includeUnfinished })`:**
  deletes submission folders whose `createdAt` is more than `olderThanDays`
  days ago, then removes empty day and month folders. Returns the IDs removed.
  - By default it keeps submissions that aren't `complete` or `invalid`, so a
    retry isn't lost by accident. `includeUnfinished: true` removes those too.
  - `olderThanDays` must be a non-negative integer.

## Duplicate check (after `unknown`)

Before resending, `resubmit` searches for cases matching the earlier attempt:
the same BusCaseId and `CaseName`, created at or after the attempt's start
time. It uses `Pll/CaseObject/Search` and then `CaseObject/ByIds` to compare
`DateCreated`.

- **`Search`'s `CaseName` filter matched partially in the sandbox:**
  "TU-SPIKE" found a case named "TU-SPIKE valid". Its `BusCaseId` filter is
  untested.
- So **Search is only a first pass.** After `ByIds`, matching is done in code:
  exact `CaseName`, equal `BusCaseId`, and `DateCreated` at or after the
  attempt's start minus 5 minutes, to allow for clock skew.

**Documents** get the same kind of check. Before retrying an upload whose
result was `unknown`, read `CaseRelDocs/ByCaObjectId`:

- If a document with the same `DocName` exists that wasn't recorded before,
  adopt its `reldocsId` instead of uploading again.
- If there are several such documents, that document's issue becomes
  `needsReview`.

- **Exactly one match:** adopt that case (save its `caObjectId`), then continue
  as for `partial`.
- **No match:** send again.
- **Several matches:** status `needsReview`.

If the submission has no `caseName`, a case can't be matched reliably, so
`unknown` goes straight to `needsReview`. **The README tells developers to set
a `caseName`,** for example including their own submission reference.

## Tests

- **Offline (`test/09.maintainPermitSubmitCaseTest.cjs`):** a local HTTP
  server, like test 08, plus a temporary `cacheDir` per test.
  - The server answers by path and parses multipart uploads.
  - Cover each validation rule, each status, the resubmit paths (including
    adopting a case after `unknown`), the lock, atomic status writes,
    rotation with and without `includeUnfinished`, and the cache layout.
  - Use synthetic data only.
- **Pure logic in its own files,** unit-tested without a server:
  - validation;
  - building the intake payload from template rows;
  - the verification comparison.
- **Live, opt in:** needs `MAINTAIN_ALLOW_WRITES=true` and
  `MAINTAIN_TEMPLATE_BUS_CASE_ID`. It submits one made-up case with a
  document, checks the result is `complete`, downloads the document to compare
  bytes, then deletes the case with `DeleteCase`. Not added to test 04, whose
  scenarios map one to one to contract operations.

## Docs

- **README:** a "Submitting a permit case" section covering the call, the
  result and statuses, the cache layout, and the helper calls. It must also
  explain:
  - the personal-data warning;
  - the two undocumented or non-standard endpoints;
  - the "Related Documents – Edit" permission;
  - the `caseName` advice for duplicate checks.
- **`dotenv` and README env list:** no new variables. The live test reuses
  `MAINTAIN_ALLOW_WRITES` and `MAINTAIN_TEMPLATE_BUS_CASE_ID`.

## Decided by the user

- **Approach A,** with the cache location always chosen by the developer
  (`cacheDir`, no default).
- **Missing case data after read-back goes to `needsReview`.** The SDK does not
  repair cases automatically: repairing needs add/update calls that haven't
  been tested, and a wrong fix could make things worse.
- **A label refused for lack of permission is a setup problem.**
  - The submission stays `partial` with `LABEL_NOT_PERMITTED`.
  - `resubmitFailed` skips it until someone fixes the permission and calls
    `resubmit`.
  - It is never reported as complete, because staff rely on labels to see
    whether required documents are present.

## Calls made in writing this design (for the user to check)

- `cacheDir` is passed on **every** call rather than set once, so there is no
  hidden state and two caches can coexist.
- Dates in the folder layout are **UTC**, to avoid daylight-saving overlaps.
- `submitCase` **resolves** for Permit and validation problems and
  **rejects** only for bad arguments or an unwritable cache.
- `rotateSubmissions` **keeps unfinished submissions** unless told otherwise.
- A document label not on the template is an **error**, even though Permit
  would accept it.
- A template with an address step **requires at least one address.**
- The duplicate check matches on **template, case name and creation time.**
- **Any create or upload error other than a Permit `Status != 0` is
  `unknown`,** never `failed`, so a retry always checks before resending.
- A **`sending` marker** is written before the create call, so a crash can't
  hide a case that may exist.
- **Every template detail row is sent, except unchosen radio details.** To be
  confirmed live by the builder.

## Left to the builder

- **Reading data details back efficiently.** `CaseDataDetail/SearchObject`
  returns every row in the tenant.
  - Check against the sandbox whether another filter is honoured, e.g.
    `CaDataGroupId` from `CaseDataGroup/ByCaObjectId`, or another read such as
    `CaseDataGroup/ByCaObjectId` with nested details.
  - If none is, verify details only when the tenant-wide read is small
    (builder's threshold), and otherwise report a `verification` warning that
    details were not checked.
- **The multipart request:** use `axios` with Node's global `FormData` and
  `Blob`. That needs a small new method next to `runRequest` that sends
  multipart and reads the non-standard `files` response. Name and placement
  are the builder's call.
- **How `listSubmissions` scans folders** (walking the tree is fine).
- **The exact issue `code` names**, beyond those listed.
- **Splitting the work into PRs.** Suggested order, each usable on its own:
  1. validation and payload building;
  2. the cache, `submitCase`, `listSubmissions` and `getSubmission`;
  3. `resubmit`, `resubmitFailed` and `rotateSubmissions`;
  4. the live test and docs.
