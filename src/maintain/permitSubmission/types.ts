/** Public and cache types for permit case submission. See design/2026-12-17-pll-submit-case-design.md. */

export type SubmissionStatus =
  'pending' | 'sending' | 'invalid' | 'failed' | 'unknown' | 'partial' | 'complete' | 'needsReview'

export type IssueSection = 'validation' | 'template' | 'case' | 'documents' | 'verification' | 'submission'
export type IssueDataSet = 'addresses' | 'people' | 'dataDetails' | 'documents' | 'case'

export type SubmissionIssue = {
  section: IssueSection
  dataSet?: IssueDataSet
  index?: number
  field?: string
  code: string
  message: string
  severity: 'error' | 'warning'
  call?: string
  permitMessage?: string
}

export type PermitAddressInput = {
  /** The asset's ID. Preferred over street fields when the case is about an asset. */
  assetId?: string
  /** The asset's type. Required with assetId. */
  assetType?: string
  /** Sent as FeatureAssetId. Defaults to assetId, which is usually the same value. */
  featureAssetId?: string
  /** Sent as FeatureClass. Defaults to assetType, which is usually the same value. */
  featureClass?: string
  streetNumber?: string
  streetName?: string
  streetType?: string
  streetDirection?: string
  suite?: string
  city?: string
  state?: string
  zip?: string
  crossStreet?: string
}

export type PermitPersonInput = {
  role: string | number
  name?: string
  company?: string
  address?: string
  city?: string
  state?: string
  zip?: string
  email?: string
  phone?: string
  mobile?: string
  comment?: string
}

export type PermitDocumentInput = {
  label: string
  fileName: string
  content?: Buffer | Uint8Array
  /**
   * Absolute path of a file to attach instead of `content`. Never take it from user input: whatever file it
   * names is attached to the case, so a user could read any file the server can.
   */
  path?: string
  contentType?: string
  comment?: string
}

export type PermitSubmission = {
  busCaseId: number
  caseName?: string
  location?: string
  addresses?: PermitAddressInput[]
  people?: PermitPersonInput[]
  dataDetails?: Record<string, unknown>
  documents?: PermitDocumentInput[]
}

export type SubmitOptions = {
  /** Absolute path of the cache folder. Required on every call; there is no default. */
  cacheDir: string
  submissionId?: string
  signal?: AbortSignal
  createTimeoutMs?: number
}

export type DocumentState = {
  index: number
  labelText: string
  fileName: string
  cachedFile: string
  caRelDocId: number | null
  uploadState: 'pending' | 'ok' | 'failed' | 'unknown'
  labelState: 'pending' | 'ok' | 'failed' | 'notPermitted'
}

export type SubmissionStatusFile = {
  submissionId: string
  status: SubmissionStatus
  createdAt: string
  updatedAt: string
  attempts: number
  attemptStartedAt: string | null
  caObjectId: number | null
  caseNumber: string | null
  documents: DocumentState[]
  issues: SubmissionIssue[]
}

export type SubmissionResult = {
  submissionId: string
  // 'pending' appears here only when the submission was aborted before the create call.
  status: Exclude<SubmissionStatus, 'sending'>
  caObjectId: number | null
  caseNumber: string | null
  sections: {
    validation: { ok: boolean; issues: SubmissionIssue[] }
    case: { ok: boolean; call: string; issues: SubmissionIssue[] }
    documents: Array<{
      index: number
      labelText: string
      fileName: string
      upload: { ok: boolean; caRelDocId: number | null }
      label: { ok: boolean }
    }>
    verification: { ok: boolean; issues: SubmissionIssue[] }
  }
  issues: SubmissionIssue[]
}

export type ListSubmissionsOptions = {
  cacheDir: string
  status?: SubmissionStatus | 'unreadable' | Array<SubmissionStatus | 'unreadable'>
  from?: Date
  to?: Date
}

export type SubmissionListItem = {
  submissionId: string
  status: SubmissionStatus | 'unreadable'
  createdAt: string | null
  updatedAt: string | null
  caObjectId: number | null
  caseNumber: string | null
  attempts: number
  folder: string
}

export type GetSubmissionOptions = { cacheDir: string; submissionId: string }

export type ResubmitOptions = { cacheDir: string; submissionId: string; signal?: AbortSignal; createTimeoutMs?: number }

export type SubmissionDetails = SubmissionStatusFile & { submission: PermitSubmission | null }

export type ResubmitFailedOptions = {
  cacheDir: string
  /** Statuses to pick up; defaults to failed, unknown and partial. */
  statuses?: SubmissionStatus[]
  /** The most submissions to work on in one call. Skipped ones do not count. */
  limit?: number
}

export type ResubmitFailedItem = {
  submissionId: string
  result?: SubmissionResult
  skipped?: string
  error?: string
}

export type RotateSubmissionsOptions = {
  cacheDir: string
  olderThanDays: number
  /** Also remove failed, unknown, partial, needsReview, pending, sending and unreadable submissions. */
  includeUnfinished?: boolean
}

export type RotateSubmissionsResult = { removed: string[]; kept: string[] }
