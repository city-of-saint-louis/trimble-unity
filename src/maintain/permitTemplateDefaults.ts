/**
 * Reshapes the Pll responses for one case template (business case) into a
 * render-ready summary. See design/2026-12-10-pll-template-defaults-design.md.
 */

/** The raw response envelopes, as runRequest resolves them. */
export type TemplateDefaultsResponses = {
  defaultItems: any
  dataDetails: any
  roles: any
  screens: any
  requiredRoles: any
}

export type TemplateDetail = {
  caseDataDetailId: number
  code: string
  description: string
  sequence: number
  /** Input types for this detail, in configured order, e.g. ['yesNo', 'comment']. */
  inputs: string[]
  listValues: string[]
  /** True when the help text starts with "*" or "Required at Intake" is set. */
  required: boolean
  /** Public Access help question without the leading "*" marker. */
  helpText: string | null
  defaultRate: number | null
  defaultQuantity: number | null
  defaultValue: number | null
  raw: any
}

export type TemplateDataGroup = {
  caseDataGroupId: number
  code: string
  description: string
  /** From GroupDetailFlag: 'radio' means the user picks one detail. */
  selection: string
  details: TemplateDetail[]
}

export type TemplateFee = {
  feeSetupId: number
  feeTypeId: number | null
  code: string
  description: string
}

export type TemplateRole = {
  roleId: number
  code: string | null
  description: string | null
  sequence: number | null
  /** On the template's "Required People Roles" list. */
  required: boolean
  requiredFields: string[]
  visibleFields: string[]
}

export type TemplateScreen = {
  functionName: string
  tabPageName: string | null
  fileName: string | null
  sequence: number | null
}

export type TemplateDefaults = {
  busCaseId: number
  busCaseCode: string | null
  busCaseDesc: string | null
  caseType: { caseTypeId: number | null; code: string | null; description: string | null }
  subType: { subTypeId: number; code: string | null; description: string | null } | null
  initialStatus: { caseStatusId: number | null; code: string | null }
  dataGroups: TemplateDataGroup[]
  fees: TemplateFee[]
  roles: TemplateRole[]
  screens: TemplateScreen[]
  showAddress: boolean
  showAsset: boolean
  raw: { defaultItems: any; dataDetails: any; roles: any; screens: any; requiredRoles: any }
}

/** ItemValue tokens whose input name is not just the camel-cased token. */
const INPUT_NAME_OVERRIDES: Record<string, string> = {
  LIST_VALUE_FLAG: 'list'
}

/** Help text marks a required detail with a leading "*". */
const REQUIRED_MARKER = /^\s*\*\s*/

const asList = (value: unknown): any[] => (Array.isArray(value) ? value : [])

/** The first argument that is neither null nor undefined, else null. */
const firstDefined = (...values: unknown[]): any => values.find(value => value !== null && value !== undefined) ?? null

/** 'YES_NO_FLAG' → 'yesNo'; an unknown token keeps its words, camel-cased. */
function toInputName (token: string): string {
  const override = INPUT_NAME_OVERRIDES[token]
  if (override) {
    return override
  }
  const words = token.replace(/_FLAG$/, '').toLowerCase().split('_').filter(Boolean)
  return words
    .map((word, index) => (index === 0 ? word : word.charAt(0).toUpperCase() + word.slice(1)))
    .join('')
}

/** Splits Public Access help text into its required marker and the text shown to users. */
function parseHelpText (help: string | null | undefined): { required: boolean; helpText: string | null } {
  if (typeof help !== 'string') {
    return { required: false, helpText: null }
  }
  const required = REQUIRED_MARKER.test(help)
  const text = help.replace(REQUIRED_MARKER, '').trim()
  return { required, helpText: text === '' ? null : text }
}

const nonEmptyStrings = (values: unknown): string[] =>
  asList(values).filter(value => typeof value === 'string' && value !== '')

/** Single-list options live in ListValues, multi-list options in MultiListValues. */
function listOptions (row: any): string[] {
  const singleListOptions = nonEmptyStrings(row.ListValues)
  if (singleListOptions.length > 0) {
    return singleListOptions
  }
  return nonEmptyStrings(row.MultiListValues)
}

function buildDetail (row: any): TemplateDetail {
  const { required: markedRequired, helpText } = parseHelpText(row.PAHelpQuestion)
  return {
    caseDataDetailId: row.CaseDataDetailId,
    code: row.DetailCode,
    description: row.DetailDesc,
    sequence: row.DetailSequence,
    inputs: asList(row.ItemValue).map(toInputName),
    listValues: listOptions(row),
    required: markedRequired || row.IntakeFlag === 'Y',
    helpText,
    defaultRate: firstDefined(row.DefaultRate, row.Rate),
    defaultQuantity: firstDefined(row.DefaultQuantity, row.Quantity),
    defaultValue: firstDefined(row.DefaultValue, row.Value),
    raw: row
  }
}

/**
 * Nests detail rows under the template's groups. Groups keep DataGroup order;
 * a detail whose group is not in DataGroup gets a group of its own at the end.
 */
function buildDataGroups (groups: any[], details: any[]): TemplateDataGroup[] {
  const byGroupId = new Map<number, TemplateDataGroup>()

  for (const group of groups) {
    byGroupId.set(group.CaseDataGroupId, {
      caseDataGroupId: group.CaseDataGroupId,
      code: group.GroupCode,
      description: group.GroupDesc,
      selection: 'none',
      details: []
    })
  }

  for (const row of details) {
    let group = byGroupId.get(row.CaseDataGroupId)
    if (!group) {
      group = {
        caseDataGroupId: row.CaseDataGroupId,
        code: row.GroupCode,
        description: row.GroupDesc,
        selection: 'none',
        details: []
      }
      byGroupId.set(row.CaseDataGroupId, group)
    }
    if (typeof row.GroupDetailFlag === 'string' && row.GroupDetailFlag !== '') {
      group.selection = row.GroupDetailFlag.toLowerCase()
    }
    group.details.push(buildDetail(row))
  }

  const dataGroups = [...byGroupId.values()]
  for (const group of dataGroups) {
    group.details.sort((left, right) => left.sequence - right.sequence)
  }
  return dataGroups
}

/** 'name|address' → ['name', 'address']; null → []. */
function splitPipeList (value: unknown): string[] {
  if (typeof value !== 'string') {
    return []
  }
  return value.split('|').map(item => item.trim()).filter(Boolean)
}

/**
 * Default roles in Sequence order, flagged when on the "Required People Roles"
 * list, followed by required roles that are not default roles.
 */
function buildRoles (defaultRoles: any[], requiredRoles: any[]): TemplateRole[] {
  const requiredRoleIds = new Set(requiredRoles.map(role => role.RoleId))
  const sortedDefaults = [...defaultRoles].sort((left, right) => (left.Sequence ?? 0) - (right.Sequence ?? 0))

  const roles: TemplateRole[] = sortedDefaults.map(role => ({
    roleId: role.RoleId,
    code: role.RoleCode ?? null,
    description: role.RoleDesc ?? null,
    sequence: role.Sequence ?? null,
    required: requiredRoleIds.has(role.RoleId),
    requiredFields: splitPipeList(role.RequiredFields),
    visibleFields: splitPipeList(role.PAFields)
  }))

  const defaultRoleIds = new Set(roles.map(role => role.roleId))
  for (const requiredRole of requiredRoles) {
    if (defaultRoleIds.has(requiredRole.RoleId)) {
      continue
    }
    defaultRoleIds.add(requiredRole.RoleId)
    roles.push({
      roleId: requiredRole.RoleId,
      code: null,
      description: null,
      sequence: null,
      required: true,
      requiredFields: [],
      visibleFields: []
    })
  }
  return roles
}

function buildScreen (row: any): TemplateScreen {
  return {
    functionName: row.FunctionName,
    tabPageName: typeof row.TabPageName === 'string' ? row.TabPageName.trim() : null,
    fileName: row.FileName ?? null,
    sequence: row.Sequence ?? null
  }
}

/** Public-access screen names (FunctionName) that mark a step, compared case-insensitively. */
const ADDRESS_SCREEN = 'case address'
const ASSET_SCREEN = 'case asset'

const hasScreenNamed = (screens: TemplateScreen[], screenName: string): boolean =>
  screens.some(screen => typeof screen.functionName === 'string' && screen.functionName.trim().toLowerCase() === screenName)

export function buildTemplateDefaults(busCaseId: number, responses: TemplateDefaultsResponses): TemplateDefaults {
  const raw = {
    defaultItems: responses.defaultItems?.Value ?? null,
    dataDetails: responses.dataDetails?.Value ?? null,
    roles: responses.roles?.Value ?? null,
    screens: responses.screens?.Value ?? null,
    requiredRoles: responses.requiredRoles?.Value ?? null
  }
  const caseObject = raw.defaultItems?.Object ?? {}
  const screenRows = asList(raw.screens)
  const roleRows = asList(raw.roles)
  const screens = screenRows.map(buildScreen)

  let subType: TemplateDefaults['subType'] = null
  if (caseObject.SubTypeId !== null && caseObject.SubTypeId !== undefined) {
    subType = { subTypeId: caseObject.SubTypeId, code: caseObject.SubType ?? null, description: caseObject.SubTypeDesc ?? null }
  }

  return {
    busCaseId,
    // GetDefaultItems leaves BusCaseCode/BusCaseDesc null, so they come from the screen and role rows.
    busCaseCode: firstDefined(screenRows[0]?.BusCaseCode, roleRows[0]?.BusCaseCode),
    busCaseDesc: firstDefined(screenRows[0]?.BusCaseDesc),
    caseType: {
      caseTypeId: caseObject.CaseTypeId ?? null,
      code: caseObject.CaseType ?? null,
      description: caseObject.CaseTypeDesc ?? null
    },
    subType,
    initialStatus: { caseStatusId: caseObject.CaseStatusId ?? null, code: caseObject.StatusCode ?? null },
    dataGroups: buildDataGroups(asList(raw.defaultItems?.DataGroup), asList(raw.dataDetails)),
    fees: asList(raw.defaultItems?.Fee).map(fee => ({
      feeSetupId: fee.FeeSetupId,
      feeTypeId: fee.FeeTypeId ?? null,
      code: fee.FeeCode,
      description: fee.FeeDesc
    })),
    roles: buildRoles(roleRows, asList(raw.requiredRoles)),
    screens,
    showAddress: hasScreenNamed(screens, ADDRESS_SCREEN),
    showAsset: hasScreenNamed(screens, ASSET_SCREEN),
    raw
  }
}
