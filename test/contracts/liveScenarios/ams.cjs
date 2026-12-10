'use strict'

const { loadMaintainOperations } = require('../maintainContracts.cjs')
const { callNamed } = require('./callNamed.cjs')
const { contractInputs, MISSING_ID } = require('./contractInputs.cjs')

/**
 * Live scenarios for Ams operations. See maintainLiveScenarios.cjs for the shape.
 *
 * The sandbox tenant has no work order, inspection or service request
 * templates, and the API cannot create them, so there are no activities,
 * costs or attachments to work with. Most scenarios therefore call their
 * operation with inputs built from the contract (contractInputs): required
 * properties are filled, IDs point at a record that does not exist, and text
 * carries the run tag. Writes other than creates also fill every optional ID,
 * so they never touch existing tenant data. The OUTCOMES table records how
 * the tenant answers each call; the response must still match the contract.
 *
 * Records the API can both create and delete (bookmarks, contractors,
 * equipment, materials, domains, groups, inbox tabs and others) run real
 * lifecycles instead: each scenario creates a tagged record, exercises the
 * operation against it and deletes it again (see LIFECYCLES).
 * Projects/Create has no matching delete, so each run leaves one tagged
 * project behind. Reads that need real inputs are in READS.
 */

// Writes are named for what they change. Everything else only reads.
const WRITE_OPERATION = /^(Add|Update|Delete|Create|Move|Remove|Set|SaveDefinition$|SaveCctvCode$|Unlock|Import|Clone|Copy|Cancel|Close|Uncancel|Reopen|ReOpen|Combine|Attach$|Detach$|Replace$|Reserve$|CheckIn$|CheckOut$|Clear$|Change|Process|Confirm|Build)/
const WRITE_EXCEPTIONS = new Set([
  'EquipmentChangeOut/Read',
  'Preferences/UserSave',
  'RecentActivity/CaseViewed',
  'RecentActivity/FireHydFlowTestViewed',
  'RecentActivity/InspectionViewed',
  'RecentActivity/ManholeInspectionViewed',
  'RecentActivity/PavementInspectionViewed',
  'RecentActivity/RequestViewed',
  'RecentActivity/TvInspectionViewed',
  'RecentActivity/WorkOrderViewed',
  'Search/Execute'
])
// Writes that create records. The rest (updates, deletes, status changes) get scoped IDs.
const CREATE_OPERATION = /^(Add|Create|Clone|Copy|Import|Build|Reserve$|SaveDefinition$|SaveCctvCode$)/

// Inputs contractInputs cannot infer: identifiers without an Id suffix, and
// imports that must never replace existing data.
const INPUT_OVERRIDES = {
  'Codes/DeleteCodeDescriptions': context => ({ Codes: [context.tag], CodeType: context.tag }),
  'Codes/Import': () => ({ Codes: [], DeleteExisting: false }),
  'Codes/ImportCCTVCodeDescScore': () => ({ CodeDescScores: [], DeleteExisting: false }),
  'Codes/ImportDescScore': () => ({ DescScores: [], DeleteExisting: false }),
  'CustomerAccount/Import': () => ({ CustomerAccounts: [], DeleteExisting: false }),
  'CustomerCall/Delete': () => ({ IncidentNum: MISSING_ID }),
  'CustomerCall/Move': () => ({ IncidentNum: MISSING_ID }),
  'CustomerCall/MoveToRequest': () => ({ IncidentNums: [MISSING_ID] }),
  'CustomerCall/Update': () => ({ IncidentNum: MISSING_ID }),
  'Designer/DeleteRoles': context => ({ Roles: [context.tag] }),
  'Designer/UpdatePreference': context => ({ Preference: context.tag, Value: context.tag }),
  'Entity/AddIdentifiers': () => ({ Identifiers: [] }),
  'Entity/RemoveAlias': context => ({ EntityType: context.tag, LayerName: context.tag }),
  'Entity/RemoveGroupAlias': context => ({ Alias: context.tag, GroupName: context.tag }),
  'Entity/UpdateEntityOidUidByGisLegacyId': context => ({ EntityType: context.tag, LegacyIdField: context.tag, UpdateGis: false, ForceUpdate: false }),
  'Entity/UpdateEntityUids': context => ({ Entities: [{ EntityType: context.tag, EntityUid: context.tag }], UpdateGis: false }),
  'ManholeInspection/CloneInspection': () => ({ InspectionId: MISSING_ID }),
  'Storeroom/UpdateSupplierBulk': () => ({ Suppliers: [] }),
  'Storeroom/UpdateSupplierMaterialBulk': () => ({ SupplierMaterials: [] })
}

const accepted = deviations => ({ expect: 'ok', note: 'Inputs match no existing record; the service answers Status 0.', ...(deviations && { deviations }) })
const refused = reason => ({ expect: 'error', note: `Refused for inputs that match no record (${reason}).` })
const serverError = () => ({
  expect: 'error',
  note: 'Should be refused for inputs that match no record.',
  known: 'The sandbox answers HTTP 500 instead of an error response.'
})
const notDeployed = () => ({
  expect: 'ok',
  note: 'Published in the contract.',
  known: 'The sandbox answers HTTP 404: the operation is not deployed there yet.'
})
const knownDefect = known => ({ expect: 'ok', note: 'Called with inputs that match no record.', known })

const OUTCOMES = {
  // Attachments
  'Attachments/AddActivityFileLink': serverError(),
  'Attachments/AddInspectionAttachment': refused('NotAuthorizedToUpdateActivity'),
  'Attachments/AddManholeInspAttachment': serverError(),
  'Attachments/AddRequestAttachment': refused('NotAuthorizedToUpdateActivity'),
  'Attachments/AddTvInspectionAttachment': serverError(),
  'Attachments/AddTvObservationAttachment': refused('NotAuthorizedToUpdateActivity'),
  'Attachments/AddWorkOrderAttachment': refused('InvalidField'),
  'Attachments/DeleteInspectionAttachments': accepted(),
  'Attachments/DeleteManholeInspAttachments': accepted(),
  'Attachments/DeleteRequestAttachments': accepted(),
  'Attachments/DeleteRequisitionAttachments': accepted(),
  'Attachments/DeleteTvInspectionAttachments': accepted(),
  'Attachments/DeleteTvObservationAttachments': accepted(),
  'Attachments/DeleteWorkOrderAttachments': accepted(),
  'Attachments/DownloadEmployeeImage': notDeployed(),
  'Attachments/DownloadEquipmentImage': notDeployed(),
  'Attachments/DownloadInspectionAttachment': serverError(),
  'Attachments/DownloadManholeInspAttachment': serverError(),
  'Attachments/DownloadMaterialImage': notDeployed(),
  'Attachments/DownloadRequestAttachment': serverError(),
  'Attachments/DownloadTvInspectionAttachment': serverError(),
  'Attachments/DownloadTvObservationAttachment': serverError(),
  'Attachments/DownloadWorkOrderAttachment': serverError(),
  'Attachments/InspectionAttachmentById': serverError(),
  'Attachments/InspectionAttachments': accepted(),
  'Attachments/InspectionAttachmentsById': accepted(),
  'Attachments/ManholeInspAttachmentById': refused('NotAuthorizedToViewActivity'),
  'Attachments/ManholeInspAttachments': serverError(),
  'Attachments/RequestAttachmentById': serverError(),
  'Attachments/RequestAttachments': accepted(),
  'Attachments/TvInspectionAttachmentById': refused('NotAuthorizedToViewActivity'),
  'Attachments/TvInspectionAttachments': serverError(),
  'Attachments/TvObservationAttachmentById': refused('NotAuthorizedToViewActivity'),
  'Attachments/TvObservationAttachments': accepted(),
  'Attachments/WorkOrderAttachments': accepted(),

  // Bookmark
  'Bookmark/GetBookmarks': accepted(),
  'Bookmark/GetScales': accepted(),

  // Codes
  'Codes/All': accepted(),
  'Codes/AllCCTVCodeDescScore': accepted(),
  'Codes/AllDescScore': accepted(),
  'Codes/ByCodeType': accepted(),
  'Codes/Export': knownDefect('Returns CSV text instead of the documented JSON response.'),
  'Codes/ExportCCTVCodeDescScore': knownDefect('Returns CSV text instead of the documented JSON response.'),
  'Codes/ExportDescScore': knownDefect('Returns CSV text instead of the documented JSON response.'),
  'Codes/Import': accepted(),
  'Codes/ImportCCTVCodeDescScore': accepted(),
  'Codes/ImportDescScore': accepted(),

  // Comment
  'Comment/Add': refused('InvalidActivitySid'),
  'Comment/ByActivityIds': accepted(),
  'Comment/ByActivitySids': accepted(),
  'Comment/ByActivityTypes': accepted(),
  'Comment/ProblemComments': accepted(),
  'Comment/Update': refused('InvalidCommentId'),

  // Condition
  'Condition/Current': accepted(),
  'Condition/History': accepted(),

  // Contract
  'Contract/AddInvoice': refused('NotAuthorizedToCreateItem'),
  'Contract/AddInvoiceItem': refused('NotAuthorizedToCreateItem'),
  'Contract/AddLineItem': refused('NotAuthorizedToCreateItem'),
  'Contract/ByIds': accepted(),
  'Contract/Claims': accepted(),
  'Contract/Create': refused('NotAuthorizedToCreateItem'),
  'Contract/CreateFundSource': refused('NotAuthorizedToCreateItem'),
  'Contract/CreateSearchDefinition': accepted(),
  'Contract/CreateSubcontractor': refused('NotAuthorizedToCreateItem'),
  'Contract/CreateSubmittal': refused('NotAuthorizedToCreateItem'),
  'Contract/Delete': refused('NotAuthorizedToDeleteItem'),
  'Contract/DeleteFundSource': accepted(),
  'Contract/DeleteInvoiceItems': accepted(),
  'Contract/DeleteInvoices': accepted(),
  'Contract/DeleteLineItems': accepted(),
  'Contract/DeleteSubcontractor': accepted(),
  'Contract/DeleteSubmittal': accepted(),
  'Contract/FundSources': accepted(),
  'Contract/InvoiceItems': accepted(),
  'Contract/Invoices': accepted(),
  'Contract/LineItems': accepted(),
  'Contract/LineItemSummary': accepted(),
  'Contract/Move': refused('ErrorItemNotFound'),
  'Contract/Permits': accepted(),
  'Contract/Search': accepted(),
  'Contract/Subcontractors': accepted(),
  'Contract/Submittals': accepted(),
  'Contract/UninvoicedLineItemCosts': accepted(),
  'Contract/Update': refused('NotAuthorizedToUpdateItem'),
  'Contract/UpdateFundSource': accepted(),
  'Contract/UpdateInvoice': accepted(),
  'Contract/UpdateInvoiceItem': accepted(),
  'Contract/UpdateLineItem': accepted(),
  'Contract/UpdateSubcontractor': accepted(),
  'Contract/UpdateSubmittal': accepted(),
  'Contract/UseOpxPermissions': accepted(),
  'Contract/User': accepted(),

  // Contractor
  'Contractor/All': accepted(),
  'Contractor/ById': refused('InvalidContractorSid'),
  'Contractor/CustomDataFields': accepted(),
  'Contractor/Keywords': accepted(),
  'Contractor/Search': accepted(),

  // Crew
  'Crew/ByEmployee': accepted(),
  'Crew/ByIds': accepted(),
  'Crew/ByOtherSystemIds': accepted(),
  'Crew/Employees': accepted(),
  'Crew/Equipment': accepted(),
  'Crew/IdNames': accepted(),
  'Crew/Material': accepted(),

  // CustomerAccount
  'CustomerAccount/ByAccountNumbers': accepted(),
  'CustomerAccount/ByIds': accepted(),
  'CustomerAccount/Import': accepted(),
  'CustomerAccount/Search': accepted(),

  // CustomerCall
  'CustomerCall/AddToRequest': refused('ErrorItemNotFound'),
  'CustomerCall/ByIncidentNum': refused('ErrorItemNotFound'),
  'CustomerCall/ByRequestId': refused('NotAuthorizedToViewRequest'),
  'CustomerCall/ByRequestIds': accepted(),
  'CustomerCall/CallerQuestions': accepted(),
  'CustomerCall/CallerQuestionsByRequestIds': accepted(),
  'CustomerCall/Delete': accepted(),
  'CustomerCall/Move': refused('ErrorItemNotFound'),
  'CustomerCall/MoveToRequest': refused('InvalidRequestId'),
  'CustomerCall/Update': refused('ErrorItemNotFound'),

  // Designer
  'Designer/AddCodeDescScore': serverError(),
  'Designer/AddCodeType': refused('InvalidField'),
  'Designer/AddDescScore': serverError(),
  'Designer/AttachmentMappings': accepted(),
  'Designer/CctvCodes': accepted(),
  'Designer/CodeDescriptions': accepted(),
  'Designer/CodeDescScores': accepted(),
  'Designer/CreateUser': refused('InvalidField'),
  'Designer/DeleteCodeType': accepted(),
  'Designer/DeleteLogin': accepted(),
  'Designer/DeleteLoginByEmployeeSid': refused('InvalidField'),
  'Designer/DescScores': accepted(),
  'Designer/Domains': accepted(),
  'Designer/EmployeeGroups': refused('InvalidField'),
  'Designer/Fleet': accepted(),
  'Designer/GroupMembers': refused('InvalidField'),
  'Designer/Groups': accepted(),
  'Designer/PavementExpress': accepted(),
  'Designer/Roles': accepted(),
  'Designer/SaveCctvCode': serverError(),
  'Designer/UnlockUsers': accepted(),
  'Designer/UpdateCodeDescScore': serverError(),
  'Designer/UpdateCodeType': refused('UnknownError'),
  'Designer/UpdateDescScore': serverError(),
  'Designer/UpdateMembershipEmail': refused('UnknownError'),
  'Designer/UpdateMembershipIsApiUser': refused('UnknownError'),
  'Designer/UpdatePreference': refused('ErrorInvalidPreference'),
  'Designer/UserRoles': refused('InvalidField'),
  'Designer/UsersInRole': refused('InvalidField'),
  'Designer/UserStatus': refused('InvalidField'),

  // Employee
  'Employee/Add': serverError(),
  'Employee/AddLicensedItems': accepted(),
  'Employee/All': accepted(),
  'Employee/ByAdminUnits': accepted(),
  'Employee/ByClassCodes': accepted(),
  'Employee/ByGroupId': accepted(),
  'Employee/ById': accepted(),
  'Employee/ByIds': accepted(),
  'Employee/ByOtherSystemIds': accepted(),
  'Employee/CustomDataFields': accepted(),
  'Employee/Delete': accepted(),
  'Employee/DeleteLicensedItems': accepted(),
  'Employee/Groups': accepted(),
  'Employee/NamesAreUnique': accepted(),
  'Employee/Search': accepted(),
  'Employee/Update': accepted(),

  // Entity
  'Entity/AddAlias': refused('ErrorUnknownEntityType'),
  'Entity/AddGroupAlias': refused('ErrorUnknownEntityGroupName'),
  'Entity/AddIdentifier': refused('InvalidField'),
  'Entity/AddIdentifiers': accepted(),
  'Entity/AddSplit': refused('InvalidField'),
  'Entity/AliasAssets': accepted(),
  'Entity/Aliases': accepted(),
  'Entity/AllAliases': accepted(),
  'Entity/AllGroupAliases': accepted(),
  'Entity/AssetCostHistory': accepted(),
  'Entity/Attributes': accepted(),
  'Entity/ChildPaths': accepted(),
  'Entity/Children': refused('InvalidField'),
  'Entity/CircularParentChildConfigurations': accepted(),
  'Entity/CircularParentChildPaths': accepted(),
  'Entity/CloneWorkOrderEntities': refused('ErrorUnknownEntityType'),
  'Entity/Configuration': accepted(),
  'Entity/CostHistory': accepted(),
  'Entity/CostTotal': accepted(),
  'Entity/DirectParent': refused('InvalidField'),
  'Entity/DistinctValues': accepted(),
  'Entity/DomainTypes': accepted(),
  'Entity/DuplicateAliases': accepted(),
  'Entity/EntityUidField': accepted(),
  'Entity/EntityUrlInfos': accepted(),
  'Entity/FilterRecordToWorkOrderEntity': accepted(),
  'Entity/FiveNumberSummary': accepted(),
  'Entity/GetByIdentifier': accepted(),
  'Entity/GetByIdentifiers': accepted(),
  'Entity/GISAttributes': accepted(),
  'Entity/GroupAliases': accepted(),
  'Entity/GroupByType': refused('ErrorUnknownEntityType'),
  'Entity/Groups': accepted(),
  'Entity/InspectionCostHistory': accepted(),
  'Entity/Orphans': refused('ErrorParentAndChildTypesAreTheSame'),
  'Entity/ParentPaths': accepted(),
  'Entity/Parents': refused('InvalidField'),
  'Entity/ProcessSplits': accepted(),
  'Entity/PwEntities': accepted(),
  'Entity/RemoveAlias': refused('ErrorUnknownEntityType'),
  'Entity/RemoveGroupAlias': refused('ErrorUnknownEntityGroupName'),
  'Entity/Resolve': accepted(),
  'Entity/Search': refused('ErrorUnknownEntityType'),
  'Entity/SearchAsWorkOrderEntity': refused('ErrorUnknownEntityType'),
  'Entity/SplitEntities': accepted(),
  'Entity/Splits': accepted(),
  'Entity/SubTypes': accepted(),
  'Entity/TypeRelationships': accepted(),
  'Entity/Types': accepted(),
  'Entity/UpdateEntityOidUidByGisLegacyId': accepted(),
  'Entity/UpdateEntityOidUidByGisLegacyIdStatus': accepted(),
  'Entity/UpdateEntityUids': accepted(),
  'Entity/VisibleFields': accepted(),
  'Entity/WorkActivityHistory': accepted(),

  // Equipment
  'Equipment/All': accepted(),
  'Equipment/ByClassCodes': accepted(),
  'Equipment/ById': refused('Equipment does not exist.'),
  'Equipment/ByIds': refused('EquipmentSids not populated.'),
  'Equipment/ByOtherSystemIds': accepted(),
  'Equipment/CustomDataFields': accepted(),
  'Equipment/Search': accepted(),

  // EquipmentChangeOut
  'EquipmentChangeOut/AddChangeOutRead': refused('InvalidField'),
  'EquipmentChangeOut/AddOperation': refused('InvalidField'),
  'EquipmentChangeOut/Attach': refused('InvalidField'),
  'EquipmentChangeOut/ById': refused('InvalidField'),
  'EquipmentChangeOut/ByIds': refused('InvalidField'),
  'EquipmentChangeOut/Delete': accepted(),
  'EquipmentChangeOut/DeleteChangeOutReads': accepted(),
  'EquipmentChangeOut/DeleteOperations': accepted(),
  'EquipmentChangeOut/Detach': refused('InvalidField'),
  'EquipmentChangeOut/DirectParent': accepted(),
  'EquipmentChangeOut/Entities': accepted(),
  'EquipmentChangeOut/Entity': refused('InvalidField'),
  'EquipmentChangeOut/History': refused('InvalidField'),
  'EquipmentChangeOut/Read': refused('InvalidField'),
  'EquipmentChangeOut/ReadConfigs': refused('InvalidField'),
  'EquipmentChangeOut/Related': accepted(),
  'EquipmentChangeOut/Replace': refused('InvalidField'),
  'EquipmentChangeOut/UpdateChangeOutRead': refused('InvalidField'),
  'EquipmentChangeOut/UpdateOperation': refused('InvalidField'),

  // EquipmentCost
  'EquipmentCost/AddInspectionCosts': refused('NoPermissionToAddEquipmentToInspection'),
  'EquipmentCost/AddRequestCosts': refused('NoPermissionToAddEquipmentToRequest'),
  'EquipmentCost/AddWorkOrderCosts': refused('NoPermissionToAddEquipmentToWorkorder'),
  'EquipmentCost/DeleteInspectionCosts': accepted(),
  'EquipmentCost/DeleteRequestCosts': accepted(),
  'EquipmentCost/DeleteWorkOrderCosts': accepted(),
  'EquipmentCost/InspectionCostsByInspection': accepted(),
  'EquipmentCost/RequestCostsByRequest': accepted(),
  'EquipmentCost/WorkOrderCostsByWorkOrder': accepted(),

  // EquipmentReservation
  'EquipmentReservation/CheckedOut': accepted(),
  'EquipmentReservation/CheckIn': refused('InvalidEquipmentSid'),
  'EquipmentReservation/CheckOut': refused('InvalidEquipmentSid'),
  'EquipmentReservation/CheckOutHistory': accepted(),
  'EquipmentReservation/DeleteReservation': accepted(),
  'EquipmentReservation/Reservations': accepted(),
  'EquipmentReservation/Reserve': refused('InvalidEquipmentSid'),
  'EquipmentReservation/Status': accepted(),
  'EquipmentReservation/UpdateReservation': refused('InvalidTransactionId'),

  // EventLayer
  'EventLayer/All': accepted(),
  'EventLayer/ById': accepted(),

  // GISService
  'GISService/GISServiceDefinitions': accepted(),
  'GISService/ValidateServiceSecurity': accepted(),

  // Inspection
  'Inspection/AddEntity': refused('ErrorUnknownEntityType'),
  'Inspection/Answers': accepted(),
  'Inspection/AuditLog': refused('NotAuthorizedToViewInspection'),
  'Inspection/AuditLogSearch': accepted(),
  'Inspection/ById': refused('NotAuthorizedToViewInspection'),
  'Inspection/ByIds': accepted(),
  'Inspection/ByOtherSystemIds': accepted(),
  'Inspection/ByWorkOrderIds': accepted(),
  'Inspection/Cancel': accepted(),
  'Inspection/Close': accepted(),
  'Inspection/Create': refused('ErrorNoUidSetForEntityType'),
  'Inspection/CreateFromCase': refused('ErrorNoUidSetForEntityType'),
  'Inspection/CreateFromEntities': refused('ErrorItemNotFound'),
  'Inspection/CreateFromParent': accepted(),
  'Inspection/CreateFromServiceRequest': refused('ErrorNoUidSetForEntityType'),
  'Inspection/CreateFromWorkOrder': refused('ErrorNoUidSetForEntityType'),
  'Inspection/CreateSearchDefinition': accepted(),
  'Inspection/CycleFrom': accepted(),
  'Inspection/CycleIntervals': accepted(),
  'Inspection/CycleTypes': accepted(),
  'Inspection/Delete': accepted(),
  'Inspection/Districts': accepted(),
  'Inspection/InspectionInspections': accepted(),
  'Inspection/InspectionServiceRequests': accepted(),
  'Inspection/InspectionWorkOrders': accepted(),
  'Inspection/Move': refused('ErrorItemNotFound'),
  'Inspection/Priorities': accepted(),
  'Inspection/QA': accepted(),
  'Inspection/Questions': accepted(),
  'Inspection/RemoveEntity': accepted(),
  'Inspection/Reopen': accepted(),
  'Inspection/Resolutions': accepted(),
  'Inspection/Search': accepted(),
  'Inspection/SearchObject': accepted(),
  'Inspection/Shops': accepted(),
  'Inspection/Statuses': accepted(),
  'Inspection/SubmitToEmployeesAndCrews': accepted(),
  'Inspection/SubmitTos': accepted(),
  'Inspection/TemplatePriorities': accepted([/^\$\.Value\.TemplatePriorityGroupIds\.\d+: is null but is not nullable$/]),
  'Inspection/Templates': accepted(),
  'Inspection/Uncancel': accepted(),
  'Inspection/Update': refused('NotAuthorizedToUpdateInspection'),

  // InspectionTemplate
  'InspectionTemplate/ByIds': accepted(),
  'InspectionTemplate/CreateSearchDefinition': accepted(),
  'InspectionTemplate/EntityTypes': accepted(),
  'InspectionTemplate/QA': accepted(),
  'InspectionTemplate/QuestionConditions': accepted(),
  'InspectionTemplate/Search': accepted(),
  'InspectionTemplate/Templates': accepted(),
  'InspectionTemplate/TestTypes': accepted(),

  // LaborCost
  'LaborCost/AddInspectionCosts': refused('EmployeeSidsAndContractorSidsAreNull'),
  'LaborCost/AddRequestCosts': refused('InvalidEmployeeSids'),
  'LaborCost/AddWorkOrderCosts': refused('EmployeeSidsAndContractorSidsAreNull'),
  'LaborCost/CostCodes': accepted(),
  'LaborCost/DeleteInspectionCosts': accepted(),
  'LaborCost/DeleteRequestCosts': accepted(),
  'LaborCost/DeleteWorkOrderCosts': accepted(),
  'LaborCost/InspectionCostsByInspection': accepted(),
  'LaborCost/JobCodes': accepted(),
  'LaborCost/RequestCostsByRequest': accepted(),
  'LaborCost/WorkOrderCostsByWorkOrder': accepted(),

  // ManholeInspection
  'ManholeInspection/AddImage': serverError(),
  'ManholeInspection/AddObservation': serverError(),
  'ManholeInspection/AddPipeObservation': serverError(),
  'ManholeInspection/ByEntityTypeIds': accepted(),
  'ManholeInspection/ById': serverError(),
  'ManholeInspection/ByIds': accepted(),
  'ManholeInspection/ByWorkOrderIds': accepted(),
  'ManholeInspection/ByWorkOrders': accepted(),
  'ManholeInspection/ChangeCustomFieldCategory': refused('NotAuthorizedToUpdateInspection'),
  'ManholeInspection/CloneInspection': serverError(),
  'ManholeInspection/Create': refused('NotAuthorizedToCreateInspection'),
  'ManholeInspection/EntityTypes': accepted(),
  'ManholeInspection/Images': accepted(),
  'ManholeInspection/InspectedBy': accepted(),
  'ManholeInspection/Move': refused('ErrorItemNotFound'),
  'ManholeInspection/Observations': accepted(),
  'ManholeInspection/ObservationsByIds': accepted(),
  'ManholeInspection/PipeObservations': accepted(),
  'ManholeInspection/PipeObservationsByIds': accepted(),
  'ManholeInspection/Update': serverError(),
  'ManholeInspection/UpdateObservation': refused('ErrorItemNotFound'),
  'ManholeInspection/UpdatePipeObservation': refused('ErrorItemNotFound'),

  // Material
  'Material/All': accepted(),
  'Material/ById': refused('InvalidMaterialSid'),
  'Material/ByIds': refused('InvalidField'),
  'Material/ByOtherSystemIds': accepted(),
  'Material/ByParent': accepted(),
  'Material/ByStoreroom': accepted(),
  'Material/ByStoreroomAndId': accepted(),
  'Material/CustomDataFields': refused('InvalidMaterialSid'),
  'Material/Keywords': accepted(),
  'Material/MaterialBom': accepted(),
  'Material/MaterialCategories': accepted(),
  'Material/MaterialNodes': accepted(),
  'Material/Search': accepted(),

  // MaterialCost
  'MaterialCost/AddWorkOrderCosts': refused('NoPermissionToAddMaterialToWorkorder'),
  'MaterialCost/DeleteWorkOrderCosts': refused('MaterialCostNotFound'),
  'MaterialCost/SerialNumbersByMaterialCostIds': accepted(),
  'MaterialCost/WorkOrderCostsByWorkOrder': accepted(),

  // MaterialRequest
  'MaterialRequest/ByWorkOrderSids': accepted(),

  // PavementInspection
  'PavementInspection/AddDistress': serverError(),
  'PavementInspection/AddSample': serverError(),
  'PavementInspection/ById': serverError(),
  'PavementInspection/ByIds': accepted(),
  'PavementInspection/CodeDesc': accepted(),
  'PavementInspection/Create': refused('NotAuthorizedToCreateInspection'),
  'PavementInspection/CreateSearchDefinition': accepted(),
  'PavementInspection/DistressCodes': accepted(),
  'PavementInspection/Distresses': serverError(),
  'PavementInspection/Samples': accepted(),
  'PavementInspection/Search': accepted(),
  'PavementInspection/Update': serverError(),
  'PavementInspection/UpdateDistress': serverError(),
  'PavementInspection/UpdateSample': serverError(),

  // Permit
  'Permit/AddWorkOrderPermits': refused('WorkOrderSidRequired,WorkOrderIdRequired'),
  'Permit/CreatePermit': refused('MustBeDomainAdmin'),
  'Permit/DeletePermits': refused('MustBeDomainAdmin'),
  'Permit/DeleteWorkOrderPermits': refused('(no reason given)'),
  'Permit/Permits': accepted(),
  'Permit/PermitTypes': accepted(),
  'Permit/UpdatePermit': refused('MustBeDomainAdmin'),
  'Permit/WorkOrderPermits': refused('WorkOrderSidRequired,UnknownError'),

  // PluginLayout
  'PluginLayout/Definition': accepted(),
  'PluginLayout/Definitions': accepted(),
  'PluginLayout/Public': knownDefect('Returns an empty object instead of the documented JSON response.'),
  'PluginLayout/PublicDefinitions': accepted(),

  // Preferences
  'Preferences/Global': accepted(),
  'Preferences/HideDefaultLogin': accepted(),
  'Preferences/Mobile': accepted(),
  'Preferences/User': accepted(),
  'Preferences/UserSave': refused('ElementRequired'),

  // Projects
  'Projects/AddEntities': refused('InvalidField'),
  'Projects/AddToContractId': refused('ErrorItemNotFound'),
  'Projects/All': accepted(),
  'Projects/AuditLog': accepted(),
  'Projects/ByContractIds': accepted(),
  'Projects/ByIds': accepted(),
  'Projects/Categories': accepted(),
  'Projects/CircularPaths': accepted(),
  'Projects/Create': accepted(),
  'Projects/CreateSearchDefinition': accepted(),
  'Projects/DeleteFromContractId': accepted(),
  'Projects/Entities': accepted(),
  'Projects/Move': refused('ErrorItemNotFound'),
  'Projects/QuickView': accepted(),
  'Projects/RemoveEntities': accepted(),
  'Projects/Search': accepted(),
  'Projects/Statuses': accepted(),
  'Projects/Update': refused('NotAuthorizedToUpdateProject'),
  'Projects/UseOpxPermissions': accepted(),

  // Reading
  'Reading/Add': refused('ErrorUnknownEntityType'),
  'Reading/ByEntity': refused('ErrorUnknownEntityType'),
  'Reading/Configuration': accepted(),
  'Reading/Update': serverError(),

  // RecentActivity
  'RecentActivity/CaseViewed': accepted(),
  'RecentActivity/Clear': accepted(),
  'RecentActivity/FireHydFlowTestViewed': accepted(),
  'RecentActivity/InspectionViewed': accepted(),
  'RecentActivity/ManholeInspectionViewed': accepted(),
  'RecentActivity/PavementInspectionViewed': accepted(),
  'RecentActivity/RequestViewed': accepted(),
  'RecentActivity/TvInspectionViewed': accepted(),
  'RecentActivity/User': accepted(),
  'RecentActivity/WorkOrderViewed': accepted(),

  // Relates
  'Relates/AreContractPermissionsEnabled': accepted(),
  'Relates/AreProjectPermissionsEnabled': accepted(),
  'Relates/ByTableName': accepted(),
  'Relates/EquipChangeOutChangedBy': accepted(),
  'Relates/EquipmentCostOperator': accepted(),
  'Relates/InspectionCancelledBy': accepted(),
  'Relates/InspectionClosedBy': accepted(),
  'Relates/InspectionEditAfterClose': accepted(),
  'Relates/InspectionInitiatedBy': accepted(),
  'Relates/InspectionInspectedBy': accepted(),
  'Relates/InspectionSubmitTo': accepted(),
  'Relates/InspectionSubmitToCrews': accepted(),
  'Relates/IsNegativeStockEnabled': accepted(),
  'Relates/IsStoreroomEnabled': accepted(),
  'Relates/LosAdmin': accepted(),
  'Relates/LosUser': accepted(),
  'Relates/LosView': accepted(),
  'Relates/MQAAssociateInspectionsBy': accepted(),
  'Relates/MQAChangeStatusBy': accepted(),
  'Relates/MQACreatedBy': accepted(),
  'Relates/MQADeletedBy': accepted(),
  'Relates/ProblemLeafDispatchTo': accepted(),
  'Relates/ProblemLeafSubmitTo': accepted(),
  'Relates/ProjectApprovedBy': accepted(),
  'Relates/ProjectAssignedTo': accepted(),
  'Relates/ProjectInitiatedBy': accepted(),
  'Relates/RequestCancelledBy': accepted(),
  'Relates/RequestClosedBy': accepted(),
  'Relates/RequestDispatchTo': accepted(),
  'Relates/RequestEditAfterClose': accepted(),
  'Relates/RequestInitiatedBy': accepted(),
  'Relates/RequestSubmitTo': accepted(),
  'Relates/RequestSubmitToCrews': accepted(),
  'Relates/SearchViewCost': accepted(),
  'Relates/TableFields': accepted(),
  'Relates/TaskAssignTo': accepted(),
  'Relates/TransferRequestedBy': accepted(),
  'Relates/WorkOrderCancelledBy': accepted(),
  'Relates/WorkOrderClosedBy': accepted(),
  'Relates/WorkOrderCompletedBy': accepted(),
  'Relates/WorkOrderEditAfterClose': accepted(),
  'Relates/WorkOrderInitiatedBy': accepted(),
  'Relates/WorkOrderRequestedBy': accepted(),
  'Relates/WorkOrderSubmitTo': accepted(),
  'Relates/WorkOrderSubmitToCrews': accepted(),
  'Relates/WorkOrderSupervisors': accepted(),

  // Reports
  'Reports/DownloadInspReport': refused('GenericResponseErrorMessage'),
  'Reports/DownloadPreviewReport': serverError(),
  'Reports/DownloadSrReport': refused('GenericResponseErrorMessage'),
  'Reports/DownloadWoReport': refused('GenericResponseErrorMessage'),
  'Reports/GetParameterValues': refused('GenericResponseErrorMessage'),
  'Reports/GetReportParametersForPreview': refused('GenericResponseErrorMessage'),

  // Search
  'Search/AssetCalculationResultSaved': accepted(),
  'Search/Definition': accepted(),
  'Search/DefinitionNames': accepted(),
  'Search/Definitions': accepted(),
  'Search/DisplayFields': serverError(),
  'Search/GetDaemonLogJobStatus': accepted(),
  'Search/GISSaved': accepted(),
  'Search/InspectionSaved': accepted(),
  'Search/MaterialSaved': accepted(),
  'Search/PllSaved': accepted(),
  'Search/RecentActivity': accepted(),
  'Search/RequestSaved': accepted(),
  'Search/RequisitionSaved': accepted(),
  'Search/SavedByType': accepted(),
  'Search/StoreTransactionSaved': accepted(),
  'Search/Types': accepted(),
  'Search/WorkActivitySaved': accepted(),
  'Search/WorkOrderEntitySaved': accepted(),
  'Search/WorkOrderSaved': accepted(),

  // Security
  'Security/AreContractPermissionsEnabled': accepted(),
  'Security/AreProjectPermissionsEnabled': accepted(),
  'Security/Contract': accepted(),
  'Security/Contracts': accepted(),
  'Security/Employee': accepted(),
  'Security/Inspection': accepted(),
  'Security/Inspections': accepted(),
  'Security/InspectionTemplate': accepted(),
  'Security/InspectionTemplates': accepted(),
  'Security/IsDomainAdmin': accepted(),
  'Security/LosPermissions': accepted(),
  'Security/MQASurvey': accepted(),
  'Security/Problem': accepted(),
  'Security/Problems': accepted(),
  'Security/Projects': accepted(),
  'Security/Search': accepted(),
  'Security/ServiceRequest': accepted(),
  'Security/ServiceRequests': accepted(),
  'Security/StoreroomAccess': accepted(),
  'Security/WorkOrder': accepted(),
  'Security/WorkOrderBySid': accepted(),
  'Security/WorkOrders': accepted(),
  'Security/WorkOrderTemplate': accepted(),

  // ServiceRequest
  'ServiceRequest/AddComments': refused('NotAuthorizedToUpdateRequest'),
  'ServiceRequest/AddEntities': refused('GenericResponseErrorMessage'),
  'ServiceRequest/AllStreetCode': accepted(),
  'ServiceRequest/AuditLog': refused('NotAuthorizedToViewRequest'),
  'ServiceRequest/AuditLogSearch': accepted(),
  'ServiceRequest/ById': refused('NotAuthorizedToViewRequest'),
  'ServiceRequest/ByIds': accepted(),
  'ServiceRequest/ByIncidentAndEmail': accepted(),
  'ServiceRequest/ByOtherSystemId': accepted(),
  'ServiceRequest/Cancel': accepted(),
  'ServiceRequest/ChangeCustomFieldCategory': accepted(),
  'ServiceRequest/ChangeProblem': refused('NotAuthorizedToUpdateRequest'),
  'ServiceRequest/Close': accepted(),
  'ServiceRequest/Combine': refused('ErrorItemNotFound'),
  'ServiceRequest/Comments': refused('NotAuthorizedToViewRequest'),
  'ServiceRequest/CommentsByRequestIds': accepted(),
  'ServiceRequest/Create': refused('ErrorItemNotFound'),
  'ServiceRequest/CreateFromEntities': refused('ErrorItemNotFound'),
  'ServiceRequest/CreateSearchDefinition': accepted(),
  'ServiceRequest/CustomFieldCategories': accepted(),
  'ServiceRequest/CustomFields': accepted(),
  'ServiceRequest/DefaultStatus': accepted(),
  'ServiceRequest/Delete': accepted(),
  'ServiceRequest/DispatchTo': accepted(),
  'ServiceRequest/Move': refused('ErrorItemNotFound'),
  'ServiceRequest/Priorities': accepted(),
  'ServiceRequest/ProblemLeafByOtherSysCodeDescs': accepted(),
  'ServiceRequest/ProblemLeafBySid': accepted(),
  'ServiceRequest/ProblemNodes': accepted(),
  'ServiceRequest/Problems': accepted(),
  'ServiceRequest/ProblemsByKeywords': accepted(),
  'ServiceRequest/QA': accepted(),
  'ServiceRequest/RemoveEntities': refused('NotAuthorizedToUpdateRequest'),
  'ServiceRequest/Reopen': accepted(),
  'ServiceRequest/RequestInspections': accepted(),
  'ServiceRequest/RequestWorkOrders': accepted(),
  'ServiceRequest/Search': accepted(),
  'ServiceRequest/SearchObject': accepted(),
  'ServiceRequest/Statuses': accepted(),
  'ServiceRequest/SubmitTo': accepted(),
  'ServiceRequest/SubmitToEmployeesAndCrews': accepted(),
  'ServiceRequest/TemplateCustomFields': accepted(),
  'ServiceRequest/TemplatePriorities': accepted([/^\$\.Value\.TemplatePriorityGroupIds\.\d+: is null but is not nullable$/]),
  'ServiceRequest/Uncancel': accepted(),
  'ServiceRequest/Update': refused('NotAuthorizedToUpdateRequest'),

  // ServiceRequestTemplate
  'ServiceRequestTemplate/ByIds': accepted(),
  'ServiceRequestTemplate/CreateSearchDefinition': accepted(),
  'ServiceRequestTemplate/QA': accepted(),
  'ServiceRequestTemplate/Search': accepted(),
  'ServiceRequestTemplate/Templates': accepted(),
  'ServiceRequestTemplate/WorkOrderTemplates': accepted(),

  // Storeroom
  'Storeroom/Accounts': accepted(),
  'Storeroom/AddAudit': refused('StoreroomDisabled'),
  'Storeroom/AddIssue': refused('StoreroomDisabled'),
  'Storeroom/AddReceive': refused('StoreroomDisabled'),
  'Storeroom/AddRequisition': refused('InvalidDomainId,Unauthorized'),
  'Storeroom/AddRequisitionItem': refused('InvalidDomainId'),
  'Storeroom/AddSupplier': refused('UnknownError'),
  'Storeroom/AddSupplierMaterial': refused('InvalidSupplierSid'),
  'Storeroom/AddTransfer': refused('StoreroomDisabled'),
  'Storeroom/AssemblyMaterial': accepted(),
  'Storeroom/BuildAssemblyMaterial': refused('StoreroomDisabled'),
  'Storeroom/MaterialsByEmployeeSid': accepted(),
  'Storeroom/MaterialSearch': accepted(),
  'Storeroom/RequisitionItems': refused('InvalidDomainId'),
  'Storeroom/Requisitions': refused('InvalidDomainId'),
  'Storeroom/SearchSuppliersByUid': accepted(),
  'Storeroom/Stock': accepted(),
  'Storeroom/StoreDomainsByEmployee': accepted(),
  'Storeroom/Storerooms': accepted(),
  'Storeroom/StoreroomSecurity': accepted(),
  'Storeroom/StoreroomStocks': refused('UnknownError'),
  'Storeroom/SupplierMaterial': accepted(),
  'Storeroom/SupplierNameIds': accepted(),
  'Storeroom/Suppliers': accepted(),
  'Storeroom/TransactionsByStorerooms': refused('Unauthorized'),
  'Storeroom/UpdateRequisition': refused('Unauthorized'),
  'Storeroom/UpdateStoreroomStock': refused('InvalidMaterialSid'),
  'Storeroom/UpdateSupplier': refused('InvalidSupplierSid'),
  'Storeroom/UpdateSupplierBulk': refused('InvalidParameter'),
  'Storeroom/UpdateSupplierMaterial': refused('InvalidSupplierMaterial'),
  'Storeroom/UpdateSupplierMaterialBulk': refused('InvalidParameter'),

  // Tasks
  'Tasks/Add': refused('NotAuthorizedToAddTasks'),
  'Tasks/ById': serverError(),
  'Tasks/ByWorkOrder': accepted(),
  'Tasks/ByWorkOrderTemplate': accepted(),
  'Tasks/Delete': serverError(),
  'Tasks/Keywords': accepted(),
  'Tasks/Statuses': accepted(),
  'Tasks/TaskCodes': accepted(),
  'Tasks/TaskNodes': accepted(),
  'Tasks/Template': accepted(),
  'Tasks/Templates': accepted(),
  'Tasks/Update': refused('ErrorItemNotFound'),

  // TemplateMapLayer
  'TemplateMapLayer/DeleteInspectionInstancesByInspectionId': accepted(),
  'TemplateMapLayer/DeleteServiceRequestInstancesByRequestId': accepted(),
  'TemplateMapLayer/DeleteWorkOrderInstancesByWorkOrdertId': accepted(),
  'TemplateMapLayer/InspectionInstanceMapLayersByInspectionId': refused('NotAuthorizedToViewInspection'),
  'TemplateMapLayer/ServiceRequestInstanceMapLayersByRequestId': refused('NotAuthorizedToViewServiceRequest'),
  'TemplateMapLayer/UpdateInspectionInstanceMapLayers': refused('NotAuthorizedToUpdateInspection'),
  'TemplateMapLayer/UpdateServiceRequestInstanceMapLayers': refused('NotAuthorizedToUpdateServiceRequest'),
  'TemplateMapLayer/UpdateWorkOrderInstanceMapLayers': refused('NotAuthorizedToUpdateWorkOrder'),
  'TemplateMapLayer/WorkOrderInstanceMapLayersByWorkOrderId': refused('NotAuthorizedToViewWorkOrder'),
  'TemplateMapLayer/WorkOrderInstanceMapLayersByWorkOrderSid': refused('NotAuthorizedToViewWorkOrderSid'),

  // TvInspection
  'TvInspection/AddObservation': serverError(),
  'TvInspection/ById': serverError(),
  'TvInspection/ByIds': accepted(),
  'TvInspection/ByWorkOrder': accepted(),
  'TvInspection/CctvObservationCodeTypes': accepted(),
  'TvInspection/ChangeCustomFieldCategory': refused('NotAuthorizedToUpdateInspection'),
  'TvInspection/CodeDescriptions': refused('InvalidField'),
  'TvInspection/ConfirmDyeLeaks': serverError(),
  'TvInspection/ConfirmSmokeTests': serverError(),
  'TvInspection/Create': refused('NotAuthorizedToCreateInspection'),
  'TvInspection/CreateFromPacp': refused('NotAuthorizedToCreateInspection'),
  'TvInspection/CreateSearchDefinition': accepted(),
  'TvInspection/DescriptionScores': accepted(),
  'TvInspection/DownstreamNode': serverError(),
  'TvInspection/EntityTypes': accepted(),
  'TvInspection/InspectedBy': accepted(),
  'TvInspection/Move': refused('ErrorItemNotFound'),
  'TvInspection/Observation': accepted(),
  'TvInspection/ObservationCauseCodeDescriptions': refused('InvalidField'),
  'TvInspection/ObservationCodeTypes': accepted(),
  'TvInspection/Observations': accepted(),
  'TvInspection/ReviewedBy': accepted(),
  'TvInspection/Search': accepted(),
  'TvInspection/UnitsOfMeasure': accepted(),
  'TvInspection/Update': serverError(),
  'TvInspection/UpdateObservation': refused('ErrorItemNotFound'),
  'TvInspection/UpstreamNode': serverError(),

  // UniversalCustomField
  'UniversalCustomField/Add': refused('InvalidField'),
  'UniversalCustomField/ById': accepted(),
  'UniversalCustomField/ByType': accepted(),
  'UniversalCustomField/Contract': accepted(),
  'UniversalCustomField/CustomerCall': accepted(),
  'UniversalCustomField/Delete': accepted(),
  'UniversalCustomField/Inspection': accepted(),
  'UniversalCustomField/MoveField': refused('InvalidField'),
  'UniversalCustomField/Project': accepted(),
  'UniversalCustomField/ServiceRequest': accepted(),
  'UniversalCustomField/Update': refused('UpdateError'),
  'UniversalCustomField/WorkOrder': accepted(),

  // WorkOrder
  'WorkOrder/AddComments': accepted(),
  'WorkOrder/AddEntities': refused('ErrorUnknownEntityType'),
  'WorkOrder/AuditLog': accepted(),
  'WorkOrder/AuditLogSearch': accepted(),
  'WorkOrder/ById': accepted(),
  'WorkOrder/ByIds': accepted(),
  'WorkOrder/ByOtherSystemIds': accepted(),
  'WorkOrder/BySid': accepted(),
  'WorkOrder/BySids': accepted(),
  'WorkOrder/Cancel': accepted(),
  'WorkOrder/Categories': accepted(),
  'WorkOrder/ChangeCustomFieldCategory': accepted(),
  'WorkOrder/ChangeWOTemplate': refused('ErrorItemNotFound'),
  'WorkOrder/Close': accepted(),
  'WorkOrder/Combine': refused('ErrorItemNotFound'),
  'WorkOrder/Comments': accepted(),
  'WorkOrder/CommentsByWorkOrderIds': accepted(),
  'WorkOrder/Create': refused('ErrorNoUidSetForEntityType'),
  'WorkOrder/CreateFromInspection': refused('ErrorNoUidSetForEntityType'),
  'WorkOrder/CreateFromParent': refused('ErrorItemNotFound'),
  'WorkOrder/CreateFromServiceRequest': refused('ErrorSearchingForServiceRequests'),
  'WorkOrder/CreateSearchDefinition': accepted(),
  'WorkOrder/CustomFieldCategories': accepted(),
  'WorkOrder/CustomFields': accepted(),
  'WorkOrder/CustomFieldsByWorkOrderSids': accepted(),
  'WorkOrder/CycleFrom': accepted(),
  'WorkOrder/CycleIntervals': accepted(),
  'WorkOrder/CycleTypes': accepted(),
  'WorkOrder/Delete': accepted(),
  'WorkOrder/Entities': accepted(),
  'WorkOrder/ExpenseTypes': accepted(),
  'WorkOrder/InstructionsByWorkOrderIds': accepted(),
  'WorkOrder/InstructionsByWorkOrderSids': accepted(),
  'WorkOrder/Move': accepted(),
  'WorkOrder/Priorities': accepted(),
  'WorkOrder/RemoveEntities': accepted(),
  'WorkOrder/ReOpen': accepted(),
  'WorkOrder/Search': accepted(),
  'WorkOrder/SearchForSids': accepted(),
  'WorkOrder/SearchObject': accepted(),
  'WorkOrder/Stages': accepted(),
  'WorkOrder/Statuses': accepted(),
  'WorkOrder/SubmitToEmployeesAndCrews': accepted(),
  'WorkOrder/SubmitTos': accepted(),
  'WorkOrder/Supervisors': accepted(),
  'WorkOrder/Template': accepted(),
  'WorkOrder/TemplateCustomFields': accepted(),
  'WorkOrder/TemplatePriorities': accepted([/^\$\.Value\.TemplatePriorityGroupIds\.\d+: is null but is not nullable$/]),
  'WorkOrder/Templates': accepted(),
  'WorkOrder/Uncancel': refused('InvalidWorkOrderId'),
  'WorkOrder/Update': accepted(),
  'WorkOrder/UpdateEntity': accepted(),
  'WorkOrder/WorkOrderInspections': accepted(),
  'WorkOrder/WorkOrderServiceRequests': accepted(),
  'WorkOrder/WorkOrderWorkOrders': accepted(),

  // WorkOrderEntity
  'WorkOrderEntity/ByIds': accepted(),
  'WorkOrderEntity/ByRequestIds': accepted(),
  'WorkOrderEntity/ByWorkOrderIds': accepted(),
  'WorkOrderEntity/ByWorkOrderSids': accepted(),
  'WorkOrderEntity/CreateSearchDefinition': accepted(),
  'WorkOrderEntity/Search': accepted(),
  'WorkOrderEntity/Update': accepted(),

  // WorkOrderTemplate
  'WorkOrderTemplate/ByIds': accepted(),
  'WorkOrderTemplate/ByProblemSids': accepted(),
  'WorkOrderTemplate/ByServiceRequestId': accepted(),
  'WorkOrderTemplate/ByServiceRequestIds': accepted(),
  'WorkOrderTemplate/ByTemplateClassIds': accepted(),
  'WorkOrderTemplate/CustomFieldCategories': accepted(),
  'WorkOrderTemplate/CustomFields': accepted(),
  'WorkOrderTemplate/Search': accepted(),
  'WorkOrderTemplate/TemplateInspections': accepted(),
  'WorkOrderTemplate/TemplateNames': accepted()
}

const write = (note, run) => ({ kind: 'write', expect: 'ok', note, run })

/**
 * Records the API can create and delete. create() makes one tagged record and
 * returns the service response; id() reads its identifier from the response
 * Value; destroy() deletes it.
 */
const RECORDS = {
  attachmentMapping: {
    create: (api, context) => callNamed(api.Ams.Designer.AddAttachmentMapping, { Source: context.tag }),
    id: value => value.Id,
    destroy: (api, context, Id) => callNamed(api.Ams.Designer.DeleteAttachmentMappings, { Ids: [Id] })
  },
  bookmark: {
    create: (api, context) => callNamed(api.Ams.Bookmark.AddBookmark, { ExtentName: context.tag }),
    id: value => value.ExtentId,
    destroy: (api, context, ExtentId) => callNamed(api.Ams.Bookmark.DeleteBookmarks, { BookmarkIds: [ExtentId] })
  },
  codeDescription: {
    create: (api, context) => callNamed(api.Ams.Codes.AddCodeDescription, { Code: context.tag, CodeType: context.tag, Description: context.tag }),
    id: value => value.Code,
    destroy: (api, context, Code) => callNamed(api.Ams.Codes.DeleteCodeDescriptions, { Codes: [Code], CodeType: context.tag })
  },
  contractor: {
    create: (api, context) => callNamed(api.Ams.Contractor.Add, { ContractorName: context.tag }),
    id: value => value.ContractorSid,
    destroy: (api, context, ContractorSid) => callNamed(api.Ams.Contractor.Delete, { ContractorSids: [ContractorSid] })
  },
  customerAccount: {
    create: (api, context) => callNamed(api.Ams.CustomerAccount.Add, { AcctNum: context.tag, AcctType: context.tag }),
    id: value => value.AcctSid,
    destroy: (api, context, AcctSid) => callNamed(api.Ams.CustomerAccount.Delete, { AcctSids: [AcctSid] })
  },
  designerCodeDescription: {
    create: (api, context) => callNamed(api.Ams.Designer.AddCodeDescription, { Code: context.tag, CodeType: context.tag, Description: context.tag }),
    id: value => value.Code,
    destroy: (api, context, Code) => callNamed(api.Ams.Designer.DeleteCodeDescriptions, { Codes: [Code], CodeType: context.tag })
  },
  domain: {
    create: (api, context) => callNamed(api.Ams.Designer.AddDomain, { DomainName: context.tag, Description: context.tag }),
    id: value => value.DomainId,
    destroy: (api, context, DomainId) => callNamed(api.Ams.Designer.DeleteDomains, { DomainIds: [DomainId] })
  },
  employeeSkillCode: {
    create: (api, context) => callNamed(api.Ams.Designer.AddEmployeeSkillCode, { Code: context.tag, Description: context.tag }),
    id: value => value.Code,
    destroy: (api, context, Code) => callNamed(api.Ams.Designer.DeleteEmployeeSkillCodes, { Codes: [Code] })
  },
  equipment: {
    create: (api, context) => callNamed(api.Ams.Equipment.Add, { EquipmentUid: context.tag, Description: context.tag }),
    id: value => value.EquipmentSid,
    destroy: (api, context, EquipmentSid) => callNamed(api.Ams.Equipment.Delete, { EquipmentSids: [EquipmentSid] })
  },
  gisEndPoint: {
    create: (api, context) => callNamed(api.Ams.GISService.AddGISServiceEndPointSecurity, { Service: context.tag, ServiceName: context.tag }),
    id: value => value.ServiceEndPoint.ServiceId,
    destroy: (api, context, ServiceId) => callNamed(api.Ams.GISService.DeleteGISServiceEndPointSecurities, { ServiceIds: [ServiceId] })
  },
  gisServiceDefinition: {
    create: (api, context) => callNamed(api.Ams.GISService.AddGISServiceDefinition, { Name: context.tag }),
    id: value => value.DefinitionId,
    destroy: (api, context, DefinitionId) => callNamed(api.Ams.GISService.DeleteGISServiceDefinitions, { DefinitionIds: [DefinitionId] })
  },
  group: {
    create: (api, context) => callNamed(api.Ams.Designer.AddGroup, { GroupName: context.tag }),
    id: value => value.GroupId,
    destroy: (api, context, GroupId) => callNamed(api.Ams.Designer.DeleteGroups, { GroupIds: [GroupId] })
  },
  // Deleting an inbox tab also deletes its containers, zones and widgets.
  inboxTab: {
    create: (api, context) => callNamed(api.Ams.Inbox.CreateWidgetContainerTab, { Header: context.tag }),
    id: value => value.Id,
    destroy: (api, context, Id) => callNamed(api.Ams.Inbox.DeleteWidgetContainerTab, { Id })
  },
  material: {
    create: (api, context) => callNamed(api.Ams.Material.Add, { MaterialUid: context.tag, Description: context.tag }),
    id: value => value.MaterialSid,
    destroy: (api, context, MaterialSid) => callNamed(api.Ams.Material.Delete, { MaterialSids: [MaterialSid] })
  },
  role: {
    create: (api, context) => callNamed(api.Ams.Designer.AddRole, { Role: context.tag }),
    id: (value, context) => context.tag,
    destroy: (api, context, Role) => callNamed(api.Ams.Designer.DeleteRoles, { Roles: [Role] })
  },
  savedSearch: {
    create: (api, context) => callNamed(api.Ams.Search.SaveDefinition, { SearchFor: 1, SearchName: context.tag }),
    id: value => value.SearchId,
    destroy: (api, context, SearchId) => callNamed(api.Ams.Search.DeleteDefinitions, { SearchIds: [SearchId] })
  },
  scale: {
    create: (api, context) => callNamed(api.Ams.Bookmark.AddScale, { Scale: 999999 }),
    id: value => value.ScaleId,
    destroy: (api, context, ScaleId) => callNamed(api.Ams.Bookmark.DeleteScales, { ScaleIds: [ScaleId] })
  }
}

/** Create a record, pass its id to use(), and delete it again whatever use() does. */
async function withRecord (api, context, record, use) {
  const created = await record.create(api, context)
  const id = record.id(created.Value, context)
  try {
    return await use(id, created)
  } finally {
    await record.destroy(api, context, id)
  }
}

const createsRecord = (recordName, what) => write(
  `Creates a tagged ${what}, then deletes it.`,
  (api, context) => withRecord(api, context, RECORDS[recordName], (id, created) => created)
)
const changesRecord = (recordName, what, change) => write(
  `Creates a tagged ${what}, ${change.does}, then deletes it.`,
  (api, context) => withRecord(api, context, RECORDS[recordName], id => change.run(api, context, id))
)
const deletesRecord = (recordName, what) => write(
  `Creates a tagged ${what}, then deletes it.`,
  async (api, context) => {
    const record = RECORDS[recordName]
    const created = await record.create(api, context)
    return record.destroy(api, context, record.id(created.Value, context))
  }
)

// Inbox widget types, as CreateWidget numbers them.
const WIDGET_TYPE = { chart: 0, html: 1, notes: 2, reportLinks: 3, searchResults: 4, weather: 5 }
// Move directions: 0 moves up, 2 moves down; 1 is refused, as is moving the first item up.
const MOVE_UP = 0

/** The first zone of the container every new inbox tab starts with. */
const firstZoneId = created => created.Value.Containers[0].Zones[0].Id

function withWidget (api, context, widgetType, use) {
  return withRecord(api, context, RECORDS.inboxTab, async (tabId, created) => {
    const widget = await callNamed(api.Ams.Inbox.CreateWidget, { WidgetType: widgetType, ZoneId: firstZoneId(created) })
    return use(widget.Value.Id)
  })
}
const changesWidget = (widgetType, does, run) => write(
  `Creates a tagged inbox tab holding a widget, ${does}, then deletes the tab.`,
  (api, context) => withWidget(api, context, widgetType, Id => run(api, context, Id))
)
const inTab = (does, run) => write(
  `Creates a tagged inbox tab, ${does}, then deletes the tab.`,
  (api, context) => withRecord(api, context, RECORDS.inboxTab, (Id, created) => run(api, context, Id, created))
)

const LIFECYCLES = {
  // Bookmark
  'Bookmark/AddBookmark': createsRecord('bookmark', 'bookmark'),
  'Bookmark/UpdateBookmark': changesRecord('bookmark', 'bookmark', {
    does: 'renames it',
    run: (api, context, ExtentId) => callNamed(api.Ams.Bookmark.UpdateBookmark, { ExtentId, ExtentName: `${context.tag}-RENAMED` })
  }),
  'Bookmark/DeleteBookmarks': deletesRecord('bookmark', 'bookmark'),
  'Bookmark/AddScale': createsRecord('scale', 'map scale'),
  'Bookmark/UpdateScale': changesRecord('scale', 'map scale', {
    does: 'changes it',
    run: (api, context, ScaleId) => callNamed(api.Ams.Bookmark.UpdateScale, { ScaleId, Scale: 999998 })
  }),
  'Bookmark/DeleteScales': deletesRecord('scale', 'map scale'),
  // The initial extent is stored as the user's default bookmark; the test user has none to restore.
  'Bookmark/SetInitialExtent': write(
    'Sets a tagged initial extent (stored as a default bookmark), then deletes that bookmark.',
    async (api, context) => {
      const response = await callNamed(api.Ams.Bookmark.SetInitialExtent, {
        ExtentName: context.tag, XMin: -10046000, XMax: -10045900, YMin: 4666000, YMax: 4666100
      })
      await callNamed(api.Ams.Bookmark.DeleteBookmarks, { BookmarkIds: [response.Value.ExtentId] })
      return response
    }
  ),

  // Codes
  'Codes/AddCodeDescription': createsRecord('codeDescription', 'code description'),
  'Codes/UpdateCodeDescription': changesRecord('codeDescription', 'code description', {
    does: 'changes its description',
    run: (api, context, Code) => callNamed(api.Ams.Codes.UpdateCodeDescription, { Code, CodeType: context.tag, Description: `${context.tag}-CHANGED` })
  }),
  'Codes/DeleteCodeDescriptions': deletesRecord('codeDescription', 'code description'),

  // Contractor
  'Contractor/Add': createsRecord('contractor', 'contractor'),
  'Contractor/Update': changesRecord('contractor', 'contractor', {
    does: 'changes its description',
    run: (api, context, ContractorSid) => callNamed(api.Ams.Contractor.Update, { ContractorSid, Description: context.tag })
  }),
  'Contractor/Delete': deletesRecord('contractor', 'contractor'),
  'Contractor/AddKeywords': changesRecord('contractor', 'contractor', {
    does: 'adds a keyword to it and removes it again',
    run: async (api, context, ContractorSid) => {
      const response = await callNamed(api.Ams.Contractor.AddKeywords, { ContractorSids: [ContractorSid], Keywords: [context.tag] })
      await callNamed(api.Ams.Contractor.DeleteKeywords, { ContractorSids: [ContractorSid], Keywords: [context.tag] })
      return response
    }
  }),
  'Contractor/DeleteKeywords': changesRecord('contractor', 'contractor', {
    does: 'adds a keyword to it and removes it',
    run: async (api, context, ContractorSid) => {
      await callNamed(api.Ams.Contractor.AddKeywords, { ContractorSids: [ContractorSid], Keywords: [context.tag] })
      return callNamed(api.Ams.Contractor.DeleteKeywords, { ContractorSids: [ContractorSid], Keywords: [context.tag] })
    }
  }),

  // CustomerAccount
  'CustomerAccount/Add': createsRecord('customerAccount', 'customer account'),
  'CustomerAccount/Update': changesRecord('customerAccount', 'customer account', {
    does: 'changes its comments',
    run: (api, context, AcctSid) => callNamed(api.Ams.CustomerAccount.Update, { AcctSids: [AcctSid], Comments: context.tag })
  }),
  'CustomerAccount/Delete': deletesRecord('customerAccount', 'customer account'),

  // Designer
  'Designer/AddAttachmentMapping': createsRecord('attachmentMapping', 'attachment mapping'),
  'Designer/UpdateAttachmentMapping': changesRecord('attachmentMapping', 'attachment mapping', {
    does: 'changes its alias',
    // Source must be sent again: the service refuses an update without it.
    run: (api, context, Id) => callNamed(api.Ams.Designer.UpdateAttachmentMapping, { Id, Source: context.tag, Alias: `${context.tag}-ALIAS` })
  }),
  'Designer/DeleteAttachmentMappings': deletesRecord('attachmentMapping', 'attachment mapping'),
  'Designer/AddCodeDescription': createsRecord('designerCodeDescription', 'code description'),
  'Designer/UpdateCodeDescription': changesRecord('designerCodeDescription', 'code description', {
    does: 'changes its description',
    run: (api, context, Code) => callNamed(api.Ams.Designer.UpdateCodeDescription, { Code, CodeType: context.tag, Description: `${context.tag}-CHANGED` })
  }),
  'Designer/DeleteCodeDescriptions': deletesRecord('designerCodeDescription', 'code description'),
  'Designer/AddDomain': createsRecord('domain', 'domain'),
  'Designer/UpdateDomain': changesRecord('domain', 'domain', {
    does: 'changes its description',
    run: (api, context, DomainId) => callNamed(api.Ams.Designer.UpdateDomain, { DomainId, Description: `${context.tag}-CHANGED` })
  }),
  'Designer/DeleteDomains': deletesRecord('domain', 'domain'),
  'Designer/AddEmployeeSkillCode': createsRecord('employeeSkillCode', 'employee skill code'),
  'Designer/DeleteEmployeeSkillCodes': deletesRecord('employeeSkillCode', 'employee skill code'),
  'Designer/AddGroup': createsRecord('group', 'group'),
  'Designer/UpdateGroup': changesRecord('group', 'group', {
    does: 'changes its description',
    run: (api, context, GroupId) => callNamed(api.Ams.Designer.UpdateGroup, { GroupId, Description: context.tag })
  }),
  'Designer/DeleteGroups': deletesRecord('group', 'group'),
  'Designer/AddRole': createsRecord('role', 'server menu role'),
  'Designer/AddUsersToRole': changesRecord('role', 'server menu role', {
    does: 'adds the test user to it and removes them again',
    run: async (api, context, Role) => {
      const EmployeeSids = [context.session.EmployeeSid]
      const response = await callNamed(api.Ams.Designer.AddUsersToRole, { EmployeeSids, Role })
      await callNamed(api.Ams.Designer.RemoveUsersFromRole, { EmployeeSids, Role })
      return response
    }
  }),
  'Designer/RemoveUsersFromRole': changesRecord('role', 'server menu role', {
    does: 'adds the test user to it and removes them',
    run: async (api, context, Role) => {
      const EmployeeSids = [context.session.EmployeeSid]
      await callNamed(api.Ams.Designer.AddUsersToRole, { EmployeeSids, Role })
      return callNamed(api.Ams.Designer.RemoveUsersFromRole, { EmployeeSids, Role })
    }
  }),
  'Designer/DeleteRoles': deletesRecord('role', 'server menu role'),

  // Equipment
  'Equipment/Add': createsRecord('equipment', 'equipment item'),
  'Equipment/Update': changesRecord('equipment', 'equipment item', {
    does: 'changes its model',
    run: (api, context, EquipmentSid) => callNamed(api.Ams.Equipment.Update, { EquipmentSids: [EquipmentSid], Model: context.tag })
  }),
  'Equipment/Delete': deletesRecord('equipment', 'equipment item'),

  // GISService
  'GISService/AddGISServiceDefinition': createsRecord('gisServiceDefinition', 'GIS service definition'),
  'GISService/CloneGISServiceDefinition': changesRecord('gisServiceDefinition', 'GIS service definition', {
    does: 'clones it and deletes the clone',
    run: async (api, context, DefinitionId) => {
      const response = await callNamed(api.Ams.GISService.CloneGISServiceDefinition, { DefinitionId, Name: `${context.tag}-CLONE` })
      await callNamed(api.Ams.GISService.DeleteGISServiceDefinitions, { DefinitionIds: [response.Value.DefinitionId] })
      return response
    }
  }),
  'GISService/DeleteGISServiceDefinitions': deletesRecord('gisServiceDefinition', 'GIS service definition'),
  'GISService/AddGISServiceEndPointSecurity': createsRecord('gisEndPoint', 'GIS service endpoint'),
  'GISService/UpdateGISServiceEndPointSecurity': changesRecord('gisEndPoint', 'GIS service endpoint', {
    does: 'renames it',
    run: (api, context, ServiceId) => callNamed(api.Ams.GISService.UpdateGISServiceEndPointSecurity, { ServiceId, ServiceName: `${context.tag}-RENAMED` })
  }),
  'GISService/DeleteGISServiceEndPointSecurities': deletesRecord('gisEndPoint', 'GIS service endpoint'),

  // Inbox
  'Inbox/CreateWidgetContainerTab': createsRecord('inboxTab', 'inbox tab'),
  'Inbox/UpdateWidgetContainerTab': inTab('renames it', (api, context, Id) =>
    callNamed(api.Ams.Inbox.UpdateWidgetContainerTab, { Id, Header: `${context.tag}-RENAMED` })
  ),
  'Inbox/DeleteWidgetContainerTab': deletesRecord('inboxTab', 'inbox tab'),
  // Moving the only tab is refused, so this checks the refusal.
  'Inbox/MoveWidgetContainerTab': { ...inTab('moves it', (api, context, Id) =>
    callNamed(api.Ams.Inbox.MoveWidgetContainerTab, { Id, Direction: MOVE_UP })
  ), expect: 'error' },
  'Inbox/CopyWidgetContainerTab': inTab('copies it to the test user and deletes the copy', async (api, context, Id) => {
    const response = await callNamed(api.Ams.Inbox.CopyWidgetContainerTab, { Id, EmployeeSids: [context.session.EmployeeSid] })
    // Value maps each employee to the id of their copy.
    for (const copyId of Object.values(response.Value ?? {})) {
      await callNamed(api.Ams.Inbox.DeleteWidgetContainerTab, { Id: copyId })
    }
    return response
  }),
  'Inbox/CreateWidgetContainer': inTab('adds a container to it', (api, context, TabId) =>
    callNamed(api.Ams.Inbox.CreateWidgetContainer, { TabId, Header: context.tag })
  ),
  'Inbox/UpdateWidgetContainer': inTab('renames its container', (api, context, tabId, created) =>
    callNamed(api.Ams.Inbox.UpdateWidgetContainer, { Id: created.Value.Containers[0].Id, Header: context.tag })
  ),
  'Inbox/DeleteWidgetContainer': inTab('deletes its container', (api, context, tabId, created) =>
    callNamed(api.Ams.Inbox.DeleteWidgetContainer, { Id: created.Value.Containers[0].Id })
  ),
  'Inbox/CreateWidgetZone': inTab('adds a zone to its container', (api, context, tabId, created) =>
    callNamed(api.Ams.Inbox.CreateWidgetZone, { ContainerId: created.Value.Containers[0].Id })
  ),
  'Inbox/UpdateWidgetZone': inTab('renames its zone', (api, context, tabId, created) =>
    callNamed(api.Ams.Inbox.UpdateWidgetZone, { Id: firstZoneId(created), Header: context.tag })
  ),
  // Moving the only zone is refused, so this checks the refusal.
  'Inbox/MoveWidgetZone': { ...inTab('moves its zone', (api, context, tabId, created) =>
    callNamed(api.Ams.Inbox.MoveWidgetZone, { Id: firstZoneId(created), Direction: MOVE_UP })
  ), expect: 'error' },
  'Inbox/DeleteWidgetZone': inTab('deletes its zone', (api, context, tabId, created) =>
    callNamed(api.Ams.Inbox.DeleteWidgetZone, { Id: firstZoneId(created) })
  ),
  'Inbox/CreateWidget': inTab('adds a notes widget to it', (api, context, tabId, created) =>
    callNamed(api.Ams.Inbox.CreateWidget, { WidgetType: WIDGET_TYPE.notes, ZoneId: firstZoneId(created) })
  ),
  'Inbox/MoveWidget': inTab('adds two widgets to it and moves the second one up', async (api, context, tabId, created) => {
    const ZoneId = firstZoneId(created)
    await callNamed(api.Ams.Inbox.CreateWidget, { WidgetType: WIDGET_TYPE.notes, ZoneId })
    const second = await callNamed(api.Ams.Inbox.CreateWidget, { WidgetType: WIDGET_TYPE.notes, ZoneId })
    return callNamed(api.Ams.Inbox.MoveWidget, { Id: second.Value.Id, Direction: MOVE_UP })
  }),
  'Inbox/DeleteWidget': changesWidget(WIDGET_TYPE.notes, 'deletes the widget', (api, context, Id) =>
    callNamed(api.Ams.Inbox.DeleteWidget, { Id })
  ),
  // A chart update without its chart settings answers HTTP 500, so send a complete chart.
  'Inbox/UpdateChartWidget': changesWidget(WIDGET_TYPE.chart, 'configures the chart', (api, context, Id) =>
    callNamed(api.Ams.Inbox.UpdateChartWidget, {
      Id, Header: context.tag, ChartType: 'Bar', Kind: 'Count', Height: 300, XColumn: 'X', YColumn: 'Y'
    })
  ),
  'Inbox/UpdateHtmlWidget': changesWidget(WIDGET_TYPE.html, 'renames the widget', (api, context, Id) =>
    callNamed(api.Ams.Inbox.UpdateHtmlWidget, { Id, Header: context.tag })
  ),
  'Inbox/UpdateNotesWidget': changesWidget(WIDGET_TYPE.notes, 'changes its notes', (api, context, Id) =>
    callNamed(api.Ams.Inbox.UpdateNotesWidget, { Id, Notes: context.tag })
  ),
  'Inbox/UpdateReportLinksWidget': changesWidget(WIDGET_TYPE.reportLinks, 'renames the widget', (api, context, Id) =>
    callNamed(api.Ams.Inbox.UpdateReportLinksWidget, { Id, Header: context.tag })
  ),
  'Inbox/UpdateSearchResultsWidget': changesWidget(WIDGET_TYPE.searchResults, 'renames the widget', (api, context, Id) =>
    callNamed(api.Ams.Inbox.UpdateSearchResultsWidget, { Id, Header: context.tag })
  ),
  'Inbox/UpdateWeatherWidget': changesWidget(WIDGET_TYPE.weather, 'renames the widget', (api, context, Id) =>
    callNamed(api.Ams.Inbox.UpdateWeatherWidget, { Id, Header: context.tag })
  ),

  // Material
  'Material/Add': createsRecord('material', 'material'),
  'Material/Update': changesRecord('material', 'material', {
    does: 'changes its model',
    run: (api, context, MaterialSid) => callNamed(api.Ams.Material.Update, { MaterialSid, Model: context.tag })
  }),
  'Material/Delete': deletesRecord('material', 'material'),

  // Search
  'Search/SaveDefinition': createsRecord('savedSearch', 'saved search'),
  'Search/UpdateEurl': changesRecord('savedSearch', 'saved search', {
    does: 'turns its eURL off',
    run: (api, context, SearchId) => callNamed(api.Ams.Search.UpdateEurl, { SearchIds: [SearchId], Enable: false })
  }),
  'Search/Execute': changesRecord('savedSearch', 'saved search', {
    does: 'runs it',
    run: (api, context, SearchId) => callNamed(api.Ams.Search.Execute, { SearchId })
  }),
  'Search/DeleteDefinitions': deletesRecord('savedSearch', 'saved search')
}

// Reads that need real inputs rather than ones built from the contract.
const READS = {
  // Format is undocumented; "STD" is the value that lists the standard code types (see README).
  'Designer/CodeTypes': {
    kind: 'read',
    expect: 'ok',
    note: 'Lists the standard code types with Format "STD"; the tenant must have at least one.',
    run: async api => {
      const response = await callNamed(api.Ams.Designer.CodeTypes, { Format: 'STD' })
      if (!Array.isArray(response.Value) || response.Value.length === 0) {
        throw new Error('Designer/CodeTypes with Format "STD" returned no code types')
      }
      return response
    }
  }
}

const operations = new Map(loadMaintainOperations().map(operation => [operation.path, operation]))

function scenarioFor (shortPath, outcome) {
  const operation = operations.get('/Ams/' + shortPath)
  if (!operation) {
    throw new Error(`No Ams contract operation for ${shortPath}`)
  }
  const kind = WRITE_OPERATION.test(operation.name) || WRITE_EXCEPTIONS.has(shortPath) ? 'write' : 'read'
  const creates = kind === 'write' && CREATE_OPERATION.test(operation.name)
  const inputOptions = { scopeIds: kind === 'write' && !creates, tagText: creates }
  const overrides = INPUT_OVERRIDES[shortPath] ?? (() => ({}))
  return {
    kind,
    ...outcome,
    run: (api, context) => callNamed(api.Ams[operation.group][operation.name], {
      ...contractInputs(operation, context, inputOptions),
      ...overrides(context)
    })
  }
}

for (const shortPath of [...Object.keys(LIFECYCLES), ...Object.keys(READS)]) {
  if (OUTCOMES[shortPath]) {
    throw new Error(`Ams/${shortPath} has both an outcome and its own scenario`)
  }
}

module.exports = {
  ...Object.fromEntries(Object.entries(OUTCOMES).map(([shortPath, outcome]) => ['/Ams/' + shortPath, scenarioFor(shortPath, outcome)])),
  ...Object.fromEntries(Object.entries(LIFECYCLES).map(([shortPath, scenario]) => ['/Ams/' + shortPath, scenario])),
  ...Object.fromEntries(Object.entries(READS).map(([shortPath, scenario]) => ['/Ams/' + shortPath, scenario]))
}
