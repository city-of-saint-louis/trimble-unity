/**
 * Describes cached submissions for listing and clean-up.
 */

import path from 'node:path'
import { hasFreshLock } from './cache'
import type { SubmissionListItem, SubmissionStatusFile } from './types'

/**
 * Every writer holds the lock while status.json says pending or sending, so a missing or stale lock
 * means the run ended without finishing: pending never reached Permit, sending might have.
 */
export async function effectiveStatus(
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
export function folderDate(folder: string): Date {
  const dayFolder = path.dirname(folder)
  const day = path.basename(dayFolder)
  const month = path.basename(path.dirname(dayFolder))
  return new Date(`${month}-${day}T00:00:00.000Z`)
}

export async function toListItem(entry: { folder: string; status: SubmissionStatusFile | null }): Promise<SubmissionListItem> {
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

export const sortTimeOf = (item: SubmissionListItem): number => {
  const date = item.createdAt === null ? folderDate(item.folder) : new Date(item.createdAt)
  return date.getTime()
}

/** The creation time, from the folder's date when createdAt is missing or not a date. */
export function createdTimeOf(entry: { folder: string; statusFile: SubmissionStatusFile }): number {
  const createdTime = new Date(entry.statusFile.createdAt).getTime()
  if (Number.isNaN(createdTime)) {
    return folderDate(entry.folder).getTime()
  }
  return createdTime
}
