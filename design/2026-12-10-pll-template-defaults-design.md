# Permit template defaults: design

## Why

A developer building a Permit intake form needs one call that says what a case
template (business case, `BusCaseId`) is configured with. That tells them which
form fields to render from its data groups and data details, which inputs each
field needs, which fields are required, and whether to show an address
step. Today this takes four or five Pll operations, plus work to join their
results and decode them.

## Goals

- One SDK method: `tu.maintain.permit.getTemplateDefaults(busCaseId)`.
- A render-ready result: data groups with their details nested in sequence
  order. Each detail carries its input types, list options, required flag and
  help text.
- Also return the case type, subtype, initial status, default fees, default
  people roles and public-access screens.
- Keep the raw service responses on the result for anything the summary omits.

## Non-goals

- Looking a template up by its code. No Pll operation resolves a `BusCaseCode`
  to a `BusCaseId` (`BusinessCase` has only Add/Update), so callers pass the ID.
- Listing which asset types a template allows. No Pll operation exposes that.
- Creating or changing cases. The method only reads.

## Anti-goals

- Returning partial defaults that look complete. If any underlying call fails,
  the method rejects with that error.

## Approaches

1. **Combined, reshaped method** (chosen). Run the calls in parallel, join the
   results into one render-ready object, and keep the raw responses alongside.
2. Raw bundle of the responses. Less code, but every caller has to redo the
   joining and decoding, which defeats the purpose.
3. SQL against the PLL tables. This is the only route to definite asset types,
   but it belongs outside this API wrapper and needs database access.

## Design

`permit` is a new Maintain service module in `src/maintain/services.ts`. It is
exposed as `tu.maintain.permit`, like `workorder` and `asset`.

`getTemplateDefaults(busCaseId: number)` calls these in parallel with
`Promise.all`:

| Call | Body | Supplies |
|---|---|---|
| `Pll/Case/GetDefaultItems` | `{ BusCaseId }` | `Object` (case type, subtype, initial status), `DataGroup` (groups in template order), `Fee` |
| `Pll/CaseDataGroup/GetWIPDefaultItemsForXml` | `{ BusCaseId, CaObjectId: 0 }` | One row per data detail on the template's groups |
| `Pll/DefaultRole/Search` | `{ BusCaseId }` | Default people roles, with required and visible public-access fields |
| `Pll/ScreenFlow/GetPAControlsByBusCaseId` | `{ BusCaseId }` | Public-access screens, in order |
| `Pll/BusCaseReqRole/GetByBusCaseId` | `{ BusCaseId }` | Role IDs listed under "Required People Roles" (undocumented; see "Required people roles") |

Result:

```ts
{
  busCaseId,
  busCaseCode, busCaseDesc,   // see "Template code and description"
  caseType:   { caseTypeId, code, description },
  subType:    { subTypeId, code, description } | null,
  initialStatus: { caseStatusId, code },
  dataGroups: [{
    caseDataGroupId, code, description,
    selection,                // 'none' | 'radio' | 'list', from GroupDetailFlag
    details: [{
      caseDataDetailId, code, description, sequence,
      inputs,                 // e.g. ['yesNo', 'comment']: one detail can have several
      listValues,             // string[], [] when not a list
      required,               // see below
      helpText,               // PAHelpQuestion without the required marker, or null
      defaultRate, defaultQuantity, defaultValue,
      raw                     // the source row
    }]
  }],
  fees:    [{ feeSetupId, feeTypeId, code, description }],
  roles:   [{ roleId, code, description, sequence,
              required,                          // on the "Required People Roles" list
              requiredFields, visibleFields }],  // string[], e.g. ['name', 'address']
  screens: [{ functionName, tabPageName, fileName, sequence }],
  showAddress,                // boolean
  raw: { defaultItems, dataDetails, roles, screens, requiredRoles }
}
```

### Rules, checked against sandbox template `TUTBLDGRES` (BusCaseId 1)

- **Groups.** These come from `GetDefaultItems.DataGroup`, in that order. Details
  join to their group by `CaseDataGroupId` and are sorted by `DetailSequence`.
  The WIP call returns only the template's groups: a third group that is not on
  the template was correctly left out. A detail whose group is missing from
  `DataGroup` gets a group built from its own `GroupCode` / `GroupDesc`, so no
  field is dropped.
- **Inputs.** These come from the detail's `ItemValue` array, not the `*Flag`
  columns. A Date Count detail returned `ItemValue: ['DATE_COUNT_FLAG']` while
  `DateCountFlag` was null, so the flags are unreliable. The mapping is `TEXT_FLAG`
  to `text`, `NUMBER_FLAG` to `number`, `VALUE_FLAG` to `value`, `DATE_FLAG` to
  `date`, `DATE_COUNT_FLAG` to `dateCount`, `COMMENT_FLAG` to `comment`,
  `CURRENCY_FLAG` to `currency`, `LIST_VALUE_FLAG` to `list`, and `YES_NO_FLAG` to
  `yesNo`. An unrecognised token is passed through in lower camel case rather than
  dropped. `ItemValue` order is kept: Yes/No + Comment came back as
  `['YES_NO_FLAG', 'COMMENT_FLAG']`.
- **List values.** The API already splits them into an array (entered in the admin
  UI as comma-separated text). Empty strings are removed, so a non-list detail
  gives `[]`.
- **Required.** A detail is required when either is true:
  - its `PAHelpQuestion` starts with `*` (leading whitespace ignored), or
  - its `IntakeFlag` is `'Y'` ("Required at Intake" in admin).

  `helpText` has the `*` and any spaces after it removed, so
  `'* Total estimated cost of work'` becomes `'Total estimated cost of work'`.
- **Group selection.** `GroupDetailFlag` arrives on each detail row and is the
  same for every row in a group. It is lower-cased into `selection`. `RADIO`
  means the user picks one detail in the group.
- **Defaults.** These take `DefaultRate ?? Rate`, `DefaultQuantity ?? Quantity`
  and `DefaultValue ?? Value`, and are `null` when all are missing. The sandbox
  returned `Rate: 2.5` and `DefaultQuantity: 1` at the top level, while
  `DefaultRate` and `DefaultValue` were only inside the `ColumnSequence` XML.
  The XML is not parsed; it stays on `raw`.
- **Template code and description.** `GetDefaultItems.Object.BusCaseCode` and
  `BusCaseDesc` came back null. The code comes from the first screen-flow row,
  then the first default-role row. The description comes from the first
  screen-flow row. Either is `null` when the template has no such rows.
- **Roles.** `RequiredFields` and `PAFields` are pipe-separated
  (`'name|address'`) and are split into arrays.
- **Address and asset steps.** `showAddress` is true when a screen's
  `FunctionName` is exactly `Case Address`, ignoring case and surrounding spaces
  (confirmed by the user). There is no `showAsset`: admin's Public Access
  Controls list has no asset screen, so the user chose to remove the flag rather
  than return one that is always false. The full list is: Case Address,
  Condition, Contractor,
  Data Group, Deposit, Fees, Flags, Inspection Request, Instrument, Licenses,
  Notes, Object, Payment, People, Task, Violations, GIS Alerts and Related
  Documents. `TabPageName` is trimmed because it came back as `' Address'`.
- **Validation.** An invalid `busCaseId` (not a positive integer) rejects before
  any request.
- **Unknown template.** A well-formed `busCaseId` with no template behind it
  rejects with `API error: 500`, because `Pll/Case/GetDefaultItems` answers
  HTTP 500 for it (checked live with 999999). The method does not turn that into
  a "not found" error, because a real server fault gives the same response.

### Tests

Offline tests use stubbed responses shaped like the sandbox output, with
synthetic values only. The real responses include the admin user's login in
`CreatedByLoginId`, so they are never copied into fixtures. A live test in
`test/08.maintainPermitTemplateDefaultsTest.cjs` runs the method against the
template named by `MAINTAIN_TEMPLATE_BUS_CASE_ID`. The scenarios in
`test/contracts/liveScenarios/pll.cjs` must map one to one to contract
operations, so they cannot host it.

### Required people roles (decided: include)

Admin has a separate "Required People Roles" list on the template. Only
`Pll/BusCaseReqRole/GetByBusCaseId` returns it. That endpoint is not in the
published Trimble contracts; it was found in the admin UI's own traffic. It
returns only role IDs (`[{ RoleId: 1, ... }]`).

- Each role in `roles` gets `required: true` when its `RoleId` is on this list.
- A required role that is not also a default role is still listed, with
  `required: true`, null code, description and sequence, and empty field lists.
- The risk is accepted: Trimble can change or remove an undocumented endpoint
  without notice. The README and JSDoc say the call is undocumented. The live
  scenario covers it, so a removal shows up as a failing live test. Like every
  other call, a failure rejects the whole method.

## Still unverified

- The `ItemValue` tokens for multi-list, checkbox and Q1/Q2/Q3 details. The
  sandbox template has none of these.
- Whether public access can ever include an asset step. Admin offers no asset
  control today; if one appears, an asset flag can be added then.

## Left to the builder

Exact TypeScript type names, helper layout, and test file layout.
