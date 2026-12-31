'use strict'

const { expect } = require('chai')
const tu = require('../dist/index.js')

const { ActivityLinkActivityType } = tu.maintain.tuEnums
const { Case: CASE, Inspection: INSPECTION, ServiceRequest: REQUEST, WorkOrder: WORK_ORDER } = ActivityLinkActivityType

const LINKS = 'General/ActivityLink/ByActivitySids'
const HISTORY = 'Ams/Entity/WorkActivityHistory'
const LINKS_BY_ID = 'General/ActivityLink/ByActivityIds'
const ENTITIES = 'Ams/WorkOrderEntity/ByWorkOrderSids'

const link = (sourceType, sourceSid, destType, destSid) => ({
  SourceType: sourceType, SourceSid: sourceSid, DestType: destType, DestSid: destSid
})

const withFeature = row => (row.EntityUid ? { FeatureUid: row.EntityUid, ...row } : row)

/**
 * Builds a Maintain client that answers batches from a small made-up tenant.
 *
 * - `links`: activity links, built with `link()`.
 * - `records`: record fields keyed by `type:id`. Any other ID gets a record with just its ID;
 *   `null` means the record can't be read.
 * - `entities`: work order entity rows. These and inspections get a FeatureUid equal to their EntityUid
 *   unless the test sets one, as real assets do.
 * - `history`: asset history rows, with `type` saying what kind of activity each one is.
 * - `workOrderSids`: the SID for each text WorkOrderId.
 * - `failMethod`: a method whose calls are refused.
 */
function clientWithTenant({ links = [], records = {}, entities = [], history = [], workOrderSids = {}, failMethod } = {}) {
  const loadRecords = (type, idField, ids) => ids
    .filter(id => records[`${type}:${id}`] !== null)
    .map(id => ({ [idField]: id, ...records[`${type}:${id}`] }))

  const handlers = {
    [LINKS]: ({ ActivitySids: sids, ActivityType: type }) => links.filter(row =>
      (row.SourceType === type && sids.includes(row.SourceSid)) || (row.DestType === type && sids.includes(row.DestSid))),
    [LINKS_BY_ID]: ({ ActivityIds: ids, ActivityType: type }) =>
      handlers[LINKS]({ ActivitySids: ids.map(id => workOrderSids[id]), ActivityType: type }),
    'Ams/WorkOrder/ByIds': ({ WorkOrderIds: ids }) =>
      ids.filter(id => workOrderSids[id]).map(id => ({ WorkOrderId: id, WorkOrderSid: workOrderSids[id] })),
    'Ams/ServiceRequest/ByIds': ({ RequestIds: ids }) => loadRecords(REQUEST, 'RequestId', ids),
    'Ams/WorkOrder/BySids': ({ WorkOrderSids: ids }) => loadRecords(WORK_ORDER, 'WorkOrderSid', ids),
    'Ams/Inspection/ByIds': ({ InspectionIds: ids }) => loadRecords(INSPECTION, 'InspectionId', ids).map(withFeature),
    [ENTITIES]: ({ WorkOrderSids: ids }) => entities.filter(row => ids.includes(row.WorkOrderSid)).map(withFeature),
    [HISTORY]: data => history
      .filter(row => row.EntityType === data.EntityType && data.EntityUids.includes(row.EntityUid))
      .filter(row => ({
        [REQUEST]: data.IncludeServiceRequests,
        [WORK_ORDER]: data.IncludeWorkOrders,
        [INSPECTION]: data.IncludeInspections
      })[row.type])
      .map(({ type, ...row }) => row)
  }

  const client = new tu.maintain.TrimbleUnityMaintain()
  const batches = []
  client.runRequest = async (path, data) => {
    expect(path).to.equal('General/Batch/Execute')
    batches.push(data.Requests)
    return {
      Status: 0,
      Value: data.Requests.map(({ Id, Method, Request }) => {
        if (Method === failMethod) {
          return { Id, Method, Response: { Status: 1, Message: 'Refused.' } }
        }
        return { Id, Method, Response: { Status: 0, Value: handlers[Method](Request) } }
      })
    }
  }
  const callsTo = method => batches.flat().filter(call => call.Method === method).map(call => call.Request)
  return { client, batches, callsTo }
}

const summarize = activities => activities.map(({ id, foundBy, steps }) => ({ id, foundBy, steps }))
const idsOf = activities => activities.map(activity => activity.id)

async function captureRejection(promise) {
  try {
    await promise
  } catch (error) {
    return error
  }
  throw new Error('Expected the promise to reject.')
}

describe('Maintain service_request.getRelated', function () {
  describe('linked records', function () {
    it('finds records up to three steps away, reading links from either end', async function () {
      const { client } = clientWithTenant({
        links: [
          link(REQUEST, 1, WORK_ORDER, 10),
          link(INSPECTION, 20, WORK_ORDER, 10),
          link(INSPECTION, 20, WORK_ORDER, 30),
          link(WORK_ORDER, 30, WORK_ORDER, 40)
        ]
      })

      const related = await client.service_request.getRelated(1)

      expect(related.start).to.deep.equal({ type: 'ServiceRequest', id: 1 })
      expect(summarize(related.workOrders)).to.deep.equal([
        { id: 10, foundBy: 'link', steps: 1 },
        { id: 30, foundBy: 'link', steps: 3 }
      ])
      expect(summarize(related.inspections)).to.deep.equal([{ id: 20, foundBy: 'link', steps: 2 }])
      expect(related.workOrders[0].record).to.deep.equal({ WorkOrderSid: 10 })
    })

    it('keeps the fewest steps when two routes reach a record', async function () {
      const { client } = clientWithTenant({
        links: [
          link(REQUEST, 1, WORK_ORDER, 10),
          link(WORK_ORDER, 10, WORK_ORDER, 11),
          link(REQUEST, 1, WORK_ORDER, 11)
        ]
      })

      const { workOrders } = await client.service_request.getRelated(1)

      expect(summarize(workOrders)).to.deep.equal([
        { id: 10, foundBy: 'link', steps: 1 },
        { id: 11, foundBy: 'link', steps: 1 }
      ])
    })

    it('handles a loop back to the starting request', async function () {
      const { client } = clientWithTenant({
        links: [link(REQUEST, 1, REQUEST, 2), link(REQUEST, 2, REQUEST, 3), link(REQUEST, 3, REQUEST, 1)]
      })

      const { serviceRequests } = await client.service_request.getRelated(1)

      expect(idsOf(serviceRequests)).to.deep.equal([2, 3])
    })

    it('keeps records of different types with the same number apart', async function () {
      const { client } = clientWithTenant({
        links: [link(REQUEST, 1, WORK_ORDER, 10), link(REQUEST, 1, INSPECTION, 10)]
      })

      const { workOrders, inspections } = await client.service_request.getRelated(1)

      expect(idsOf(workOrders)).to.deep.equal([10])
      expect(idsOf(inspections)).to.deep.equal([10])
    })

    it('follows a linked case and returns its ID', async function () {
      const { client } = clientWithTenant({
        links: [link(REQUEST, 1, CASE, 50), link(CASE, 50, WORK_ORDER, 10)]
      })

      const { cases, workOrders } = await client.service_request.getRelated(1)

      expect(cases).to.deep.equal([{ id: 50, steps: 1 }])
      expect(summarize(workOrders)).to.deep.equal([{ id: 10, foundBy: 'link', steps: 2 }])
    })

    it('asks for links once per activity type in each step', async function () {
      const { client, batches } = clientWithTenant({
        links: [link(REQUEST, 1, WORK_ORDER, 10), link(REQUEST, 1, WORK_ORDER, 11), link(REQUEST, 1, INSPECTION, 20)]
      })

      await client.service_request.getRelated(1)

      expect(batches[1].map(call => call.Request)).to.have.deep.members([
        { ActivitySids: [10, 11], ActivityType: WORK_ORDER },
        { ActivitySids: [20], ActivityType: INSPECTION }
      ])
    })

    it('splits more than 200 IDs into several calls', async function () {
      const links = Array.from({ length: 201 }, (_, index) => link(REQUEST, 1, WORK_ORDER, 100 + index))
      const { client, batches } = clientWithTenant({ links })

      const { workOrders } = await client.service_request.getRelated(1)

      expect(batches[1].map(call => call.Request.ActivitySids.length)).to.deep.equal([200, 1])
      expect(workOrders).to.have.length(201)
    })

    it('returns empty lists after one call when nothing is linked', async function () {
      const { client, batches } = clientWithTenant()

      expect(await client.service_request.getRelated(1)).to.deep.equal({
        start: { type: 'ServiceRequest', id: 1 }, serviceRequests: [], workOrders: [], inspections: [], cases: [], assets: [], skippedAssets: []
      })
      expect(batches).to.have.length(1)
    })

    it('keeps a linked record that cannot be read, with a null record', async function () {
      const { client } = clientWithTenant({
        links: [link(REQUEST, 1, WORK_ORDER, 10)],
        records: { [`${WORK_ORDER}:10`]: null }
      })

      const { workOrders } = await client.service_request.getRelated(1)

      expect(workOrders).to.deep.equal([{ id: 10, foundBy: 'link', steps: 1, record: null }])
    })
  })

  describe('records sharing an asset', function () {
    const treeSeven = { EntityType: 'TREE', EntityUid: '7' }

    it('finds a work order that shares an asset but is not linked', async function () {
      const { client } = clientWithTenant({
        links: [link(REQUEST, 1, WORK_ORDER, 10)],
        entities: [{ WorkOrderSid: 10, ...treeSeven }],
        history: [{ type: WORK_ORDER, Sid: 10, ...treeSeven }, { type: WORK_ORDER, Sid: 11, ...treeSeven }]
      })

      const { workOrders, assets } = await client.service_request.getRelated(1)

      expect(workOrders).to.deep.equal([
        { id: 10, foundBy: 'link', steps: 1, record: { WorkOrderSid: 10 } },
        { id: 11, foundBy: 'asset', record: { WorkOrderSid: 11 } }
      ])
      expect(assets).to.deep.equal([{ entityType: 'TREE', entityUid: '7' }])
    })

    it("finds inspections through a work order's asset and work orders through an inspection's asset", async function () {
      const { client } = clientWithTenant({
        links: [link(REQUEST, 1, WORK_ORDER, 10), link(REQUEST, 1, INSPECTION, 20)],
        records: {
          [`${INSPECTION}:20`]: { EntityType: 'HYDRANT', EntityUid: 'H1' },
          [`${INSPECTION}:21`]: treeSeven
        },
        entities: [{ WorkOrderSid: 10, ...treeSeven }],
        history: [
          { type: INSPECTION, Sid: 21, ...treeSeven },
          { type: WORK_ORDER, Sid: 11, EntityType: 'HYDRANT', EntityUid: 'H1' }
        ]
      })

      const { workOrders, inspections } = await client.service_request.getRelated(1)

      expect(summarize(workOrders)).to.deep.include({ id: 11, foundBy: 'asset', steps: undefined })
      expect(summarize(inspections)).to.deep.include({ id: 21, foundBy: 'asset', steps: undefined })
    })

    it('leaves out an inspection whose own asset is not one that was looked up', async function () {
      // Other kinds of inspection may reuse ID numbers, so the ID in the history can load an unrelated record.
      const { client } = clientWithTenant({
        links: [link(REQUEST, 1, WORK_ORDER, 10)],
        records: {
          [`${INSPECTION}:21`]: { EntityType: 'HYDRANT', EntityUid: '7' },
          [`${INSPECTION}:22`]: { EntityType: 'Tree', EntityUid: '7' },
          [`${INSPECTION}:23`]: { EntityType: '', FeatureType: 'TREE', EntityUid: '7' }
        },
        entities: [{ WorkOrderSid: 10, ...treeSeven }],
        history: [21, 22, 23].map(sid => ({ type: INSPECTION, Sid: sid, ...treeSeven }))
      })

      const { inspections } = await client.service_request.getRelated(1)

      expect(idsOf(inspections)).to.deep.equal([22, 23])
    })

    it('does not mix up two asset types with the same UID', async function () {
      const { client } = clientWithTenant({
        links: [link(REQUEST, 1, WORK_ORDER, 10)],
        entities: [{ WorkOrderSid: 10, ...treeSeven }],
        history: [
          { type: WORK_ORDER, Sid: 11, ...treeSeven },
          { type: WORK_ORDER, Sid: 12, EntityType: 'HYDRANT', EntityUid: '7' }
        ]
      })

      const { workOrders } = await client.service_request.getRelated(1)

      expect(idsOf(workOrders)).to.deep.equal([10, 11])
    })

    it('looks up the entity type when the feature type differs, and falls back to the feature type', async function () {
      const { client, callsTo } = clientWithTenant({
        links: [link(REQUEST, 1, WORK_ORDER, 10)],
        entities: [
          { WorkOrderSid: 10, EntityType: 'TREE', FeatureType: 'STREET_TREE', EntityUid: '7' },
          { WorkOrderSid: 10, EntityType: '', FeatureType: 'HYDRANT', EntityUid: 'H1' }
        ]
      })

      await client.service_request.getRelated(1)

      const lookups = callsTo(HISTORY).map(({ EntityType, EntityUids }) => ({ EntityType, EntityUids }))
      expect(lookups).to.have.deep.members([
        { EntityType: 'TREE', EntityUids: ['7'] }, { EntityType: 'TREE', EntityUids: ['7'] },
        { EntityType: 'HYDRANT', EntityUids: ['H1'] }, { EntityType: 'HYDRANT', EntityUids: ['H1'] }
      ])
    })

    it('asks for work orders and inspections separately, without service requests', async function () {
      const { client, callsTo } = clientWithTenant({
        links: [link(REQUEST, 1, WORK_ORDER, 10)],
        entities: [{ WorkOrderSid: 10, ...treeSeven }]
      })

      await client.service_request.getRelated(1)

      const lookup = { EntityType: 'TREE', EntityUids: ['7'], IncludeServiceRequests: false }
      expect(callsTo(HISTORY)).to.deep.equal([
        { ...lookup, IncludeWorkOrders: true, IncludeInspections: false, IncludeStandardInspections: false },
        { ...lookup, IncludeWorkOrders: false, IncludeInspections: true, IncludeStandardInspections: true }
      ])
    })

    it('lists assets with no type as skipped and ignores blank UIDs', async function () {
      const { client, callsTo } = clientWithTenant({
        links: [link(REQUEST, 1, WORK_ORDER, 10), link(REQUEST, 1, INSPECTION, 20)],
        records: { [`${INSPECTION}:20`]: { EntityType: null, FeatureType: null, EntityUid: 'H1' } },
        entities: [
          { WorkOrderSid: 10, EntityType: '', FeatureType: '', EntityUid: '7' },
          { WorkOrderSid: 10, EntityType: 'TREE', EntityUid: '' }
        ]
      })

      const { assets, skippedAssets } = await client.service_request.getRelated(1)

      expect(assets).to.deep.equal([])
      expect(skippedAssets).to.deep.equal([
        { activityType: 'WorkOrder', activityId: 10, entityUid: '7' },
        { activityType: 'Inspection', activityId: 20, entityUid: 'H1' }
      ])
      expect(callsTo(HISTORY)).to.deep.equal([])
    })

    it('does not match on a placeholder UID that has no map feature', async function () {
      // Work with no real asset can share a placeholder EntityUid, which would match hundreds of unrelated records.
      const placeholder = { EntityType: 'TREE', EntityUid: '0', FeatureUid: '' }
      const { client, callsTo } = clientWithTenant({
        links: [link(REQUEST, 1, WORK_ORDER, 10), link(REQUEST, 1, INSPECTION, 20)],
        records: { [`${INSPECTION}:20`]: { ...placeholder, FeatureUid: null } },
        entities: [{ WorkOrderSid: 10, ...placeholder }],
        history: [{ type: WORK_ORDER, Sid: 11, ...placeholder }]
      })

      const { workOrders, assets, skippedAssets } = await client.service_request.getRelated(1)

      expect(idsOf(workOrders)).to.deep.equal([10])
      expect(assets).to.deep.equal([])
      expect(skippedAssets).to.deep.equal([
        { activityType: 'WorkOrder', activityId: 10, entityUid: '0' },
        { activityType: 'Inspection', activityId: 20, entityUid: '0' }
      ])
      expect(callsTo(HISTORY)).to.deep.equal([])
    })

    it('makes six requests and does not search onward from asset matches', async function () {
      const { client, batches } = clientWithTenant({
        links: [
          link(REQUEST, 1, WORK_ORDER, 10), link(WORK_ORDER, 10, INSPECTION, 20), link(INSPECTION, 20, REQUEST, 2),
          link(WORK_ORDER, 11, WORK_ORDER, 99)
        ],
        entities: [{ WorkOrderSid: 10, ...treeSeven }, { WorkOrderSid: 11, EntityType: 'TREE', EntityUid: '8' }],
        history: [{ type: WORK_ORDER, Sid: 11, ...treeSeven }, { type: WORK_ORDER, Sid: 98, EntityType: 'TREE', EntityUid: '8' }]
      })

      const { workOrders } = await client.service_request.getRelated(1)

      expect(batches).to.have.length(6)
      expect(batches[5].map(call => call.Method)).to.deep.equal(['Ams/WorkOrder/BySids'])
      expect(idsOf(workOrders)).to.deep.equal([10, 11])
    })

    it('rejects when an asset lookup fails', async function () {
      const { client } = clientWithTenant({
        links: [link(REQUEST, 1, WORK_ORDER, 10)],
        entities: [{ WorkOrderSid: 10, ...treeSeven }],
        failMethod: HISTORY
      })

      const error = await captureRejection(client.service_request.getRelated(1))

      expect(error.Code).to.equal(210)
    })
  })

  describe('since', function () {
    const SINCE = '2026-01-01'
    const OLD = '2025-06-01T00:00:00'
    const RECENT = '2026-06-01T00:00:00'

    /** Links one record of each type to request 1, all with the given fields. */
    const tenantWithRecords = fields => clientWithTenant({
      links: [link(REQUEST, 1, REQUEST, 2), link(REQUEST, 1, WORK_ORDER, 10), link(REQUEST, 1, INSPECTION, 20)],
      records: {
        [`${REQUEST}:2`]: fields.request,
        [`${WORK_ORDER}:10`]: fields.workOrder,
        [`${INSPECTION}:20`]: fields.inspection
      }
    })
    const allIds = related => [related.serviceRequests, related.workOrders, related.inspections].map(idsOf)

    const closedOn = date => ({
      request: { DateTimeClosed: date }, workOrder: { DateWOClosed: date }, inspection: { DateClosed: date }
    })
    const cancelledOn = date => ({
      request: { DateCancelled: date }, workOrder: { DateCancelled: date }, inspection: { DateCancelled: date }
    })

    it('leaves out records closed before the date', async function () {
      const { client } = tenantWithRecords(closedOn(OLD))

      expect(allIds(await client.service_request.getRelated(1, { since: SINCE }))).to.deep.equal([[], [], []])
    })

    it('leaves out records cancelled before the date', async function () {
      const { client } = tenantWithRecords(cancelledOn(OLD))

      expect(allIds(await client.service_request.getRelated(1, { since: SINCE }))).to.deep.equal([[], [], []])
    })

    it('keeps records closed after the date, given as a Date', async function () {
      const { client } = tenantWithRecords(closedOn(RECENT))

      const related = await client.service_request.getRelated(1, { since: new Date(SINCE) })

      expect(allIds(related)).to.deep.equal([[2], [10], [20]])
    })

    it('keeps open records however old, and records that cannot be read', async function () {
      const { client } = tenantWithRecords({
        request: { DateTimeInit: OLD, DateTimeClosed: null }, workOrder: null, inspection: { InitiateDate: OLD }
      })

      expect(allIds(await client.service_request.getRelated(1, { since: SINCE }))).to.deep.equal([[2], [10], [20]])
    })

    it('keeps a newer record reached through an old closed one', async function () {
      const { client } = clientWithTenant({
        links: [link(REQUEST, 1, WORK_ORDER, 10), link(WORK_ORDER, 10, WORK_ORDER, 11)],
        records: { [`${WORK_ORDER}:10`]: { DateWOClosed: OLD } }
      })

      const { workOrders } = await client.service_request.getRelated(1, { since: SINCE })

      expect(idsOf(workOrders)).to.deep.equal([11])
    })

    it('rejects an invalid date before any request', async function () {
      const { client, batches } = clientWithTenant()

      const error = await captureRejection(client.service_request.getRelated(1, { since: 'not a date' }))

      expect(error).to.be.instanceOf(TypeError)
      expect(batches).to.deep.equal([])
    })
  })

  describe('invalid requests', function () {
    it('rejects when the service request does not exist', async function () {
      const { client } = clientWithTenant({ records: { [`${REQUEST}:999`]: null } })

      const error = await captureRejection(client.service_request.getRelated(999))

      expect(error.message).to.equal('ServiceRequest 999 was not found.')
    })

    for (const invalidId of [0, 1.5, '5']) {
      it(`rejects the ID ${JSON.stringify(invalidId)} before any request`, async function () {
        const { client, batches } = clientWithTenant()

        const error = await captureRejection(client.service_request.getRelated(invalidId))

        expect(error).to.be.instanceOf(TypeError)
        expect(batches).to.deep.equal([])
      })
    }
  })
})

describe('Maintain inspection.getRelated', function () {
  it('finds linked records and does not list the starting inspection', async function () {
    const { client, batches } = clientWithTenant({
      links: [link(REQUEST, 1, INSPECTION, 20), link(REQUEST, 1, WORK_ORDER, 10)]
    })

    const related = await client.inspection.getRelated(20)

    expect(related.start).to.deep.equal({ type: 'Inspection', id: 20 })
    expect(summarize(related.serviceRequests)).to.deep.equal([{ id: 1, foundBy: 'link', steps: 1 }])
    expect(summarize(related.workOrders)).to.deep.equal([{ id: 10, foundBy: 'link', steps: 2 }])
    expect(related.inspections).to.deep.equal([])
    expect(batches[0].map(call => call.Method)).to.deep.equal([LINKS, 'Ams/Inspection/ByIds'])
  })

  it('finds work on its own asset even when nothing is linked', async function () {
    const tree = { EntityType: 'TREE', EntityUid: 'T1' }
    const { client } = clientWithTenant({
      records: { [`${INSPECTION}:20`]: tree, [`${INSPECTION}:21`]: tree },
      history: [
        { type: INSPECTION, Sid: 20, ...tree },
        { type: INSPECTION, Sid: 21, ...tree },
        { type: WORK_ORDER, Sid: 11, ...tree }
      ]
    })

    const { inspections, workOrders, assets } = await client.inspection.getRelated(20)

    expect(summarize(inspections)).to.deep.equal([{ id: 21, foundBy: 'asset', steps: undefined }])
    expect(summarize(workOrders)).to.deep.equal([{ id: 11, foundBy: 'asset', steps: undefined }])
    expect(assets).to.deep.equal([{ entityType: 'TREE', entityUid: 'T1' }])
  })

  it('applies since', async function () {
    const { client } = clientWithTenant({
      links: [link(INSPECTION, 20, WORK_ORDER, 10), link(INSPECTION, 20, WORK_ORDER, 11)],
      records: { [`${WORK_ORDER}:10`]: { DateWOClosed: '2020-01-01T00:00:00Z' } }
    })

    const { workOrders } = await client.inspection.getRelated(20, { since: '2026-01-01' })

    expect(idsOf(workOrders)).to.deep.equal([11])
  })

  it('skips its own asset when that has no map feature', async function () {
    const { client, callsTo } = clientWithTenant({
      records: { [`${INSPECTION}:20`]: { EntityType: 'TREE', EntityUid: '0', FeatureUid: '' } }
    })

    const { skippedAssets } = await client.inspection.getRelated(20)

    expect(skippedAssets).to.deep.equal([{ activityType: 'Inspection', activityId: 20, entityUid: '0' }])
    expect(callsTo(HISTORY)).to.deep.equal([])
  })

  it('rejects when the inspection does not exist', async function () {
    const { client } = clientWithTenant({ records: { [`${INSPECTION}:20`]: null } })

    const error = await captureRejection(client.inspection.getRelated(20))

    expect(error.message).to.include('Inspection 20 was not found.')
  })
})

describe('Maintain workorder.getRelated', function () {
  const tree = { EntityType: 'TREE', EntityUid: 'T1' }
  const tenant = {
    links: [link(REQUEST, 1, WORK_ORDER, 10), link(REQUEST, 1, INSPECTION, 20)],
    entities: [{ WorkOrderSid: 10, ...tree }],
    records: { [`${INSPECTION}:21`]: tree },
    history: [
      { type: WORK_ORDER, Sid: 10, ...tree },
      { type: WORK_ORDER, Sid: 11, ...tree },
      { type: INSPECTION, Sid: 21, ...tree }
    ],
    workOrderSids: { 'WO-100': 10 }
  }

  for (const reference of [10, 'WO-100']) {
    it(`finds linked records and work on its own assets from ${JSON.stringify(reference)}`, async function () {
      const { client } = clientWithTenant(tenant)

      const related = await client.workorder.getRelated(reference)

      expect(related.start).to.deep.equal({ type: 'WorkOrder', id: 10 })
      expect(summarize(related.serviceRequests)).to.deep.equal([{ id: 1, foundBy: 'link', steps: 1 }])
      expect(summarize(related.workOrders)).to.deep.equal([{ id: 11, foundBy: 'asset', steps: undefined }])
      expect(summarize(related.inspections)).to.deep.equal([
        { id: 20, foundBy: 'link', steps: 2 },
        { id: 21, foundBy: 'asset', steps: undefined }
      ])
      expect(related.assets).to.deep.equal([{ entityType: 'TREE', entityUid: 'T1' }])
    })
  }

  it('applies since', async function () {
    const { client } = clientWithTenant({
      links: [link(WORK_ORDER, 10, WORK_ORDER, 11), link(WORK_ORDER, 10, WORK_ORDER, 12)],
      records: { [`${WORK_ORDER}:11`]: { DateWOClosed: '2020-01-01T00:00:00Z' } }
    })

    const { workOrders } = await client.workorder.getRelated(10, { since: '2026-01-01' })

    expect(idsOf(workOrders)).to.deep.equal([12])
  })

  it('treats a number as a SID and a string as a WorkOrderId', async function () {
    const { client, batches } = clientWithTenant({ workOrderSids: { 10: 77 } })

    const bySid = await client.workorder.getRelated(10)
    const byId = await client.workorder.getRelated('10')

    expect([bySid.start.id, byId.start.id]).to.deep.equal([10, 77])
    expect(batches[0].map(call => call.Method)).to.deep.equal([LINKS, 'Ams/WorkOrder/BySids'])
  })

  for (const reference of [999, 'WO-999']) {
    it(`rejects when work order ${JSON.stringify(reference)} does not exist`, async function () {
      const { client } = clientWithTenant({ records: { [`${WORK_ORDER}:999`]: null } })

      const error = await captureRejection(client.workorder.getRelated(reference))

      expect(error.message).to.equal(`WorkOrder ${reference} was not found.`)
    })
  }

  for (const invalidReference of [0, 1.5, '', '  ', undefined]) {
    it(`rejects ${JSON.stringify(invalidReference)} before any request`, async function () {
      const { client, batches } = clientWithTenant()

      const error = await captureRejection(client.workorder.getRelated(invalidReference))

      expect(error).to.be.instanceOf(TypeError)
      expect(batches).to.deep.equal([])
    })
  }
})

describe('Maintain asset.getRelated', function () {
  const tree = { EntityType: 'TREE', EntityUid: 'T1' }

  it('finds the work on the asset, then the records linked to that work', async function () {
    const { client } = clientWithTenant({
      history: [
        { type: REQUEST, Sid: 1, ...tree },
        { type: WORK_ORDER, Sid: 10, ...tree },
        { type: INSPECTION, Sid: 20, ...tree }
      ],
      records: { [`${INSPECTION}:20`]: tree },
      links: [link(REQUEST, 1, WORK_ORDER, 10), link(REQUEST, 2, WORK_ORDER, 10), link(REQUEST, 2, CASE, 50)]
    })

    const related = await client.asset.getRelated('TREE', 'T1')

    expect(related.start).to.deep.equal({ type: 'Asset', entityType: 'TREE', entityUid: 'T1' })
    expect(summarize(related.serviceRequests)).to.deep.equal([
      { id: 1, foundBy: 'asset', steps: undefined },
      { id: 2, foundBy: 'link', steps: 1 }
    ])
    expect(summarize(related.workOrders)).to.deep.equal([{ id: 10, foundBy: 'asset', steps: undefined }])
    expect(summarize(related.inspections)).to.deep.equal([{ id: 20, foundBy: 'asset', steps: undefined }])
    expect(related.workOrders[0].record).to.deep.equal({ WorkOrderSid: 10 })
    expect(related.cases).to.deep.equal([{ id: 50, steps: 2 }])
    expect(related.assets).to.deep.equal([{ entityType: 'TREE', entityUid: 'T1' }])
    expect(related.skippedAssets).to.deep.equal([])
  })

  it('does not search the other assets on that work', async function () {
    const { client, callsTo } = clientWithTenant({
      history: [{ type: WORK_ORDER, Sid: 10, ...tree }, { type: WORK_ORDER, Sid: 11, EntityType: 'TREE', EntityUid: 'T2' }],
      entities: [{ WorkOrderSid: 10, ...tree }, { WorkOrderSid: 10, EntityType: 'TREE', EntityUid: 'T2' }]
    })

    const { workOrders } = await client.asset.getRelated('TREE', 'T1')

    expect(idsOf(workOrders)).to.deep.equal([10])
    expect(callsTo(HISTORY).every(call => call.EntityUids.join() === 'T1')).to.equal(true)
  })

  it('does not follow links from an inspection that is on another asset', async function () {
    const { client } = clientWithTenant({
      history: [{ type: INSPECTION, Sid: 20, ...tree }],
      records: { [`${INSPECTION}:20`]: { EntityType: 'TREE', EntityUid: 'T9' } },
      links: [link(INSPECTION, 20, WORK_ORDER, 10)]
    })

    const { inspections, workOrders } = await client.asset.getRelated('TREE', 'T1')

    expect(inspections).to.deep.equal([])
    expect(workOrders).to.deep.equal([])
  })

  it('keeps inspections when the type and UID are given in another letter case', async function () {
    const { client } = clientWithTenant({
      history: [{ type: INSPECTION, Sid: 20, EntityType: 'tree', EntityUid: '{ab-1}' }],
      records: { [`${INSPECTION}:20`]: { EntityType: 'TREE', EntityUid: '{AB-1}' } }
    })

    const { inspections } = await client.asset.getRelated('tree', '{ab-1}')

    expect(idsOf(inspections)).to.deep.equal([20])
  })

  it('keeps an inspection that cannot be read, and leaves out one with no asset', async function () {
    const { client } = clientWithTenant({
      history: [{ type: INSPECTION, Sid: 20, ...tree }, { type: INSPECTION, Sid: 21, ...tree }],
      records: { [`${INSPECTION}:20`]: null, [`${INSPECTION}:21`]: { EntityType: 'TREE', EntityUid: null } }
    })

    const { inspections } = await client.asset.getRelated('TREE', 'T1')

    expect(inspections).to.deep.equal([{ id: 20, foundBy: 'asset', record: null }])
  })

  it('keeps inspections when the asset is given by its feature type and UID', async function () {
    const { client } = clientWithTenant({
      history: [{ type: INSPECTION, Sid: 20, EntityType: 'STREET_TREE', EntityUid: 'F1' }],
      records: { [`${INSPECTION}:20`]: { ...tree, FeatureType: 'STREET_TREE', FeatureUid: 'F1' } }
    })

    const { inspections } = await client.asset.getRelated('STREET_TREE', 'F1')

    expect(idsOf(inspections)).to.deep.equal([20])
  })

  it('returns empty lists when the asset has no work', async function () {
    const { client } = clientWithTenant()

    const related = await client.asset.getRelated('TREE', 'T1')

    expect([...related.serviceRequests, ...related.workOrders, ...related.inspections, ...related.cases]).to.deep.equal([])
  })

  it('applies since, and still follows links from an old closed record', async function () {
    const { client } = clientWithTenant({
      history: [{ type: WORK_ORDER, Sid: 10, ...tree }],
      records: { [`${WORK_ORDER}:10`]: { DateWOClosed: '2020-01-01T00:00:00Z' } },
      links: [link(WORK_ORDER, 10, WORK_ORDER, 11)]
    })

    const { workOrders } = await client.asset.getRelated('TREE', 'T1', { since: '2026-01-01' })

    expect(idsOf(workOrders)).to.deep.equal([11])
  })

  it('rejects when the asset lookup fails', async function () {
    const { client } = clientWithTenant({ failMethod: HISTORY })

    const error = await captureRejection(client.asset.getRelated('NOT_A_TYPE', 'T1'))

    expect(error.Code).to.equal(210)
  })

  for (const [entityType, entityUid] of [['', 'T1'], ['TREE', ' '], ['TREE', undefined], ['TREE', 5]]) {
    it(`rejects ${JSON.stringify([entityType, entityUid])} before any request`, async function () {
      const { client, batches } = clientWithTenant()

      const error = await captureRejection(client.asset.getRelated(entityType, entityUid))

      expect(error).to.be.instanceOf(TypeError)
      expect(batches).to.deep.equal([])
    })
  }
})
