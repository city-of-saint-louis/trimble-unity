import { CommentActivityType } from './apiDefinitions/enumDefinitions'

/**
 * Sends a request to a Maintain service path and resolves with the response body.
 */
export type MaintainRequest = (servicePath: string, data?: Record<string, unknown>) => Promise<any>

/**
 * The kinds of record {@link MaintainComments.add} can comment on.
 */
export type MaintainCommentRecordType = 'WorkOrder' | 'ServiceRequest' | 'Case'

/**
 * Input for {@link MaintainComments.add}.
 */
export interface MaintainCommentInput {
  /** The kind of record to comment on. */
  recordType: MaintainCommentRecordType
  /**
   * The record to comment on. What it means depends on `recordType` and on whether it is a number or a string:
   *
   * | recordType       | number                   | string                         |
   * | ---------------- | ------------------------ | ------------------------------ |
   * | `WorkOrder`      | `WorkOrderSid`           | `WorkOrderId` (e.g. `"WO-100"`) |
   * | `ServiceRequest` | `RequestId`              | not accepted                   |
   * | `Case`           | `CaObjectId`             | `CaseNumber`                   |
   */
  recordId: number | string
  /** The comment text. Leading and trailing whitespace is trimmed. */
  comment: string
  /**
   * The commenter's email address. When given, the comment starts with `@{email} :`
   * and is public unless `isPublic` is `false`.
   */
  email?: string
  /**
   * Whether the comment is public. Defaults to `true` when `email` is given and `false` otherwise.
   * Setting it to `true` without an `email` is rejected.
   */
  isPublic?: boolean
}

const RECORD_TYPES: readonly MaintainCommentRecordType[] = ['WorkOrder', 'ServiceRequest', 'Case']

// A deliberately loose check: one @, no spaces, and a dot in the domain.
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

// Values for the case comment PAVisibleFlag (Public Access visibility). Trimble's API contract
// types this field as a plain string without listing its values. On a live tenant, Y saves a comment that
// Pll/CaseObjectComments/ByCaObjectId reads back with IsPublic true, and N one with IsPublic false.
const CASE_COMMENT_VISIBILITY = { public: 'Y', private: 'N' } as const

function recordNotFoundError(recordType: MaintainCommentRecordType, recordId: number | string): Error {
  return new Error(`${recordType} ${recordId} was not found.`)
}

interface CommentTarget {
  /** Username of the user to notify with an @mention, if the record has one. */
  assigneeLogin?: string
  save: (commentText: string, isPublic: boolean) => Promise<unknown>
}

/**
 * Validates the input and resolves the comment's visibility. Throws for caller mistakes.
 */
function validateCommentInput(input: MaintainCommentInput): { commentText: string; email?: string; isPublic: boolean } {
  const { recordType, recordId, comment, email, isPublic } = input

  if (!RECORD_TYPES.includes(recordType)) {
    throw new Error('recordType must be WorkOrder, ServiceRequest, or Case.')
  }
  if (typeof recordId !== 'number' && typeof recordId !== 'string') {
    throw new Error('recordId must be a number or a string.')
  }
  if (recordType === 'ServiceRequest' && typeof recordId !== 'number') {
    throw new Error('A ServiceRequest recordId must be its numeric RequestId.')
  }
  if (typeof recordId === 'string' && recordId.trim() === '') {
    throw new Error('recordId must not be empty.')
  }
  if (typeof comment !== 'string' || comment.trim() === '') {
    throw new Error('comment must be a non-empty string.')
  }
  if (email !== undefined && (typeof email !== 'string' || !EMAIL_PATTERN.test(email.trim()))) {
    throw new Error('email must be a valid email address.')
  }
  if (email === undefined && isPublic === true) {
    throw new Error('A comment can only be public when the commenter email is provided.')
  }

  const commenterEmail = email?.trim()
  return {
    commentText: comment.trim(),
    email: commenterEmail,
    isPublic: isPublic ?? (commenterEmail !== undefined)
  }
}

/**
 * Builds the saved text: the assignee mention, the commenter line, then the comment,
 * each section omitted when it does not apply.
 */
function formatComment(commentText: string, assigneeLogin?: string, email?: string): string {
  const headerLines: string[] = []
  if (assigneeLogin) {
    headerLines.push(`@${assigneeLogin}`)
  }
  if (email) {
    headerLines.push(`@${email} :`)
  }
  if (headerLines.length === 0) {
    return commentText
  }
  return `${headerLines.join('\n')}\n\n${commentText}`
}

const ASSIGNEE_LINE_PATTERN = /^@\S+$/
const COMMENTER_LINE_PATTERN = /^@[^\s@]+@[^\s@]+\.[^\s@]+ :$/

/**
 * Removes the header lines {@link MaintainComments.add} writes before the comment text (the assignee mention
 * and the `@{email} :` commenter line, then a blank line). Text without that header is returned unchanged.
 */
export function stripCommentHeaders(savedText: string): string {
  const lines = savedText.split(/\r?\n/)
  let headerLineCount = 0
  if (ASSIGNEE_LINE_PATTERN.test(lines[headerLineCount] ?? '')) {
    headerLineCount += 1
  }
  if (COMMENTER_LINE_PATTERN.test(lines[headerLineCount] ?? '')) {
    headerLineCount += 1
  }
  // The header always ends with a blank line; without one, the @ text belongs to the comment itself.
  const hasBody = lines.length > headerLineCount + 1
  if (headerLineCount === 0 || lines[headerLineCount] !== '' || !hasBody) {
    return savedText
  }
  let bodyStart = 0
  for (let lineIndex = 0; lineIndex <= headerLineCount; lineIndex += 1) {
    bodyStart = savedText.indexOf('\n', bodyStart) + 1
  }
  return savedText.slice(bodyStart)
}

/**
 * Adds comments to work orders, service requests, and cases through one method.
 *
 * Use it through a Maintain client: `maintain.comment.add(...)` on the default client, or
 * `client.comment.add(...)` on a `TrimbleUnityMaintain` instance. Authenticate first.
 */
export class MaintainComments {
  private readonly request: MaintainRequest

  /**
   * @param request - Sends a request to a Maintain service path; provided by the Maintain client.
   */
  constructor(request: MaintainRequest) {
    this.request = request
  }

  /**
   * Add a comment to a work order, service request, or case, and notify the person responsible for it.
   *
   * The saved comment is built from up to three parts, each on its own lines:
   *
   * 1. An `@mention` of the record's responsible user, so Maintain notifies them:
   *    the work order's **SubmitTo** user, the service request's **DispatchTo** user, or the case's
   *    **AssignedTo** user. Left out when the record has nobody assigned.
   * 2. `@{email} :` (the email, a space, and a colon) when the commenter's email is given.
   * 3. The comment text.
   *
   * ```text
   * @crewlead
   * @commenter@example.com :
   *
   * The streetlight is still out.
   * ```
   *
   * **Visibility**
   *
   * | email given | isPublic    | Saved as |
   * | ----------- | ----------- | -------- |
   * | yes         | not set     | public   |
   * | yes         | `true`      | public   |
   * | yes         | `false`     | private  |
   * | no          | not set     | private  |
   * | no          | `false`     | private  |
   * | no          | `true`      | rejected |
   *
   * **How each record type is handled**
   *
   * - **WorkOrder**: looked up with `Ams/WorkOrder/ById` (string `recordId`) or `Ams/WorkOrder/BySids`
   *   (numeric `recordId`); the SubmitTo employee's `LoginName` comes from `Ams/Employee/ByIds`; the comment
   *   is saved with `Ams/Comment/Add` (`IsPublic`).
   * - **ServiceRequest**: looked up with `Ams/ServiceRequest/ById`; the DispatchTo employee's `LoginName`
   *   comes from `Ams/Employee/ByIds`; the comment is saved with `Ams/Comment/Add` (`IsPublic`).
   * - **Case**: a string `recordId` is looked up with `Pll/CaseObject/Search`, which also returns cases whose
   *   number only contains it, so the results are read with `Pll/CaseObject/ByIds` and only a case whose
   *   `CaseNumber` equals `recordId` (ignoring letter case and surrounding spaces) is used; exactly one must
   *   match. A numeric `recordId` is read with `Pll/CaseObject/ByIds`. The case's `AssignedToLoginId` is the
   *   mentioned user. The comment is saved with `Pll/CaseObjectComments/Add` (`PAVisibleFlag` `Y` for public,
   *   `N` for private).
   *
   * @param input - The record, comment, and optional commenter email and visibility.
   * @returns `true` once the comment is saved.
   * @throws Error (as a rejected promise) when the input is invalid, before any request is sent: an unknown
   * `recordType`, a `recordId` of the wrong kind, an empty `comment`, a malformed `email`, or
   * `isPublic: true` without an `email`.
   * @throws Error (as a rejected promise) when the record is not found, before anything is saved, with a
   * message such as `"WorkOrder WO-100 was not found."`. A `CaseNumber` that matches more than one case is
   * also rejected as not found, with the number of matches in the message.
   * @throws The Maintain error (as a rejected promise) when a lookup or the save fails, exactly as
   * `runRequest` rejects: the Maintain response body when its `Status` is not `0`, or a `TUError` for
   * authentication, permission, and network failures. If a lookup fails, the comment is not saved.
   *
   * @remarks
   * The commenter's email is part of the comment text, so a public comment shows it to anyone who can
   * see public comments.
   *
   * @example Public work order comment from a resident
   * ```ts
   * import { maintain } from 'trimble-unity'
   *
   * const saved = await maintain.comment.add({
   *   recordType: 'WorkOrder',
   *   recordId: 'WO-100',
   *   comment: 'The streetlight is still out.',
   *   email: 'commenter@example.com'
   * })
   * ```
   *
   * @example Private note on a work order with an email (opt out of public)
   * ```ts
   * await maintain.comment.add({
   *   recordType: 'WorkOrder',
   *   recordId: 100, // WorkOrderSid
   *   comment: 'Called the resident back.',
   *   email: 'commenter@example.com',
   *   isPublic: false
   * })
   * ```
   *
   * @example Service request comment (always by numeric RequestId)
   * ```ts
   * await maintain.comment.add({
   *   recordType: 'ServiceRequest',
   *   recordId: 5001,
   *   comment: 'Water is still pooling at the corner.',
   *   email: 'commenter@example.com'
   * })
   * ```
   *
   * @example Private case comment by case number (no email, so private)
   * ```ts
   * try {
   *   await maintain.comment.add({
   *     recordType: 'Case',
   *     recordId: 'BLD-2026-0001', // CaseNumber; use a number for CaObjectId
   *     comment: 'Revised plans received.'
   *   })
   * } catch (error) {
   *   // The case was not found, or Maintain refused a lookup or the save.
   * }
   * ```
   */
  public async add(input: MaintainCommentInput): Promise<true> {
    const { commentText, email, isPublic } = validateCommentInput(input)

    const target = await this.findTarget(input.recordType, input.recordId)
    await target.save(formatComment(commentText, target.assigneeLogin, email), isPublic)
    return true
  }

  private findTarget(recordType: MaintainCommentRecordType, recordId: number | string): Promise<CommentTarget> {
    if (recordType === 'WorkOrder') {
      return this.findWorkOrder(recordId)
    }
    if (recordType === 'ServiceRequest') {
      return this.findServiceRequest(recordId as number)
    }
    return this.findCase(recordId)
  }

  private async findWorkOrder(recordId: number | string): Promise<CommentTarget> {
    let workOrder
    if (typeof recordId === 'number') {
      const response = await this.request('Ams/WorkOrder/BySids', { WorkOrderSids: [recordId] })
      workOrder = response?.Value?.[0]
    } else {
      const response = await this.request('Ams/WorkOrder/ById', { WorkOrderId: recordId })
      workOrder = response?.Value
    }
    if (!workOrder) {
      throw recordNotFoundError('WorkOrder', recordId)
    }

    const activityReference = typeof recordId === 'number' ? { ActivitySid: recordId } : { ActivityId: recordId }
    return {
      assigneeLogin: await this.getEmployeeLogin(workOrder.SubmitToSid),
      save: (commentText, isPublic) => this.request('Ams/Comment/Add', {
        ActivityType: CommentActivityType.WorkOrder,
        ...activityReference,
        Comments: commentText,
        IsPublic: isPublic
      })
    }
  }

  private async findServiceRequest(requestId: number): Promise<CommentTarget> {
    const response = await this.request('Ams/ServiceRequest/ById', { RequestId: requestId })
    const serviceRequest = response?.Value
    if (!serviceRequest) {
      throw recordNotFoundError('ServiceRequest', requestId)
    }

    return {
      assigneeLogin: await this.getEmployeeLogin(serviceRequest.DispatchToSid),
      save: (commentText, isPublic) => this.request('Ams/Comment/Add', {
        ActivityType: CommentActivityType.Request,
        ActivitySid: requestId,
        Comments: commentText,
        IsPublic: isPublic
      })
    }
  }

  private async findCase(recordId: number | string): Promise<CommentTarget> {
    let caseObject
    if (typeof recordId === 'string') {
      caseObject = await this.findCaseByNumber(recordId)
    } else {
      const response = await this.request('Pll/CaseObject/ByIds', { CaObjectIds: [recordId] })
      caseObject = response?.Value?.[0]
    }
    if (!caseObject) {
      throw recordNotFoundError('Case', recordId)
    }

    const caObjectId = caseObject.CaObjectId
    return {
      assigneeLogin: caseObject.AssignedToLoginId || undefined,
      save: (commentText, isPublic) => this.request('Pll/CaseObjectComments/Add', {
        CaObjectId: caObjectId,
        CommentText: commentText,
        PAVisibleFlag: isPublic ? CASE_COMMENT_VISIBILITY.public : CASE_COMMENT_VISIBILITY.private
      })
    }
  }

  /**
   * Returns the one case whose CaseNumber equals `caseNumber`, ignoring letter case and surrounding spaces,
   * or undefined when there is none. Throws when several cases share the number.
   */
  private async findCaseByNumber(caseNumber: string): Promise<any> {
    const searchResponse = await this.request('Pll/CaseObject/Search', { CaseNumber: caseNumber })
    const candidateIds = searchResponse?.Value ?? []
    if (candidateIds.length === 0) {
      return undefined
    }

    // Search matches CaseNumber as a substring (and treats % and _ as wildcards), so "8" also finds
    // "000008". Keep only the cases whose number is the one asked for.
    const casesResponse = await this.request('Pll/CaseObject/ByIds', { CaObjectIds: candidateIds })
    const wantedNumber = caseNumber.trim().toUpperCase()
    const matchingCases = (casesResponse?.Value ?? []).filter(
      (caseObject: any) => typeof caseObject?.CaseNumber === 'string' && caseObject.CaseNumber.trim().toUpperCase() === wantedNumber
    )
    // A case number should identify one case; with several, commenting on any of them would be a guess.
    if (matchingCases.length > 1) {
      throw new Error(`Case ${caseNumber} was not found: the case number matches ${matchingCases.length} cases.`)
    }
    return matchingCases[0]
  }

  /**
   * Returns the login name of an employee, or undefined when no employee is assigned.
   */
  private async getEmployeeLogin(employeeSid?: number): Promise<string | undefined> {
    if (!employeeSid) {
      return undefined
    }
    const response = await this.request('Ams/Employee/ByIds', { EmployeeSids: [employeeSid] })
    return response?.Value?.[0]?.LoginName || undefined
  }
}
