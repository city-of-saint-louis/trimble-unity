/** Checks on untyped input values, shared by validation, the create payload and read-back. */

export const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/** Undefined, null, or text with nothing but spaces. */
export const isBlank = (value: unknown): boolean =>
  value === undefined || value === null || (typeof value === 'string' && value.trim() === '')

/** An input has a value unless it is blank or an empty list. */
export const hasInputValue = (value: unknown): boolean => {
  if (Array.isArray(value)) {
    return value.length > 0
  }
  return !isBlank(value)
}
