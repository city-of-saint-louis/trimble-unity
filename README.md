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
  console.error(err.message)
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

Store/restore a token:

```js
const token = tu.maintain.getToken()
tu.maintain.setToken(token)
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
tu.maintain.service_request.linkWorkOrder(reqId, woSid)
tu.maintain.service_request.getProblemCodes()
tu.maintain.service_request.getComments(reqId)
```

#### Assets (GIS)

```js
tu.maintain.asset.search('WATER_MAIN')
tu.maintain.asset.search('WATER_MAIN', ['UID001', 'UID002'])
tu.maintain.asset.getWorkOrders('WATER_MAIN', 'UID001')
tu.maintain.asset.getInspections('SEWER_MAIN', 'UID002')
tu.maintain.asset.getHistory('WATER_MAIN', 'UID001')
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
- If Maintain refuses a lookup or the save, the promise rejects with the Maintain error, the same way
  other `tu.maintain` methods do: the response body when `Status` is not `0`, or a `TUError` for
  authentication, permission, and network failures.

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

---

## Error handling

All methods return Promises. HTTP, network and authentication failures reject with a
`TUError`. It is not an `Error` subclass: its fields are capitalized, `Name` is always
`'Trimble Unity Exception'`, `Code` and `Message` describe the failure, and `Info`
holds the response details as a JSON string.

Maintain also rejects when the service answers with a non-zero `Status`. In that
case the rejection is Maintain's own response body, with `Status`, `Message` and
`ErrorMessages`.

```js
tu.maintain.workorder.search({ Status: ['Open'] }).catch(err => {
  if (err.Name === 'Trimble Unity Exception') {
    console.error(`Error ${err.Code}: ${err.Message}`)
  } else {
    console.error(`Maintain status ${err.Status}: ${err.Message}`)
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

`test/contracts/maintain/` holds one snapshot per Trimble controller. Every operation in
those snapshots is covered automatically:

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

`Pll/Case/GetDefaultItems` and `Pll/Case/GetDefaultItemsList` answer HTTP 500 for a
template that does not exist. Set `MAINTAIN_TEMPLATE_BUS_CASE_ID` to a real permit
template's `BusCaseId` and they read that template and are checked against the
contract; without it they are reported as known defects (pending).

`test/09.maintainCommentLiveTest.cjs` checks `tu.maintain.comment.add` for cases against
the tenant. Its lookup and error checks run with the credentials alone and save nothing.
Its save checks also need `MAINTAIN_ALLOW_WRITES=true` and `MAINTAIN_TEST_CASE_ID`: they
add a public and two private comments to that case, read them back, and delete them.
