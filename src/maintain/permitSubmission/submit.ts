import { randomUUID } from 'node:crypto'
import { copyFile, readFile, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { TUError } from '../../error'
import type { TemplateDefaults } from '../permitTemplateDefaults'
import {
  acquireLock,
  assertSubmissionId,
  createSubmissionFolder,
  findSubmissionFolder,
  hasFreshLock,
  LOCK_STALE_MS,
  NOT_RESUBMITTABLE_CODE,
  SUBMISSION_LOCKED_CODE,
  readJson,
  removeEmptyDateFolders,
  removeSubmissionFolder,
  scanSubmissions,
  safeFileName,
  submissionFolder,
  type SubmissionLock,
  writeJsonAtomic
} from './cache'
import { buildIntakePayload, type IntakePayload } from './intakePayload'
import { compareReadBack } from './readBack'
import type {
  DocumentState,
  GetSubmissionOptions,
  ListSubmissionsOptions,
  PermitSubmission,
  ResubmitFailedItem,
  ResubmitFailedOptions,
  ResubmitOptions,
  RotateSubmissionsOptions,
  RotateSubmissionsResult,
  SubmissionDetails,
  SubmissionIssue,
  SubmissionListItem,
  SubmissionResult,
  SubmissionStatusFile,
  SubmitOptions
} from './types'
import { validateSubmission, type ValidationRules } from './validate'

type Request = (servicePath: string, data?: Record<string, unknown>, options?: { timeoutMs?: number }) => Promise<any>
type Upload = (servicePath: string, form: FormData, options?: { timeoutMs?: number }) => Promise<any>

export type SubmissionTransport = {
  request: Request
  upload: Upload
  getTemplateDefaults: (busCaseId: number) => Promise<TemplateDefaults>
  /** Set while a lock is held: rejects with SUBMISSION_LOCKED once another call has taken the lock over. */
  assertLockHeld?: () => Promise<void>
}

const CREATE_CALL = 'Pll/Case/CreateFromIntake'
const DEFAULT_CREATE_TIMEOUT_MS = 120000
const MIN_CREATE_TIMEOUT_MS = 1000
/** The create call must end at least a minute before the lock it runs under could be taken as stale. */
const MAX_CREATE_TIMEOUT_MS = LOCK_STALE_MS - 60000
const UPLOAD_CALL = 'Pll/CaseRelDocs/Add'
const LABEL_CALL = 'Pll/CaseRelDocs/Update'
const DOC_LABEL_CALL = 'Pll/BusCaseDocLabel/GetByBusCaseId'
const ADDRESS_READ_CALL = 'Pll/CaseAddress/ByCaObjectId'
const PEOPLE_READ_CALL = 'Pll/CasePeople/ByCaObjectId'
const DOCUMENTS_READ_CALL = 'Pll/CaseRelDocs/ByCaObjectId'
const DETAIL_READ_CALL = 'Pll/CaseDataDetail/SearchObject'
/** Rows are filtered here too, in case SearchObject ignores its filter; above this many the details are not verified. */
const DETAIL_READBACK_ROW_LIMIT = 5000
const PREFERENCE_CALL = 'Ams/Designer/GlobalPreference'
const TEMPLATE_DEFAULTS_CALL = 'permit.getTemplateDefaults'
const SEARCH_CALL = 'Pll/CaseObject/Search'
const BY_IDS_CALL = 'Pll/CaseObject/ByIds'
/** A case created up to this long (5 minutes) before the attempt started still matches, to allow for clock skew. */
const DUPLICATE_CLOCK_SKEW_MS = 300000
const NOT_RESUBMITTABLE_STATUSES: ReadonlyArray<SubmissionStatusFile['status']> = ['complete', 'invalid', 'needsReview']

type SubmitArguments = { cacheDir: string; submissionId: string }

type RuleLoadResult =
  | { ok: true; rules: Omit<ValidationRules, 'documentSizes'> }
  | { ok: false; issue: SubmissionIssue }

const isPlainObject = (value: unknown): boolean =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/** A document path must be absolute and name an existing regular file; checked before any cache write. */
async function assertReadableFile(filePath: unknown, index: number): Promise<void> {
  if (typeof filePath !== 'string' || !path.isAbsolute(filePath)) {
    throw new TypeError(`documents[${index}].path must be an absolute path.`)
  }
  let isFile = false
  try {
    isFile = (await stat(filePath)).isFile()
  } catch (error: any) {
    if (error?.code !== 'ENOENT' && error?.code !== 'ENOTDIR') {
      throw error
    }
  }
  if (!isFile) {
    throw new TypeError(`documents[${index}].path must be an existing file.`)
  }
}

/** Undefined means the default; anything else must be a whole number of milliseconds in range. */
function assertCreateTimeoutMs(createTimeoutMs: unknown): void {
  if (createTimeoutMs === undefined) {
    return
  }
  const isWholeNumber = typeof createTimeoutMs === 'number' && Number.isInteger(createTimeoutMs)
  if (!isWholeNumber || createTimeoutMs < MIN_CREATE_TIMEOUT_MS || createTimeoutMs > MAX_CREATE_TIMEOUT_MS) {
    throw new TypeError(
      `options.createTimeoutMs must be a whole number from ${MIN_CREATE_TIMEOUT_MS} to ${MAX_CREATE_TIMEOUT_MS}.`
    )
  }
}

/** Rejects with a TypeError for anything that is a programming error, before disk or network is touched. */
async function checkSubmitArguments(submission: PermitSubmission, options: SubmitOptions): Promise<SubmitArguments> {
  const cacheDir = options?.cacheDir
  if (typeof cacheDir !== 'string' || !path.isAbsolute(cacheDir)) {
    throw new TypeError('options.cacheDir is required and must be an absolute path.')
  }

  const submissionId = options.submissionId ?? randomUUID()
  assertSubmissionId(submissionId)
  assertCreateTimeoutMs(options.createTimeoutMs)

  if (!isPlainObject(submission)) {
    throw new TypeError('submission must be an object.')
  }
  if (!Number.isInteger(submission.busCaseId) || submission.busCaseId <= 0) {
    throw new TypeError('busCaseId must be a positive integer.')
  }
  if (submission.dataDetails !== undefined && !isPlainObject(submission.dataDetails)) {
    throw new TypeError('dataDetails must be an object keyed by detail code.')
  }
  for (const listName of ['addresses', 'people', 'documents'] as const) {
    const list: unknown = submission[listName]
    if (list === undefined) {
      continue
    }
    if (!Array.isArray(list)) {
      throw new TypeError(`${listName} must be an array.`)
    }
    // Validation reads fields from each element, so a null or a string would throw after the cache is written.
    for (const [index, element] of list.entries()) {
      if (!isPlainObject(element)) {
        throw new TypeError(`${listName}[${index}] must be an object.`)
      }
    }
  }

  for (const [index, document] of (submission.documents ?? []).entries()) {
    if (typeof document?.label !== 'string' || typeof document.fileName !== 'string') {
      throw new TypeError(`documents[${index}] needs a label and a fileName.`)
    }
    if (document.content === undefined && document.path === undefined) {
      throw new TypeError(`documents[${index}] needs content or path.`)
    }
    if (document.content !== undefined && !(document.content instanceof Uint8Array)) {
      throw new TypeError(`documents[${index}].content must be a Buffer or Uint8Array.`)
    }
    if (document.content === undefined) {
      await assertReadableFile(document.path, index)
    }
  }

  return { cacheDir, submissionId }
}

/** The submission without document bytes, as saved in submission.json. */
const withoutDocumentContent = (submission: PermitSubmission): PermitSubmission => ({
  ...submission,
  documents: submission.documents?.map(({ content, ...rest }) => rest)
})

async function copyDocumentPath(source: string, destination: string, index: number): Promise<void> {
  try {
    await copyFile(source, destination)
  } catch (error: any) {
    if (error?.code === 'ENOENT' || error?.code === 'EISDIR') {
      throw new TypeError(`documents[${index}].path could not be read.`)
    }
    throw error
  }
}

/** Saves submission.json, each document under files/, and a `pending` status.json. */
async function writeSubmissionCache(
  folder: string,
  submissionId: string,
  submission: PermitSubmission,
  createdAt: Date
): Promise<{ statusFile: SubmissionStatusFile; documentSizes: number[] }> {
  await writeJsonAtomic(path.join(folder, 'submission.json'), withoutDocumentContent(submission))

  const documents: DocumentState[] = []
  const documentSizes: number[] = []
  for (const [index, document] of (submission.documents ?? []).entries()) {
    const cachedFile = path.join('files', safeFileName(index, document.fileName))
    const destination = path.join(folder, cachedFile)
    if (document.content !== undefined) {
      await writeFile(destination, document.content)
    } else {
      await copyDocumentPath(document.path!, destination, index)
    }
    documentSizes.push((await stat(destination)).size)
    documents.push({
      index,
      labelText: document.label,
      fileName: document.fileName,
      cachedFile: cachedFile.split(path.sep).join('/'),
      caRelDocId: null,
      uploadState: 'pending',
      labelState: 'pending'
    })
  }

  const timestamp = createdAt.toISOString()
  const statusFile: SubmissionStatusFile = {
    submissionId,
    status: 'pending',
    createdAt: timestamp,
    updatedAt: timestamp,
    attempts: 0,
    attemptStartedAt: null,
    caObjectId: null,
    caseNumber: null,
    documents,
    issues: []
  }
  await writeJsonAtomic(path.join(folder, 'status.json'), statusFile)
  return { statusFile, documentSizes }
}

/** What Permit said, taken from its own reply when there is one, so the wrapper's wording never stands in for it. */
const permitMessageOf = (error: any): string | undefined => {
  const reply = error?.Response ?? error
  const message = reply?.Message ?? reply?.message
  return typeof message === 'string' ? message : undefined
}

/** Permit's Message followed by each ErrorMessages[].Message, which often say what was wrong. */
function createFailureMessageOf(error: any): string | undefined {
  const errorMessages: unknown[] = Array.isArray(error?.ErrorMessages) ? error.ErrorMessages : []
  const parts = [permitMessageOf(error), ...errorMessages.map(item => (item as any)?.Message)]
  const messages = parts.filter((part): part is string => typeof part === 'string' && part.trim() !== '')
  if (messages.length === 0) {
    return undefined
  }
  return messages.join(' ')
}

/** Runs one rule request, remembering which call it was so a failure can name it. */
async function tagCall<T>(call: string, pending: Promise<T>): Promise<T> {
  try {
    return await pending
  } catch (error) {
    throw { call, error }
  }
}

/** 'pdf|TXT' becomes ['pdf', 'txt']. Accepts the bare string or a preference row. */
function parseAllowedExtensions(preferenceValue: unknown): string[] {
  let text: unknown = preferenceValue
  if (Array.isArray(text)) {
    text = text[0]
  }
  if (isPlainObject(text)) {
    const row = text as Record<string, unknown>
    text = row.Value ?? row.DefaultValue
  }
  if (typeof text !== 'string') {
    return []
  }
  return text.split('|').map(extension => extension.trim().toLowerCase().replace(/^\./, '')).filter(Boolean)
}

/** Loads the template, document labels and allowed file types in parallel. */
async function loadRules(transport: SubmissionTransport, busCaseId: number): Promise<RuleLoadResult> {
  try {
    const [template, labelResponse, preferenceResponse] = await Promise.all([
      tagCall(TEMPLATE_DEFAULTS_CALL, transport.getTemplateDefaults(busCaseId)),
      tagCall(DOC_LABEL_CALL, transport.request(DOC_LABEL_CALL, { BusCaseId: busCaseId })),
      tagCall(PREFERENCE_CALL, transport.request(PREFERENCE_CALL, { Element: 'ALLOWEDATTACHMENTEXTENSIONS' }))
    ])
    const labelRows: any[] = Array.isArray(labelResponse?.Value) ? labelResponse.Value : []
    return {
      ok: true,
      rules: {
        template,
        documentLabels: labelRows.map(row => ({ labelText: row.LabelText, required: row.RequiredFlag === 'Y' })),
        allowedExtensions: parseAllowedExtensions(preferenceResponse?.Value)
      }
    }
  } catch (failure: any) {
    const call: string | undefined = failure?.call
    const permitMessage = permitMessageOf(failure?.error ?? failure)
    return {
      ok: false,
      issue: {
        section: 'template',
        code: 'TEMPLATE_LOAD_FAILED',
        severity: 'error',
        message: `Could not load the template's rules${call ? ` (${call})` : ''}.`,
        call,
        permitMessage
      }
    }
  }
}

/**
 * An error with a non-zero Status is Permit's own refusal: the case was not created.
 * Anything else, including every other TUError, leaves it unknown whether the case exists.
 */
export function classifyFailure(error: unknown): 'failed' | 'unknown' {
  const status = (error as { Status?: unknown } | null | undefined)?.Status
  if (typeof status === 'number' && status !== 0) {
    return 'failed'
  }
  return 'unknown'
}

const hasBlockingIssue = (issues: SubmissionIssue[]): boolean => issues.some(item => item.severity === 'error')

/**
 * The lock check for each in-memory status file a call holds the lock for, registered by submitCase and
 * resubmit as soon as they have it. Kept here rather than passed through every step, so that no save
 * can skip it.
 */
const lockChecks = new WeakMap<SubmissionStatusFile, () => Promise<void>>()

/**
 * Saves the status. First checks that the call still holds the lock: a call that stalled and lost it
 * rejects with SUBMISSION_LOCKED rather than write its stale copy over the record of the call that
 * took over.
 */
async function saveStatus(
  folder: string,
  statusFile: SubmissionStatusFile,
  status: SubmissionStatusFile['status'],
  issues: SubmissionIssue[]
): Promise<void> {
  await lockChecks.get(statusFile)?.()
  statusFile.status = status
  statusFile.issues = issues
  statusFile.updatedAt = new Date().toISOString()
  await writeJsonAtomic(path.join(folder, 'status.json'), statusFile)
}

function buildResult(statusFile: SubmissionStatusFile): SubmissionResult {
  const validationIssues = statusFile.issues.filter(item => item.section === 'validation')
  const verificationIssues = statusFile.issues.filter(item => item.section === 'verification')
  const caseIssues = statusFile.issues.filter(item => item.section === 'template' || item.section === 'case')
  return {
    submissionId: statusFile.submissionId,
    status: statusFile.status as SubmissionResult['status'],
    caObjectId: statusFile.caObjectId,
    caseNumber: statusFile.caseNumber,
    sections: {
      validation: { ok: !hasBlockingIssue(validationIssues), issues: validationIssues },
      case: { ok: statusFile.caObjectId !== null, call: CREATE_CALL, issues: caseIssues },
      documents: statusFile.documents.map(document => ({
        index: document.index,
        labelText: document.labelText,
        fileName: document.fileName,
        upload: { ok: document.uploadState === 'ok', caRelDocId: document.caRelDocId },
        label: { ok: document.labelState === 'ok' }
      })),
      verification: {
        ok: statusFile.caObjectId !== null && !hasBlockingIssue(verificationIssues),
        issues: verificationIssues
      }
    },
    issues: statusFile.issues
  }
}

/** Reads CaObjectId and CaseNumber from the create reply, whose Value is an object or a one-item array. */
function readCreatedCase(response: any): { caObjectId: number; caseNumber: string | null } | null {
  const value = Array.isArray(response?.Value) ? response.Value[0] : response?.Value
  const caObjectId = value?.CaObjectId
  if (typeof caObjectId !== 'number') {
    return null
  }
  return { caObjectId, caseNumber: value.CaseNumber ?? null }
}

type CreateStepInput = {
  folder: string
  statusFile: SubmissionStatusFile
  submission: PermitSubmission
  template: TemplateDefaults
  /** Issues already found (validation warnings); kept alongside any create issue. */
  issues: SubmissionIssue[]
  createTimeoutMs?: number
  assertLockHeld?: () => Promise<void>
}

const createIssue = (code: 'CREATE_FAILED' | 'CREATE_UNKNOWN', message: string, permitMessage?: string): SubmissionIssue => ({
  section: 'case',
  dataSet: 'case',
  code,
  severity: 'error',
  message,
  call: CREATE_CALL,
  permitMessage
})

/**
 * Sends CreateFromIntake and records the outcome in status.json.
 * Writes `sending` first, so a crash during the call is later treated as unknown.
 * On success the status is left at `partial`; read-back then sets the final status.
 */
async function createCaseStep(request: Request, input: CreateStepInput): Promise<void> {
  const { folder, statusFile, submission, template, issues, createTimeoutMs, assertLockHeld } = input

  // Outside any catch: a call that lost its lock (it stalled and another call took over) must not
  // write over the other call's status.json or send a second create.
  await assertLockHeld?.()
  statusFile.attempts += 1
  statusFile.attemptStartedAt = new Date().toISOString()
  await saveStatus(folder, statusFile, 'sending', issues)

  let response: any
  try {
    const payload = buildIntakePayload(submission, template)
    response = await request(CREATE_CALL, payload, { timeoutMs: createTimeoutMs ?? DEFAULT_CREATE_TIMEOUT_MS })
  } catch (error) {
    const permitMessage = permitMessageOf(error)
    if (classifyFailure(error) === 'failed') {
      await saveStatus(folder, statusFile, 'failed', [
        ...issues,
        createIssue('CREATE_FAILED', 'Permit refused to create the case.', createFailureMessageOf(error))
      ])
      return
    }
    await saveStatus(folder, statusFile, 'unknown', [
      ...issues,
      createIssue('CREATE_UNKNOWN', 'The create call ended without an answer, so the case may or may not exist.', permitMessage)
    ])
    return
  }

  const created = readCreatedCase(response)
  if (created === null) {
    await saveStatus(folder, statusFile, 'unknown', [
      ...issues,
      createIssue('CREATE_UNKNOWN', 'Permit answered the create call without a CaObjectId, so the case may or may not exist.')
    ])
    return
  }

  statusFile.caObjectId = created.caObjectId
  statusFile.caseNumber = created.caseNumber
  // Stay at partial until read-back finishes, so a crash before then is never reported as complete.
  await saveStatus(folder, statusFile, 'partial', issues)
}

const documentIssue = (
  code: 'UPLOAD_FAILED' | 'UPLOAD_UNKNOWN' | 'LABEL_FAILED' | 'LABEL_NOT_PERMITTED' | 'DUPLICATE_AMBIGUOUS',
  document: DocumentState,
  message: string,
  call: string,
  permitMessage?: string
): SubmissionIssue => ({
  section: 'documents',
  dataSet: 'documents',
  index: document.index,
  code,
  severity: 'error',
  message,
  call,
  permitMessage
})

/**
 * Uploads one document to an existing case and records the outcome on `document`.
 * Returns the issue it raised, or null when the upload is ok. Never throws for a Permit or network error.
 */
export async function uploadDocument(
  upload: Upload,
  caObjectId: number,
  document: DocumentState,
  bytes: Buffer,
  contentType?: string
): Promise<SubmissionIssue | null> {
  const form = new FormData()
  form.append('file', new Blob([new Uint8Array(bytes)], { type: contentType ?? 'application/octet-stream' }), document.fileName)
  form.append('data', JSON.stringify({ CaObjectId: caObjectId, DocName: document.fileName, LocationType: '' }))

  let response: any
  try {
    response = await upload(UPLOAD_CALL, form)
  } catch (error) {
    const permitMessage = permitMessageOf(error)
    if (classifyFailure(error) === 'failed') {
      document.uploadState = 'failed'
      return documentIssue('UPLOAD_FAILED', document, `Permit refused the upload of document ${document.index}.`, UPLOAD_CALL, permitMessage)
    }
    document.uploadState = 'unknown'
    return documentIssue(
      'UPLOAD_UNKNOWN',
      document,
      `The upload of document ${document.index} ended without an answer, so the file may or may not be attached.`,
      UPLOAD_CALL,
      permitMessage
    )
  }

  const caRelDocId = Number(response?.files?.[0]?.reldocsId)
  if (!Number.isInteger(caRelDocId)) {
    document.uploadState = 'unknown'
    return documentIssue(
      'UPLOAD_UNKNOWN',
      document,
      `Permit answered the upload of document ${document.index} without a document id, so the file may or may not be attached.`,
      UPLOAD_CALL
    )
  }
  document.caRelDocId = caRelDocId
  document.uploadState = 'ok'
  return null
}

/**
 * Gives an uploaded document its label and records the outcome on `document`.
 * Returns the issue it raised, or null when the label is ok.
 */
export async function labelDocument(request: Request, document: DocumentState): Promise<SubmissionIssue | null> {
  try {
    await request(LABEL_CALL, { CaRelDocId: document.caRelDocId, LabelText: document.labelText })
  } catch (error) {
    const permitMessage = permitMessageOf(error)
    if (permitMessage !== undefined && /no permissions/i.test(permitMessage)) {
      document.labelState = 'notPermitted'
      return documentIssue(
        'LABEL_NOT_PERMITTED',
        document,
        `Permit would not label document ${document.index}: the API user's security role needs the "Related Documents \u2013 Edit" function.`,
        LABEL_CALL,
        permitMessage
      )
    }
    document.labelState = 'failed'
    return documentIssue('LABEL_FAILED', document, `Permit could not label document ${document.index}.`, LABEL_CALL, permitMessage)
  }
  document.labelState = 'ok'
  return null
}

/**
 * After an unknown upload, looks for the file on the case before uploading it again.
 * One unrecorded file with the same name is adopted (the document becomes ok); none leaves the
 * document unknown so it is uploaded again. Returns an issue, and no upload must follow, when
 * several files match or the case's files cannot be read.
 */
async function adoptLandedUpload(
  readCaseFiles: () => Promise<any[]>,
  statusFile: SubmissionStatusFile,
  document: DocumentState
): Promise<SubmissionIssue | null> {
  let caseFiles: any[]
  try {
    caseFiles = await readCaseFiles()
  } catch (error) {
    return documentIssue(
      'UPLOAD_UNKNOWN',
      document,
      `Could not check whether the earlier upload of document ${document.index} landed, so it was not uploaded again.`,
      DOCUMENTS_READ_CALL,
      permitMessageOf(error)
    )
  }

  const recordedIds = new Set(statusFile.documents.map(item => item.caRelDocId).filter(id => id !== null))
  const candidates = caseFiles.filter(
    file => file?.name === document.fileName && Number.isInteger(Number(file?.reldocsId)) && !recordedIds.has(Number(file.reldocsId))
  )
  if (candidates.length > 1) {
    return documentIssue(
      'DUPLICATE_AMBIGUOUS',
      document,
      `${candidates.length} files named like document ${document.index} are attached to the case, so a person must check which one is the earlier upload.`,
      DOCUMENTS_READ_CALL
    )
  }
  if (candidates.length === 1) {
    document.caRelDocId = Number(candidates[0].reldocsId)
    document.uploadState = 'ok'
  }
  return null
}

/**
 * Uploads one document from its cached file, saving it as unknown before the call.
 * Returns the issue it raised, or null when the upload is ok.
 */
async function uploadCachedDocument(
  upload: Upload,
  folder: string,
  statusFile: SubmissionStatusFile,
  document: DocumentState,
  issues: SubmissionIssue[],
  contentType?: string
): Promise<SubmissionIssue | null> {
  // Saved before the call: a crash during the upload leaves the document unknown.
  document.uploadState = 'unknown'
  await saveStatus(folder, statusFile, statusFile.status, issues)

  let bytes: Buffer
  try {
    bytes = await readFile(path.join(folder, document.cachedFile))
  } catch (error) {
    document.uploadState = 'failed'
    return documentIssue(
      'UPLOAD_FAILED',
      document,
      `The cached file for document ${document.index} could not be read, so it was not uploaded.`,
      UPLOAD_CALL,
      permitMessageOf(error)
    )
  }
  return uploadDocument(upload, statusFile.caObjectId as number, document, bytes, contentType)
}

/**
 * Uploads and labels the documents of a created case that are not yet ok, one at a time, saving
 * status.json after each. A document already uploaded is only labelled; one whose upload was
 * unknown is first looked for on the case. A label is only attempted once its upload is ok.
 * The status is left as it was; read-back sets the final one.
 */
async function documentsStep(transport: SubmissionTransport, folder: string, statusFile: SubmissionStatusFile, submission: PermitSubmission): Promise<void> {
  const caObjectId = statusFile.caObjectId as number
  let issues = [...statusFile.issues]

  // Read at most once, and only when an unknown upload needs checking. A reply without a files list
  // cannot say whether the file landed, so it rejects and the document stays unknown.
  let caseFilesRead: Promise<any[]> | null = null
  const readCaseFiles = (): Promise<any[]> => {
    caseFilesRead ??= transport.request(DOCUMENTS_READ_CALL, { CaObjectId: caObjectId }).then(response => {
      if (!Array.isArray(response?.files)) {
        throw new Error(`${DOCUMENTS_READ_CALL} answered without a files list.`)
      }
      return response.files
    })
    return caseFilesRead
  }

  for (const document of statusFile.documents) {
    if (document.uploadState === 'ok' && document.labelState === 'ok') {
      continue
    }
    // A document being redone drops the issues from its earlier attempt.
    issues = issues.filter(item => item.section !== 'documents' || item.index !== document.index)

    let problem: SubmissionIssue | null = null
    if (document.uploadState === 'unknown') {
      problem = await adoptLandedUpload(readCaseFiles, statusFile, document)
    }
    if (problem === null && document.uploadState !== 'ok') {
      // A call that lost its lock stops here rather than upload the document a second time.
      await transport.assertLockHeld?.()
      const contentType = submission.documents?.[document.index]?.contentType
      problem = await uploadCachedDocument(transport.upload, folder, statusFile, document, issues, contentType)
    }
    if (problem === null) {
      problem = await labelDocument(transport.request, document)
    }
    if (problem !== null) {
      issues.push(problem)
    }
    await saveStatus(folder, statusFile, statusFile.status, issues)
  }
}

/**
 * The detail rows saved on one case, or null when they cannot be checked.
 * Kept in one place so the endpoint can change. SearchObject is sent the CaObjectId filter (a sandbox
 * probe showed it is applied), and the rows are still filtered here in case a tenant ignores it.
 */
async function readDetailRows(request: Request, caObjectId: number): Promise<any[] | null> {
  const response = await request(DETAIL_READ_CALL, { CaObjectId: caObjectId })
  const rows: any[] = Array.isArray(response?.Value) ? response.Value : []
  if (rows.length > DETAIL_READBACK_ROW_LIMIT) {
    return null
  }
  return rows.filter(row => row?.CaObjectId === caObjectId)
}

const valueRowsOf = (response: any): any[] => (Array.isArray(response?.Value) ? response.Value : [])

/** Final status: needsReview beats partial, which beats complete. An ambiguous earlier upload needs review too. */
function finalStatusOf(statusFile: SubmissionStatusFile): SubmissionStatusFile['status'] {
  if (statusFile.issues.some(item => item.code === 'DUPLICATE_AMBIGUOUS')) {
    return 'needsReview'
  }
  const verificationErrors = statusFile.issues.filter(item => item.section === 'verification' && item.severity === 'error')
  const caseDataSets = ['addresses', 'people', 'dataDetails']
  if (verificationErrors.some(item => item.dataSet !== undefined && caseDataSets.includes(item.dataSet))) {
    return 'needsReview'
  }
  const documentsOk = statusFile.documents.every(document => document.uploadState === 'ok' && document.labelState === 'ok')
  if (!documentsOk || verificationErrors.length > 0) {
    return 'partial'
  }
  return 'complete'
}

/**
 * Reads the created case back (four requests in parallel), compares it with what was sent and
 * saves the final status. A failed request is a verification issue and leaves the status partial.
 * Runs on its own so a later resubmit can repeat just this step.
 */
async function readBackStep(
  request: Request,
  folder: string,
  statusFile: SubmissionStatusFile,
  payload: IntakePayload
): Promise<void> {
  const caObjectId = statusFile.caObjectId as number
  const issues = statusFile.issues.filter(item => item.section !== 'verification')

  try {
    const [addresses, people, documentsResponse, detailRows] = await Promise.all([
      tagCall(ADDRESS_READ_CALL, request(ADDRESS_READ_CALL, { CaObjectId: caObjectId })),
      tagCall(PEOPLE_READ_CALL, request(PEOPLE_READ_CALL, { CaObjectId: caObjectId })),
      tagCall(DOCUMENTS_READ_CALL, request(DOCUMENTS_READ_CALL, { CaObjectId: caObjectId })),
      tagCall(DETAIL_READ_CALL, readDetailRows(request, caObjectId))
    ])
    const documentFiles: any[] = Array.isArray(documentsResponse?.files) ? documentsResponse.files : []
    issues.push(
      ...compareReadBack(
        { payload, documents: statusFile.documents },
        { addresses: valueRowsOf(addresses), people: valueRowsOf(people), detailRows, documents: documentFiles }
      )
    )
  } catch (failure: any) {
    const call: string | undefined = failure?.call
    issues.push({
      section: 'verification',
      dataSet: 'case',
      code: 'NOT_SAVED',
      severity: 'error',
      message: `Could not read the case back from Permit${call ? ` (${call})` : ''}, so it was not verified.`,
      call,
      permitMessage: permitMessageOf(failure?.error ?? failure)
    })
  }

  statusFile.issues = issues
  await saveStatus(folder, statusFile, finalStatusOf(statusFile), issues)
}

type RunFromRulesInput = {
  folder: string
  statusFile: SubmissionStatusFile
  /** The submission as saved; document bytes are read from the cached files. */
  submission: PermitSubmission
  documentSizes: number[]
  signal?: AbortSignal
  createTimeoutMs?: number
}

/**
 * Loads the rules, validates, creates the case, then uploads documents and reads the case back.
 * Used by submitCase and by resubmit for a submission whose case was never created.
 */
async function runFromRules(transport: SubmissionTransport, input: RunFromRulesInput): Promise<void> {
  const { folder, statusFile, submission, documentSizes, signal, createTimeoutMs } = input

  const loaded = await loadRules(transport, submission.busCaseId)
  if (!loaded.ok) {
    await saveStatus(folder, statusFile, 'failed', [loaded.issue])
    return
  }

  const issues = validateSubmission(submission, { ...loaded.rules, documentSizes })
  if (hasBlockingIssue(issues)) {
    await saveStatus(folder, statusFile, 'invalid', issues)
    return
  }

  if (signal?.aborted) {
    await saveStatus(folder, statusFile, 'pending', [
      ...issues,
      {
        section: 'submission',
        code: 'ABORTED',
        severity: 'error',
        message: 'The submission was aborted before the create call.'
      }
    ])
    return
  }

  const { template } = loaded.rules
  await createCaseStep(transport.request, {
    folder,
    statusFile,
    submission,
    template,
    issues,
    createTimeoutMs,
    assertLockHeld: transport.assertLockHeld
  })
  if (statusFile.caObjectId !== null) {
    await documentsStep(transport, folder, statusFile, submission)
    await readBackStep(transport.request, folder, statusFile, buildIntakePayload(submission, template))
  }
}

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
  request: Request,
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
async function continueCreatedCase(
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
async function resolveEarlierAttempt(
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

async function readStatusFile(folder: string, submissionId: string): Promise<SubmissionStatusFile> {
  try {
    return await readJson<SubmissionStatusFile>(path.join(folder, 'status.json'))
  } catch (error: any) {
    if (error?.code === 'ENOENT' || error instanceof SyntaxError) {
      throw new Error(`The status.json for submission "${submissionId}" is missing or unreadable.`)
    }
    throw error
  }
}

async function readSubmissionFile(folder: string, submissionId: string): Promise<PermitSubmission> {
  try {
    return await readJson<PermitSubmission>(path.join(folder, 'submission.json'))
  } catch (error: any) {
    if (error?.code === 'ENOENT' || error instanceof SyntaxError) {
      throw new Error(`The submission.json for submission "${submissionId}" is missing or unreadable.`)
    }
    throw error
  }
}

/** The size of each cached document file, needed to validate again. A missing file rejects. */
async function cachedDocumentSizes(folder: string, statusFile: SubmissionStatusFile): Promise<number[]> {
  const documentSizes: number[] = []
  for (const document of statusFile.documents) {
    try {
      documentSizes[document.index] = (await stat(path.join(folder, document.cachedFile))).size
    } catch (error: any) {
      if (error?.code === 'ENOENT') {
        throw new Error(`The cached file for document ${document.index} of submission "${statusFile.submissionId}" is missing.`)
      }
      throw error
    }
  }
  return documentSizes
}

function assertResubmittable(statusFile: SubmissionStatusFile): void {
  if (NOT_RESUBMITTABLE_STATUSES.includes(statusFile.status)) {
    throw new TUError(NOT_RESUBMITTABLE_CODE, `NOT_RESUBMITTABLE: ${statusFile.status}`)
  }
}

/** Builds the public submission functions from the three transport functions. */
function assertCacheDir(cacheDir: unknown): string {
  if (typeof cacheDir !== 'string' || !path.isAbsolute(cacheDir)) {
    throw new TypeError('options.cacheDir is required and must be an absolute path.')
  }
  return cacheDir
}

/**
 * Every writer holds the lock while status.json says pending or sending, so a missing or stale lock
 * means the run ended without finishing: pending never reached Permit, sending might have.
 */
async function effectiveStatus(
  folder: string,
  stored: SubmissionStatusFile['status']
): Promise<SubmissionStatusFile['status']> {
  if (stored !== 'pending' && stored !== 'sending') {
    return stored
  }
  if (await hasFreshLock(folder)) {
    return stored
  }
  if (stored === 'pending') {
    return 'failed'
  }
  return 'unknown'
}

/** Folder dates are UTC, so an unreadable status.json can still be dated from its path. */
function folderDate(folder: string): Date {
  const dayFolder = path.dirname(folder)
  const day = path.basename(dayFolder)
  const month = path.basename(path.dirname(dayFolder))
  return new Date(`${month}-${day}T00:00:00.000Z`)
}

async function toListItem(entry: { folder: string; status: SubmissionStatusFile | null }): Promise<SubmissionListItem> {
  const { folder, status } = entry
  if (status === null) {
    return {
      submissionId: path.basename(folder),
      status: 'unreadable',
      createdAt: null,
      updatedAt: null,
      caObjectId: null,
      caseNumber: null,
      attempts: 0,
      folder
    }
  }
  return {
    submissionId: status.submissionId,
    status: await effectiveStatus(folder, status.status),
    createdAt: status.createdAt ?? null,
    updatedAt: status.updatedAt ?? null,
    caObjectId: status.caObjectId ?? null,
    caseNumber: status.caseNumber ?? null,
    attempts: status.attempts ?? 0,
    folder
  }
}

const sortTimeOf = (item: SubmissionListItem): number => {
  const date = item.createdAt === null ? folderDate(item.folder) : new Date(item.createdAt)
  return date.getTime()
}

const DEFAULT_RESUBMIT_STATUSES: SubmissionStatusFile['status'][] = ['failed', 'unknown', 'partial']
const FINISHED_STATUSES: SubmissionStatusFile['status'][] = ['complete', 'invalid']
const MS_PER_DAY = 86400000
const LABEL_NOT_PERMITTED_SKIP = 'LABEL_NOT_PERMITTED: grant Related Documents \u2013 Edit, then call resubmit'

/** The creation time, from the folder's date when createdAt is missing or not a date. */
function createdTimeOf(entry: { folder: string; statusFile: SubmissionStatusFile }): number {
  const createdTime = new Date(entry.statusFile.createdAt).getTime()
  if (Number.isNaN(createdTime)) {
    return folderDate(entry.folder).getTime()
  }
  return createdTime
}

/** A partial submission is not worth retrying when a missing permission is the only open error. */
function hasOnlyLabelPermissionErrors(statusFile: SubmissionStatusFile): boolean {
  if (statusFile.status !== 'partial') {
    return false
  }
  const openErrors = statusFile.issues.filter(issue => issue.severity === 'error')
  return openErrors.length > 0 && openErrors.every(issue => issue.code === 'LABEL_NOT_PERMITTED')
}

/**
 * The same transport, touching the lock before every call. A run that sends many documents then
 * never looks crashed to another process, as long as no single call outlives the lock.
 */
function refreshingLock(transport: SubmissionTransport, lock: SubmissionLock): SubmissionTransport {
  return {
    request: async (servicePath, data, options) => {
      await lock.refresh()
      return transport.request(servicePath, data, options)
    },
    upload: async (servicePath, form, options) => {
      await lock.refresh()
      return transport.upload(servicePath, form, options)
    },
    getTemplateDefaults: async busCaseId => {
      await lock.refresh()
      return transport.getTemplateDefaults(busCaseId)
    },
    assertLockHeld: lock.assertHeld
  }
}

export function createSubmissionService(transport: SubmissionTransport) {
  /**
   * Validates a permit case submission against its template, saves it to the cache and creates the case.
   * Resolves with a result for every outcome except bad arguments or an unwritable cache.
   */
  async function submitCase(submission: PermitSubmission, options: SubmitOptions): Promise<SubmissionResult> {
    const { cacheDir, submissionId } = await checkSubmitArguments(submission, options)
    const createdAt = new Date()
    const folder = submissionFolder(cacheDir, submissionId, createdAt)

    await createSubmissionFolder(folder)
    const lock = await acquireLock(folder)
    try {
      const { statusFile, documentSizes } = await writeSubmissionCache(folder, submissionId, submission, createdAt)
      lockChecks.set(statusFile, lock.assertHeld)
      await runFromRules(refreshingLock(transport, lock), {
        folder,
        statusFile,
        submission,
        documentSizes,
        signal: options.signal,
        createTimeoutMs: options.createTimeoutMs
      })
      return buildResult(statusFile)
    } finally {
      await lock.release()
    }
  }

  /**
   * Lists cached submissions, newest first. `status` and the UTC `from`/`to` dates are optional filters.
   * A folder whose status.json cannot be read is listed as 'unreadable' rather than throwing.
   */
  async function listSubmissions(options: ListSubmissionsOptions): Promise<SubmissionListItem[]> {
    const cacheDir = assertCacheDir(options?.cacheDir)
    const wanted = options.status === undefined ? null : [options.status].flat()
    const fromTime = options.from?.getTime() ?? -Infinity
    const toTime = options.to?.getTime() ?? Infinity

    const items = await Promise.all((await scanSubmissions(cacheDir)).map(toListItem))
    return items
      .filter(item => wanted === null || wanted.includes(item.status))
      .filter(item => sortTimeOf(item) >= fromTime && sortTimeOf(item) <= toTime)
      .sort((first, second) => sortTimeOf(second) - sortTimeOf(first))
  }

  /** The status file plus the saved submission, or null when no cached submission has this ID. */
  async function getSubmission(options: GetSubmissionOptions): Promise<SubmissionDetails | null> {
    const cacheDir = assertCacheDir(options?.cacheDir)
    const { submissionId } = options
    assertSubmissionId(submissionId)

    const folder = await findSubmissionFolder(cacheDir, submissionId)
    if (folder === null) {
      return null
    }

    const statusFile = await readStatusFile(folder, submissionId)

    let submission: PermitSubmission | null = null
    try {
      submission = await readJson<PermitSubmission>(path.join(folder, 'submission.json'))
    } catch (error: any) {
      if (error?.code !== 'ENOENT' && !(error instanceof SyntaxError)) {
        throw error
      }
    }
    return { ...statusFile, submission }
  }

  /**
   * Continues a cached submission from its saved status, with the same result shape as submitCase.
   * - `pending` or `failed` never sent: runs again from rule loading.
   * - Sent before (attempts > 0) with no caObjectId, whatever the status: looks for a case made by
   *   the earlier attempt before sending again. An unknown or sending one inside the quiet period
   *   (attemptStartedAt + LOCK_STALE_MS) sends nothing and stays unknown.
   * - `partial`: redoes the documents that are not ok, then reads the case back.
   * - `complete`, `invalid`, `needsReview`: rejects with NOT_RESUBMITTABLE.
   * A pending or sending status seen while holding the lock was left by a crashed call.
   */
  async function resubmit(options: ResubmitOptions): Promise<SubmissionResult> {
    const cacheDir = assertCacheDir(options?.cacheDir)
    const { submissionId } = options
    assertSubmissionId(submissionId)
    assertCreateTimeoutMs(options.createTimeoutMs)

    const folder = await findSubmissionFolder(cacheDir, submissionId)
    if (folder === null) {
      throw new Error(`No cached submission has the id "${submissionId}".`)
    }
    assertResubmittable(await readStatusFile(folder, submissionId))
    const submission = await readSubmissionFile(folder, submissionId)

    const lock = await acquireLock(folder)
    const lockedTransport = refreshingLock(transport, lock)
    try {
      // Read again under the lock: another call may have finished this submission meanwhile.
      const statusFile = await readStatusFile(folder, submissionId)
      lockChecks.set(statusFile, lock.assertHeld)
      assertResubmittable(statusFile)

      if (statusFile.caObjectId !== null) {
        await continueCreatedCase(lockedTransport, folder, statusFile, submission)
        return buildResult(statusFile)
      }

      // A create may have reached Permit on any earlier attempt, even one that ended failed.
      if (statusFile.attempts > 0) {
        const nextStep = await resolveEarlierAttempt(lockedTransport, folder, statusFile, submission)
        if (nextStep === 'done') {
          return buildResult(statusFile)
        }
      }

      await runFromRules(lockedTransport, {
        folder,
        statusFile,
        submission,
        documentSizes: await cachedDocumentSizes(folder, statusFile),
        signal: options.signal,
        createTimeoutMs: options.createTimeoutMs
      })
      return buildResult(statusFile)
    } finally {
      await lock.release()
    }
  }

  /**
   * Runs resubmit on each cached submission whose status is in `statuses` (default failed, unknown, partial), oldest first.
   * Crashed pending and sending submissions count as failed and unknown, as in listSubmissions.
   * A partial submission whose only open errors are LABEL_NOT_PERMITTED is skipped, because retrying cannot fix a missing
   * permission. A locked submission is skipped. An error on one submission is recorded and the loop continues.
   * `limit` caps the submissions worked on; skipped ones do not count toward it.
   */
  async function resubmitFailed(options: ResubmitFailedOptions): Promise<ResubmitFailedItem[]> {
    const cacheDir = assertCacheDir(options?.cacheDir)
    const statuses = options.statuses ?? DEFAULT_RESUBMIT_STATUSES
    const { limit } = options
    if (limit !== undefined && (!Number.isInteger(limit) || limit < 1)) {
      throw new TypeError('options.limit must be a positive integer.')
    }

    const candidates: Array<{ folder: string; statusFile: SubmissionStatusFile }> = []
    for (const { folder, status } of await scanSubmissions(cacheDir)) {
      if (status === null) {
        continue
      }
      if (statuses.includes(await effectiveStatus(folder, status.status))) {
        candidates.push({ folder, statusFile: status })
      }
    }
    candidates.sort((first, second) => createdTimeOf(first) - createdTimeOf(second))

    const items: ResubmitFailedItem[] = []
    let workedOn = 0
    for (const { statusFile } of candidates) {
      if (limit !== undefined && workedOn >= limit) {
        break
      }
      const { submissionId } = statusFile
      if (hasOnlyLabelPermissionErrors(statusFile)) {
        items.push({ submissionId, skipped: LABEL_NOT_PERMITTED_SKIP })
        continue
      }
      try {
        workedOn += 1
        items.push({ submissionId, result: await resubmit({ cacheDir, submissionId }) })
      } catch (error: any) {
        if (error instanceof TUError && error.Code === SUBMISSION_LOCKED_CODE) {
          workedOn -= 1
          items.push({ submissionId, skipped: 'SUBMISSION_LOCKED' })
          continue
        }
        items.push({ submissionId, error: error?.Message ?? error?.message ?? String(error) })
      }
    }
    return items
  }

  /**
   * Deletes cached submissions created more than `olderThanDays` days ago, then empty day and month folders.
   * Only complete and invalid submissions go unless `includeUnfinished` is true. A submission with a fresh lock is kept.
   * An unreadable status.json is dated from its folder and counts as unfinished.
   */
  async function rotateSubmissions(options: RotateSubmissionsOptions): Promise<RotateSubmissionsResult> {
    const cacheDir = assertCacheDir(options?.cacheDir)
    const { olderThanDays, includeUnfinished = false } = options
    if (typeof olderThanDays !== 'number' || !Number.isInteger(olderThanDays) || olderThanDays < 0) {
      throw new TypeError('options.olderThanDays must be a non-negative integer.')
    }
    const cutoffTime = Date.now() - olderThanDays * MS_PER_DAY

    const removed: string[] = []
    const kept: string[] = []
    for (const { folder, status } of await scanSubmissions(cacheDir)) {
      const submissionId = path.basename(folder)
      const isFinished = status !== null && FINISHED_STATUSES.includes(status.status)
      const createdTime = status === null ? folderDate(folder).getTime() : createdTimeOf({ folder, statusFile: status })
      const isOldEnough = createdTime < cutoffTime
      if (!isOldEnough || (!isFinished && !includeUnfinished) || (await hasFreshLock(folder))) {
        kept.push(submissionId)
        continue
      }
      await removeSubmissionFolder(folder)
      removed.push(submissionId)
    }
    await removeEmptyDateFolders(cacheDir)
    return { removed, kept }
  }

  return { submitCase, listSubmissions, getSubmission, resubmit, resubmitFailed, rotateSubmissions }
}
