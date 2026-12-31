import { ActivityLinkActivityType } from './apiDefinitions/enumDefinitions'
import { executeBatch, MaintainBatchCall } from './batch'
import { recordNotFoundError } from './comments'

type MaintainRequest = (
  servicePath: string,
  data?: Record<string, unknown>,
  options?: { timeoutMs?: number }
) => Promise<any>

type LinkSteps = 1 | 2 | 3

/**
 * A service request, work order or inspection related to the starting record.
 */
export interface RelatedActivity {
  /** RequestId, WorkOrderSid or InspectionId. */
  id: number
  /** `link` when activity links lead to it; `asset` when a shared asset does. */
  foundBy: 'link' | 'asset'
  /** How many links away it is, counted from the start or, for an asset, from work on it. Only set for `link`. */
  steps?: LinkSteps
  /** The full record, or `null` when Maintain returned none for this ID. */
  record: any | null
}

/**
 * A Permit case linked to the starting record. Only its ID is returned.
 */
export interface RelatedCase {
  /** The case's CaObjectId. */
  id: number
  steps: LinkSteps
}

export interface RelatedAsset {
  entityType: string
  entityUid: string
}

/**
 * An asset on the starting or linked work that can't be looked up, because it has no type or no map feature.
 */
export interface SkippedAsset {
  activityType: 'WorkOrder' | 'Inspection'
  activityId: number
  entityUid: string
}

export interface RelatedActivityStart {
  type: 'ServiceRequest' | 'WorkOrder' | 'Inspection'
  /** RequestId, WorkOrderSid or InspectionId. */
  id: number
}

export interface RelatedAssetStart extends RelatedAsset {
  type: 'Asset'
}

/**
 * The record or asset the search started from.
 */
export type RelatedStart = RelatedActivityStart | RelatedAssetStart

export interface RelatedRecords {
  start: RelatedStart
  serviceRequests: RelatedActivity[]
  workOrders: RelatedActivity[]
  inspections: RelatedActivity[]
  cases: RelatedCase[]
  assets: RelatedAsset[]
  skippedAssets: SkippedAsset[]
}

/**
 * Options for the `getRelated` methods.
 */
export interface GetRelatedOptions {
  /** Leave out records that were closed or cancelled before this date. Open records always stay. */
  since?: Date | string
}

const LINK_STEPS: readonly LinkSteps[] = [1, 2, 3]
const MAX_LINK_STEPS = 3
const MAX_IDS_PER_CALL = 200

const { Case, Inspection, ServiceRequest, WorkOrder, WIPCase } = ActivityLinkActivityType

type RecordType = typeof ServiceRequest | typeof WorkOrder | typeof Inspection

const RECORD_SOURCES: Record<RecordType, {
  name: RelatedActivityStart['type']
  method: string
  idsInput: string
  idField: string
  closedField: string
}> = {
  [ServiceRequest]: { name: 'ServiceRequest', method: 'Ams/ServiceRequest/ByIds', idsInput: 'RequestIds', idField: 'RequestId', closedField: 'DateTimeClosed' },
  [WorkOrder]: { name: 'WorkOrder', method: 'Ams/WorkOrder/BySids', idsInput: 'WorkOrderSids', idField: 'WorkOrderSid', closedField: 'DateWOClosed' },
  [Inspection]: { name: 'Inspection', method: 'Ams/Inspection/ByIds', idsInput: 'InspectionIds', idField: 'InspectionId', closedField: 'DateClosed' }
}

/** Asset UIDs to look up, by entity type. */
type UidsByType = Map<string, Set<string>>

interface ActivityStart {
  type: RecordType
  /** For a work order, a number is a WorkOrderSid and a string is a WorkOrderId. */
  id: number | string
}

type IdsByType = Map<ActivityLinkActivityType, number[]>

/** Steps to each linked record, by activity type and then ID. */
type LinkedIds = Map<ActivityLinkActivityType, Map<number, LinkSteps>>

function splitIds<T>(ids: readonly T[]): T[][] {
  const chunks: T[][] = []
  for (let start = 0; start < ids.length; start += MAX_IDS_PER_CALL) {
    chunks.push(ids.slice(start, start + MAX_IDS_PER_CALL))
  }
  return chunks
}

const linkCalls = (activityType: ActivityLinkActivityType, sids: readonly number[]): MaintainBatchCall[] =>
  splitIds(sids).map(chunk => ({
    method: 'General/ActivityLink/ByActivitySids',
    data: { ActivitySids: chunk, ActivityType: activityType }
  }))

const recordCalls = (recordType: RecordType, ids: readonly number[]): MaintainBatchCall[] => {
  const { method, idsInput } = RECORD_SOURCES[recordType]
  return splitIds(ids).map(chunk => ({ method, data: { [idsInput]: chunk } }))
}

/**
 * Sends every group's calls in one batch and returns each group's rows as a single list.
 */
async function fetchRows(request: MaintainRequest, callGroups: readonly MaintainBatchCall[][]): Promise<any[][]> {
  const values = await executeBatch(request, callGroups.flat())
  let nextValue = 0
  return callGroups.map(calls => {
    const groupValues = values.slice(nextValue, nextValue + calls.length)
    nextValue += calls.length
    return groupValues.flatMap(value => value ?? [])
  })
}

const linkEnds = (activityLink: any) => [
  { type: activityLink.SourceType as ActivityLinkActivityType, sid: activityLink.SourceSid as number },
  { type: activityLink.DestType as ActivityLinkActivityType, sid: activityLink.DestSid as number }
]

const fetchLinks = async (request: MaintainRequest, idsByType: IdsByType): Promise<any[]> =>
  (await fetchRows(request, [...idsByType].map(([activityType, sids]) => linkCalls(activityType, sids)))).flat()

/** The calls that load the starting record's links and the record itself. */
function startCalls({ type, id }: ActivityStart): MaintainBatchCall[][] {
  if (typeof id === 'number') {
    return [linkCalls(type, [id]), recordCalls(type, [id])]
  }
  return [
    [{ method: 'General/ActivityLink/ByActivityIds', data: { ActivityIds: [id], ActivityType: type } }],
    [{ method: 'Ams/WorkOrder/ByIds', data: { WorkOrderIds: [id] } }]
  ]
}

/**
 * Loads the starting record and its links in one batch.
 */
async function loadStart(request: MaintainRequest, start: ActivityStart) {
  const [links, [record]] = await fetchRows(request, startCalls(start))
  if (!record) {
    throw recordNotFoundError(RECORD_SOURCES[start.type].name, start.id)
  }
  return { links, record, id: record[RECORD_SOURCES[start.type].idField] as number }
}

/**
 * Follows activity links outward from the starting records, one batch per step. A record keeps the fewest
 * steps that reach it, and the starting records are never included.
 */
async function followLinks(request: MaintainRequest, startIds: IdsByType, firstLinks: any[]): Promise<LinkedIds> {
  const linkedIds: LinkedIds = new Map()
  const starts = new Map([...startIds].map(([activityType, sids]) => [activityType, new Set(sids)]))
  let links = firstLinks

  for (const steps of LINK_STEPS) {
    const frontier: IdsByType = new Map()
    for (const { type, sid } of links.flatMap(linkEnds)) {
      if (!type || !sid || starts.get(type)?.has(sid) || linkedIds.get(type)?.has(sid)) {
        continue
      }
      linkedIds.set(type, (linkedIds.get(type) ?? new Map()).set(sid, steps))
      frontier.set(type, [...(frontier.get(type) ?? []), sid])
    }
    if (frontier.size === 0 || steps === MAX_LINK_STEPS) {
      break
    }
    links = await fetchLinks(request, frontier)
  }

  return linkedIds
}

const idsOfType = (linkedIds: LinkedIds, activityType: ActivityLinkActivityType): number[] =>
  [...(linkedIds.get(activityType)?.keys() ?? [])]

const indexById = (recordType: RecordType, records: readonly any[]): Map<number, any> =>
  new Map(records.map(record => [record[RECORD_SOURCES[recordType].idField], record]))

function toAssetActivities(ids: readonly number[], recordType: RecordType, records: readonly any[]): RelatedActivity[] {
  const recordById = indexById(recordType, records)
  return ids.map(id => ({ id, foundBy: 'asset', record: recordById.get(id) ?? null }))
}

function toLinkedActivities(linkedIds: LinkedIds, recordType: RecordType, records: readonly any[]): RelatedActivity[] {
  const recordById = indexById(recordType, records)
  return [...(linkedIds.get(recordType) ?? [])].map(([id, steps]) => ({
    id,
    foundBy: 'link',
    steps,
    record: recordById.get(id) ?? null
  }))
}

interface ActivityAsset {
  activityType: SkippedAsset['activityType']
  activityId: number
  row: any
}

/**
 * Sorts the assets on linked work into unique ones to look up and ones to skip. A UID is only unique
 * within its entity type, so an asset is always the pair. A row with no FeatureUid isn't a real asset:
 * its EntityUid can be a placeholder shared by hundreds of unrelated records.
 */
function collectAssets(activityAssets: readonly ActivityAsset[]) {
  const uidsByType: UidsByType = new Map()
  const skippedAssets: SkippedAsset[] = []

  for (const { activityType, activityId, row } of activityAssets) {
    const entityUid = row.EntityUid
    if (!entityUid) {
      continue
    }
    const entityType = row.EntityType || row.FeatureType
    if (!entityType || !row.FeatureUid) {
      skippedAssets.push({ activityType, activityId, entityUid })
      continue
    }
    uidsByType.set(entityType, (uidsByType.get(entityType) ?? new Set<string>()).add(entityUid))
  }

  return { uidsByType, skippedAssets }
}

// Each record type is asked for separately, so the call itself says which type its rows are.
const historyCalls = (uidsByType: UidsByType, recordType: RecordType): MaintainBatchCall[] =>
  [...uidsByType].flatMap(([entityType, uids]) => splitIds([...uids]).map(chunk => ({
    method: 'Ams/Entity/WorkActivityHistory',
    data: {
      EntityType: entityType,
      EntityUids: chunk,
      IncludeServiceRequests: recordType === ServiceRequest,
      IncludeWorkOrders: recordType === WorkOrder,
      IncludeInspections: recordType === Inspection,
      IncludeStandardInspections: recordType === Inspection
    }
  })))

const assetKey = (entityType: string | null | undefined, entityUid: string | null | undefined) =>
  JSON.stringify([entityType, entityUid].map(part => (part ?? '').toUpperCase()))

/**
 * Drops inspections whose own asset was not looked up. The history can list other kinds of inspection,
 * whose IDs may match an unrelated standard inspection.
 */
function keepInspectionsOnAssets(inspections: RelatedActivity[], uidsByType: UidsByType): RelatedActivity[] {
  const assetKeys = new Set([...uidsByType].flatMap(([entityType, uids]) => [...uids].map(uid => assetKey(entityType, uid))))
  return inspections.filter(({ record }) =>
    !record ||
    assetKeys.has(assetKey(record.EntityType || record.FeatureType, record.EntityUid)) ||
    assetKeys.has(assetKey(record.FeatureType, record.FeatureUid)))
}

/**
 * Finds the work orders and inspections on the given assets, other than the start and those that links reached.
 */
async function findByAsset(
  request: MaintainRequest,
  uidsByType: UidsByType,
  startIds: IdsByType,
  linkedIds: LinkedIds
) {
  const [workOrderHistory, inspectionHistory] = await fetchRows(request, [
    historyCalls(uidsByType, WorkOrder),
    historyCalls(uidsByType, Inspection)
  ])
  const newIds = (recordType: RecordType, rows: readonly any[]): number[] =>
    [...new Set<number>(rows.map(row => row.Sid))].filter(sid =>
      sid && !linkedIds.get(recordType)?.has(sid) && !startIds.get(recordType)?.includes(sid))
  const workOrderIds = newIds(WorkOrder, workOrderHistory)
  const inspectionIds = newIds(Inspection, inspectionHistory)

  const [workOrderRows, inspectionRows] = await fetchRows(request, [
    recordCalls(WorkOrder, workOrderIds),
    recordCalls(Inspection, inspectionIds)
  ])
  return {
    workOrders: toAssetActivities(workOrderIds, WorkOrder, workOrderRows),
    inspections: keepInspectionsOnAssets(toAssetActivities(inspectionIds, Inspection, inspectionRows), uidsByType)
  }
}

function checkStart({ type, id }: ActivityStart): void {
  if (type === WorkOrder && typeof id === 'string') {
    if (!id.trim()) {
      throw new TypeError('The WorkOrderId must not be blank.')
    }
    return
  }
  if (!Number.isInteger(id) || Number(id) <= 0) {
    throw new TypeError('The ID must be a positive integer.')
  }
}

function parseSince(since: Date | string | undefined): Date | undefined {
  if (since === undefined) {
    return undefined
  }
  const sinceDate = new Date(since)
  if (Number.isNaN(sinceDate.getTime())) {
    throw new TypeError('since must be a valid date.')
  }
  return sinceDate
}

function keepSince(activities: RelatedActivity[], recordType: RecordType, sinceDate: Date | undefined): RelatedActivity[] {
  if (!sinceDate) {
    return activities
  }
  const { closedField } = RECORD_SOURCES[recordType]
  return activities.filter(({ record }) => {
    const endDates = [record?.[closedField], record?.DateCancelled].filter(Boolean)
    return !endDates.some(endDate => new Date(endDate) < sinceDate)
  })
}

interface FoundRecords {
  serviceRequests: RelatedActivity[]
  workOrders: RelatedActivity[]
  inspections: RelatedActivity[]
  linkedIds: LinkedIds
  uidsByType: UidsByType
  skippedAssets: SkippedAsset[]
}

// Filtering waits until here, because an old closed record can still lead to a newer one.
const toRelatedRecords = (start: RelatedStart, found: FoundRecords, sinceDate: Date | undefined): RelatedRecords => ({
  start,
  serviceRequests: keepSince(found.serviceRequests, ServiceRequest, sinceDate),
  workOrders: keepSince(found.workOrders, WorkOrder, sinceDate),
  inspections: keepSince(found.inspections, Inspection, sinceDate),
  cases: [Case, WIPCase].flatMap(caseType =>
    [...(found.linkedIds.get(caseType) ?? [])].map(([id, steps]) => ({ id, steps }))),
  assets: [...found.uidsByType].flatMap(([entityType, uids]) => [...uids].map(entityUid => ({ entityType, entityUid }))),
  skippedAssets: found.skippedAssets
})

/**
 * Finds everything related to a record. See the `getRelated` methods.
 */
export async function getRelatedRecords(
  request: MaintainRequest,
  start: ActivityStart,
  options: GetRelatedOptions = {}
): Promise<RelatedRecords> {
  checkStart(start)

  const sinceDate = parseSince(options.since)

  const { id, record: startRecord, links } = await loadStart(request, start)
  const startIds: IdsByType = new Map([[start.type, [id]]])
  const linkedIds = await followLinks(request, startIds, links)

  const workOrderSids = idsOfType(linkedIds, WorkOrder)
  const [requestRows, workOrderRows, inspectionRows, workOrderAssets] = await fetchRows(request, [
    recordCalls(ServiceRequest, idsOfType(linkedIds, ServiceRequest)),
    recordCalls(WorkOrder, workOrderSids),
    recordCalls(Inspection, idsOfType(linkedIds, Inspection)),
    splitIds(start.type === WorkOrder ? [id, ...workOrderSids] : workOrderSids).map(chunk => ({
      method: 'Ams/WorkOrderEntity/ByWorkOrderSids',
      data: { WorkOrderSids: chunk, GetGisData: false }
    }))
  ])

  // A starting inspection's asset is on its own record. A service request's own assets are deliberately not used.
  const assetInspections = start.type === Inspection ? [startRecord, ...inspectionRows] : inspectionRows
  const { uidsByType, skippedAssets } = collectAssets([
    ...workOrderAssets.map((row): ActivityAsset => ({ activityType: 'WorkOrder', activityId: row.WorkOrderSid, row })),
    ...assetInspections.map((row): ActivityAsset => ({ activityType: 'Inspection', activityId: row.InspectionId, row }))
  ])
  const foundByAsset = await findByAsset(request, uidsByType, startIds, linkedIds)

  return toRelatedRecords({ type: RECORD_SOURCES[start.type].name, id }, {
    serviceRequests: toLinkedActivities(linkedIds, ServiceRequest, requestRows),
    workOrders: [...toLinkedActivities(linkedIds, WorkOrder, workOrderRows), ...foundByAsset.workOrders],
    inspections: [...toLinkedActivities(linkedIds, Inspection, inspectionRows), ...foundByAsset.inspections],
    linkedIds,
    uidsByType,
    skippedAssets
  }, sinceDate)
}

/**
 * Finds the work on an asset and the records linked to that work. The other assets on that work are not
 * searched: one work order can cover a whole street of trees, and would bring in every tree's history.
 */
export async function getRecordsRelatedToAsset(
  request: MaintainRequest,
  entityType: string,
  entityUid: string,
  options: GetRelatedOptions = {}
): Promise<RelatedRecords> {
  for (const [name, value] of Object.entries({ entityType, entityUid })) {
    if (typeof value !== 'string' || !value.trim()) {
      throw new TypeError(`${name} must be a string that is not blank.`)
    }
  }
  const sinceDate = parseSince(options.since)

  const recordTypes: readonly RecordType[] = [ServiceRequest, WorkOrder, Inspection]
  const uidsByType: UidsByType = new Map([[entityType, new Set([entityUid])]])
  const history = await fetchRows(request, recordTypes.map(recordType => historyCalls(uidsByType, recordType)))
  const [requestIds, workOrderSids, inspectionIds] = history.map(rows =>
    [...new Set<number>(rows.map(row => row.Sid))].filter(Boolean))
  const [requestRows, workOrderRows, inspectionRows] = await fetchRows(request, [
    recordCalls(ServiceRequest, requestIds),
    recordCalls(WorkOrder, workOrderSids),
    recordCalls(Inspection, inspectionIds)
  ])
  // Inspections are checked before their links are followed, so an unrelated one can't lead anywhere.
  const inspectionsOnAsset = keepInspectionsOnAssets(
    toAssetActivities(inspectionIds, Inspection, inspectionRows),
    uidsByType
  )

  const startIds: IdsByType = new Map([
    [ServiceRequest, requestIds],
    [WorkOrder, workOrderSids],
    [Inspection, inspectionsOnAsset.map(inspection => inspection.id)]
  ])
  const linkedIds = await followLinks(request, startIds, await fetchLinks(request, startIds))
  const linkedRows = await fetchRows(request, recordTypes.map(recordType =>
    recordCalls(recordType, idsOfType(linkedIds, recordType))))
  const [linkedRequests, linkedWorkOrders, linkedInspections] = recordTypes.map((recordType, index) =>
    toLinkedActivities(linkedIds, recordType, linkedRows[index]))

  return toRelatedRecords({ type: 'Asset', entityType, entityUid }, {
    serviceRequests: [...toAssetActivities(requestIds, ServiceRequest, requestRows), ...linkedRequests],
    workOrders: [...toAssetActivities(workOrderSids, WorkOrder, workOrderRows), ...linkedWorkOrders],
    inspections: [...inspectionsOnAsset, ...linkedInspections],
    linkedIds,
    uidsByType,
    skippedAssets: []
  }, sinceDate)
}
