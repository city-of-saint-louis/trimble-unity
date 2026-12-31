import path from 'node:path'
import { TUError } from '../../error'
import {
  acquireLock,
  assertSubmissionId,
  createSubmissionFolder,
  findSubmissionFolder,
  hasFreshLock,
  NOT_RESUBMITTABLE_CODE,
  readJson,
  removeEmptyDateFolders,
  removeSubmissionFolder,
  scanSubmissions,
  SUBMISSION_LOCKED_CODE,
  submissionFolder,
  type SubmissionLock
} from './cache'
import { runFromRules } from './createCase'
import { continueCreatedCase, resolveEarlierAttempt } from './earlierCase'
import { createdTimeOf, effectiveStatus, folderDate, sortTimeOf, toListItem } from './listing'
import { buildResult, lockChecks } from './status'
import { cachedDocumentSizes, readStatusFile, readSubmissionFile, writeSubmissionCache } from './submissionFiles'
import { assertCacheDir, assertCreateTimeoutMs, checkSubmitArguments } from './submitArguments'
import type { SubmissionTransport } from './transport'
import type {
  GetSubmissionOptions,
  ListSubmissionsOptions,
  PermitSubmission,
  ResubmitFailedItem,
  ResubmitFailedOptions,
  ResubmitOptions,
  RotateSubmissionsOptions,
  RotateSubmissionsResult,
  SubmissionDetails,
  SubmissionListItem,
  SubmissionResult,
  SubmissionStatusFile,
  SubmitOptions
} from './types'

const NOT_RESUBMITTABLE_STATUSES: ReadonlyArray<SubmissionStatusFile['status']> = ['complete', 'invalid', 'needsReview']

function assertResubmittable(statusFile: SubmissionStatusFile): void {
  if (NOT_RESUBMITTABLE_STATUSES.includes(statusFile.status)) {
    throw new TUError(NOT_RESUBMITTABLE_CODE, `NOT_RESUBMITTABLE: ${statusFile.status}`)
  }
}

const DEFAULT_RESUBMIT_STATUSES: SubmissionStatusFile['status'][] = ['failed', 'unknown', 'partial']
const FINISHED_STATUSES: SubmissionStatusFile['status'][] = ['complete', 'invalid']
const MS_PER_DAY = 86400000
const LABEL_NOT_PERMITTED_SKIP = 'LABEL_NOT_PERMITTED: grant Related Documents \u2013 Edit, then call resubmit'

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

/** Builds the public submission functions from the three transport functions. */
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
