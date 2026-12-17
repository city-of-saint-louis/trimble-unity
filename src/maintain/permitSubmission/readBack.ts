import type { IntakePayload } from './intakePayload'
import type { DocumentState, SubmissionIssue } from './types'

export type ReadBackExpected = { payload: IntakePayload; documents: DocumentState[] }

export type ReadBackActual = {
  addresses: any[]
  people: any[]
  /** Null when the detail rows could not be read for this case. */
  detailRows: any[] | null
  documents: any[]
}

/** The Permit columns that hold a detail's entered values. */
const DETAIL_VALUE_FIELDS = [
  'TextValue',
  'NumberValue',
  'CurrencyValue',
  'DateValue',
  'DateCountValue',
  'YesNoValue',
  'CommentValue',
  'ListValue',
  'MultiListValue',
  'Value'
]

const isBlank = (value: unknown): boolean =>
  value === undefined || value === null || (typeof value === 'string' && value.trim() === '')

/** 'Y', 'yes', true and their negatives (case-insensitive) become 'Y' or 'N'; anything else is null. */
function normalizeYesNo(value: unknown): 'Y' | 'N' | null {
  if (value === true) {
    return 'Y'
  }
  if (value === false) {
    return 'N'
  }
  if (typeof value !== 'string') {
    return null
  }
  const word = value.trim().toLowerCase()
  if (word === 'y' || word === 'yes') {
    return 'Y'
  }
  if (word === 'n' || word === 'no') {
    return 'N'
  }
  return null
}

/**
 * The calendar day of a date value as YYYY-MM-DD, or null when it is unreadable.
 * A string that starts with an ISO date keeps that day as written (so a zone-less time such as
 * 2026-01-05T00:00:00 is never shifted by the machine's offset); any other string that Date.parse
 * reads is reduced to its UTC day.
 */
function calendarDay(value: unknown): string | null {
  if (typeof value !== 'string') {
    return null
  }
  const isoDay = /^\s*(\d{4}-\d{2}-\d{2})/.exec(value)
  if (isoDay !== null) {
    return isoDay[1]
  }
  const time = Date.parse(value)
  if (Number.isNaN(time)) {
    return null
  }
  return new Date(time).toISOString().slice(0, 10)
}

const isNumeric = (value: unknown): boolean =>
  (typeof value === 'number' && Number.isFinite(value)) ||
  (typeof value === 'string' && value.trim() !== '' && Number.isFinite(Number(value)))

/**
 * True when the saved value means the same as the sent one. Numbers compare numerically (so 5 and
 * '5.00' match), dates by calendar day, yes/no as Y/N, and other text trimmed but case-sensitive.
 */
function sameValue(field: string, sent: unknown, saved: unknown): boolean {
  if (isBlank(saved)) {
    return false
  }
  if (field === 'YesNoValue') {
    const sentAnswer = normalizeYesNo(sent)
    return sentAnswer !== null && sentAnswer === normalizeYesNo(saved)
  }
  if (field === 'DateValue') {
    const sentDay = calendarDay(sent)
    return sentDay !== null && sentDay === calendarDay(saved)
  }
  if (isNumeric(sent) && isNumeric(saved)) {
    return Number(sent) === Number(saved)
  }
  return String(sent).trim() === String(saved).trim()
}

const notSaved = (
  dataSet: NonNullable<SubmissionIssue['dataSet']>,
  message: string,
  index?: number
): SubmissionIssue => ({
  section: 'verification',
  dataSet,
  index,
  code: 'NOT_SAVED',
  severity: 'error',
  message
})

function compareCount(
  dataSet: 'addresses' | 'people',
  sentCount: number,
  saved: any[]
): SubmissionIssue[] {
  if (saved.length >= sentCount) {
    return []
  }
  return [notSaved(dataSet, `Sent ${sentCount} ${dataSet} but Permit holds ${saved.length}.`)]
}

function compareRoles(sentPeople: Array<Record<string, any>>, savedPeople: any[]): SubmissionIssue[] {
  const savedRoleIds = new Set<number>()
  for (const person of savedPeople) {
    if (person?.RoleId !== undefined) {
      savedRoleIds.add(Number(person.RoleId))
    }
    for (const role of Array.isArray(person?.Roles) ? person.Roles : []) {
      savedRoleIds.add(Number(role?.RoleId))
    }
  }

  const issues: SubmissionIssue[] = []
  for (const [index, person] of sentPeople.entries()) {
    for (const role of Array.isArray(person.Roles) ? person.Roles : []) {
      if (!savedRoleIds.has(Number(role.RoleId))) {
        issues.push(notSaved('people', `Person ${index} was sent with role ${role.RoleId}, which Permit does not show.`, index))
      }
    }
  }
  return issues
}

function compareDetails(sentRows: Array<Record<string, any>>, savedRows: any[]): SubmissionIssue[] {
  const issues: SubmissionIssue[] = []
  for (const sentRow of sentRows) {
    const sentFields = DETAIL_VALUE_FIELDS.filter(field => !isBlank(sentRow[field]))
    if (sentFields.length === 0) {
      continue
    }
    const savedRow = savedRows.find(row => row?.DetailCode === sentRow.DetailCode)
    if (savedRow === undefined) {
      issues.push({ ...notSaved('dataDetails', `Detail ${sentRow.DetailCode} is not saved on the case.`), field: sentRow.DetailCode })
      continue
    }
    for (const field of sentFields) {
      if (!sameValue(field, sentRow[field], savedRow[field])) {
        issues.push({
          ...notSaved('dataDetails', `Detail ${sentRow.DetailCode} ${field} was saved with a different value.`),
          field: sentRow.DetailCode
        })
      }
    }
  }
  return issues
}

function compareDocuments(documents: DocumentState[], savedFiles: any[]): SubmissionIssue[] {
  const issues: SubmissionIssue[] = []
  for (const document of documents) {
    if (document.uploadState !== 'ok' || document.caRelDocId === null) {
      continue
    }
    const savedFile = savedFiles.find(file => Number(file?.reldocsId) === document.caRelDocId)
    if (savedFile === undefined) {
      issues.push(notSaved('documents', `Document ${document.index} is not attached to the case.`, document.index))
      continue
    }
    if (document.labelState === 'ok' && savedFile.LabelText !== document.labelText) {
      issues.push(notSaved('documents', `Document ${document.index} is attached without its label.`, document.index))
    }
  }
  return issues
}

/** Compares what was sent (and uploaded) with what Permit now holds for the case. */
export function compareReadBack(expected: ReadBackExpected, actual: ReadBackActual): SubmissionIssue[] {
  const { payload, documents } = expected
  const issues: SubmissionIssue[] = [
    ...compareCount('addresses', payload.CaseAddresses.length, actual.addresses),
    ...compareCount('people', payload.CasePeoples.length, actual.people),
    ...compareRoles(payload.CasePeoples, actual.people)
  ]

  if (actual.detailRows === null) {
    issues.push({
      section: 'verification',
      dataSet: 'dataDetails',
      code: 'DETAILS_NOT_VERIFIED',
      severity: 'warning',
      message: 'The data details could not be read back for this case, so they were not verified.'
    })
  } else {
    issues.push(...compareDetails(payload.CaseDataDetails, actual.detailRows))
  }

  issues.push(...compareDocuments(documents, actual.documents))
  return issues
}
