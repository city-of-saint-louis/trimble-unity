/**
 * Looks for a case an earlier, unanswered attempt may have made, and finishes a case that exists.
 */

import type { TemplateDefaults } from '../permitTemplateDefaults'
import type { MaintainRequest } from '../requestTypes'
import { LOCK_STALE_MS } from './cache'
import { TEMPLATE_DEFAULTS_CALL } from './createCase'
import { documentsStep } from './documents'
import { permitMessageOf, tagCall } from './errors'
import { buildIntakePayload } from './intakePayload'
import { finalStatusOf, saveStatus } from './status'
import type { SubmissionTransport } from './transport'
import type { PermitSubmission, SubmissionIssue, SubmissionStatusFile } from './types'
import { readBackStep } from './verifyCase'

const SEARCH_CALL = 'Pll/CaseObject/Search'
const BY_IDS_CALL = 'Pll/CaseObject/ByIds'
/** A case created up to this long (5 minutes) before the attempt started still matches, to allow for clock skew. */
const DUPLICATE_CLOCK_SKEW_MS = 300000

type EarlierCaseCheck =
  | { outcome: 'adopt'; caObjectId: number; caseNumber: string | null }
  | { outcome: 'none' }
  | { outcome: 'ambiguous'; issue: SubmissionIssue }
  | { outcome: 'failed'; issue: SubmissionIssue }

/**
 * The CaObjectIds in a Search reply, accepting numeric strings, or null when the reply cannot be
 * read: a Value that is not an array, or any id that is not a positive integer.
 */
function caseIdsOf(searchResponse: any): number[] | null {
  const value = searchResponse?.Value
  if (!Array.isArray(value)) {
    return null
  }
  const caObjectIds: number[] = []
  for (const id of value) {
    const isNumericString = typeof id === 'string' && /^\d+$/.test(id.trim())
    if (typeof id !== 'number' && !isNumericString) {
      return null
    }
    const caObjectId = Number(id)
    if (!Number.isSafeInteger(caObjectId) || caObjectId <= 0) {
      return null
    }
    caObjectIds.push(caObjectId)
  }
  return caObjectIds
}

/**
 * The time of a date-time string that names its zone (Z or an offset), or NaN.
 * A zone-less time could be the Permit server's local time, so it is treated as unreadable
 * rather than read in this machine's zone.
 */
function zonedTimeOf(dateTime: unknown): number {
  if (typeof dateTime !== 'string' || !/(Z|[+-]\d{2}:?\d{2})$/i.test(dateTime.trim())) {
    return NaN
  }
  return Date.parse(dateTime)
}

const ambiguousCase = (message: string, call?: string, permitMessage?: string): EarlierCaseCheck => ({
  outcome: 'ambiguous',
  issue: { section: 'case', dataSet: 'case', code: 'DUPLICATE_AMBIGUOUS', severity: 'error', message, call, permitMessage }
})

/** The check could not run, which says nothing about whether the case exists; it can be tried again. */
const checkFailed = (message: string, call?: string, permitMessage?: string): EarlierCaseCheck => ({
  outcome: 'failed',
  issue: { section: 'case', dataSet: 'case', code: 'DUPLICATE_CHECK_FAILED', severity: 'error', message, call, permitMessage }
})

/**
 * After an unknown create, looks for the case the earlier attempt may have made.
 * Search's CaseName filter matches partially and it has no BusCaseId filter, so it is only a first
 * pass: a ByIds row is adopted only when it is the one possible match and matches the name
 * (trimmed, any case), has the same BusCaseId and was created no earlier than the attempt's start
 * less the clock-skew allowance. A row whose name contains the caseName, or that lacks a BusCaseId,
 * is a possible match too, which makes the result ambiguous.
 * If either call fails, or its reply cannot be read, the check could not run: the outcome is
 * `failed` and the case is never sent blind. Only a result that cannot be told apart is ambiguous.
 */
async function findEarlierCase(
  request: MaintainRequest,
  submission: PermitSubmission,
  attemptStartedAt: string | null
): Promise<EarlierCaseCheck> {
  const { caseName, busCaseId } = submission
  if (typeof caseName !== 'string' || caseName.trim() === '') {
    return ambiguousCase('The submission has no caseName, so a case made by the earlier attempt cannot be matched.')
  }
  const attemptStartTime = Date.parse(attemptStartedAt ?? '')
  if (Number.isNaN(attemptStartTime)) {
    return ambiguousCase('The earlier attempt has no start time, so a case made by it cannot be matched.')
  }

  let caseRows: any[]
  try {
    // Trimmed, because Permit may store the name trimmed and Search would then miss the padded one.
    const searchResponse = await tagCall(SEARCH_CALL, request(SEARCH_CALL, { CaseName: caseName.trim() }))
    const caObjectIds = caseIdsOf(searchResponse)
    if (caObjectIds === null) {
      return checkFailed(`The duplicate check could not read the ${SEARCH_CALL} reply, so the case was not sent again.`, SEARCH_CALL)
    }
    if (caObjectIds.length === 0) {
      return { outcome: 'none' }
    }
    const byIdsResponse = await tagCall(BY_IDS_CALL, request(BY_IDS_CALL, { CaObjectIds: caObjectIds }))
    if (!Array.isArray(byIdsResponse?.Value) || byIdsResponse.Value.length < caObjectIds.length) {
      return checkFailed(
        `${BY_IDS_CALL} did not return every case ${SEARCH_CALL} found, so the duplicate check could not run and the case was not sent again.`,
        BY_IDS_CALL
      )
    }
    caseRows = byIdsResponse.Value
  } catch (failure: any) {
    const call: string | undefined = failure?.call
    return checkFailed(
      `The duplicate check could not run${call ? ` (${call})` : ''}, so the case was not sent again.`,
      call,
      permitMessageOf(failure?.error ?? failure)
    )
  }

  const earliestTime = attemptStartTime - DUPLICATE_CLOCK_SKEW_MS
  const possibleMatches = caseRows.filter(row => isPossibleEarlierCase(row, caseName, busCaseId, earliestTime))
  if (possibleMatches.length === 0) {
    return { outcome: 'none' }
  }
  const [match] = possibleMatches
  if (possibleMatches.length > 1 || !isClearMatch(match, caseName)) {
    return ambiguousCase(
      `${possibleMatches.length} case(s) named like "${caseName}" may have been made by the earlier attempt, so a person must check.`,
      BY_IDS_CALL
    )
  }
  return { outcome: 'adopt', caObjectId: match.CaObjectId, caseNumber: match.CaseNumber ?? null }
}

/** Names compare trimmed and case-insensitively, in case Permit trims or recases what it stores. */
const comparableName = (name: unknown): string | null => (typeof name === 'string' ? name.trim().toLowerCase() : null)

const hasBusCaseId = (row: any): boolean => row?.BusCaseId !== undefined && row?.BusCaseId !== null && row?.BusCaseId !== ''

/**
 * A row the earlier attempt may have made: its name equals or contains the caseName (or is
 * missing), its BusCaseId is the same (or is missing), and it was created inside the window
 * (or its DateCreated cannot be read). Anything in doubt counts, so it is never sent again blind.
 */
function isPossibleEarlierCase(row: any, caseName: string, busCaseId: number, earliestTime: number): boolean {
  const wantedName = comparableName(caseName) ?? ''
  const rowName = comparableName(row?.CaseName)
  if (rowName !== null && !rowName.includes(wantedName)) {
    return false
  }
  if (hasBusCaseId(row) && Number(row.BusCaseId) !== busCaseId) {
    return false
  }
  const createdTime = zonedTimeOf(row?.DateCreated)
  return Number.isNaN(createdTime) || createdTime >= earliestTime
}

/** Only a row with nothing in doubt is adopted: the same name, a BusCaseId, a CaObjectId and a zoned DateCreated. */
function isClearMatch(row: any, caseName: string): boolean {
  return (
    comparableName(row?.CaseName) === comparableName(caseName) &&
    hasBusCaseId(row) &&
    typeof row?.CaObjectId === 'number' &&
    !Number.isNaN(zonedTimeOf(row?.DateCreated))
  )
}

/**
 * Finishes a case that already exists: documents not yet ok, then read-back.
 * Read-back compares with the intake payload, so the template is loaded again first.
 */
export async function continueCreatedCase(
  transport: SubmissionTransport,
  folder: string,
  statusFile: SubmissionStatusFile,
  submission: PermitSubmission
): Promise<void> {
  statusFile.issues = statusFile.issues.filter(item => item.section !== 'template')
  await documentsStep(transport, folder, statusFile, submission)

  let template: TemplateDefaults
  try {
    template = await transport.getTemplateDefaults(submission.busCaseId)
  } catch (error) {
    const templateIssue: SubmissionIssue = {
      section: 'template',
      code: 'TEMPLATE_LOAD_FAILED',
      severity: 'error',
      message: `Could not load the template (${TEMPLATE_DEFAULTS_CALL}), so the case was not read back.`,
      call: TEMPLATE_DEFAULTS_CALL,
      permitMessage: permitMessageOf(error)
    }
    statusFile.issues = [...statusFile.issues, templateIssue]
    let status: SubmissionStatusFile['status'] = 'partial'
    if (finalStatusOf(statusFile) === 'needsReview') {
      status = 'needsReview'
    }
    await saveStatus(folder, statusFile, status, statusFile.issues)
    return
  }
  await readBackStep(transport.request, folder, statusFile, buildIntakePayload(submission, template))
}

const DUPLICATE_CHECK_CODES = ['DUPLICATE_CHECK_TOO_SOON', 'DUPLICATE_CHECK_FAILED']

/**
 * Before a submission that was sent before (attempts > 0, no caObjectId) is sent again, whatever
 * its status: looks for the case the earlier attempt may have made. Resolves 'resend' only when
 * the check ran and found nothing; otherwise the outcome is saved and nothing is sent.
 * - Inside the quiet period after an unknown or sending attempt, Permit may not have committed the
 *   case yet, so a Search could miss it: nothing is checked or sent (DUPLICATE_CHECK_TOO_SOON).
 * - A check that could not run leaves the status unknown, to be tried again (DUPLICATE_CHECK_FAILED).
 * - An ambiguous result needs a person (needsReview); one clear match is adopted and finished.
 */
export async function resolveEarlierAttempt(
  transport: SubmissionTransport,
  folder: string,
  statusFile: SubmissionStatusFile,
  submission: PermitSubmission
): Promise<'resend' | 'done'> {
  const issues = statusFile.issues.filter(item => !DUPLICATE_CHECK_CODES.includes(item.code))
  const attemptStartTime = Date.parse(statusFile.attemptStartedAt ?? '')
  const mayStillBeProcessing = statusFile.status === 'sending' || statusFile.status === 'unknown'
  const quietPeriodEndTime = attemptStartTime + LOCK_STALE_MS
  if (mayStillBeProcessing && !Number.isNaN(attemptStartTime) && Date.now() < quietPeriodEndTime) {
    const retryAfter = new Date(quietPeriodEndTime).toISOString()
    await saveStatus(folder, statusFile, 'unknown', [
      ...issues,
      {
        section: 'case',
        dataSet: 'case',
        code: 'DUPLICATE_CHECK_TOO_SOON',
        severity: 'error',
        message: `The earlier create call may still be in progress at Permit, so nothing was checked or sent. Retry after ${retryAfter}.`
      }
    ])
    return 'done'
  }

  const earlierCase = await findEarlierCase(transport.request, submission, statusFile.attemptStartedAt)
  if (earlierCase.outcome === 'failed') {
    await saveStatus(folder, statusFile, 'unknown', [...issues, earlierCase.issue])
    return 'done'
  }
  if (earlierCase.outcome === 'ambiguous') {
    await saveStatus(folder, statusFile, 'needsReview', [...issues, earlierCase.issue])
    return 'done'
  }
  if (earlierCase.outcome === 'adopt') {
    statusFile.caObjectId = earlierCase.caObjectId
    statusFile.caseNumber = earlierCase.caseNumber
    await saveStatus(folder, statusFile, 'partial', issues.filter(item => item.section !== 'case'))
    await continueCreatedCase(transport, folder, statusFile, submission)
    return 'done'
  }
  statusFile.issues = issues
  return 'resend'
}
