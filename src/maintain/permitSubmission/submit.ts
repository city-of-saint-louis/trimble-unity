import { randomUUID } from 'node:crypto'
import { copyFile, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'
import type { TemplateDefaults } from '../permitTemplateDefaults'
import {
  acquireLock,
  assertSubmissionId,
  createSubmissionFolder,
  safeFileName,
  submissionFolder,
  writeJsonAtomic
} from './cache'
import type {
  DocumentState,
  PermitSubmission,
  SubmissionIssue,
  SubmissionResult,
  SubmissionStatusFile,
  SubmitOptions
} from './types'
import { validateSubmission, type ValidationRules } from './validate'

type Request = (servicePath: string, data?: Record<string, unknown>, options?: { timeoutMs?: number }) => Promise<any>
type Upload = (servicePath: string, form: FormData, options?: { timeoutMs?: number }) => Promise<any>

export type SubmissionTransport = {
  request: Request
  // Not used until documents are uploaded (a later task).
  upload: Upload
  getTemplateDefaults: (busCaseId: number) => Promise<TemplateDefaults>
}

const CREATE_CALL = 'Pll/Case/CreateFromIntake'
const DOC_LABEL_CALL = 'Pll/BusCaseDocLabel/GetByBusCaseId'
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
      verification: { ok: false, issues: [] }
    },
    issues: statusFile.issues
  }
}

/** Builds the public submission functions from the three transport functions. */
export function createSubmissionService(transport: SubmissionTransport) {
  /**
   * Validates a permit case submission against its template and saves it to the cache.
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

      // The create call is added in a later task; until then a valid submission stays pending.
      await saveStatus(folder, statusFile, 'pending', issues)
      return buildResult(statusFile)
    } finally {
      await releaseLock()
    }
  }

  return { submitCase }
}
