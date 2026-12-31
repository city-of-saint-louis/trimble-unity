import { TUError } from './error'

/**
 * Throws unless an ID was given.
 *
 * @param code - The TUError code for the calling method
 * @param idName - The parameter's name, for the message
 */
export function assertIdGiven(code: number, idName: string, id: unknown): void {
  if (!id) {
    throw new TUError(code, `${idName} must be provided.`, { provided: id })
  }
}
