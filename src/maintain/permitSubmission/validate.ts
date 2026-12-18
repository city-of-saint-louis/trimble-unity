import type { TemplateDataGroup, TemplateDefaults, TemplateDetail, TemplateRole } from '../permitTemplateDefaults'
import type { PermitAddressInput, PermitPersonInput, PermitSubmission, SubmissionIssue } from './types'

export type ValidationRules = {
  template: TemplateDefaults
  documentLabels: Array<{ labelText: string; required: boolean }>
  /** Lower-case extensions without the dot. An empty list skips the file type check. */
  allowedExtensions: string[]
  /** Byte size of each submitted document, by index. */
  documentSizes: number[]
}

/** Person-field tokens in a role's required fields, mapped to the person property they name. */
const PERSON_FIELD_TOKENS: Record<string, keyof PermitPersonInput> = {
  name: 'name',
  address: 'address',
  city: 'city',
  state: 'state',
  zip: 'zip',
  email: 'email',
  phone: 'phone'
}

type ValidationIssueFields = Omit<SubmissionIssue, 'section' | 'severity'> & { severity?: SubmissionIssue['severity'] }

const issue = (fields: ValidationIssueFields): SubmissionIssue => ({
  section: 'validation',
  severity: 'error',
  ...fields
})

const isBlank = (value: unknown): boolean =>
  value === undefined || value === null || (typeof value === 'string' && value.trim() === '')

const isInputMap = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/** An input has a value unless it is blank or an empty list. */
const hasInputValue = (value: unknown): boolean => {
  if (Array.isArray(value)) {
    return value.length > 0
  }
  return !isBlank(value)
}

/** Why a value does not suit its input type, or null when it does. */
function inputValueProblem(inputName: string, value: unknown, detail: TemplateDetail): string | null {
  const { listValues } = detail
  switch (inputName) {
    case 'number':
    case 'currency':
      return typeof value === 'number' && Number.isFinite(value) ? null : 'a finite number'
    case 'date':
      return typeof value === 'string' && !Number.isNaN(Date.parse(value)) ? null : 'a date string'
    case 'yesNo':
      return [true, false, 'Y', 'N'].includes(value as any) ? null : 'true, false, "Y" or "N"'
    case 'list':
      if (typeof value !== 'string') {
        return 'one of the detail\'s list values'
      }
      return listValues.length === 0 || listValues.includes(value) ? null : `one of: ${listValues.join(', ')}`
    case 'multiList':
      if (!Array.isArray(value) || value.some(item => typeof item !== 'string')) {
        return 'an array of the detail\'s list values'
      }
      return value.every(item => listValues.length === 0 || listValues.includes(item))
        ? null
        : `an array of: ${listValues.join(', ')}`
    default:
      return null
  }
}

/** Splits a submitted value into one value per input; null means the shape does not fit. */
function toInputValues(detail: TemplateDetail, value: unknown): Record<string, unknown> | null {
  if (isInputMap(value)) {
    return value
  }
  if (detail.inputs.length === 1) {
    return { [detail.inputs[0]]: value }
  }
  return null
}

function validateDetailValue(code: string, detail: TemplateDetail, value: unknown): SubmissionIssue[] {
  const issues: SubmissionIssue[] = []
  const inputValues = toInputValues(detail, value)

  if (inputValues === null) {
    issues.push(issue({
      dataSet: 'dataDetails',
      field: code,
      code: 'INVALID_DETAIL_VALUE',
      message: `Detail ${code} has several inputs (${detail.inputs.join(', ')}), so give an object keyed by input name.`
    }))
    return issues
  }

  for (const [inputName, inputValue] of Object.entries(inputValues)) {
    if (!detail.inputs.includes(inputName)) {
      issues.push(issue({
        dataSet: 'dataDetails',
        field: code,
        code: 'INVALID_DETAIL_VALUE',
        message: `Detail ${code} has no input "${inputName}"; its inputs are ${detail.inputs.join(', ')}.`
      }))
      continue
    }
    if (!hasInputValue(inputValue)) {
      continue
    }
    const problem = inputValueProblem(inputName, inputValue, detail)
    if (problem !== null) {
      issues.push(issue({
        dataSet: 'dataDetails',
        field: code,
        code: 'INVALID_DETAIL_VALUE',
        message: `Detail ${code}, input "${inputName}" must be ${problem}.`
      }))
    }
  }
  return issues
}

function missingRequiredInputs(detail: TemplateDetail, value: unknown): string[] {
  const inputValues = toInputValues(detail, value) ?? {}
  return detail.inputs.filter(inputName => inputName !== 'comment' && !hasInputValue(inputValues[inputName]))
}

function detailHasValue(detail: TemplateDetail, value: unknown): boolean {
  const inputValues = toInputValues(detail, value) ?? {}
  return Object.values(inputValues).some(hasInputValue)
}

function validateDataDetails(submission: PermitSubmission, groups: TemplateDataGroup[]): SubmissionIssue[] {
  const issues: SubmissionIssue[] = []
  const submitted = submission.dataDetails ?? {}
  const detailsByCode = new Map<string, TemplateDetail>()
  for (const group of groups) {
    for (const detail of group.details) {
      detailsByCode.set(detail.code, detail)
    }
  }

  for (const [code, value] of Object.entries(submitted)) {
    const detail = detailsByCode.get(code)
    if (!detail) {
      issues.push(issue({
        dataSet: 'dataDetails',
        field: code,
        code: 'UNKNOWN_DETAIL',
        message: `The template has no data detail "${code}".`
      }))
      continue
    }
    issues.push(...validateDetailValue(code, detail, value))
  }

  for (const detail of detailsByCode.values()) {
    if (!detail.required) {
      continue
    }
    const missingInputs = missingRequiredInputs(detail, submitted[detail.code])
    if (missingInputs.length > 0) {
      issues.push(issue({
        dataSet: 'dataDetails',
        field: detail.code,
        code: 'REQUIRED_DETAIL_MISSING',
        message: `Detail ${detail.code} is required; missing: ${missingInputs.join(', ')}.`
      }))
    }
  }

  for (const group of groups) {
    if (group.selection !== 'radio') {
      continue
    }
    const chosenCodes = group.details
      .filter(detail => detailHasValue(detail, submitted[detail.code]))
      .map(detail => detail.code)
    if (chosenCodes.length > 1) {
      issues.push(issue({
        dataSet: 'dataDetails',
        field: group.code,
        code: 'RADIO_GROUP_MULTIPLE',
        message: `Group ${group.code} allows one detail, but ${chosenCodes.join(', ')} have values.`
      }))
    }
  }
  return issues
}

function validateDocuments(submission: PermitSubmission, rules: ValidationRules): SubmissionIssue[] {
  const issues: SubmissionIssue[] = []
  const documents = submission.documents ?? []
  const knownLabels = new Set(rules.documentLabels.map(label => label.labelText))

  documents.forEach((document, index) => {
    if (!knownLabels.has(document.label)) {
      issues.push(issue({
        dataSet: 'documents',
        index,
        field: 'label',
        code: 'UNKNOWN_DOCUMENT_LABEL',
        message: `"${document.label}" is not a document label on this template.`
      }))
    }

    const extension = document.fileName.includes('.') ? document.fileName.split('.').pop()!.toLowerCase() : ''
    if (rules.allowedExtensions.length > 0 && !rules.allowedExtensions.includes(extension)) {
      issues.push(issue({
        dataSet: 'documents',
        index,
        field: 'fileName',
        code: 'FILE_TYPE_NOT_ALLOWED',
        message: `The file type ".${extension}" is not permitted.`
      }))
    }

    if (rules.documentSizes[index] === 0) {
      issues.push(issue({
        dataSet: 'documents',
        index,
        field: 'content',
        code: 'EMPTY_FILE',
        message: `Document ${index} is empty.`
      }))
    }
  })

  for (const label of rules.documentLabels) {
    if (label.required && !documents.some(document => document.label === label.labelText)) {
      issues.push(issue({
        dataSet: 'documents',
        field: label.labelText,
        code: 'REQUIRED_DOCUMENT_MISSING',
        message: `A document labelled "${label.labelText}" is required.`
      }))
    }
  }
  return issues
}

function findRole(roles: TemplateRole[], role: string | number): TemplateRole | undefined {
  if (typeof role === 'number') {
    return roles.find(candidate => candidate.roleId === role)
  }
  return roles.find(candidate => candidate.code === role)
}

function validatePeople(submission: PermitSubmission, roles: TemplateRole[]): SubmissionIssue[] {
  const issues: SubmissionIssue[] = []
  const people = submission.people ?? []
  const coveredRoleIds = new Set<number>()
  const warnedTokens = new Set<string>()

  people.forEach((person, index) => {
    const role = findRole(roles, person.role)
    if (!role) {
      issues.push(issue({
        dataSet: 'people',
        index,
        field: 'role',
        code: 'UNKNOWN_ROLE',
        message: `Role "${person.role}" is not a role on this template.`
      }))
      return
    }
    coveredRoleIds.add(role.roleId)

    for (const token of role.requiredFields) {
      const personField = PERSON_FIELD_TOKENS[token]
      if (!personField) {
        // A new admin option must not block every submission, so this only warns, once per role and token.
        const warnedKey = `${role.roleId}:${token}`
        if (!warnedTokens.has(warnedKey)) {
          warnedTokens.add(warnedKey)
          issues.push(issue({
            dataSet: 'people',
            index,
            field: token,
            severity: 'warning',
            code: 'UNKNOWN_REQUIRED_FIELD',
            message: `Role ${role.code ?? role.roleId} requires "${token}", which this SDK cannot check.`
          }))
        }
        continue
      }
      if (isBlank(person[personField])) {
        issues.push(issue({
          dataSet: 'people',
          index,
          field: token,
          code: 'REQUIRED_PERSON_FIELD_MISSING',
          message: `Person ${index} (role ${role.code ?? role.roleId}) needs "${token}".`
        }))
      }
    }
  })

  for (const role of roles) {
    if (role.required && !coveredRoleIds.has(role.roleId)) {
      issues.push(issue({
        dataSet: 'people',
        field: role.code ?? String(role.roleId),
        code: 'REQUIRED_ROLE_MISSING',
        message: `At least one person with role ${role.code ?? role.roleId} is required.`
      }))
    }
  }
  return issues
}

function validateAddresses(submission: PermitSubmission, showAddress: boolean): SubmissionIssue[] {
  const issues: SubmissionIssue[] = []
  const addresses: PermitAddressInput[] = submission.addresses ?? []

  if (showAddress && addresses.length === 0) {
    issues.push(issue({
      dataSet: 'addresses',
      code: 'ADDRESS_REQUIRED',
      message: 'This template shows the address step, so at least one address is required.'
    }))
  }

  addresses.forEach((address, index) => {
    const hasAssetId = !isBlank(address.assetId)
    const hasAssetType = !isBlank(address.assetType)

    // An asset identifies the location on its own, so street fields become optional.
    if (hasAssetId && hasAssetType) {
      return
    }
    if (hasAssetId) {
      issues.push(issue({
        dataSet: 'addresses',
        index,
        field: 'assetType',
        code: 'ADDRESS_INCOMPLETE',
        message: `Address ${index} has an assetId but no assetType.`
      }))
      return
    }
    if (hasAssetType) {
      issues.push(issue({
        dataSet: 'addresses',
        index,
        field: 'assetId',
        code: 'ADDRESS_INCOMPLETE',
        message: `Address ${index} has an assetType but no assetId.`
      }))
      return
    }

    if (isBlank(address.streetName)) {
      issues.push(issue({
        dataSet: 'addresses',
        index,
        field: 'streetName',
        code: 'ADDRESS_INCOMPLETE',
        message: `Address ${index} needs an assetId and assetType, or a streetName.`
      }))
    }
    if (isBlank(address.streetNumber) && isBlank(address.crossStreet)) {
      issues.push(issue({
        dataSet: 'addresses',
        index,
        field: 'streetNumber',
        code: 'ADDRESS_INCOMPLETE',
        message: `Address ${index} needs a streetNumber or a crossStreet.`
      }))
    }
  })
  return issues
}

/** Checks a submission against its template's rules. Pure; warnings are returned but do not block. */
export function validateSubmission(submission: PermitSubmission, rules: ValidationRules): SubmissionIssue[] {
  const { template } = rules
  return [
    ...validateDataDetails(submission, template.dataGroups),
    ...validateDocuments(submission, rules),
    ...validatePeople(submission, template.roles),
    ...validateAddresses(submission, template.showAddress)
  ]
}
