# trimble-unity

A JavaScript/TypeScript API wrapper for the **Trimble Unity** SaaS platform, covering both products in the suite:

- **Trimble Unity Construct** (formerly e-Builder) — capital project management
- **Trimble Unity Maintain** (formerly Cityworks) — asset and work order management

---

## Installation

```sh
npm install trimble-unity
```

Requires Node.js 18 or later. The package ships CommonJS and ES module builds with
TypeScript declarations for both, so no separate `@types` package is needed.

---

## Usage

```js
const tu = require('trimble-unity')
// or
import * as tu from 'trimble-unity'
```

---

## Trimble Unity Construct

Wraps the e-Builder / Construct REST API (`https://api2.e-builder.net`).

### Configure and authenticate

```js
tu.TrimbleUnity.configure('api2.e-builder.net')

tu.TrimbleUnity.authenticate('your@email.com', 'yourpassword').then(() => {
  console.log('Authenticated!')
}).catch(err => {
  console.error(err.Message)
})
```

Store/restore a token from a session:

```js
const token = tu.TrimbleUnity.getToken()
// later...
tu.TrimbleUnity.setToken(token)
```

### Construct modules

#### Projects

```js
tu.project.getAll()
tu.project.getById(projectId)
tu.project.query({ Name: 'Highway', Status: 'Active' })
tu.project.getBudgetLineItems(projectId)
tu.project.getCommitments(projectId)
tu.project.getContacts(projectId)
tu.project.getProcesses(projectId)
tu.project.getDocuments(projectId)
```

#### Budgets

```js
tu.budget.getAll()
tu.budget.getById(budgetId)
tu.budget.getLineItems(budgetId)
tu.budget.getTransactions(budgetId)
tu.budget.getAdjustments(budgetId)
```

#### Commitments

```js
tu.commitment.getAll()
tu.commitment.getById(commitmentId)
tu.commitment.getItems(commitmentId)
tu.commitment.getChanges(commitmentId)
tu.commitment.getInvoices(commitmentId)
```

#### Invoices (Commitment & General)

```js
tu.invoice.getAll()
tu.invoice.getById(invoiceId)
tu.invoice.getAllGeneral()
tu.invoice.getGeneralById(invoiceId)
```

#### Companies

```js
tu.company.getAll()
tu.company.getById(companyId)
tu.company.getContacts(companyId)
tu.company.getProjects(companyId)
```

#### Contacts

```js
tu.contact.getAll()
tu.contact.getById(contactId)
tu.contact.getProjects(contactId)
```

#### Documents

```js
tu.document.getAll()
tu.document.getByProject(projectId)
tu.document.getVersions(documentId)
```

#### Account Funding Sources

```js
tu.funding_source.getAll()
tu.funding_source.getDistributions(fundingSourceId)
tu.funding_source.getTransactions(fundingSourceId)
```

#### IDs in URLs

IDs are URL-encoded for you, so pass them as they are. An ID holding `/`, `?` or
`..` can't reach another endpoint, and `.` or `..` on its own rejects with a
`TUError` (`Code` 14). `runRequest` sends the path you give it, so encode any
ID you put in one yourself.

#### Processes

```js
tu.process.getAll()
tu.process.getByProject(projectId)
tu.process.getSteps(processId)
```

---

## Trimble Unity Maintain

Wraps the Cityworks REST API as hosted in the Trimble Unity Maintain SaaS platform.

For worked examples (looking up service requests by caller email or phone, inspections
and work orders by service request or asset, cases by a person's email, and batch
execute), see the [Maintain Usage Guide](https://github.com/city-of-saint-louis/trimble-unity/wiki/Maintain-Usage-Guide)
on the wiki.

### Configure and authenticate

**Unity Maintain SaaS**:

```js
require('dotenv').config()

const maintain = tu.maintain
maintain.configure(process.env.MAINTAIN_HOST, {
  gatewayEnabled: process.env.MAINTAIN_GATEWAY_ENABLED === 'true'
})
await maintain.authenticate(process.env.MAINTAIN_LOGIN, process.env.MAINTAIN_PASSWORD)
```

Set the site/gateway root in `MAINTAIN_HOST`; it can omit
`/api/protected`. A copied `ProtectedServicesBaseUrl` is also accepted. The SDK
normalizes either form, appends `{Area}/{Controller}/{Action}`, uses the matching
`/api/public` route for authentication, and sends a `bearer` token on protected
requests. Set `MAINTAIN_GATEWAY_ENABLED=true` for a gateway root ending in
`/vN/{tenant}`, or `false` for a site root; the default is `false`. Maintain has
no default base URL, so configure it before authenticating or calling API methods.

The base URL must use HTTPS. For a server that only has plain HTTP, pass
`allowInsecureHttp: true` to `configure`; passwords and tokens then travel
unencrypted. `localhost`, `127.0.0.1` and `[::1]` don't need it.

Changing the base URL of a configured client drops its token and login, so they
are never sent to another server or tenant. Authenticate again, or restore a
token, after `configure`. The Construct client does the same.

Store/restore a token:

```js
const token = tu.maintain.getToken()
tu.maintain.setToken(token)
```

### Several logins or tenants

`tu.maintain` is one shared client. For a second login or tenant, create another.
Everything on it, including `API`, uses its own base URL and token:

```js
const publicWorks = new tu.maintain.TrimbleUnityMaintain(process.env.PUBLIC_WORKS_URL)
await publicWorks.authenticate(login, password)
await publicWorks.API.Ams.Employee.All(false)
```

### Optional inputs

The generated `tu.maintain.API` methods leave an omitted (`undefined`) optional
input out of the request, so the service applies its own default. Pass `null`
only when you mean to send `null`. Unity Maintain returns HTTP 500 when a
non-nullable field, such as a boolean, is sent as `null`.

```js
tu.maintain.API.Gis.MapService.User()               // sends {}
tu.maintain.API.Ams.Designer.UpdateCodeDescription(
  'OPEN', 'WOSTATUS', 'Open', null                   // sends CategoryCode: null
)
```

### Batch several calls

`runBatch` sends independent calls in one HTTP request and resolves with each
call's `Value`, in the order you gave them:

```js
const [requests, workOrderLinks] = await tu.maintain.runBatch([
  { method: 'Ams/ServiceRequest/ByIds', data: { RequestIds: [reqId] } },
  { method: 'Ams/ServiceRequest/RequestWorkOrders', data: { RequestIds: [reqId] } }
])
```

The calls run in parallel, so one can't use another's result. More than 20 calls
are sent as several batches, one after another.

If any call fails, `runBatch` rejects with a `TUError` (`Code` 210) naming the
first failed call, with Maintain's response to it in `Info`. The other calls in
that batch may still have succeeded and are not undone; later batches are not
sent. Check what was saved before you retry a batch of writes.

### Maintain modules

#### Work Orders (AMS)

Search filters such as `Status` and `EntityUids` take arrays, even for one value.
`getById`, `close` and the other ID helpers take `WorkOrderId` strings or
`WorkOrderSid` numbers, but not both in one call.

```js
tu.maintain.workorder.search({ Status: ['Open'], EntityType: 'WATER_MAIN' })
tu.maintain.workorder.getById(['WO-100', 'WO-101'])
tu.maintain.workorder.create({ WOTemplateId: woTemplateId, EntityType: 'WATER_MAIN', Comments: 'Fix leak' })
tu.maintain.workorder.update({ WorkOrderId: 'WO-100', Status: 'Closed' })
tu.maintain.workorder.close(['WO-100'])
tu.maintain.workorder.getComments(1234)
tu.maintain.workorder.addComment(1234, 'Work completed.')
tu.maintain.workorder.getRelated(1234)       // same result as service_request.getRelated
tu.maintain.workorder.getRelated('WO-100')
tu.maintain.workorder.getTasks(1234)
tu.maintain.workorder.getEntities(1234)
tu.maintain.workorder.getEntityTypes()
```

#### Inspections (AMS)

```js
tu.maintain.inspection.search({ EntityType: 'SEWER_MAIN', Status: ['Open'] })
tu.maintain.inspection.search({ RequestId: [reqId] })   // inspections linked to a service request
tu.maintain.inspection.getById([inspId])
tu.maintain.inspection.create({
  InspTemplateId: inspTemplateId,
  EntityType: 'SEWER_MAIN',
  Entity: { EntityType: 'SEWER_MAIN', EntityUid: 'ABC123' }
})
tu.maintain.inspection.getResults(inspId)
tu.maintain.inspection.getRelated(inspId, { since: '2026-01-01' })   // same result as service_request.getRelated
tu.maintain.inspection.getEntityTypes()
```

#### Service Requests (AMS)

```js
tu.maintain.service_request.search({ ProblemCode: ['POTHOLE'] })
tu.maintain.service_request.search({ CallerEmail: ['resident@example.com'] })
tu.maintain.service_request.getById([reqId])
tu.maintain.service_request.create({
  ProblemSid: problemSid,   // from getProblemCodes(), not the ProblemCode text
  Address: '1200 Market St',
  CallerComments: 'Large pothole in the right lane.'
})
tu.maintain.service_request.getLinkedWorkOrders(reqId)
tu.maintain.service_request.getRelated(reqId, { since: '2026-01-01' })
tu.maintain.service_request.linkWorkOrder(reqId, woSid)
tu.maintain.service_request.getProblemCodes()
tu.maintain.service_request.getComments(reqId)
```

`getRelated` finds everything connected to a service request, in up to six batched
requests (more when there are many IDs or asset types):

- records within three activity links of it, in either direction;
- work orders and inspections that share an asset with the linked work orders and
  inspections. An asset is matched on its entity type and UID together.

It resolves with:

- `start`: the record it started from, as `{ type, id }`.
- `serviceRequests`, `workOrders` and `inspections`: lists of
  `{ id, foundBy, steps, record }`. `id` is the `RequestId`, `WorkOrderSid` or
  `InspectionId`. `foundBy` is `'link'` or `'asset'`, and `steps` is how many links
  away a linked record is. `record` is the full record, or `null` when Maintain
  returns none for that ID.
- `cases`: linked Permit cases, as `{ id, steps }`.
- `assets`: the `{ entityType, entityUid }` pairs that were looked up.
- `skippedAssets`: assets that weren't looked up, because they have no type or no map
  feature (a blank `FeatureUid`).

`since` leaves out records closed or cancelled before that date. Open records always
stay, and so do `cases`, `assets` and entries whose `record` is `null`. The call
rejects if any lookup fails, rather than returning a partial result.

The same search can start from other records, with the same options and result:

- `inspection.getRelated(inspId)` also searches the inspection's own asset.
- `workorder.getRelated(id)` also searches the work order's own assets. A number is a
  `WorkOrderSid` and a string is a `WorkOrderId`; `start.id` is always the SID.
- `asset.getRelated(entityType, entityUid)` finds the service requests, work orders and
  inspections on the asset (`foundBy: 'asset'`), then follows up to three links from
  them. It doesn't search the other assets on that work. `FeatureType` and
  `FeatureUid` normally hold the same values, so you can pass those instead. `start` is
  `{ type: 'Asset', entityType, entityUid }`. A UID Maintain doesn't know gives an
  empty result. Don't pass a UID from `skippedAssets`, or from any row with a blank
  `FeatureUid`: it can be a placeholder that hundreds of unrelated records share.

#### Assets (GIS)

```js
tu.maintain.asset.search('WATER_MAIN')
tu.maintain.asset.search('WATER_MAIN', ['UID001', 'UID002'])
tu.maintain.asset.getWorkOrders('WATER_MAIN', 'UID001')
tu.maintain.asset.getInspections('SEWER_MAIN', 'UID002')
tu.maintain.asset.getHistory('WATER_MAIN', 'UID001')
tu.maintain.asset.getRelated('WATER_MAIN', 'UID001')   // same result as service_request.getRelated
tu.maintain.asset.getEntityTypes()
```

#### Permit templates (PLL)

```js
const template = await tu.maintain.permit.getTemplateDefaults(busCaseId)
```

`getTemplateDefaults` describes what a Permit case template (business case) is
configured with, so an intake form knows what to render:

- `caseType`, `subType`, `initialStatus`, `busCaseCode` and `busCaseDesc`.
- `dataGroups`: the template's data groups in order. Each has its details sorted
  by sequence. A group's `selection` is `'none'`, `'radio'` (pick one detail) or
  `'list'`. Each detail has:
  - `inputs`: one detail can have several, e.g. `['yesNo', 'comment']`;
  - `listValues`;
  - `required`: true when its Public Access Help Question starts with `*`, or
    when "Required at Intake" is set;
  - `helpText`: the help question without the `*`;
  - its default rate, quantity and value.
- `fees`: the template's default fees.
- `roles`: default people roles with their required and visible public-access
  fields. `required` is true for roles on the template's "Required People Roles"
  list.
- `screens`: the public-access screens. `showAddress` is true when the template
  includes the `Case Address` screen. There is no asset equivalent: the admin site
  offers no asset screen for public access.
- `raw`: the five service responses, for anything the summary leaves out.

It runs five Pll requests in parallel and rejects if any of them fails. A
`busCaseId` with no template behind it rejects with `API error: 500`, because
Unity Maintain answers `Pll/Case/GetDefaultItems` with HTTP 500 rather than an
empty result. A real server fault gives the same error, so check the ID first. The
required people roles come from `Pll/BusCaseReqRole/GetByBusCaseId`, which is not
in Trimble's published API contracts and may change without notice. No Pll
operation looks a template up by code or lists which asset types it allows.

#### Submitting a permit case

```js
const result = await tu.maintain.permit.submitCase(
  {
    busCaseId: 1,
    caseName: 'Rear deck addition 2027-0001',
    location: '1200 Market St',
    addresses: [{ assetId: 'HYD-0001', assetType: 'HYDRANT' }],
    people: [{ role: 'APPL', name: 'Pat Example', email: 'pat@example.com' }],
    dataDetails: {
      DESC: 'Build a rear deck',
      SQFT: 240,
      OCC: { yesNo: false, comment: 'Not occupied during work' }
    },
    documents: [{ label: 'Site Plan', fileName: 'site-plan.pdf', content: pdfBuffer }]
  },
  { cacheDir: '/var/lib/permit-intake/submissions' }
)
```

`submitCase(submission, options)` checks the submission against its Permit
template, saves it to a cache folder, creates the case, uploads and labels each
document, then reads the case back to confirm Permit saved everything. All the
codes and labels above (`APPL`, `DESC`, `Site Plan`) are examples; use the ones
`getTemplateDefaults` reports for your template. So is the asset
(`HYD-0001`, `HYDRANT`): use an asset ID and asset type from your own Maintain
data.

Options:

- `cacheDir` (required, every call): an absolute path. There is no default, so
  you decide where the cache lives. A missing or relative value rejects with a
  `TypeError` before anything touches the disk or the network.
- `submissionId`: your own ID, such as your form's record ID. It is 1 to 100
  characters of letters, digits, `.`, `_` or `-`, starting with a letter or
  digit. It cannot end in `.` or be a Windows device name (`CON`, `PRN`,
  `AUX`, `NUL`, `COM1`-`COM9`, `LPT1`-`LPT9`, in any case, with or
  without an extension); those reject with a `TypeError`. If you leave it out,
  a random UUID is used. An ID that is already in the cache rejects with
  `SUBMISSION_EXISTS`. That guards against a double submit only when you pass
  your own `submissionId`: two calls without one each get a new UUID, so both
  are sent.
- `createTimeoutMs`: how long to wait for the create call. The default is
  `120000`. It must be a whole number from `1000` to `840000` (14 minutes,
  a minute less than the 15-minute lock age), or the call rejects with a
  `TypeError` before anything is written. `resubmit` checks it the same way.
  Document uploads wait 60 seconds each.
- `signal`: an `AbortSignal`. It is checked once, before the create call. If it
  has fired by then, nothing is sent and the submission stays `pending` with an
  `ABORTED` issue. Once the create call is sent, the run finishes.

The submission:

- `busCaseId` (required): the template to use.
- `caseName`, `location`: optional text.
- `addresses`: each one is a Permit case address. The first one is the master
  address. Give an asset when you have one, otherwise a street address:
  - Asset (preferred): `assetId` and `assetType`, always together. They are
    sent as `AssetId` and `AssetType`, and also as `FeatureAssetId` and
    `FeatureClass`, which usually hold the same values. When yours differ,
    pass `featureAssetId` or `featureClass` to send those instead. With an
    asset, the street fields are optional.
  - Street address: `streetName`, plus `streetNumber` or `crossStreet`.
    `streetType`, `streetDirection`, `suite`, `city`, `state` and `zip` are
    optional. Permit stores the street number as a whole number, so give
    digits only.
- `people`: `role` (a role code or ID), `name`, `company`, `address`, `city`,
  `state`, `zip`, `email`, `phone`, `mobile`, `comment`.
- `dataDetails`: an object keyed by detail code. Use a plain value for a detail
  with one input, or an object keyed by input name, such as
  `{ yesNo, comment }`, for a detail with several. Dates are ISO strings, and
  `yesNo` takes a boolean.
- `documents`: `label` (it must be one of the template's document labels),
  `fileName`, and either `content` (a `Buffer` or `Uint8Array`) or `path` (an
  absolute path to a file). `contentType` and `comment` are optional.

  **Never take `path` from user input.** The SDK attaches whatever file it names, so a
  web request passed straight to `submitCase` would let its sender attach any file the
  server can read. For uploads, build each document yourself with `content`, copying
  only the fields you expect.

The call resolves with a result for every outcome except a programming error. It
rejects for bad arguments (a `TypeError`), when the cache cannot be written, or
when the submission ID is already cached (`SUBMISSION_EXISTS`) or is being worked
on by another call (`SUBMISSION_LOCKED`); the last two are a `TUError` whose
`Message` starts with the code. If the submission cannot be saved, nothing is
sent.

```js
{
  submissionId: '…',
  status: 'complete',
  caObjectId: 42,            // null until the case exists
  caseNumber: '000042',
  sections: {
    validation: { ok: true, issues: [] },
    case: { ok: true, call: 'Pll/Case/CreateFromIntake', issues: [] },
    documents: [
      { index: 0, labelText: 'Site Plan', fileName: 'site-plan.pdf',
        upload: { ok: true, caRelDocId: 7 }, label: { ok: true } }
    ],
    verification: { ok: true, issues: [] }
  },
  issues: []                 // every issue above, flattened
}
```

Every issue has this shape:

```js
{ section, dataSet?, index?, field?, code, message, severity, call?, permitMessage? }
```

- `section` is `validation`, `template`, `case`, `documents`, `verification` or
  `submission`. `dataSet` names the part of the submission: `addresses`,
  `people`, `dataDetails`, `documents` or `case`.
- `index` is the position in a list, and `field` is a detail code or a person or
  address field.
- `severity` is `error` or `warning`. A warning never blocks the submission.
- `code` is a stable string, such as `REQUIRED_DETAIL_MISSING`,
  `REQUIRED_DOCUMENT_MISSING`, `FILE_TYPE_NOT_ALLOWED`, `CREATE_FAILED`,
  `UPLOAD_FAILED`, `LABEL_NOT_PERMITTED` or `NOT_SAVED`.
- `call` and `permitMessage` are set for Permit failures: the operation that
  failed and Permit's own message. For `CREATE_FAILED`, `permitMessage` is
  Permit's `Message` followed by each of its `ErrorMessages`.
- `DETAILS_NOT_VERIFIED` is a warning: the case's data details could not be
  read back (Permit returned more than 5000 detail rows), so they were not
  compared. It does not change the status.

Validation uses the template's rules: required details, radio groups, list
values, required people roles and fields, required documents, and an address
when the template has an address step. Each address needs an asset (`assetId`
and `assetType`) or a street address (`streetName` plus `streetNumber` or
`crossStreet`); otherwise it gets `ADDRESS_INCOMPLETE`, whose `field` names
what is missing. It also checks the file type against
Permit's allowed-file-types preference. If that preference has no usable value
(empty or unparseable), the check is skipped, and Permit still refuses a
disallowed file at upload. If the request for the preference fails, the template
rules cannot be loaded: the result is `failed` with a `TEMPLATE_LOAD_FAILED`
issue, and nothing is created.

Statuses in a result:

| Status | Meaning |
|---|---|
| `invalid` | Validation failed and nothing was sent. Fix the submission and submit again with a new ID. |
| `failed` | Permit refused the create call, or the template could not be loaded. No case exists. |
| `unknown` | The create call ended without a usable answer (a timeout, a network error or any HTTP error), so the case may or may not exist. |
| `partial` | The case exists, but a document upload or label failed, a document was missing on read-back, or read-back could not run. |
| `complete` | The case exists, every document is uploaded and labelled, and read-back found everything. |
| `needsReview` | Read-back found an address, person or data detail missing (`NOT_SAVED`), or a retry could not tell whether an earlier attempt made the case or attached a document (`DUPLICATE_AMBIGUOUS`, for cases and for documents). A person should look at the case. |

A Permit envelope with `Status` other than 0 means `failed`. Anything else that
goes wrong on the create call means `unknown`, because the case might exist.
When a case has both a missing detail and a failed document, `needsReview` wins.

Two more statuses appear only in the cache. `pending` means saved but not sent.
A result shows `pending` only when `signal` aborted the run before the create
call, with an `ABORTED` issue. `sending` is written just before the create call
and never appears in a result.

##### The cache

Each submission gets its own folder, dated in UTC:

```
<cacheDir>/
  2026-12/
    17/
      <submissionId>/
        submission.json     the submission, without document bytes
        files/0-site-plan.pdf
        status.json         status, timestamps, caObjectId, per-document results, issues
        lock                present while a call is working on the submission
```

File names are reduced to a base name and characters outside
`[A-Za-z0-9._ -]` become `_`, so nothing is written outside `cacheDir`. The JSON files are written atomically. The lock holds a random token, so a call removes
only its own lock, and it is refreshed before every request to Permit. A lock older than
15 minutes is treated as left behind by a crashed call. A call whose lock was taken over
meanwhile (for example, after the machine slept) stops with `SUBMISSION_LOCKED` at its next
write of `status.json`, before the create call and before each upload, so it never writes
over the record of the call that took over. The lock is a best-effort guard kept by the
client: a call can still stall between its last check and a send, so run one
`resubmitFailed` at a time and keep the cache on a local disk.

The cache holds residents' personal data and their documents, in plain files.
Put it in a protected folder that only the service can read, and rotate it so
old submissions do not pile up.

To look at the cache:

```js
const submissions = await tu.maintain.permit.listSubmissions({
  cacheDir,
  status: ['partial', 'unknown'],      // optional: one status or a list
  from: new Date('2026-12-01T00:00:00Z'),  // optional, UTC
  to: new Date('2026-12-31T23:59:59Z')     // optional, UTC
})
const details = await tu.maintain.permit.getSubmission({ cacheDir, submissionId })
```

`listSubmissions` resolves newest first with `submissionId`, `status`,
`createdAt`, `updatedAt`, `caObjectId`, `caseNumber`, `attempts` and `folder`.
It reports the status as stored, with two exceptions when the lock is missing
or has gone stale: `pending` shows as `failed`, and `sending` shows as
`unknown`. A call holds the lock whenever `status.json` says `pending` or
`sending`, so no lock means the call ended without finishing. A submission
aborted by `signal` stays `pending` without a lock, so it lists as `failed`
too. A folder whose `status.json` cannot be read for any reason is listed with
status `unreadable` rather than throwing.

`getSubmission` resolves with the contents of `status.json` plus `submission`
(from `submission.json`), or `null` if no cached submission has that ID. It
rejects if the `status.json` is missing or unreadable.

##### Retrying a submission

```js
const result = await tu.maintain.permit.resubmit({ cacheDir, submissionId })
```

`resubmit` continues one cached submission and resolves with the same result
shape as `submitCase`. What it does depends on the stored status:

- `pending` or `failed`, never sent: runs again from loading the rules, so a
  fixed template or a corrected permission takes effect. The cached files are
  used; nothing has to be passed in again.
- Sent before (`attempts` above 0) with no `caObjectId`, whatever the status
  (`sending`, `unknown`, or `failed` and `pending` after an earlier send):
  the earlier attempt might have created the case, so it looks before sending
  again.
  - Quiet period: right after an `unknown` or `sending` attempt, Permit may
    still be processing the first create, so a search could miss it. Until 15
    minutes after the attempt started (`attemptStartedAt`), `resubmit` sends
    nothing, not even the search. The result stays `unknown` with
    `DUPLICATE_CHECK_TOO_SOON`, whose message says when it may be retried.
  - After that it searches by `CaseName` (`Pll/CaseObject/Search`), reads the
    matches with `Pll/CaseObject/ByIds`, and adopts the one case whose
    `CaseName` matches the submission's (ignoring case and surrounding
    spaces), with the same `BusCaseId`, created no earlier than 5 minutes
    before the attempt started. No match means it sends the create call again.
  - If the search or ByIds call fails, or its reply cannot be read (including
    ByIds returning fewer cases than the search found), the check could not
    run: nothing is sent, and the result stays `unknown` with
    `DUPLICATE_CHECK_FAILED` (with `call` and `permitMessage`). A later
    `resubmit` tries the check again.
  - An ambiguous result gives `needsReview` with `DUPLICATE_AMBIGUOUS`:
    several matches, a case whose name contains the submission's (but is not
    equal), a case with no `BusCaseId`, a `DateCreated` without a time zone,
    or a submission with no `caseName` or no recorded attempt start, because
    nothing can be matched.
- `partial`: the case exists, so it redoes only the uploads and labels that
  failed, then reads the case back. An upload that did land is adopted instead
  of being sent twice. When a landed document matches several files,
  `DUPLICATE_AMBIGUOUS` is recorded and the submission becomes `needsReview`.
  `DUPLICATE_AMBIGUOUS` therefore covers both an ambiguous case and an ambiguous
  document.
- `complete`, `invalid` and `needsReview`: rejects with `NOT_RESUBMITTABLE: <status>`.
  An `invalid` submission needs a new `submitCase` call with corrected data;
  a `needsReview` submission needs a person.

A fresh lock rejects with `SUBMISSION_LOCKED`, so two calls cannot work on one
submission at once. A `status.json` that cannot be read rejects with an error
naming the file.

To retry everything that can be retried:

```js
const outcomes = await tu.maintain.permit.resubmitFailed({
  cacheDir,
  statuses: ['failed', 'unknown', 'partial'],  // optional: this is the default
  limit: 20                                    // optional: at most 20 submissions
})
// [{ submissionId, result? , skipped?, error? }, ...]
```

It works on one submission at a time, oldest first, using `resubmit` for each.
It uses the same statuses as `listSubmissions`, so a call that crashed while
`pending` or `sending` is picked up as `failed` or `unknown`. Each item has a
`result`, a `skipped` reason or an `error`; an error on one submission is
recorded and the loop carries on. Two kinds are skipped:

- a `partial` submission whose only open errors are `LABEL_NOT_PERMITTED`.
  Retrying cannot help until the role is given "Related Documents - Edit", so
  it is skipped with `LABEL_NOT_PERMITTED: grant Related Documents – Edit, then call resubmit`.
  Call `resubmit` yourself once the permission is fixed.
- a submission another call is working on: `SUBMISSION_LOCKED`.

`limit` counts the submissions worked on; skipped ones do not use it up.

Run one `resubmitFailed` at a time (for example, from a single scheduled job).
The lock stops two calls from working on the same submission, but overlapping
runs still compete for the same submissions and skip each other's with
`SUBMISSION_LOCKED`.

##### Rotating the cache

```js
const { removed, kept } = await tu.maintain.permit.rotateSubmissions({
  cacheDir,
  olderThanDays: 30,
  includeUnfinished: false   // optional: the default
})
```

`rotateSubmissions` deletes submissions created more than `olderThanDays` days
ago (a non-negative whole number, else it throws a `TypeError`), then removes
empty day and month folders. It resolves with the IDs it removed and kept.

- By default it removes only `complete` and `invalid` submissions. It keeps
  `failed`, `unknown`, `partial`, `needsReview`, `pending` and `sending`
  submissions, because they still hold the only copy of data that has not
  reached Permit. Pass `includeUnfinished: true` to remove those too.
- A folder whose `status.json` cannot be read is dated from its `YYYY-MM/DD`
  folder and counts as unfinished.
- A folder with a fresh lock is never removed.

Run `rotateSubmissions` on a schedule, for example daily, so the cache does not
grow without limit.

Notes on Permit:

- Labelling a document uses `Pll/CaseRelDocs/Update`, which is not in Trimble's
  published API contracts and may change without notice. Permit only accepts it
  from a login whose role has the "Related Documents - Edit" permission. Without
  it the label is refused, and the issue code is `LABEL_NOT_PERMITTED`: the
  document is uploaded but unlabelled, and the submission stays `partial`.
  Staff rely on labels to see which required documents are present, so fix the
  role rather than ignoring it.
- `Pll/CaseRelDocs/Add` answers in a non-standard shape: a `files` list with
  `reldocsId` instead of the usual `Value`. The SDK reads it that way. For that
  reason `runUploadRequest` is a public low-level method.
- Give each case a unique `caseName`. If a create call ends without an answer,
  the case name and creation time are how a case can be found afterwards.

#### Employees

```js
tu.maintain.employee.current()
tu.maintain.employee.getById([empSid])
tu.maintain.employee.search({ LastName: ['Smith'] })
tu.maintain.employee.getAll()
tu.maintain.employee.getGroups(empSid)
tu.maintain.employee.getWorkOrders(empSid)
```

#### Costs (Labor / Material / Equipment)

```js
// Work order costs
tu.maintain.cost.getWorkOrderLabor(woid)
tu.maintain.cost.addWorkOrderLabor({ WorkOrderId: 'WO-100', EmployeeSids: [empSid], Hours: 4 })
tu.maintain.cost.getWorkOrderMaterial(woid)
tu.maintain.cost.getWorkOrderEquipment(woid)

// Inspection costs
tu.maintain.cost.getInspectionLabor(inspId)
tu.maintain.cost.addInspectionLabor({ InspectionId: inspId, Hours: 2 })

// Service request costs
tu.maintain.cost.getServiceRequestLabor(reqId)
```

#### Comments (Work Orders, Service Requests, Cases)

One method adds a comment to any of the three record types and @mentions the person
responsible for it, so Maintain notifies them: the work order's SubmitTo user, the
service request's DispatchTo user, or the case's AssignedTo user.

```js
// Public by default because an email is given; saved as
// "@{assignee}\n@commenter@example.com :\n\nThe streetlight is still out."
await tu.maintain.comment.add({
  recordType: 'WorkOrder',      // 'WorkOrder' | 'ServiceRequest' | 'Case'
  recordId: 'WO-100',           // see the table below
  comment: 'The streetlight is still out.',
  email: 'commenter@example.com'
})

// Private: no email given (isPublic: true without an email is rejected)
await tu.maintain.comment.add({ recordType: 'Case', recordId: 'BLD-2026-0001', comment: 'Revised plans received.' })
```

| recordType       | numeric `recordId` | string `recordId` |
| ---------------- | ------------------ | ----------------- |
| `WorkOrder`      | `WorkOrderSid`     | `WorkOrderId`     |
| `ServiceRequest` | `RequestId`        | not accepted      |
| `Case`           | `CaObjectId`       | `CaseNumber`      |

- With `email`, the comment starts with `@{email} :` and is public unless `isPublic: false`.
  Without `email`, it is always private.
- Resolves `true` when the comment is saved. Invalid input rejects with an `Error` before any request is sent.
- If the record isn't found, it rejects with an `Error` such as `WorkOrder WO-100 was not found.` and
  nothing is saved. A case number that matches more than one case is rejected the same way.
- A case number must match the whole `CaseNumber` (letter case and surrounding spaces are ignored).
  Maintain's case search also returns cases whose number only contains the one given, such as
  `000008` for `8`; those are not used.
- If Maintain refuses a lookup or the save, the promise rejects with a `TUError`, the same way
  other `tu.maintain` methods do. See [Error handling](#error-handling).

To read comments back without those header lines, for example to show them to the public, pass
`publicOnly: true`. It returns only public comments, with the assignee mention and `@{email} :` line
removed from each. Without it, `getComments` returns every comment, public and private, exactly as saved.

```js
tu.maintain.workorder.getComments(1234)                               // all comments, as saved
tu.maintain.workorder.getComments('WO-100', { publicOnly: true })     // public comments, header lines removed
tu.maintain.service_request.getComments(5001, { publicOnly: true })   // by RequestId
tu.maintain.case.getComments(42, { publicOnly: true })                // by CaObjectId
tu.maintain.case.getComments('BLD-2026-0001', { publicOnly: true })   // by exact CaseNumber
```

`case.getComments` resolves a case number the same way `comment.add` does, and rejects with
`Case … was not found.` when no case has it.

#### Code types and descriptions

List the code types with `Designer.CodeTypes`, passing the format `"STD"`. Its
`Format` input is required but undocumented by Trimble; `"STD"` returns the
standard code types behind code descriptions, each with its `CodeType`,
`Description` and `Module`. The other values tried so far return an empty list.

```js
const { Value: codeTypes } = await tu.maintain.API.Ams.Designer.CodeTypes('STD')
// [{ Module: 'A', CodeType: 'WOSTATUS', Description: 'Work Order Status', CodeFormat: 'STD' }, …]

const { Value: codes } = await tu.maintain.API.Ams.Designer.CodeDescriptions('WOSTATUS')
```

A code type can be defined with no codes yet. `tu.maintain.API.Ams.Codes.All()`
returns every code description with its `CodeType`.

#### Case flags (PLL)

Trimble's published contracts let you add, read and delete case flags but not
list flag kinds or severities, edit a flag, or complete one. The Permit web app
does all of these with endpoints Trimble has not published, and the wrapper
exposes them on `tu.maintain.API` like any other method:

| Method | Does |
| --- | --- |
| `Pll.Flags.All()` | Lists the flag kinds set up in Permit, with each kind's `FlagId` and default `Severity` |
| `Pll.FlagSeverity.All()` | Lists the severity codes a flag may use |
| `Pll.CaseFlags.Update(CaFlagId, CompletedBy?, DateCompleted?, Notes?, Severity?)` | Edits or completes a flag in place, keeping its `CaFlagId` |
| `Pll.CaseFlags.UpdateFlagToComplete(CaFlagId, CompletedBy?, DateCompleted?)` | Completes a flag |
| `Pll.CaseFlags.SearchObject(CaFlagId?, Flag?, FlagDesc?)` | Like `Search`, but returns the flags rather than their IDs |

```js
const { Value: kinds } = await tu.maintain.API.Pll.Flags.All()
const taxesDue = kinds.find(kind => kind.Flag === 'TAXES_DUE')

const { Value: me } = await tu.maintain.employee.current()
const { Value: flag } = await tu.maintain.API.Pll.CaseFlags.Add(
  me.EmployeeSid, caObjectId, new Date().toISOString(), taxesDue.FlagId, taxesDue.Severity
)
await tu.maintain.API.Pll.CaseFlags.Update(flag.CaFlagId, undefined, undefined, 'Owner contacted.')
await tu.maintain.API.Pll.CaseFlags.Update(flag.CaFlagId, me.EmployeeSid, new Date().toISOString())
```

Their contracts were written by this project from the web app's calls and from
tests against the City sandbox, so Trimble may change them without notice. Things
the sandbox showed:

- `Add` and `Update` refuse a `Severity` not listed by `FlagSeverity.All()`.
- A completed flag cannot be removed with `CaseFlags.Delete` (`Completed Record:
  cannot be deleted`); `DeleteByCaObjectId` still removes it.
- `Update` ignores inputs sent as `null`, so it cannot undo a completion.
- `UpdateFlagToComplete` answers Status 0 for a `CaFlagId` that does not exist, and
  its response echoes the inputs rather than the saved flag. Prefer `Update`.
- `SearchObject` takes `Flag` as one string; an array makes the service answer HTTP 500.

---

## Error handling

All methods return Promises. HTTP, network and authentication failures, and requests
Maintain refuses, reject with a `TUError`, which the package exports. It is not an `Error` subclass: its fields are capitalized, `Name` is always
`'Trimble Unity Exception'`, `Code` and `Message` describe the failure, and `Info`
holds the response details as a JSON string.

Invalid input to a helper such as `comment.add` or `permit.submitCase` rejects with a
standard `Error` or `TypeError` instead.

These `Code`s are specific to Maintain requests:

| `Code` | Meaning |
| ------ | ------- |
| 11 | Maintain answered with a non-zero `Status`. The error also has `Status`, `ErrorMessages` and `WarningMessages`, and the whole body in `Response`. |
| 12 | The reply wasn't a service response, for example a sign-in or gateway page. |
| 13 | A `tu.maintain.API` call left out a required input. `Message` names it, and nothing was sent. |

```js
tu.maintain.workorder.search({ Status: ['Open'] }).catch(err => {
  if (err instanceof tu.TUError) {
    console.error(`Error ${err.Code}: ${err.Message}`, err.ErrorMessages ?? [])
  } else {
    throw err
  }
})
```

---

## Environment variables

Copy the tracked `dotenv` template to `.env`, paste the `ProtectedServicesBaseUrl`
from the Unity Maintain navbar, and fill in your credentials. The live Maintain
tests load `.env` with `dotenv`.

```
# Trimble Unity Construct (e-Builder)
CONSTRUCT_HOST=api2.e-builder.net
CONSTRUCT_LOGIN=your@email.com
CONSTRUCT_PASSWORD=yourpassword

# Trimble Unity Maintain (Cityworks)
MAINTAIN_HOST=PASTE_SITE_ROOT_OR_PROTECTED_SERVICES_BASE_URL
MAINTAIN_GATEWAY_ENABLED=false
MAINTAIN_LOGIN=your.login
MAINTAIN_PASSWORD=yourpassword

# Opt-in live contract tests that create, update and delete records.
# Uncomment only when using a test tenant and disposable code type.
# MAINTAIN_ALLOW_WRITES=true
# MAINTAIN_CODE_DESC_CODE_TYPE=YOUR_TEST_CODE_TYPE

# Optional: a permit template's BusCaseId, for live reads that need a real template,
# including the read-only live test of permit.getTemplateDefaults.
# MAINTAIN_TEMPLATE_BUS_CASE_ID=1

# The live permit.submitCase test also needs MAINTAIN_ALLOW_WRITES=true, the
# template above and this flag. It creates and deletes one case.
# MAINTAIN_SUBMIT_CASE_LIVE=true

# Opt-in live case comment tests (test/09.maintainCommentLiveTest.cjs).
# CaObjectId of a disposable case; with MAINTAIN_ALLOW_WRITES=true, the tests add
# comments to it and delete them afterwards.
# MAINTAIN_TEST_CASE_ID=12345
# Optional: a CaseNumber that several cases share, to check that it is rejected.
# MAINTAIN_TEST_DUPLICATE_CASE_NUMBER=YOUR_SHARED_CASE_NUMBER
```

For a site root such as `https://maintain.unity.trimble.com/CLIENT_InstanceName`,
the SDK adds `/api/protected`. With gateway enabled, a root ending in `/v1/{tenant}`
is normalized to `/v1/api/protected/{tenant}`. Do not use the API documentation
URL. Authentication uses `/api/public`, while attachment downloads use
`/api-download/protected`.

### Linting

`npm run lint` checks the hand-written code with ESLint. Rules that existing code still
breaks only warn, so don't add new warnings. The generated API definitions are skipped.

### Contract tests

Running the test suite needs Node.js 20.19+ or 22.12+ (a requirement of mocha 12). The
published package itself still supports Node.js 18.

The tests load the built package from `dist/`, so `npm test` runs `npm run build`
first. Running `mocha` directly skips that step and tests whatever `dist/` was last
built from.

`test/contracts/` holds snapshots of Trimble's published OpenAPI documents. Contract
tests check that the wrapper's requests and the service's responses match them, using
a local stub server, so they run without credentials. When Trimble publishes a new API
version, refresh the snapshot from the docs page named in its `info.x-source` field and
re-run `npm test` to see what changed.

`test/contracts/maintain/` holds one snapshot per Trimble controller, plus
`*.observed.openapi.json` files this project wrote for endpoints Trimble has not
published (their `info.x-source` is `observed`). `contracts:fetch` never overwrites the
observed files. Every operation in those snapshots is covered automatically:

- `test/03.maintainContractHarnessTest.cjs` (offline) checks that the operation is exposed
  on `tu.maintain.API`, that its parameters match the contract, that its request body
  conforms, and that responses resolve or reject correctly.
- `test/04.maintainLiveContractTest.cjs` (live) runs each operation's scenario from
  `test/contracts/maintainLiveScenarios.cjs` and validates the real response against the
  contract. Every snapshotted operation must have a scenario, or the suite fails.
  Scenarios live in `test/contracts/liveScenarios/`, one file per area. A scenario
  can mark a `known` service defect (reported as pending) or list `deviations`: the
  contract mismatches the live service is known to produce. Any other mismatch fails,
  and so does a listed deviation that stops occurring. `contractInputs()` builds a
  scenario's inputs from the contract: IDs point at a record that does not exist and
  text carries the run tag, so updates and deletes cannot touch existing tenant data.

Fetch or refresh snapshots by area (`ams`, `general`, `gis`, `pll`) or by controller slug:

```sh
npm run contracts:fetch -- gis
npm run contracts:fetch -- pll-case-object
```

Live read scenarios run when `MAINTAIN_HOST`, `MAINTAIN_LOGIN`, and `MAINTAIN_PASSWORD`
are set. Write scenarios also need `MAINTAIN_ALLOW_WRITES=true`. They create their own
records, tagged `TU-CONTRACT-…`, and delete them afterwards. The API cannot delete
everything it creates, so some tagged records stay behind: each run with writes leaves
one Ams project (`Projects/Create`) and one Permit work-in-progress row
(`CasePeople/WIPInsert`). Run them only against a non-production tenant.

The live test of `permit.submitCase` (`npx mocha test/09.maintainPermitSubmitCaseTest.cjs -g live`) is skipped unless
`MAINTAIN_HOST`, `MAINTAIN_LOGIN`, `MAINTAIN_PASSWORD`, `MAINTAIN_TEMPLATE_BUS_CASE_ID` and
`MAINTAIN_ALLOW_WRITES=true` and `MAINTAIN_SUBMIT_CASE_LIVE=true` are all set. It submits one made-up case named `TU-SPIKE …`,
downloads its document to compare the text, and deletes the case with
`Pll/CaseObject/DeleteCase`. Its inputs fit the `TUTBLDGRES` test template (bus case id 1,
with a `TU Site Plan` label and the `TUTAPPL` role); use a sandbox, never production.

`Pll/Case/GetDefaultItems` and `Pll/Case/GetDefaultItemsList` answer HTTP 500 for a
template that does not exist. Set `MAINTAIN_TEMPLATE_BUS_CASE_ID` to a real permit
template's `BusCaseId` and they read that template and are checked against the
contract; without it they are reported as known defects (pending).

`test/09.maintainCommentLiveTest.cjs` checks `tu.maintain.comment.add` for cases against
the tenant. Its lookup and error checks run with the credentials alone and save nothing.
Its save checks also need `MAINTAIN_ALLOW_WRITES=true` and `MAINTAIN_TEST_CASE_ID`: they
add a public and two private comments to that case, read them back, and delete them.

`test/13.maintainHolidayLiveTest.cjs` adds holidays through `General/Holidays` and
`Pll/Holiday`, checks that they were saved, and deletes them. It needs the credentials and
`MAINTAIN_ALLOW_WRITES=true`.
