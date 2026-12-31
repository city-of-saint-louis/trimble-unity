/**
 * The saved status of a submission, and the result built from it.
 */

import path from 'node:path'
import { writeJsonAtomic } from './cache'
import type { SubmissionIssue, SubmissionResult, SubmissionStatusFile } from './types'

export const CREATE_CALL = 'Pll/Case/CreateFromIntake'

export const hasBlockingIssue = (issues: SubmissionIssue[]): boolean => issues.some(item => item.severity === 'error')

/**
 * The lock check for each in-memory status file a call holds the lock for, registered by submitCase and
 * resubmit as soon as they have it. Kept here rather than passed through every step, so that no save
 * can skip it.
 */
export const lockChecks = new WeakMap<SubmissionStatusFile, () => Promise<void>>()

/**
 * Saves the status. First checks that the call still holds the lock: a call that stalled and lost it
 * rejects with SUBMISSION_LOCKED rather than write its stale copy over the record of the call that
 * took over.
 */
export async function saveStatus(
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

export function buildResult(statusFile: SubmissionStatusFile): SubmissionResult {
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

/** Final status: needsReview beats partial, which beats complete. An ambiguous earlier upload needs review too. */
export function finalStatusOf(statusFile: SubmissionStatusFile): SubmissionStatusFile['status'] {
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
