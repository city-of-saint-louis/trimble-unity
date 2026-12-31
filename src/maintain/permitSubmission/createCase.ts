/**
 * Loads the template's rules, validates, and creates the case.
 */

import type { TemplateDefaults } from '../permitTemplateDefaults'
import type { MaintainRequest } from '../requestTypes'
import { documentsStep } from './documents'
import { classifyFailure, createFailureMessageOf, permitMessageOf, tagCall } from './errors'
import { buildIntakePayload } from './intakePayload'
import { CREATE_CALL, hasBlockingIssue, saveStatus } from './status'
import type { SubmissionTransport } from './transport'
import type { PermitSubmission, SubmissionIssue, SubmissionStatusFile } from './types'
import { validateSubmission, type ValidationRules } from './validate'
import { isPlainObject } from './values'
import { readBackStep } from './verifyCase'

const DEFAULT_CREATE_TIMEOUT_MS = 120000
const DOC_LABEL_CALL = 'Pll/BusCaseDocLabel/GetByBusCaseId'
const PREFERENCE_CALL = 'Ams/Designer/GlobalPreference'
export const TEMPLATE_DEFAULTS_CALL = 'permit.getTemplateDefaults'

type RuleLoadResult =
  | { ok: true; rules: Omit<ValidationRules, 'documentSizes'> }
  | { ok: false; issue: SubmissionIssue }

/** 'pdf|TXT' becomes ['pdf', 'txt']. Accepts the bare string or a preference row. */
function parseAllowedExtensions(preferenceValue: unknown): string[] {
  let text: unknown = preferenceValue
  if (Array.isArray(text)) {
    text = text[0]
  }
  if (isPlainObject(text)) {
    const row = text as Record<string, unknown>
    text = row.Value ?? row.DefaultValue
  }
  if (typeof text !== 'string') {
    return []
  }
  return text.split('|').map(extension => extension.trim().toLowerCase().replace(/^\./, '')).filter(Boolean)
}

/** Loads the template, document labels and allowed file types in parallel. */
async function loadRules(transport: SubmissionTransport, busCaseId: number): Promise<RuleLoadResult> {
  try {
    const [template, labelResponse, preferenceResponse] = await Promise.all([
      tagCall(TEMPLATE_DEFAULTS_CALL, transport.getTemplateDefaults(busCaseId)),
      tagCall(DOC_LABEL_CALL, transport.request(DOC_LABEL_CALL, { BusCaseId: busCaseId })),
      tagCall(PREFERENCE_CALL, transport.request(PREFERENCE_CALL, { Element: 'ALLOWEDATTACHMENTEXTENSIONS' }))
    ])
    const labelRows: any[] = Array.isArray(labelResponse?.Value) ? labelResponse.Value : []
    return {
      ok: true,
      rules: {
        template,
        documentLabels: labelRows.map(row => ({ labelText: row.LabelText, required: row.RequiredFlag === 'Y' })),
        allowedExtensions: parseAllowedExtensions(preferenceResponse?.Value)
      }
    }
  } catch (failure: any) {
    const call: string | undefined = failure?.call
    const permitMessage = permitMessageOf(failure?.error ?? failure)
    return {
      ok: false,
      issue: {
        section: 'template',
        code: 'TEMPLATE_LOAD_FAILED',
        severity: 'error',
        message: `Could not load the template's rules${call ? ` (${call})` : ''}.`,
        call,
        permitMessage
      }
    }
  }
}

/** Reads CaObjectId and CaseNumber from the create reply, whose Value is an object or a one-item array. */
function readCreatedCase(response: any): { caObjectId: number; caseNumber: string | null } | null {
  const value = Array.isArray(response?.Value) ? response.Value[0] : response?.Value
  const caObjectId = value?.CaObjectId
  if (typeof caObjectId !== 'number') {
    return null
  }
  return { caObjectId, caseNumber: value.CaseNumber ?? null }
}

type CreateStepInput = {
  folder: string
  statusFile: SubmissionStatusFile
  submission: PermitSubmission
  template: TemplateDefaults
  /** Issues already found (validation warnings); kept alongside any create issue. */
  issues: SubmissionIssue[]
  createTimeoutMs?: number
  assertLockHeld?: () => Promise<void>
}

const createIssue = (code: 'CREATE_FAILED' | 'CREATE_UNKNOWN', message: string, permitMessage?: string): SubmissionIssue => ({
  section: 'case',
  dataSet: 'case',
  code,
  severity: 'error',
  message,
  call: CREATE_CALL,
  permitMessage
})

/**
 * Sends CreateFromIntake and records the outcome in status.json.
 * Writes `sending` first, so a crash during the call is later treated as unknown.
 * On success the status is left at `partial`; read-back then sets the final status.
 */
async function createCaseStep(request: MaintainRequest, input: CreateStepInput): Promise<void> {
  const { folder, statusFile, submission, template, issues, createTimeoutMs, assertLockHeld } = input

  // Outside any catch: a call that lost its lock (it stalled and another call took over) must not
  // write over the other call's status.json or send a second create.
  await assertLockHeld?.()
  statusFile.attempts += 1
  statusFile.attemptStartedAt = new Date().toISOString()
  await saveStatus(folder, statusFile, 'sending', issues)

  let response: any
  try {
    const payload = buildIntakePayload(submission, template)
    response = await request(CREATE_CALL, payload, { timeoutMs: createTimeoutMs ?? DEFAULT_CREATE_TIMEOUT_MS })
  } catch (error) {
    const permitMessage = permitMessageOf(error)
    if (classifyFailure(error) === 'failed') {
      await saveStatus(folder, statusFile, 'failed', [
        ...issues,
        createIssue('CREATE_FAILED', 'Permit refused to create the case.', createFailureMessageOf(error))
      ])
      return
    }
    await saveStatus(folder, statusFile, 'unknown', [
      ...issues,
      createIssue('CREATE_UNKNOWN', 'The create call ended without an answer, so the case may or may not exist.', permitMessage)
    ])
    return
  }

  const created = readCreatedCase(response)
  if (created === null) {
    await saveStatus(folder, statusFile, 'unknown', [
      ...issues,
      createIssue('CREATE_UNKNOWN', 'Permit answered the create call without a CaObjectId, so the case may or may not exist.')
    ])
    return
  }

  statusFile.caObjectId = created.caObjectId
  statusFile.caseNumber = created.caseNumber
  // Stay at partial until read-back finishes, so a crash before then is never reported as complete.
  await saveStatus(folder, statusFile, 'partial', issues)
}

type RunFromRulesInput = {
  folder: string
  statusFile: SubmissionStatusFile
  /** The submission as saved; document bytes are read from the cached files. */
  submission: PermitSubmission
  documentSizes: number[]
  signal?: AbortSignal
  createTimeoutMs?: number
}

/**
 * Loads the rules, validates, creates the case, then uploads documents and reads the case back.
 * Used by submitCase and by resubmit for a submission whose case was never created.
 */
export async function runFromRules(transport: SubmissionTransport, input: RunFromRulesInput): Promise<void> {
  const { folder, statusFile, submission, documentSizes, signal, createTimeoutMs } = input

  const loaded = await loadRules(transport, submission.busCaseId)
  if (!loaded.ok) {
    await saveStatus(folder, statusFile, 'failed', [loaded.issue])
    return
  }

  const issues = validateSubmission(submission, { ...loaded.rules, documentSizes })
  if (hasBlockingIssue(issues)) {
    await saveStatus(folder, statusFile, 'invalid', issues)
    return
  }

  if (signal?.aborted) {
    await saveStatus(folder, statusFile, 'pending', [
      ...issues,
      {
        section: 'submission',
        code: 'ABORTED',
        severity: 'error',
        message: 'The submission was aborted before the create call.'
      }
    ])
    return
  }

  const { template } = loaded.rules
  await createCaseStep(transport.request, {
    folder,
    statusFile,
    submission,
    template,
    issues,
    createTimeoutMs,
    assertLockHeld: transport.assertLockHeld
  })
  if (statusFile.caObjectId !== null) {
    await documentsStep(transport, folder, statusFile, submission)
    await readBackStep(transport.request, folder, statusFile, buildIntakePayload(submission, template))
  }
}
