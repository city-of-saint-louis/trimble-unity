/**
 * Checks callers' arguments before disk or network is touched.
 */

import { randomUUID } from 'node:crypto'
import { stat } from 'node:fs/promises'
import path from 'node:path'
import { assertSubmissionId, LOCK_STALE_MS } from './cache'
import type { PermitSubmission, SubmitOptions } from './types'
import { isPlainObject } from './values'

const MIN_CREATE_TIMEOUT_MS = 1000
/** The create call must end at least a minute before the lock it runs under could be taken as stale. */
const MAX_CREATE_TIMEOUT_MS = LOCK_STALE_MS - 60000

type SubmitArguments = { cacheDir: string; submissionId: string }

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
export function assertCreateTimeoutMs(createTimeoutMs: unknown): void {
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
export async function checkSubmitArguments(submission: PermitSubmission, options: SubmitOptions): Promise<SubmitArguments> {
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

export function assertCacheDir(cacheDir: unknown): string {
  if (typeof cacheDir !== 'string' || !path.isAbsolute(cacheDir)) {
    throw new TypeError('options.cacheDir is required and must be an absolute path.')
  }
  return cacheDir
}
