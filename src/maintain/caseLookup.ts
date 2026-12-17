/**
 * Sends a request to a Maintain service path and resolves with the response body.
 */
type MaintainRequest = (servicePath: string, data?: Record<string, unknown>) => Promise<any>

/**
 * Returns the case with the given CaObjectId, or the one case whose CaseNumber equals the given string
 * (ignoring letter case and surrounding spaces). Resolves undefined when there is no such case, and throws
 * when several cases share the case number.
 */
export async function findCaseObject(request: MaintainRequest, recordId: number | string): Promise<any> {
  if (typeof recordId === 'number') {
    const response = await request('Pll/CaseObject/ByIds', { CaObjectIds: [recordId] })
    return response?.Value?.[0]
  }

  const searchResponse = await request('Pll/CaseObject/Search', { CaseNumber: recordId })
  const candidateIds = searchResponse?.Value ?? []
  if (candidateIds.length === 0) {
    return undefined
  }

  // Search matches CaseNumber as a substring (and treats % and _ as wildcards), so "8" also finds
  // "000008". Keep only the cases whose number is the one asked for.
  const casesResponse = await request('Pll/CaseObject/ByIds', { CaObjectIds: candidateIds })
  const wantedNumber = recordId.trim().toUpperCase()
  const matchingCases = (casesResponse?.Value ?? []).filter(
    (caseObject: any) => typeof caseObject?.CaseNumber === 'string' && caseObject.CaseNumber.trim().toUpperCase() === wantedNumber
  )
  // A case number should identify one case; with several, using any of them would be a guess.
  if (matchingCases.length > 1) {
    throw new Error(`Case ${recordId} was not found: the case number matches ${matchingCases.length} cases.`)
  }
  return matchingCases[0]
}
