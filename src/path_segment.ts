import { TUError } from './error'

/**
 * Encodes an ID for use as one segment of a URL path, so an ID holding `/`, `?` or `..` cannot send
 * the request to a different endpoint. `.` and `..` have no encoded form that servers treat as plain
 * text, so they are refused.
 */
export function pathSegment(id: string): string {
  const text = String(id)
  if (text === '.' || text === '..') {
    throw new TUError(14, 'An ID must not be "." or "..".', { provided: text })
  }
  return encodeURIComponent(text)
}
