import { ActivityLinkActivityType, ActivityLinkType, CommentActivityType } from './apiDefinitions/enumDefinitions'
import { buildTemplateDefaults, TemplateDefaults } from './permitTemplateDefaults'
import { createSubmissionService } from './permitSubmission/submit'
import { recordNotFoundError, stripCommentHeaders } from './comments'
import { findCaseObject } from './caseLookup'
import { getRecordsRelatedToAsset, getRelatedRecords, GetRelatedOptions } from './relatedRecords'

type MaintainId = string | number
type MaintainIdOrIds = MaintainId | readonly MaintainId[]
type NumericIdOrIds = number | readonly number[]
type MaintainPayload = Record<string, unknown>
type MaintainRequestOptions = { timeoutMs?: number }
type MaintainRequest = (servicePath: string, data?: MaintainPayload, options?: MaintainRequestOptions) => Promise<any>
type MaintainUpload = (servicePath: string, form: FormData, options?: MaintainRequestOptions) => Promise<any>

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
 * Options for `workorder.getComments`, `service_request.getComments`, and `case.getComments`.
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

const keepPublicComments = (comments: unknown) => {
  if (!Array.isArray(comments)) {
    // Anything else can't be checked, so it isn't passed on.
    return []
  }
  return comments.filter(comment => comment?.IsPublic === true).map(stripCommentRecord)
}

// Comment/ByActivitySids and Comment/ByActivityIds return comments grouped by activity: { [activity]: comment[] }.
// The request already asks for public comments only. Checking again here means a private comment is never
// shown to the public if the service ignores that filter.
const keepPublicActivityComments = (response: any) => {
  const groupedComments = response?.Value
  if (!groupedComments || typeof groupedComments !== 'object') {
    return response
  }
  if (Array.isArray(groupedComments)) {
    return { ...response, Value: keepPublicComments(groupedComments) }
  }
  const strippedGroups: Record<string, unknown> = {}
  for (const [activity, comments] of Object.entries(groupedComments)) {
    strippedGroups[activity] = keepPublicComments(comments)
  }
  return { ...response, Value: strippedGroups }
}

// Pll/CaseObjectComments/ByCaObjectId returns a flat list and has no public filter, so private comments
// are dropped here. A comment saved with PAVisibleFlag Y reads back with IsPublic true.
const keepPublicCaseComments = (response: any) => {
  const comments = response?.Value
  if (!Array.isArray(comments)) {
    return response
  }
  return { ...response, Value: keepPublicComments(comments) }
}

const getActivityComments = async (
  request: MaintainRequest,
  id: MaintainId,
  activityType: CommentActivityType,
  options: MaintainGetCommentsOptions
) => {
  const { path, data } = activityCommentsPath(id, activityType)
  if (!options.publicOnly) {
    return request(path, data)
  }
  return keepPublicActivityComments(await request(path, { ...data, IsPublic: true }))
}

export function createMaintainServiceModules(
  request: MaintainRequest,
  getLogin: () => string | undefined,
  upload: MaintainUpload
) {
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
    getComments: (id: MaintainId, options: MaintainGetCommentsOptions = {}) =>
      getActivityComments(request, id, CommentActivityType.WorkOrder, options),
    addComment: (id: MaintainId, comment: string) => request('Ams/Comment/Add', {
      ActivityType: CommentActivityType.WorkOrder,
      Comments: comment,
      ...(typeof id === 'number' ? { ActivitySid: id } : { ActivityId: id })
    }),
    /**
     * Find everything related to a work order. Works like `service_request.getRelated`, and also finds
     * the work orders and inspections on the work order's own assets.
     *
     * @param id - A number is a WorkOrderSid and a string is a WorkOrderId.
     * @param options - `since` leaves out records closed or cancelled before a date.
     */
    getRelated: (id: MaintainId, options?: GetRelatedOptions) =>
      getRelatedRecords(request, { type: ActivityLinkActivityType.WorkOrder, id }, options),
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
    /**
     * Find everything related to an inspection. Works like `service_request.getRelated`, and also
     * finds the work orders and inspections on the inspection's own asset.
     *
     * @param inspectionId - The inspection's InspectionId (a positive integer).
     * @param options - `since` leaves out records closed or cancelled before a date.
     */
    getRelated: (inspectionId: number, options?: GetRelatedOptions) =>
      getRelatedRecords(request, { type: ActivityLinkActivityType.Inspection, id: inspectionId }, options),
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
    /**
     * Find everything related to a service request: the service requests, work orders and inspections
     * within three activity links of it, and the work orders and inspections that share an asset with
     * the linked work. An asset is matched on its entity type and UID together.
     *
     * Runs up to six batched requests, or more when there are many IDs or asset types. Rejects if any
     * lookup fails or the service request does not exist.
     *
     * @param requestId - The service request's RequestId (a positive integer).
     * @param options - `since` leaves out records closed or cancelled before a date.
     */
    getRelated: (requestId: number, options?: GetRelatedOptions) =>
      getRelatedRecords(request, { type: ActivityLinkActivityType.ServiceRequest, id: requestId }, options),
    linkWorkOrder: (requestSid: number, workOrderSid: number) => request('General/ActivityLink/Add', {
      DestSid: workOrderSid,
      DestType: ActivityLinkActivityType.WorkOrder,
      LinkType: ActivityLinkType.Related,
      SourceSid: requestSid,
      SourceType: ActivityLinkActivityType.ServiceRequest
    }),
    getProblemCodes: () => request('Ams/ServiceRequest/Problems', {}),
    getComments: (id: number, options: MaintainGetCommentsOptions = {}) =>
      getActivityComments(request, id, CommentActivityType.Request, options)
  }

  const permitCase = {
    /**
     * Read a case's comments, by CaObjectId (number) or exact CaseNumber (string). Rejects as not found
     * when no case has the CaseNumber.
     */
    getComments: async (id: number | string, options: MaintainGetCommentsOptions = {}) => {
      let caObjectId = id
      if (typeof id === 'string') {
        const caseObject = await findCaseObject(request, id)
        if (!caseObject) {
          throw recordNotFoundError('Case', id)
        }
        caObjectId = caseObject.CaObjectId
      }
      const response = await request('Pll/CaseObjectComments/ByCaObjectId', { CaObjectId: caObjectId })
      return options.publicOnly ? keepPublicCaseComments(response) : response
    }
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
    /**
     * Find everything related to an asset: the service requests, work orders and inspections on it, and
     * the records within three activity links of those. The other assets on that work are not searched.
     *
     * Don't pass the UID of an entity row whose FeatureUid is blank. It can be a placeholder that hundreds
     * of unrelated records share, and all of them would be returned.
     *
     * Rejects if Maintain doesn't know the entity type. A UID it doesn't know gives an empty result.
     *
     * @param entityType - The asset's EntityType (or FeatureType, which normally has the same value).
     * @param entityUid - The asset's EntityUid (or FeatureUid, which normally has the same value).
     * @param options - `since` leaves out records closed or cancelled before a date.
     */
    getRelated: (entityType: string, entityUid: string, options?: GetRelatedOptions) =>
      getRecordsRelatedToAsset(request, entityType, entityUid, options),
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

  const permitTemplate = {
    /**
     * Describe everything a Permit case template (business case) is configured with:
     * case type, subtype, initial status, data groups with their render-ready details,
     * default fees, people roles and public-access screens.
     *
     * Runs these requests in parallel and rejects with the first failure:
     * `Pll/Case/GetDefaultItems`, `Pll/CaseDataGroup/GetWIPDefaultItemsForXml`,
     * `Pll/DefaultRole/Search`, `Pll/ScreenFlow/GetPAControlsByBusCaseId` and
     * `Pll/BusCaseReqRole/GetByBusCaseId`. The last one supplies the template's
     * "Required People Roles"; it is not in Trimble's published API contracts,
     * so Trimble may change or remove it without notice.
     *
     * @param busCaseId - The template's BusCaseId (a positive integer).
     */
    getTemplateDefaults: async (busCaseId: number): Promise<TemplateDefaults> => {
      if (!Number.isInteger(busCaseId) || busCaseId <= 0) {
        throw new TypeError('busCaseId must be a positive integer.')
      }

      const [defaultItems, dataDetails, roles, screens, requiredRoles] = await Promise.all([
        request('Pll/Case/GetDefaultItems', { BusCaseId: busCaseId }),
        request('Pll/CaseDataGroup/GetWIPDefaultItemsForXml', { BusCaseId: busCaseId, CaObjectId: 0 }),
        request('Pll/DefaultRole/Search', { BusCaseId: busCaseId }),
        request('Pll/ScreenFlow/GetPAControlsByBusCaseId', { BusCaseId: busCaseId }),
        request('Pll/BusCaseReqRole/GetByBusCaseId', { BusCaseId: busCaseId })
      ])

      return buildTemplateDefaults(busCaseId, { defaultItems, dataDetails, roles, screens, requiredRoles })
    }
  }

  const submissionService = createSubmissionService({
    request,
    upload,
    getTemplateDefaults: permitTemplate.getTemplateDefaults
  })

  const permit = { ...permitTemplate, ...submissionService }

  return { workorder, inspection, service_request, case: permitCase, asset, employee, cost, permit }
}
