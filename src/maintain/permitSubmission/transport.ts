/**
 * How the submission steps send their requests.
 */

import type { TemplateDefaults } from '../permitTemplateDefaults'

export type Request = (servicePath: string, data?: Record<string, unknown>, options?: { timeoutMs?: number }) => Promise<any>

export type Upload = (servicePath: string, form: FormData, options?: { timeoutMs?: number }) => Promise<any>

export type SubmissionTransport = {
  request: Request
  upload: Upload
  getTemplateDefaults: (busCaseId: number) => Promise<TemplateDefaults>
  /** Set while a lock is held: rejects with SUBMISSION_LOCKED once another call has taken the lock over. */
  assertLockHeld?: () => Promise<void>
}
