/**
 * Reads what went wrong from a failed Permit call.
 */

/** What Permit said, taken from its own reply when there is one, so the wrapper's wording never stands in for it. */
export const permitMessageOf = (error: any): string | undefined => {
  const reply = error?.Response ?? error
  const message = reply?.Message ?? reply?.message
  return typeof message === 'string' ? message : undefined
}

/** Permit's Message followed by each ErrorMessages[].Message, which often say what was wrong. */
export function createFailureMessageOf(error: any): string | undefined {
  const errorMessages: unknown[] = Array.isArray(error?.ErrorMessages) ? error.ErrorMessages : []
  const parts = [permitMessageOf(error), ...errorMessages.map(item => (item as any)?.Message)]
  const messages = parts.filter((part): part is string => typeof part === 'string' && part.trim() !== '')
  if (messages.length === 0) {
    return undefined
  }
  return messages.join(' ')
}

/** Runs one rule request, remembering which call it was so a failure can name it. */
export async function tagCall<T>(call: string, pending: Promise<T>): Promise<T> {
  try {
    return await pending
  } catch (error) {
    throw { call, error }
  }
}

/**
 * An error with a non-zero Status is Permit's own refusal: the case was not created.
 * Anything else, including every other TUError, leaves it unknown whether the case exists.
 */
export function classifyFailure(error: unknown): 'failed' | 'unknown' {
  const status = (error as { Status?: unknown } | null | undefined)?.Status
  if (typeof status === 'number' && status !== 0) {
    return 'failed'
  }
  return 'unknown'
}
