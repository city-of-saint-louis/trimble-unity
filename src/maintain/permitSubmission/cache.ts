import { randomBytes } from 'node:crypto'
import { link, mkdir, open, readdir, readFile, rename, rm, rmdir, stat, utimes, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { TUError } from '../../error'
import type { SubmissionStatusFile } from './types'

/** TUError codes for cache failures. */
export const SUBMISSION_EXISTS_CODE = 200
export const SUBMISSION_LOCKED_CODE = 201
export const NOT_RESUBMITTABLE_CODE = 202

const SUBMISSION_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/
/** Device names Windows reserves in any case, with or without an extension; a folder cannot use them. */
const WINDOWS_RESERVED_NAME_PATTERN = /^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(\..*)?$/i
const MONTH_FOLDER_PATTERN = /^\d{4}-\d{2}$/
const DAY_FOLDER_PATTERN = /^\d{2}$/
const MAX_FILE_NAME_LENGTH = 100
/** A lock older than this (15 minutes) belongs to a crashed call. */
export const LOCK_STALE_MS = 900000

export function assertSubmissionId(id: string): void {
  // Windows drops a trailing "." from a folder name, so such an ID would not be found again.
  if (
    typeof id !== 'string' ||
    !SUBMISSION_ID_PATTERN.test(id) ||
    id.endsWith('.') ||
    WINDOWS_RESERVED_NAME_PATTERN.test(id)
  ) {
    throw new TypeError(
      'submissionId must be 1 to 100 characters of letters, digits, ".", "_" or "-", starting with a letter or digit, ' +
        'not ending in "." and not a Windows device name such as CON or NUL.'
    )
  }
}

/** `<cacheDir>/<YYYY-MM>/<DD>/<submissionId>`, with the date in UTC. */
export function submissionFolder(cacheDir: string, submissionId: string, createdAt: Date): string {
  assertSubmissionId(submissionId)
  const month = createdAt.toISOString().slice(0, 7)
  const day = createdAt.toISOString().slice(8, 10)
  return path.join(cacheDir, month, day, submissionId)
}

/**
 * `<index>-<base name>`. The name is reduced to its base name and characters
 * outside `[A-Za-z0-9._ -]` become `_`, so it can never leave the files folder.
 */
export function safeFileName(index: number, fileName: string): string {
  const segments = String(fileName).split(/[\\/]/)
  let baseName = (segments[segments.length - 1] ?? '').replace(/[^A-Za-z0-9._ -]/g, '_')
  baseName = baseName.replace(/[. ]+$/, match => '_'.repeat(match.length))
  if (baseName === '') {
    baseName = 'file'
  }
  return `${index}-${baseName.slice(-MAX_FILE_NAME_LENGTH)}`
}

function submissionExistsError(submissionId: string): TUError {
  return new TUError(SUBMISSION_EXISTS_CODE, `SUBMISSION_EXISTS: submission "${submissionId}" is already in the cache.`)
}

async function listDirectory(directory: string): Promise<string[]> {
  try {
    return await readdir(directory)
  } catch (error: any) {
    if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR') {
      return []
    }
    throw error
  }
}

/**
 * Walks `<cacheDir>/<YYYY-MM>/<DD>/*`, ignoring other names. `status` is null
 * when a folder's `status.json` is missing or is not valid JSON.
 */
export async function scanSubmissions(
  cacheDir: string
): Promise<Array<{ folder: string; status: SubmissionStatusFile | null }>> {
  const found: Array<{ folder: string; status: SubmissionStatusFile | null }> = []
  for (const month of await listDirectory(cacheDir)) {
    if (!MONTH_FOLDER_PATTERN.test(month)) {
      continue
    }
    for (const day of await listDirectory(path.join(cacheDir, month))) {
      if (!DAY_FOLDER_PATTERN.test(day)) {
        continue
      }
      const dayFolder = path.join(cacheDir, month, day)
      for (const name of await listDirectory(dayFolder)) {
        const folder = path.join(dayFolder, name)
        if (!(await isDirectory(folder))) {
          continue
        }
        found.push({ folder, status: await readStatusOrNull(folder) })
      }
    }
  }
  return found
}

async function isDirectory(candidate: string): Promise<boolean> {
  try {
    return (await stat(candidate)).isDirectory()
  } catch (error: any) {
    if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR') {
      return false
    }
    throw error
  }
}

/**
 * Any read or parse error makes the status unreadable, so one damaged folder cannot stop a
 * listing or a scan. getSubmission and resubmit read the file themselves and still reject.
 */
async function readStatusOrNull(folder: string): Promise<SubmissionStatusFile | null> {
  try {
    return await readJson<SubmissionStatusFile>(path.join(folder, 'status.json'))
  } catch {
    return null
  }
}

/** Searches every day folder under `cacheDir`, not only today's, by folder name only: no status.json is read. */
export async function findSubmissionFolder(cacheDir: string, submissionId: string): Promise<string | null> {
  assertSubmissionId(submissionId)
  for (const month of await listDirectory(cacheDir)) {
    if (!MONTH_FOLDER_PATTERN.test(month)) {
      continue
    }
    for (const day of await listDirectory(path.join(cacheDir, month))) {
      if (!DAY_FOLDER_PATTERN.test(day)) {
        continue
      }
      const folder = path.join(cacheDir, month, day, submissionId)
      if (await isDirectory(folder)) {
        return folder
      }
    }
  }
  return null
}

/** Creates the submission folder and its `files` folder; rejects with SUBMISSION_EXISTS if the ID is already cached. */
export async function createSubmissionFolder(folder: string): Promise<void> {
  const submissionId = path.basename(folder)
  const cacheDir = path.dirname(path.dirname(path.dirname(folder)))

  if (await findSubmissionFolder(cacheDir, submissionId)) {
    throw submissionExistsError(submissionId)
  }

  await mkdir(path.dirname(folder), { recursive: true })
  try {
    // Not recursive, so two calls racing for the same ID cannot both succeed.
    await mkdir(folder)
  } catch (error: any) {
    if (error?.code === 'EEXIST') {
      throw submissionExistsError(submissionId)
    }
    throw error
  }
  await mkdir(path.join(folder, 'files'))
}

/** Writes `<file>.<random>.tmp` then renames it over `file`, so readers never see a partial file. */
export async function writeJsonAtomic(file: string, value: unknown): Promise<void> {
  const temporaryFile = `${file}.${randomBytes(6).toString('hex')}.tmp`
  try {
    await writeFile(temporaryFile, JSON.stringify(value, null, 2), 'utf8')
    await rename(temporaryFile, file)
  } catch (error) {
    await rm(temporaryFile, { force: true })
    throw error
  }
}

export async function readJson<T>(file: string): Promise<T> {
  return JSON.parse(await readFile(file, 'utf8')) as T
}

function submissionLockedError(folder: string): TUError {
  return new TUError(
    SUBMISSION_LOCKED_CODE,
    `SUBMISSION_LOCKED: submission "${path.basename(folder)}" is being worked on by another call.`
  )
}

/** Creates the lock file holding `token`, or resolves false when a lock already exists. */
async function createLockFile(lockFile: string, token: string): Promise<boolean> {
  let handle
  try {
    handle = await open(lockFile, 'wx')
  } catch (error: any) {
    if (error?.code === 'EEXIST') {
      return false
    }
    throw error
  }
  try {
    await handle.writeFile(token, 'utf8')
  } finally {
    await handle.close()
  }
  return true
}

/** The lock file's token, or null when there is no lock file. */
async function readLockToken(lockFile: string): Promise<string | null> {
  try {
    return await readFile(lockFile, 'utf8')
  } catch (error: any) {
    if (error?.code === 'ENOENT') {
      return null
    }
    throw error
  }
}

async function lockAgeMsOrNull(lockFile: string): Promise<number | null> {
  try {
    return Date.now() - (await stat(lockFile)).mtimeMs
  } catch (error: any) {
    if (error?.code === 'ENOENT') {
      return null
    }
    throw error
  }
}

/**
 * Errors that mean another caller moved or deleted the lock first. On Windows a file another
 * caller has deleted, but still has open, refuses a rename with EPERM until it is gone.
 */
function isLostClaimError(error: any): boolean {
  return error?.code === 'ENOENT' || error?.code === 'EPERM' || error?.code === 'EACCES' || error?.code === 'EBUSY'
}

/**
 * Tries to take a stale lock out of the way by renaming it to a name only this caller knows.
 * - `claimed`: this caller's rename moved the stale lock aside; it may now create its own.
 * - `gone`: there was no lock to claim (released, or claimed by another caller first).
 * - `held`: the lock is fresh, so another call is working on the submission.
 * A lock that turns out to be fresh after the rename (it replaced the stale one meanwhile) is put back.
 *
 * On Windows two renames of the same file can both resolve (the later one moves the file again),
 * so the claim is only decided when this caller deletes the stale lock under its own claim name:
 * the file has one name at a time, so only one caller can do that.
 */
export async function claimStaleLock(
  lockFile: string,
  staleAfterMs: number = LOCK_STALE_MS
): Promise<'claimed' | 'gone' | 'held'> {
  const lockAgeMs = await lockAgeMsOrNull(lockFile)
  if (lockAgeMs === null) {
    return 'gone'
  }
  if (lockAgeMs <= staleAfterMs) {
    return 'held'
  }
  const staleToken = await readLockToken(lockFile)
  if (staleToken === null) {
    return 'gone'
  }

  const claimFile = `${lockFile}.${randomBytes(6).toString('hex')}`
  try {
    await rename(lockFile, claimFile)
  } catch (error: any) {
    if (isLostClaimError(error)) {
      return 'gone'
    }
    throw error
  }

  const claimedAgeMs = await lockAgeMsOrNull(claimFile)
  const claimedToken = await readLockToken(claimFile)
  if (claimedAgeMs === null || claimedToken === null) {
    // Another caller's rename moved the file on from this claim name.
    return 'gone'
  }
  if (claimedToken === staleToken && claimedAgeMs > staleAfterMs) {
    try {
      await rm(claimFile)
    } catch (error: any) {
      if (isLostClaimError(error)) {
        return 'gone'
      }
      throw error
    }
    return 'claimed'
  }

  // The rename moved a newer, fresh lock. link fails rather than overwrite a lock made since.
  try {
    await link(claimFile, lockFile)
  } catch (error: any) {
    if (error?.code !== 'EEXIST' && !isLostClaimError(error)) {
      throw error
    }
  } finally {
    await rm(claimFile, { force: true })
  }
  return 'held'
}

/**
 * A held lock. `refresh` keeps it fresh during a long run and `release` removes it, both only while
 * it is still this caller's. `assertHeld` rejects with SUBMISSION_LOCKED once another call has taken
 * it over (or it is gone), so a call that stalled past the stale age stops before sending anything.
 */
export type SubmissionLock = {
  refresh: () => Promise<void>
  release: () => Promise<void>
  assertHeld: () => Promise<void>
}

/**
 * Takes the folder's lock, writing a random token into it. A lock older than `staleAfterMs` is
 * claimed by rename and replaced; a fresh one rejects with SUBMISSION_LOCKED.
 */
export async function acquireLock(folder: string, staleAfterMs: number = LOCK_STALE_MS): Promise<SubmissionLock> {
  const lockFile = path.join(folder, 'lock')
  const token = randomBytes(16).toString('hex')

  if (!(await createLockFile(lockFile, token))) {
    const claim = await claimStaleLock(lockFile, staleAfterMs)
    if (claim === 'held') {
      throw submissionLockedError(folder)
    }
    // Creating with 'wx' is atomic, so if two callers get here only one succeeds.
    if (!(await createLockFile(lockFile, token))) {
      throw submissionLockedError(folder)
    }
  }

  return {
    refresh: async () => {
      // Never touch a lock another call has taken over.
      if ((await readLockToken(lockFile)) !== token) {
        return
      }
      const now = new Date()
      try {
        await utimes(lockFile, now, now)
      } catch (error: any) {
        if (error?.code !== 'ENOENT') {
          throw error
        }
      }
    },
    release: async () => {
      if ((await readLockToken(lockFile)) === token) {
        await rm(lockFile, { force: true })
      }
    },
    assertHeld: async () => {
      if ((await readLockToken(lockFile)) !== token) {
        throw new TUError(
          SUBMISSION_LOCKED_CODE,
          `SUBMISSION_LOCKED: the lock on submission "${path.basename(folder)}" was taken over by another call, so this call stopped.`
        )
      }
    }
  }
}

/** True when the folder has a lock that is not stale, meaning a call is working on it. */
export async function hasFreshLock(folder: string, staleAfterMs: number = LOCK_STALE_MS): Promise<boolean> {
  try {
    const lockAgeMs = Date.now() - (await stat(path.join(folder, 'lock'))).mtimeMs
    return lockAgeMs <= staleAfterMs
  } catch (error: any) {
    if (error?.code === 'ENOENT') {
      return false
    }
    throw error
  }
}

/** Deletes one submission folder. Call it only with a path that `scanSubmissions` returned. */
export async function removeSubmissionFolder(folder: string): Promise<void> {
  await rm(folder, { recursive: true })
}

/** Removes empty `<DD>` and `<YYYY-MM>` folders. `rmdir` fails on a folder that has content, so nothing else can go. */
export async function removeEmptyDateFolders(cacheDir: string): Promise<void> {
  for (const month of await listDirectory(cacheDir)) {
    if (!MONTH_FOLDER_PATTERN.test(month)) {
      continue
    }
    const monthFolder = path.join(cacheDir, month)
    for (const day of await listDirectory(monthFolder)) {
      if (DAY_FOLDER_PATTERN.test(day)) {
        await removeIfEmpty(path.join(monthFolder, day))
      }
    }
    await removeIfEmpty(monthFolder)
  }
}

async function removeIfEmpty(folder: string): Promise<void> {
  try {
    await rmdir(folder)
  } catch (error: any) {
    if (error?.code === 'ENOTEMPTY' || error?.code === 'EEXIST' || error?.code === 'ENOENT' || error?.code === 'ENOTDIR') {
      return
    }
    throw error
  }
}
