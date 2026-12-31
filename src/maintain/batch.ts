import { TUError } from '../error'

type MaintainRequest = (
  servicePath: string,
  data?: Record<string, unknown>,
  options?: { timeoutMs?: number }
) => Promise<any>

/**
 * One call in a batch.
 */
export interface MaintainBatchCall {
  /** The service path, such as `Ams/WorkOrder/BySids`. */
  method: string
  /** The endpoint's inputs, by name. */
  data?: Record<string, unknown>
}

export const BATCH_FAILED_CODE = 210
export const MAX_CALLS_PER_BATCH = 20
const MAX_PARALLEL_CALLS = 4
const BATCH_TIMEOUT_MS = 60000

const batchError = (method: string, reason: string, response?: unknown) =>
  // TUError replaces its message with a top-level `Message` in the info, so the response is nested.
  new TUError(BATCH_FAILED_CODE, `Batch call ${method} failed: ${reason}`, { Method: method, Response: response })

// A failed sub-response usually has a blank Message, with the detail in ErrorMessages.
function describeFailure(response: any): string {
  if (response.Message) {
    return response.Message
  }
  const details = (response.ErrorMessages ?? [])
    .map((message: any) => message?.DisplayText || message?.Name)
    .filter(Boolean)
  return details.length > 0 ? details.join('; ') : `status ${response.Status}`
}

/**
 * Runs independent calls through `General/Batch/Execute` and resolves with each call's `Value`, in the
 * order the calls were given. Rejects if any call fails, so a caller never mistakes a failure for no data.
 */
export async function executeBatch(request: MaintainRequest, calls: readonly MaintainBatchCall[]): Promise<any[]> {
  const values: any[] = []

  for (let start = 0; start < calls.length; start += MAX_CALLS_PER_BATCH) {
    const batchCalls = calls.slice(start, start + MAX_CALLS_PER_BATCH)
    const batchResponse = await request('General/Batch/Execute', {
      Requests: batchCalls.map((call, index) => ({ Id: index + 1, Method: call.method, Request: call.data ?? {} })),
      RunInParallel: true,
      MaxDegreeOfParallelism: MAX_PARALLEL_CALLS
    }, { timeoutMs: BATCH_TIMEOUT_MS })

    const responseById = new Map<number, any>()
    for (const item of batchResponse?.Value ?? []) {
      responseById.set(item.Id, item.Response)
    }

    for (const [index, call] of batchCalls.entries()) {
      const response = responseById.get(index + 1)
      if (!response) {
        throw batchError(call.method, 'no response')
      }
      if (response.Status !== 0) {
        throw batchError(call.method, describeFailure(response), response)
      }
      values.push(response.Value)
    }
  }

  return values
}
