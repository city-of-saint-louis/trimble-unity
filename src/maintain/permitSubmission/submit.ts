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
  isLockStale,
  readJson,
  scanSubmissions,
  safeFileName,
  submissionFolder,
  writeJsonAtomic
} from './cache'
import { buildIntakePayload, type IntakePayload } from './intakePayload'
import { compareReadBack } from './readBack'
import type {
  DocumentState,
  GetSubmissionOptions,
  ListSubmissionsOptions,
  PermitSubmission,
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
}

const CREATE_CALL = 'Pll/Case/CreateFromIntake'
const DEFAULT_CREATE_TIMEOUT_MS = 120000
const UPLOAD_CALL = 'Pll/CaseRelDocs/Add'
const LABEL_CALL = 'Pll/CaseRelDocs/Update'
const DOC_LABEL_CALL = 'Pll/BusCaseDocLabel/GetByBusCaseId'
const ADDRESS_READ_CALL = 'Pll/CaseAddress/ByCaObjectId'
const PEOPLE_READ_CALL = 'Pll/CasePeople/ByCaObjectId'
const DOCUMENTS_READ_CALL = 'Pll/CaseRelDocs/ByCaObjectId'
const DETAIL_READ_CALL = 'Pll/CaseDataDetail/SearchObject'
/** SearchObject ignores a case filter, so every row comes back; above this many the details are not verified. */
const DETAIL_READBACK_ROW_LIMIT = 5000
const PREFERENCE_CALL = 'Ams/Designer/GlobalPreference'
const TEMPLATE_DEFAULTS_CALL = 'permit.getTemplateDefaults'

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

/** Rejects with a TypeError for anything that is a programming error, before disk or network is touched. */
async function checkSubmitArguments(submission: PermitSubmission, options: SubmitOptions): Promise<SubmitArguments> {
  const cacheDir = options?.cacheDir
  if (typeof cacheDir !== 'string' || !path.isAbsolute(cacheDir)) {
    throw new TypeError('options.cacheDir is required and must be an absolute path.')
  }

  const submissionId = options.submissionId ?? randomUUID()
  assertSubmissionId(submissionId)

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
    if (submission[listName] !== undefined && !Array.isArray(submission[listName])) {
      throw new TypeError(`${listName} must be an array.`)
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

const permitMessageOf = (error: any): string | undefined => {
  const message = error?.Message ?? error?.message
  return typeof message === 'string' ? message : undefined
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
 * A Permit envelope with Status != 0 is a plain object (a refusal): the case was not created.
 * Anything else, including every TUError, leaves it unknown whether the case exists.
 */
export function classifyFailure(error: unknown): 'failed' | 'unknown' {
  if (error instanceof TUError || !isPlainObject(error)) {
    return 'unknown'
  }
  const status = (error as { Status?: unknown }).Status
  if (typeof status === 'number' && status !== 0) {
    return 'failed'
  }
  return 'unknown'
}

const hasBlockingIssue = (issues: SubmissionIssue[]): boolean => issues.some(item => item.severity === 'error')

async function saveStatus(
  folder: string,
  statusFile: SubmissionStatusFile,
  status: SubmissionStatusFile['status'],
  issues: SubmissionIssue[]
): Promise<void> {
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
  const { folder, statusFile, submission, template, issues, createTimeoutMs } = input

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
        createIssue('CREATE_FAILED', 'Permit refused to create the case.', permitMessage)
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
  code: 'UPLOAD_FAILED' | 'UPLOAD_UNKNOWN' | 'LABEL_FAILED' | 'LABEL_NOT_PERMITTED',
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
 * Uploads and labels every document of a created case, one at a time, saving status.json after each.
 * A label is only attempted once its upload is ok. The status stays partial; read-back sets the final one.
 */
async function documentsStep(transport: SubmissionTransport, folder: string, statusFile: SubmissionStatusFile, submission: PermitSubmission): Promise<void> {
  const caObjectId = statusFile.caObjectId as number
  const issues = [...statusFile.issues]

  for (const document of statusFile.documents) {
    const contentType = submission.documents?.[document.index]?.contentType

    // Saved before the call: a crash during the upload leaves the document unknown.
    document.uploadState = 'unknown'
    await saveStatus(folder, statusFile, statusFile.status, issues)

    let bytes: Buffer | null = null
    let readError: unknown
    try {
      bytes = await readFile(path.join(folder, document.cachedFile))
    } catch (error) {
      readError = error
    }

    let uploadProblem: SubmissionIssue | null
    if (bytes === null) {
      document.uploadState = 'failed'
      uploadProblem = documentIssue(
        'UPLOAD_FAILED',
        document,
        `The cached file for document ${document.index} could not be read, so it was not uploaded.`,
        UPLOAD_CALL,
        permitMessageOf(readError)
      )
    } else {
      uploadProblem = await uploadDocument(transport.upload, caObjectId, document, bytes, contentType)
    }
    if (uploadProblem !== null) {
      issues.push(uploadProblem)
    } else {
      const labelProblem = await labelDocument(transport.request, document)
      if (labelProblem !== null) {
        issues.push(labelProblem)
      }
    }
    await saveStatus(folder, statusFile, statusFile.status, issues)
  }
}

/**
 * The detail rows saved on one case, or null when they cannot be checked.
 * Kept in one place so the endpoint can change: SearchObject ignores its CaObjectId filter,
 * so all rows are read and filtered here.
 */
async function readDetailRows(request: Request, caObjectId: number): Promise<any[] | null> {
  const response = await request(DETAIL_READ_CALL, {})
  const rows: any[] = Array.isArray(response?.Value) ? response.Value : []
  if (rows.length > DETAIL_READBACK_ROW_LIMIT) {
    return null
  }
  return rows.filter(row => row?.CaObjectId === caObjectId)
}

const valueRowsOf = (response: any): any[] => (Array.isArray(response?.Value) ? response.Value : [])

/** Final status: needsReview beats partial, which beats complete. */
function finalStatusOf(statusFile: SubmissionStatusFile): SubmissionStatusFile['status'] {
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

/** Builds the public submission functions from the three transport functions. */
function assertCacheDir(cacheDir: unknown): string {
  if (typeof cacheDir !== 'string' || !path.isAbsolute(cacheDir)) {
    throw new TypeError('options.cacheDir is required and must be an absolute path.')
  }
  return cacheDir
}

/** A lock that outlived its call means the run crashed: pending never reached Permit, sending might have. */
async function effectiveStatus(
  folder: string,
  stored: SubmissionStatusFile['status']
): Promise<SubmissionStatusFile['status']> {
  if (stored !== 'pending' && stored !== 'sending') {
    return stored
  }
  if (!(await isLockStale(folder))) {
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
    const releaseLock = await acquireLock(folder)
    try {
      const { statusFile, documentSizes } = await writeSubmissionCache(folder, submissionId, submission, createdAt)

      const loaded = await loadRules(transport, submission.busCaseId)
      if (!loaded.ok) {
        await saveStatus(folder, statusFile, 'failed', [loaded.issue])
        return buildResult(statusFile)
      }

      const issues = validateSubmission(submission, { ...loaded.rules, documentSizes })
      if (hasBlockingIssue(issues)) {
        await saveStatus(folder, statusFile, 'invalid', issues)
        return buildResult(statusFile)
      }

      if (options.signal?.aborted) {
        await saveStatus(folder, statusFile, 'pending', [
          ...issues,
          {
            section: 'submission',
            code: 'ABORTED',
            severity: 'error',
            message: 'The submission was aborted before the create call.'
          }
        ])
        return buildResult(statusFile)
      }

      const { template } = loaded.rules
      await createCaseStep(transport.request, {
        folder,
        statusFile,
        submission,
        template,
        issues,
        createTimeoutMs: options.createTimeoutMs
      })
      if (statusFile.caObjectId !== null) {
        await documentsStep(transport, folder, statusFile, submission)
        await readBackStep(transport.request, folder, statusFile, buildIntakePayload(submission, template))
      }
      return buildResult(statusFile)
    } finally {
      await releaseLock()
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

    let statusFile: SubmissionStatusFile
    try {
      statusFile = await readJson<SubmissionStatusFile>(path.join(folder, 'status.json'))
    } catch (error: any) {
      if (error?.code === 'ENOENT' || error instanceof SyntaxError) {
        throw new Error(`The status.json for submission "${submissionId}" is missing or unreadable.`)
      }
      throw error
    }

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

  return { submitCase, listSubmissions, getSubmission }
}
