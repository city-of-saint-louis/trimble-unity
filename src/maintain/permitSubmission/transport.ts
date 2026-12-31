/**
 * How the submission steps send their requests.
 */

import type { TemplateDefaults } from '../permitTemplateDefaults'
import type { MaintainRequest, MaintainUpload } from '../requestTypes'

export type SubmissionTransport = {
  request: MaintainRequest
  upload: MaintainUpload
  getTemplateDefaults: (busCaseId: number) => Promise<TemplateDefaults>
  /** Set while a lock is held: rejects with SUBMISSION_LOCKED once another call has taken the lock over. */
  assertLockHeld?: () => Promise<void>
}
