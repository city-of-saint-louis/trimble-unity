'use strict'

const { loadMaintainOperations } = require('../maintainContracts.cjs')
const { callNamed } = require('./callNamed.cjs')
const { contractInputs } = require('./contractInputs.cjs')

/**
 * Live scenarios for Pll (Permit) operations. See maintainLiveScenarios.cjs for the shape.
 *
 * The sandbox test user holds a Permit license but its group has no Permit
 * permissions, and the tenant has no case types or cases. Every scenario
 * therefore calls its operation with inputs built from the contract
 * (contractInputs): required properties are filled, IDs point at a record that
 * does not exist, and text carries the run tag. Updates and deletes also fill
 * every optional ID, so they can never touch existing tenant data. Adds fill
 * every text property with the run tag, so anything they create can be found.
 *
 * The table below records how the tenant answers each call. Most are refused
 * for permissions; the response must still match the contract. When the test
 * user is granted Permit permissions, rerun the suite and update the table.
 */

// Operations that only read. Everything else is a write and needs MAINTAIN_ALLOW_WRITES=true.
const READ_OPERATION = /^(All|By|Get|Search|SearchObject|SearchTemp|WIPSearch|LabelTree|AvailableInspectionTimes|CheckGISChanges|Download|WIPDepositAmount|WIPFeesAmount)/
// Writes that create records. The rest (updates, deletes, status changes) get scoped IDs.
const CREATE_OPERATION = /^(Add|Create|WIPAdd|WIPInsert|MakePayment|FinalWIPSave)/

const accepted = () => ({ expect: 'ok', note: 'Inputs match no existing record; the service answers Status 0.' })
const denied = reason => ({ expect: 'error', note: `The test user has no Permit permissions: refused (${reason}).` })
const refused = (reason, deviations) => ({ expect: 'error', note: `Refused for inputs that match no record (${reason}).`, ...(deviations && { deviations }) })
const serverError = () => ({
  expect: 'error',
  note: 'Should be refused for inputs that match no record.',
  known: 'The sandbox answers HTTP 500 instead of an error response.'
})
const knownDefect = known => ({ expect: 'ok', note: 'Called with inputs that match no record.', known })

const OUTCOMES = {
  // BusCaseDocLabel
  'BusCaseDocLabel/GetByBusCaseId': denied('NoViewPermission'),

  // BusinessCase
  'BusinessCase/Add': denied('NoAddPermission'),
  'BusinessCase/Update': denied('NoUpdatePermission'),

  // BusinessCaseReports
  'BusinessCaseReports/DownloadReport': refused('GenericResponseErrorMessage'),
  'BusinessCaseReports/GetPAReports': accepted(),

  // Case
  'Case/Create': refused('Object reference not set to an instance of an object.'),
  'Case/CreateChild': accepted(),
  'Case/CreateFromIntake': refused('UnknownError'),
  'Case/CreateFromWorkOrder': refused('WorkOrderNotFound'),
  'Case/GetDefaultItems': serverError(),
  'Case/GetDefaultItemsList': serverError(),

  // CaseAddress
  'CaseAddress/Add': denied('NoAddPermission'),
  'CaseAddress/ByCaObjectId': denied('No View permissions'),
  'CaseAddress/ByCaObjectIds': denied('NoViewPermission'),
  'CaseAddress/Delete': denied('No Delete permissions'),
  'CaseAddress/DeleteByCaObjectId': denied('No Delete permissions'),
  'CaseAddress/Search': denied('No View permissions'),
  'CaseAddress/SearchObject': denied('No View permissions'),
  'CaseAddress/WIPInsert': denied('NoAddPermission'),
  'CaseAddress/WIPSearch': denied('NoViewPermission'),

  // CaseAsset
  'CaseAsset/ByCaObjectId': accepted(),
  'CaseAsset/DeleteByCaObjectId': accepted(),
  'CaseAsset/Search': accepted(),
  'CaseAsset/SearchObject': accepted(),

  // CaseChildObject
  'CaseChildObject/ByCaObjectId': accepted(),
  'CaseChildObject/DeleteByCaObjectId': accepted(),
  'CaseChildObject/GetList': accepted(),
  'CaseChildObject/Search': accepted(),
  'CaseChildObject/SearchObject': accepted(),

  // CaseCondition
  'CaseCondition/Add': denied('No Add permissions'),
  'CaseCondition/ByCaObjectId': denied('No View permissions'),
  'CaseCondition/DeleteByCaObjectId': denied('No Delete permissions'),
  'CaseCondition/Search': denied('No View permissions'),
  'CaseCondition/SearchObject': denied('No View permissions'),

  // CaseContractor
  'CaseContractor/Add': denied('No Add permissions'),
  'CaseContractor/ByCaObjectId': denied('No view permissions'),
  'CaseContractor/DeleteByCaObjectId': denied('No Delete permissions'),
  'CaseContractor/Search': denied('No view permissions'),
  'CaseContractor/SearchObject': denied('No view permissions'),
  'CaseContractor/WIPInsert': denied('NoAddPermission'),
  'CaseContractor/WIPSearch': denied('NoViewPermission'),

  // CaseCorrections
  'CaseCorrections/Add': denied('NoAddPermission'),
  'CaseCorrections/ByCaTaskIds': denied('No view permissions'),
  'CaseCorrections/Search': denied('No view permissions'),
  'CaseCorrections/Update': denied('NoUpdatePermission'),

  // CaseCorrStatus
  'CaseCorrStatus/Add': serverError(),
  'CaseCorrStatus/ByCaCorrectionsIds': refused('CaCorrectionsIds not populated'),
  'CaseCorrStatus/Search': accepted(),

  // CaseDataDetail
  'CaseDataDetail/Add': denied('NoAddPermission'),
  'CaseDataDetail/Search': denied('No view permissions'),
  'CaseDataDetail/SearchObject': denied('No view permissions'),
  'CaseDataDetail/Update': denied('NoUpdatePermission'),
  'CaseDataDetail/UpdateLock': denied('NoUpdatePermission'),
  'CaseDataDetail/WIPAdd': denied('NoAddPermission'),

  // CaseDataDetailFeeInsert
  'CaseDataDetailFeeInsert/Add': refused('UnknownError'),
  'CaseDataDetailFeeInsert/Delete': accepted(),
  'CaseDataDetailFeeInsert/DeleteByCaseDataDetailId': accepted(),
  'CaseDataDetailFeeInsert/Update': accepted(),

  // CaseDataGroup
  'CaseDataGroup/Add': denied('NoAddPermission'),
  'CaseDataGroup/AddDefault': denied('NoAddPermission'),
  'CaseDataGroup/ByCaObjectId': denied('No view permissions'),
  'CaseDataGroup/CheckGISChanges': denied('NoViewPermission'),
  'CaseDataGroup/DeleteByCaObjectId': denied('No Delete permissions'),
  'CaseDataGroup/GetWIPDefaultItemsForXml': denied('NoViewPermission'),
  'CaseDataGroup/GetWIPItemsForXml': denied('NoViewPermission'),
  'CaseDataGroup/Search': denied('No view permissions'),
  'CaseDataGroup/UpdateFromAsset': denied('NoUpdatePermission'),
  'CaseDataGroup/WIPInsert': denied('NoAddPermission'),
  'CaseDataGroup/WIPUpdate': denied('NoUpdatePermission'),

  // CaseDataListValues
  'CaseDataListValues/Add': refused('(no reason given)', [/^\$\.Value: expected array, got object$/]),
  'CaseDataListValues/Delete': serverError(),
  'CaseDataListValues/Search': accepted(),
  'CaseDataListValues/SearchObject': accepted(),

  // CaseDeposit
  'CaseDeposit/Add': denied('NoAddPermission'),
  'CaseDeposit/AddDefault': denied('NoAddPermission'),
  'CaseDeposit/ByCaObjectId': denied('NoViewPermission'),
  'CaseDeposit/Delete': denied('NoDeletePermission'),
  'CaseDeposit/DeleteByCaObjectId': denied('NoDeletePermission'),
  'CaseDeposit/Search': denied('NoViewPermission'),
  'CaseDeposit/WIPDepositAmount': denied('NoViewPermission'),
  'CaseDeposit/WIPInsert': denied('NoAddPermission'),

  // CaseFees
  'CaseFees/Add': denied('NoAddPermission'),
  'CaseFees/AddDefault': denied('NoAddPermission'),
  'CaseFees/ByCaObjectId': denied('NoAddPermission'),
  'CaseFees/Delete': denied('Permission Error'),
  'CaseFees/DeleteByCaObjectId': denied('Permission error'),
  'CaseFees/Search': denied('No Permission'),
  'CaseFees/SearchObject': denied('NoViewPermission'),
  'CaseFees/WIPFeesAmount': accepted(),
  'CaseFees/WIPInsert': accepted(),

  // CaseFeesDataDetail
  'CaseFeesDataDetail/Add': refused('CA_DATA_DETAIL_ID is invalid'),
  'CaseFeesDataDetail/Delete': serverError(),
  'CaseFeesDataDetail/Search': accepted(),

  // CaseFeesDataGroup
  'CaseFeesDataGroup/Add': refused('CA_DATA_GROUP_ID is invalid'),
  'CaseFeesDataGroup/Delete': serverError(),
  'CaseFeesDataGroup/Search': accepted(),

  // CaseFlags
  'CaseFlags/Add': refused('Ca Object Id is Invalid.'),
  'CaseFlags/ByCaObjectId': accepted(),
  'CaseFlags/Delete': serverError(),
  'CaseFlags/DeleteByCaObjectId': accepted(),
  'CaseFlags/Search': accepted(),

  // CaseInspectionRequest
  'CaseInspectionRequest/Add': refused('String or binary data would be truncated in table \'CLIENT_InstanceName.AZTECA.CA_INSPECTION'),
  'CaseInspectionRequest/ByCaObjectId': accepted(),
  'CaseInspectionRequest/ByCaObjectIds': accepted(),
  'CaseInspectionRequest/Delete': serverError(),
  'CaseInspectionRequest/DeleteByCaObjectId': accepted(),
  'CaseInspectionRequest/Search': accepted(),

  // CaseInstReleases
  'CaseInstReleases/Add': serverError(),
  'CaseInstReleases/Delete': accepted(),
  'CaseInstReleases/Search': accepted(),

  // CaseInstrument
  'CaseInstrument/Add': refused('Ca Object Id is Invalid.'),
  'CaseInstrument/ByCaObjectId': accepted(),
  'CaseInstrument/Delete': accepted(),
  'CaseInstrument/DeleteByCaObjectId': accepted(),
  'CaseInstrument/GetList': accepted(),
  'CaseInstrument/Search': accepted(),

  // CaseLicense
  'CaseLicense/Add': serverError(),
  'CaseLicense/ByCaObjectId': accepted(),
  'CaseLicense/Delete': serverError(),
  'CaseLicense/DeleteByCaObjectId': accepted(),
  'CaseLicense/Search': accepted(),

  // CaseNotes
  'CaseNotes/Add': refused('Object Id is Invalid.'),
  'CaseNotes/ByCaObjectId': accepted(),
  'CaseNotes/Delete': accepted(),
  'CaseNotes/DeleteByCaObjectId': accepted(),
  'CaseNotes/Search': accepted(),

  // CaseObject
  'CaseObject/ByIds': accepted(),
  'CaseObject/CreateCaseFromServiceRequest': denied('No permissions'),
  'CaseObject/DeleteCase': accepted(),
  'CaseObject/FinalWIPSave': serverError(),
  'CaseObject/Move': denied('NoAddPermission'),
  'CaseObject/Search': denied('No permissions'),
  'CaseObject/SearchTemp': accepted(),
  'CaseObject/WIPAdd': serverError(),
  'CaseObject/WIPUpdate': serverError(),

  // CaseObjectComments
  'CaseObjectComments/Add': refused('CaObjectIdIsInvalid'),
  'CaseObjectComments/ByCaObjectId': accepted(),
  'CaseObjectComments/ByCaObjectIds': accepted(),
  'CaseObjectComments/Delete': accepted(),
  'CaseObjectComments/Update': accepted(),

  // CasePayment
  'CasePayment/Add': denied('No permissions'),
  'CasePayment/AddDeposit': denied('No permissions'),
  'CasePayment/ByCaObjectId': denied('No permissions'),
  'CasePayment/Delete': denied('No permissions'),
  'CasePayment/DeleteByCaObjectId': denied('No permissions'),
  'CasePayment/DownloadReceipt': denied('No permissions'),
  'CasePayment/MakePayment': denied('NoAddPermission'),
  'CasePayment/Search': denied('No permissions'),
  'CasePayment/SearchObject': denied('No permissions'),
  'CasePayment/Update': denied('No permissions'),

  // CasePaymentRefund
  'CasePaymentRefund/Add': refused('Ca Payment Id is Invalid'),
  'CasePaymentRefund/Delete': accepted(),
  'CasePaymentRefund/Search': accepted(),
  'CasePaymentRefund/SearchObject': accepted(),
  'CasePaymentRefund/Update': accepted(),

  // CasePeople
  'CasePeople/Add': serverError(),
  'CasePeople/ByCaObjectId': accepted(),
  'CasePeople/Delete': serverError(),
  'CasePeople/DeleteByCaObjectId': accepted(),
  'CasePeople/Search': accepted(),
  'CasePeople/SearchObject': accepted(),
  'CasePeople/WIPDelete': refused('UnknownError'),
  'CasePeople/WIPInsert': accepted(),
  'CasePeople/WIPSearch': accepted(),
  'CasePeople/WIPUpdate': accepted(),

  // CaseReceipt
  'CaseReceipt/Add': refused('The INSERT statement conflicted with the FOREIGN KEY constraint "FK_AZTECA.CA_RECEIPTS_AZT'),
  'CaseReceipt/Search': accepted(),
  'CaseReceipt/SearchObject': accepted(),

  // CaseRelDocs
  'CaseRelDocs/Add': refused('File name is required.'),
  'CaseRelDocs/ByCaObjectId': denied('No permissions'),
  'CaseRelDocs/ByCaObjectIds': accepted(),
  'CaseRelDocs/ByWIPCaObjectId': knownDefect('Answers {"files": []} instead of the documented response envelope (no Status).'),
  'CaseRelDocs/Delete': denied('No permissions'),
  'CaseRelDocs/DeleteByCaObjectId': denied('No permissions'),
  'CaseRelDocs/DownloadCaRelDocs': knownDefect('Answers an empty body for an unknown document instead of an error response.'),
  'CaseRelDocs/Search': denied('No permissions'),
  'CaseRelDocs/WIPAdd': refused('InvalidAttachmentFileExtension'),
  'CaseRelDocs/WIPDelete': accepted(),
  'CaseRelDocs/WIPUpdate': refused('UnknownError'),

  // CaseStatus
  'CaseStatus/Add': denied('NoAddPermission'),
  'CaseStatus/Delete': denied('NoDeletePermission'),
  'CaseStatus/Search': denied('NoViewPermission'),
  'CaseStatus/SearchObject': denied('NoViewPermission'),
  'CaseStatus/Update': denied('NoUpdatePermission'),

  // CaseSubContractor
  'CaseSubContractor/WIPSearch': accepted(),

  // CaseTask
  'CaseTask/Add': denied('NoAddPermission'),
  'CaseTask/AvailableInspectionTimes': refused('CaTaskIdIsInvalid'),
  'CaseTask/ByCaObjectId': denied('NoAddPermission'),
  'CaseTask/ByIds': denied('NoAddPermission'),
  'CaseTask/CancelInspection': denied('NoUpdatePermission'),
  'CaseTask/Delete': denied('NoAddPermission'),
  'CaseTask/DeleteByCaObjectId': denied('NoAddPermission'),
  'CaseTask/ScheduleInspection': denied('NoUpdatePermission'),
  'CaseTask/Search': denied('NoViewPermission'),
  'CaseTask/SetResult': denied('NoUpdatePermission'),
  'CaseTask/Update': denied('NoUpdatePermission'),

  // CaseTaskComments
  'CaseTaskComments/Add': refused('CaTaskIdIsInvalid'),
  'CaseTaskComments/ByCaTaskId': accepted(),
  'CaseTaskComments/ByCaTaskIds': refused('CaTaskIds not populated'),
  'CaseTaskComments/Delete': accepted(),
  'CaseTaskComments/Update': accepted(),

  // CaseTaskResults
  'CaseTaskResults/Add': refused('SkipTaskFlagIsInvalid,CloseTaskFlagIsInvalid,NextTaskFlagIsInvalid,ReInsertFlagIsInvalid,I'),
  'CaseTaskResults/ByCaTaskIds': refused('CaTaskIds not populated'),
  'CaseTaskResults/SearchObject': accepted(),

  // CaseType
  'CaseType/Add': denied('NoAddPermission'),
  'CaseType/GetList': denied('NoViewPermission'),
  'CaseType/Search': denied('NoViewPermission'),
  'CaseType/SearchObject': denied('NoViewPermission'),
  'CaseType/Update': denied('NoUpdatePermission'),

  // CaseViolations
  'CaseViolations/Add': refused('Object Id is Invalid.'),
  'CaseViolations/ByCaObjectId': accepted(),
  'CaseViolations/ByCaObjectIds': accepted(),
  'CaseViolations/ByIds': accepted(),
  'CaseViolations/CompleteViolations': accepted(),
  'CaseViolations/Delete': serverError(),
  'CaseViolations/DeleteByCaObjectId': accepted(),
  'CaseViolations/Search': accepted(),
  'CaseViolations/Update': serverError(),

  // ContractorPll
  'ContractorPll/SearchObject': accepted(),

  // ContractorType
  'ContractorType/All': accepted(),
  'ContractorType/Search': accepted(),
  'ContractorType/SearchObject': accepted(),

  // Country
  'Country/Add': refused('GenericResponseErrorMessage'),
  'Country/Delete': accepted(),
  'Country/Update': accepted(),

  // DefaultRole
  'DefaultRole/Search': accepted(),

  // Department
  'Department/Add': denied('NoAddPermission'),

  // Deposit
  'Deposit/All': denied('NoViewPermission'),
  'Deposit/Search': denied('NoViewPermission'),

  // Discipline
  'Discipline/Add': denied('NoAddPermission'),
  'Discipline/All': accepted(),
  'Discipline/Update': denied('NoUpdatePermission'),

  // Division
  'Division/Add': denied('NoAddPermission'),

  // EscrowPayment
  'EscrowPayment/Add': serverError(),
  'EscrowPayment/GetList': accepted(),
  'EscrowPayment/Update': serverError(),

  // EscrowPaymentReceipt
  'EscrowPaymentReceipt/Add': refused('UnknownError'),
  'EscrowPaymentReceipt/GetList': accepted(),
  'EscrowPaymentReceipt/Update': accepted(),

  // ExpirationType
  'ExpirationType/Add': denied('NoAddPermission'),

  // FeeSetup
  'FeeSetup/All': accepted(),
  'FeeSetup/Search': denied('NoViewPermission'),

  // GeneralComments
  'GeneralComments/Add': denied('NoAddPermission'),
  'GeneralComments/Delete': denied('NoDeletePermission'),

  // GuidedAccess
  'GuidedAccess/GetList': accepted(),

  // Holiday
  'Holiday/Add': denied('NoAddPermission'),
  'Holiday/Delete': denied('NoDeletePermission'),

  // InspectionTimeBlock
  'InspectionTimeBlock/Add': denied('NoAddPermission'),

  // MessageBoard
  'MessageBoard/GetListByUntilDate': accepted(),

  // NotificationCase
  'NotificationCase/GetNotificationCaseList': accepted(),

  // NotificationType
  'NotificationType/GetNotificationTypeList': accepted(),

  // NumberingGroup
  'NumberingGroup/Add': denied('NoAddPermission'),
  'NumberingGroup/Update': denied('NoUpdatePermission'),

  // PaBusCaseLabel
  'PaBusCaseLabel/LabelTree': accepted(),

  // PaCaseProgress
  'PaCaseProgress/GetByCaObjectId': accepted(),
  'PaCaseProgress/UpdateByCaObjectId': refused('UnknownError'),

  // People
  'People/Add': denied('NoAddPermission'),

  // PeopleRole
  'PeopleRole/Add': denied('NoAddPermission'),

  // ScreenFlow
  'ScreenFlow/GetPAControlsByBusCaseId': denied('NoViewPermission'),

  // State
  'State/Add': refused('GenericResponseErrorMessage'),
  'State/Delete': accepted(),
  'State/Update': accepted(),

  // SubType
  'SubType/Add': denied('NoAddPermission'),
  'SubType/Update': denied('NoUpdatePermission'),

  // TaskReports
  'TaskReports/Add': refused('UnknownError'),
  'TaskReports/Update': serverError(),

  // TaskResultDetail
  'TaskResultDetail/Add': refused('GenericResponseErrorMessage'),
  'TaskResultDetail/Update': serverError(),

  // TenderType
  'TenderType/Add': denied('NoAddPermission'),
  'TenderType/All': accepted(),
  'TenderType/Update': denied('NoUpdatePermission'),

  // Zip
  'Zip/Add': refused('GenericResponseErrorMessage'),
  'Zip/Delete': accepted(),
  'Zip/Update': accepted()
}

const operations = new Map(loadMaintainOperations().map(operation => [operation.path, operation]))

function scenarioFor (shortPath, outcome) {
  const operation = operations.get('/Pll/' + shortPath)
  if (!operation) {
    throw new Error(`No Pll contract operation for ${shortPath}`)
  }
  const kind = READ_OPERATION.test(operation.name) ? 'read' : 'write'
  const creates = CREATE_OPERATION.test(operation.name)
  const inputOptions = { scopeIds: kind === 'write' && !creates, tagText: creates }
  return {
    kind,
    ...outcome,
    run: (api, context) => callNamed(api.Pll[operation.group][operation.name], contractInputs(operation, context, inputOptions))
  }
}

module.exports = Object.fromEntries(
  Object.entries(OUTCOMES).map(([shortPath, outcome]) => ['/Pll/' + shortPath, scenarioFor(shortPath, outcome)])
)
