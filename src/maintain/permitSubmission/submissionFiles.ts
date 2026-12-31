/**
 * Writes and reads one submission's saved files.
 */

import { copyFile, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { readJson, safeFileName, writeJsonAtomic } from './cache'
import type { DocumentState, PermitSubmission, SubmissionStatusFile } from './types'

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
export async function writeSubmissionCache(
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

export async function readStatusFile(folder: string, submissionId: string): Promise<SubmissionStatusFile> {
  try {
    return await readJson<SubmissionStatusFile>(path.join(folder, 'status.json'))
  } catch (error: any) {
    if (error?.code === 'ENOENT' || error instanceof SyntaxError) {
      throw new Error(`The status.json for submission "${submissionId}" is missing or unreadable.`)
    }
    throw error
  }
}

export async function readSubmissionFile(folder: string, submissionId: string): Promise<PermitSubmission> {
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
export async function cachedDocumentSizes(folder: string, statusFile: SubmissionStatusFile): Promise<number[]> {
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
