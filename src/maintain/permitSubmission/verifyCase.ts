/**
 * Reads a created case back and settles its final status.
 */

import type { MaintainRequest } from '../requestTypes'
import { DOCUMENTS_READ_CALL } from './documents'
import { permitMessageOf, tagCall } from './errors'
import type { IntakePayload } from './intakePayload'
import { compareReadBack } from './readBack'
import { finalStatusOf, saveStatus } from './status'
import type { SubmissionStatusFile } from './types'

const ADDRESS_READ_CALL = 'Pll/CaseAddress/ByCaObjectId'
const PEOPLE_READ_CALL = 'Pll/CasePeople/ByCaObjectId'
const DETAIL_READ_CALL = 'Pll/CaseDataDetail/SearchObject'
/** Rows are filtered here too, in case SearchObject ignores its filter; above this many the details are not verified. */
const DETAIL_READBACK_ROW_LIMIT = 5000

/**
 * The detail rows saved on one case, or null when they cannot be checked.
 * Kept in one place so the endpoint can change. SearchObject is sent the CaObjectId filter (a sandbox
 * probe showed it is applied), and the rows are still filtered here in case a tenant ignores it.
 */
async function readDetailRows(request: MaintainRequest, caObjectId: number): Promise<any[] | null> {
  const response = await request(DETAIL_READ_CALL, { CaObjectId: caObjectId })
  const rows: any[] = Array.isArray(response?.Value) ? response.Value : []
  if (rows.length > DETAIL_READBACK_ROW_LIMIT) {
    return null
  }
  return rows.filter(row => row?.CaObjectId === caObjectId)
}

const valueRowsOf = (response: any): any[] => (Array.isArray(response?.Value) ? response.Value : [])

/**
 * Reads the created case back (four requests in parallel), compares it with what was sent and
 * saves the final status. A failed request is a verification issue and leaves the status partial.
 * Runs on its own so a later resubmit can repeat just this step.
 */
export async function readBackStep(
  request: MaintainRequest,
  folder: string,
  statusFile: SubmissionStatusFile,
  payload: IntakePayload
): Promise<void> {
  const caObjectId = statusFile.caObjectId as number
  const issues = statusFile.issues.filter(item => item.section !== 'verification')

  try {
    const [addresses, people, documentsResponse, detailRows] = await Promise.all([
      tagCall(ADDRESS_READ_CALL, request(ADDRESS_READ_CALL, { CaObjectId: caObjectId })),
      tagCall(PEOPLE_READ_CALL, request(PEOPLE_READ_CALL, { CaObjectId: caObjectId })),
      tagCall(DOCUMENTS_READ_CALL, request(DOCUMENTS_READ_CALL, { CaObjectId: caObjectId })),
      tagCall(DETAIL_READ_CALL, readDetailRows(request, caObjectId))
    ])
    const documentFiles: any[] = Array.isArray(documentsResponse?.files) ? documentsResponse.files : []
    issues.push(
      ...compareReadBack(
        { payload, documents: statusFile.documents },
        { addresses: valueRowsOf(addresses), people: valueRowsOf(people), detailRows, documents: documentFiles }
      )
    )
  } catch (failure: any) {
    const call: string | undefined = failure?.call
    issues.push({
      section: 'verification',
      dataSet: 'case',
      code: 'NOT_SAVED',
      severity: 'error',
      message: `Could not read the case back from Permit${call ? ` (${call})` : ''}, so it was not verified.`,
      call,
      permitMessage: permitMessageOf(failure?.error ?? failure)
    })
  }

  statusFile.issues = issues
  await saveStatus(folder, statusFile, finalStatusOf(statusFile), issues)
}
