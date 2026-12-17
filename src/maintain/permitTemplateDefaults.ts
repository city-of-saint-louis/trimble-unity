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

export function buildTemplateDefaults(busCaseId: number, responses: TemplateDefaultsResponses): TemplateDefaults {
  const raw = {
    defaultItems: responses.defaultItems?.Value ?? null,
    dataDetails: responses.dataDetails?.Value ?? null,
    roles: responses.roles?.Value ?? null,
    screens: responses.screens?.Value ?? null,
    requiredRoles: responses.requiredRoles?.Value ?? null
  }

  return {
    busCaseId,
    busCaseCode: null,
    busCaseDesc: null,
    caseType: { caseTypeId: null, code: null, description: null },
    subType: null,
    initialStatus: { caseStatusId: null, code: null },
    dataGroups: [],
    fees: [],
    roles: [],
    screens: [],
    showAddress: false,
    showAsset: false,
    raw
  }
}
