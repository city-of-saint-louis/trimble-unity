import { TUError } from '../error'

export const REFUSED_CODE = 11
export const UNEXPECTED_REPLY_CODE = 12

const REPLY_EXCERPT_LENGTH = 200

/**
 * The error for a reply with a non-zero Status, meaning Maintain refused the request.
 * It carries the reply's own fields too, so code written for the raw reply keeps working.
 */
export function refusedError(response: any): TUError {
  const error: any = new TUError(REFUSED_CODE, `Maintain refused the request (status ${response.Status}).`, response)
  error.Response = response
  for (const [field, value] of Object.entries(response)) {
    if (!(field in error)) {
      error[field] = value
    }
  }
  return error
}

/**
 * The error for a reply that isn't a Maintain response at all, such as a sign-in or gateway page.
 */
export function unexpectedReplyError(url: string, reply: unknown): TUError {
  return new TUError(UNEXPECTED_REPLY_CODE, 'Maintain sent an unexpected reply, not a service response.', {
    url,
    reply: String(reply).slice(0, REPLY_EXCERPT_LENGTH)
  })
}
