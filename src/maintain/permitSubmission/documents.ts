/**
 * Uploads and labels a case's documents.
 */

import { readFile } from 'node:fs/promises'
import path from 'node:path'
import type { MaintainRequest, MaintainUpload } from '../requestTypes'
import { classifyFailure, permitMessageOf } from './errors'
import { saveStatus } from './status'
import type { SubmissionTransport } from './transport'
import type { DocumentState, PermitSubmission, SubmissionIssue, SubmissionStatusFile } from './types'

const UPLOAD_CALL = 'Pll/CaseRelDocs/Add'
const LABEL_CALL = 'Pll/CaseRelDocs/Update'
export const DOCUMENTS_READ_CALL = 'Pll/CaseRelDocs/ByCaObjectId'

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
  upload: MaintainUpload,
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
export async function labelDocument(request: MaintainRequest, document: DocumentState): Promise<SubmissionIssue | null> {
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
  upload: MaintainUpload,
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
export async function documentsStep(transport: SubmissionTransport, folder: string, statusFile: SubmissionStatusFile, submission: PermitSubmission): Promise<void> {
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
