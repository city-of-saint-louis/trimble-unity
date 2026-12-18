import type { TemplateDataGroup, TemplateDefaults, TemplateDetail, TemplateRole } from '../permitTemplateDefaults'
import type { PermitAddressInput, PermitPersonInput, PermitSubmission } from './types'

export type IntakePayload = {
  CaseObject: Record<string, unknown>
  CaseAddresses: Array<Record<string, unknown>>
  CasePeoples: Array<Record<string, unknown>>
  CaseDataGroups: Array<Record<string, unknown>>
  CaseDataDetails: Array<Record<string, unknown>>
}

/** Login and created/modified stamp fields are never sent back to Permit. */
const STAMP_FIELDS = /Login|^CreatedBy$|^ModifiedBy$|^DateCreated$|^DateModified$/

const ADDRESS_FIELDS: Record<keyof PermitAddressInput, string> = {
  assetId: 'AssetId',
  assetType: 'AssetType',
  featureAssetId: 'FeatureAssetId',
  featureClass: 'FeatureClass',
  streetNumber: 'StreetNumber',
  streetName: 'StreetName',
  streetType: 'StreetType',
  streetDirection: 'StreetDirection',
  suite: 'Suite',
  city: 'CityName',
  state: 'StateCode',
  zip: 'ZipCode',
  crossStreet: 'CrossStreet'
}

const PERSON_FIELDS: Record<Exclude<keyof PermitPersonInput, 'role'>, string> = {
  name: 'Name',
  company: 'CompanyName',
  address: 'Address',
  city: 'CityName',
  state: 'StateCode',
  zip: 'ZipCode',
  email: 'Email',
  phone: 'PhoneWork',
  mobile: 'PhoneMobile',
  comment: 'CommentText'
}

const INPUT_FIELDS: Record<string, string> = {
  text: 'TextValue',
  number: 'NumberValue',
  currency: 'CurrencyValue',
  date: 'DateValue',
  dateCount: 'DateCountValue',
  yesNo: 'YesNoValue',
  comment: 'CommentValue',
  list: 'ListValue',
  multiList: 'MultiListValue',
  value: 'Value'
}

const isInputMap = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const isBlank = (value: unknown): boolean =>
  value === undefined || value === null || (typeof value === 'string' && value.trim() === '') ||
  (Array.isArray(value) && value.length === 0)

function mapFields(source: Record<string, unknown>, fieldNames: Record<string, string>): Record<string, unknown> {
  const mapped: Record<string, unknown> = {}
  for (const [inputName, permitName] of Object.entries(fieldNames)) {
    const value = source[inputName]
    if (value !== undefined && value !== null) {
      mapped[permitName] = value
    }
  }
  return mapped
}

function resolveRole(role: string | number, roles: TemplateRole[]): { RoleId: number; RoleCode: string | null } | null {
  const match = roles.find(item => item.roleId === role || item.code === role)
  if (!match) {
    return null
  }
  return { RoleId: match.roleId, RoleCode: match.code }
}

/** One value per input name: an object is used as given, a plain value goes to a one-input detail. */
function inputValuesOf(detail: TemplateDetail, value: unknown): Record<string, unknown> {
  if (isInputMap(value)) {
    return value
  }
  if (detail.inputs.length === 1) {
    return { [detail.inputs[0]]: value }
  }
  return {}
}

function toPermitValue(inputName: string, value: unknown): unknown {
  if (inputName === 'yesNo' && typeof value === 'boolean') {
    return value ? 'Y' : 'N'
  }
  return value
}

/** The template's full row for a detail, minus stamps, with the submitted values merged in. */
function buildDetailRow(detail: TemplateDetail, submittedValue: unknown): Record<string, unknown> {
  const row: Record<string, unknown> = {}
  for (const [key, rowValue] of Object.entries(detail.raw ?? {})) {
    if (!STAMP_FIELDS.test(key)) {
      row[key] = rowValue
    }
  }
  for (const [inputName, value] of Object.entries(inputValuesOf(detail, submittedValue))) {
    const fieldName = INPUT_FIELDS[inputName]
    if (fieldName !== undefined && !isBlank(value)) {
      row[fieldName] = toPermitValue(inputName, value)
    }
  }
  return row
}

const detailHasValue = (detail: TemplateDetail, submittedValue: unknown): boolean =>
  Object.values(inputValuesOf(detail, submittedValue)).some(value => !isBlank(value))

/** Every row of the group, or for a radio group only the chosen row (none when nothing is chosen). */
function detailsToSend(group: TemplateDataGroup, submitted: Record<string, unknown>): TemplateDetail[] {
  if (group.selection !== 'radio') {
    return group.details
  }
  return group.details.filter(detail => detailHasValue(detail, submitted[detail.code]))
}

/** Builds the CreateFromIntake body from a validated submission and its template. */
export function buildIntakePayload(submission: PermitSubmission, template: TemplateDefaults): IntakePayload {
  const submitted = submission.dataDetails ?? {}

  const CaseDataGroups: IntakePayload['CaseDataGroups'] = []
  const CaseDataDetails: IntakePayload['CaseDataDetails'] = []
  for (const group of template.dataGroups) {
    const details = detailsToSend(group, submitted)
    if (details.length === 0) {
      continue
    }
    CaseDataGroups.push({ CaseDataGroupId: group.caseDataGroupId, GroupCode: group.code, GroupDesc: group.description })
    for (const detail of details) {
      CaseDataDetails.push(buildDetailRow(detail, submitted[detail.code]))
    }
  }

  const CaseAddresses = (submission.addresses ?? []).map((address, index) => {
    const mapped = mapFields(address as Record<string, unknown>, ADDRESS_FIELDS)
    // The feature fields usually hold the same values as the asset fields, so they default to them.
    if (isBlank(address.featureAssetId) && !isBlank(address.assetId)) {
      mapped.FeatureAssetId = address.assetId
    }
    if (isBlank(address.featureClass) && !isBlank(address.assetType)) {
      mapped.FeatureClass = address.assetType
    }
    if (index === 0) {
      mapped.MasterFlag = 'Y'
    }
    return mapped
  })

  const CasePeoples = (submission.people ?? []).map(person => {
    const resolved = resolveRole(person.role, template.roles)
    return {
      ...mapFields(person as Record<string, unknown>, PERSON_FIELDS),
      Roles: resolved ? [resolved] : []
    }
  })

  return {
    CaseObject: {
      BusCaseId: submission.busCaseId,
      CaseTypeId: template.caseType.caseTypeId,
      SubTypeId: template.subType?.subTypeId,
      CaseStatusId: template.initialStatus.caseStatusId,
      CaseName: submission.caseName,
      Location: submission.location
    },
    CaseAddresses,
    CasePeoples,
    CaseDataGroups,
    CaseDataDetails
  }
}
