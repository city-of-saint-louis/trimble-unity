import { ActivityLinkActivityType, ActivityLinkType, CommentActivityType } from './apiDefinitions/enumDefinitions'
import { stripCommentHeaders } from './comments'

type MaintainId = string | number
type MaintainIdOrIds = MaintainId | readonly MaintainId[]
type NumericIdOrIds = number | readonly number[]
type MaintainPayload = Record<string, unknown>
type MaintainRequest = (servicePath: string, data?: MaintainPayload) => Promise<any>

const asArray = (value: MaintainIdOrIds): MaintainId[] =>
  typeof value === 'string' || typeof value === 'number' ? [value] : [...value]

const asNumericArray = (value: NumericIdOrIds): number[] =>
  typeof value === 'number' ? [value] : [...value]

const workOrderReference = (value: MaintainIdOrIds) => {
  const ids = asArray(value)
  const containsNumericIds = ids.some(id => typeof id === 'number')
  if (containsNumericIds && ids.some(id => typeof id !== 'number')) {
    throw new Error('Work order IDs and SIDs cannot be mixed in one request.')
  }
  return containsNumericIds
    ? { ids, data: { WorkOrderSids: ids } }
    : { ids, data: { WorkOrderIds: ids } }
}

const activityCommentsPath = (id: MaintainId, activityType: CommentActivityType) => ({
  path: typeof id === 'number' ? 'Ams/Comment/ByActivitySids' : 'Ams/Comment/ByActivityIds',
  data: typeof id === 'number'
    ? { ActivitySids: [id], ActivityType: activityType }
    : { ActivityIds: [id], ActivityType: activityType }
})

/**
 * Options for `workorder.getComments`.
 */
export interface MaintainGetCommentsOptions {
  /**
   * When `true`, only public comments are returned, and the assignee mention and `@{email} :` commenter
   * line that `comment.add` writes are removed from each. Defaults to `false`: every comment, as saved.
   */
  publicOnly?: boolean
}

const stripCommentRecord = (record: any) =>
  typeof record?.Comments === 'string' ? { ...record, Comments: stripCommentHeaders(record.Comments) } : record

// Comment/ByActivitySids and Comment/ByActivityIds return comments grouped by activity: { [activity]: comment[] }.
const stripPublicComments = (response: any) => {
  const groupedComments = response?.Value
  if (!groupedComments || typeof groupedComments !== 'object') {
    return response
  }
  const strippedGroups: Record<string, unknown> = {}
  for (const [activity, comments] of Object.entries(groupedComments)) {
    strippedGroups[activity] = Array.isArray(comments) ? comments.map(stripCommentRecord) : comments
  }
  return { ...response, Value: strippedGroups }
}

export function createMaintainServiceModules(request: MaintainRequest, getLogin: () => string | undefined) {
  const workorder = {
    getById: (ids: MaintainIdOrIds) => {
      const reference = workOrderReference(ids)
      return request(
        reference.ids.some(id => typeof id === 'number') ? 'Ams/WorkOrder/BySids' : 'Ams/WorkOrder/ByIds',
        reference.data
      )
    },
    search: (filters: MaintainPayload) => request('Ams/WorkOrder/Search', filters),
    getAll: () => request('Ams/WorkOrder/Search', {}),
    create: (data: MaintainPayload) => request('Ams/WorkOrder/Create', data),
    update: (data: MaintainPayload) => request('Ams/WorkOrder/Update', data),
    close: (ids: MaintainIdOrIds) => request('Ams/WorkOrder/Close', workOrderReference(ids).data),
    cancel: (ids: MaintainIdOrIds) => request('Ams/WorkOrder/Cancel', workOrderReference(ids).data),
    delete: (ids: NumericIdOrIds) => request('Ams/WorkOrder/Delete', { WorkOrderSids: asNumericArray(ids) }),
    getComments: async (id: MaintainId, options: MaintainGetCommentsOptions = {}) => {
      const { path, data } = activityCommentsPath(id, CommentActivityType.WorkOrder)
      if (!options.publicOnly) {
        return request(path, data)
      }
      return stripPublicComments(await request(path, { ...data, IsPublic: true }))
    },
    addComment: (id: MaintainId, comment: string) => request('Ams/Comment/Add', {
      ActivityType: CommentActivityType.WorkOrder,
      Comments: comment,
      ...(typeof id === 'number' ? { ActivitySid: id } : { ActivityId: id })
    }),
    getTasks: (ids: MaintainIdOrIds) => request('Ams/Tasks/ByWorkOrder', workOrderReference(ids).data),
    getEntities: (ids: MaintainIdOrIds) => request('Ams/WorkOrder/Entities', workOrderReference(ids).data),
    getEntityTypes: () => request('Ams/Entity/Types', { AllEntityGroups: true })
  }

  const inspection = {
    getById: (ids: NumericIdOrIds) => request('Ams/Inspection/ByIds', { InspectionIds: asNumericArray(ids) }),
    search: (filters: MaintainPayload) => request('Ams/Inspection/Search', filters),
    getAll: () => request('Ams/Inspection/Search', {}),
    create: (data: MaintainPayload) => request('Ams/Inspection/Create', data),
    update: (data: MaintainPayload) => request('Ams/Inspection/Update', data),
    close: (ids: NumericIdOrIds) => request('Ams/Inspection/Close', { InspectionIds: asNumericArray(ids) }),
    getResults: (id: number) => request('Ams/Inspection/Answers', { InspectionId: id }),
    getComments: (id: MaintainId) => {
      const { path, data } = activityCommentsPath(id, CommentActivityType.Inspection)
      return request(path, data)
    },
    getEntityTypes: () => request('Ams/Entity/Types', { AllEntityGroups: true })
  }

  const service_request = {
    getById: (ids: NumericIdOrIds) => request('Ams/ServiceRequest/ByIds', { RequestIds: asNumericArray(ids) }),
    search: (filters: MaintainPayload) => request('Ams/ServiceRequest/Search', filters),
    create: (data: MaintainPayload) => request('Ams/ServiceRequest/Create', data),
    update: (data: MaintainPayload) => request('Ams/ServiceRequest/Update', data),
    close: (ids: NumericIdOrIds) => request('Ams/ServiceRequest/Close', { RequestIds: asNumericArray(ids) }),
    getLinkedWorkOrders: (id: number) => request('Ams/ServiceRequest/RequestWorkOrders', {
      RequestIds: [id]
    }),
    linkWorkOrder: (requestSid: number, workOrderSid: number) => request('General/ActivityLink/Add', {
      DestSid: workOrderSid,
      DestType: ActivityLinkActivityType.WorkOrder,
      LinkType: ActivityLinkType.Related,
      SourceSid: requestSid,
      SourceType: ActivityLinkActivityType.ServiceRequest
    }),
    getProblemCodes: () => request('Ams/ServiceRequest/Problems', {})
  }

  const asset = {
    search: (entityType: string, uids?: string[]) => request('Ams/Entity/Search', {
      EntityType: entityType,
      ...(uids ? { Uids: uids } : {})
    }),
    getWorkOrders: (entityType: string, entityUid: string) => request('Ams/Entity/WorkActivityHistory', {
      EntityType: entityType,
      EntityUid: entityUid,
      IncludeWorkOrders: true
    }),
    getInspections: (entityType: string, entityUid: string) => request('Ams/Entity/WorkActivityHistory', {
      EntityType: entityType,
      EntityUid: entityUid,
      IncludeInspections: true,
      IncludeStandardInspections: true
    }),
    getServiceRequests: (entityType: string, entityUid: string) => request('Ams/Entity/WorkActivityHistory', {
      EntityType: entityType,
      EntityUid: entityUid,
      IncludeServiceRequests: true
    }),
    getEntityTypes: () => request('Ams/Entity/Types', { AllEntityGroups: true }),
    getEntityFields: (entityType: string) => request('Ams/Entity/Attributes', { EntityType: entityType }),
    getHistory: (entityType: string, entityUid: string) => request('Ams/Entity/WorkActivityHistory', {
      EntityType: entityType,
      EntityUid: entityUid,
      IncludeInspections: true,
      IncludeServiceRequests: true,
      IncludeStandardInspections: true,
      IncludeWorkOrders: true
    })
  }

  const employee = {
    getById: (ids: NumericIdOrIds) => request('Ams/Employee/ByIds', { EmployeeSids: asNumericArray(ids) }),
    current: () => {
      const login = getLogin()
      if (!login) {
        return Promise.reject(new Error('Authenticate with Maintain before requesting the current employee.'))
      }
      return request('General/Authentication/User', { LoginName: login })
    },
    search: (filters: MaintainPayload) => request('Ams/Employee/Search', filters),
    getAll: () => request('Ams/Employee/All', { IncludeInactive: false }),
    getGroups: (id: number) => request('Ams/Employee/Groups', { EmployeeSids: [id] }),
    getWorkOrders: (employeeSid: number) => request('Ams/WorkOrder/Search', { SubmitToSid: employeeSid }),
    getInspections: (employeeSid: number) => request('Ams/Inspection/Search', { SubmitToEmployeeSid: employeeSid })
  }

  const cost = {
    getWorkOrderLabor: (workOrderSid: number) => request('Ams/LaborCost/WorkOrderCostsByWorkOrder', {
      WorkOrderSids: [workOrderSid]
    }),
    addWorkOrderLabor: (data: MaintainPayload) => request('Ams/LaborCost/AddWorkOrderCosts', data),
    getWorkOrderMaterial: (workOrderSid: number) => request('Ams/MaterialCost/WorkOrderCostsByWorkOrder', {
      WorkOrderSids: [workOrderSid]
    }),
    addWorkOrderMaterial: (data: MaintainPayload) => request('Ams/MaterialCost/AddWorkOrderCosts', data),
    getWorkOrderEquipment: (workOrderSid: number) => request('Ams/EquipmentCost/WorkOrderCostsByWorkOrder', {
      WorkOrderSids: [workOrderSid]
    }),
    getInspectionLabor: (inspectionId: number) => request('Ams/LaborCost/InspectionCostsByInspection', {
      InspectionIds: [inspectionId]
    }),
    addInspectionLabor: (data: MaintainPayload) => request('Ams/LaborCost/AddInspectionCosts', data),
    getServiceRequestLabor: (requestId: number) => request('Ams/LaborCost/RequestCostsByRequest', {
      RequestIds: [requestId]
    })
  }

  return { workorder, inspection, service_request, asset, employee, cost }
}
