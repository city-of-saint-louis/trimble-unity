'use strict'

const { loadMaintainOperations } = require('../maintainContracts.cjs')
const { callNamed } = require('./callNamed.cjs')
const { contractInputs } = require('./contractInputs.cjs')

/**
 * Live scenarios for Pll (Permit) operations. See maintainLiveScenarios.cjs for the shape.
 *
 * The sandbox test user holds a Permit license and its group has most Permit
 * permissions (not case corrections). The tenant has a little TU-TEST configuration (a case type, a
 * template, case statuses, a fee setup) but no cases. Except for holidays, every scenario calls its
 * operation with inputs built from the contract (contractInputs): required
 * properties are filled, IDs point at a record that does not exist, and text
 * carries the run tag. Updates and deletes also fill every optional ID, so they
 * can never touch existing tenant data. Adds fill every text property with the
 * run tag, so anything they create can be found.
 *
 * The table below records how the tenant answers each call; the response must
 * match the contract either way. Every outcome, reads and writes, was rechecked
 * after the permissions were granted. When the test user's permissions or the
 * tenant's configuration change, rerun the suite and update the table.
 */

// Operations that only read. Everything else is a write and needs MAINTAIN_ALLOW_WRITES=true.
const READ_OPERATION = /^(All|By|Get|Search|SearchObject|SearchTemp|WIPSearch|LabelTree|AvailableInspectionTimes|CheckGISChanges|Download|WIPDepositAmount|WIPFeesAmount)/
// Writes that create records. The rest (updates, deletes, status changes) get scoped IDs.
const CREATE_OPERATION = /^(Add|Create|WIPAdd|WIPInsert|MakePayment|FinalWIPSave)/

/**
 * Read MAINTAIN_TEMPLATE_BUS_CASE_ID: the BusCaseId of a permit template the
 * tenant really has. It is optional; undefined when not set.
 */
function readTemplateBusCaseId (value) {
  if (value === undefined || value === '') {
    return undefined
  }
  const busCaseId = Number(value)
  if (!Number.isInteger(busCaseId) || busCaseId <= 0) {
    throw new Error('MAINTAIN_TEMPLATE_BUS_CASE_ID must be a positive integer')
  }
  return busCaseId
}

const TEMPLATE_BUS_CASE_ID = readTemplateBusCaseId(process.env.MAINTAIN_TEMPLATE_BUS_CASE_ID)

// The default-items reads answer HTTP 500 for a template that does not exist,
// so with MAINTAIN_TEMPLATE_BUS_CASE_ID set they read that real template instead.
const INPUT_OVERRIDES = {}
if (TEMPLATE_BUS_CASE_ID !== undefined) {
  INPUT_OVERRIDES['Case/GetDefaultItems'] = { BusCaseId: TEMPLATE_BUS_CASE_ID }
  INPUT_OVERRIDES['Case/GetDefaultItemsList'] = { BusCaseIds: [TEMPLATE_BUS_CASE_ID] }
}

const accepted = () => ({ expect: 'ok', note: 'Inputs match no existing record; the service answers Status 0.' })
const listed = () => ({ expect: 'ok', note: 'No input narrows the read, so it lists tenant configuration; the service answers Status 0.' })
const denied = reason => ({ expect: 'error', note: `Refused for permissions (${reason}).` })
const refused = (reason, deviations) => ({ expect: 'error', note: `Refused for inputs that match no record (${reason}).`, ...(deviations && { deviations }) })
const serverError = () => ({
  expect: 'error',
  note: 'Should be refused for inputs that match no record.',
  known: 'The sandbox answers HTTP 500 instead of an error response.'
})
const knownDefect = known => ({ expect: 'ok', note: 'Called with inputs that match no record.', known })
const templateRead = () => {
  if (TEMPLATE_BUS_CASE_ID === undefined) {
    return serverError()
  }
  return { expect: 'ok', note: 'Reads the template named by MAINTAIN_TEMPLATE_BUS_CASE_ID; the service answers Status 0.' }
}

const OUTCOMES = {
  // BusCaseDocLabel
  'BusCaseDocLabel/GetByBusCaseId': accepted(),

  // BusinessCase
  'BusinessCase/Add': refused('Case Type is null.'),
  'BusinessCase/Update': serverError(),

  // BusinessCaseReports
  'BusinessCaseReports/DownloadReport': refused('GenericResponseErrorMessage'),
  'BusinessCaseReports/GetPAReports': accepted(),

  // Case
  'Case/Create': refused('Object reference not set to an instance of an object.'),
  'Case/CreateChild': accepted(),
  'Case/CreateFromIntake': refused('UnknownError'),
  'Case/CreateFromWorkOrder': refused('WorkOrderNotFound'),
  'Case/GetDefaultItems': templateRead(),
  'Case/GetDefaultItemsList': templateRead(),

  // CaseAddress
  'CaseAddress/Add': refused('CaObjectIdIsInvalid'),
  'CaseAddress/ByCaObjectId': accepted(),
  'CaseAddress/ByCaObjectIds': accepted(),
  'CaseAddress/Delete': serverError(),
  'CaseAddress/DeleteByCaObjectId': refused('(no reason given)'),
  'CaseAddress/Search': accepted(),
  'CaseAddress/SearchObject': accepted(),
  'CaseAddress/WIPInsert': refused('Cannot insert the value NULL into column \'CA_OBJECT_ID\''),
  'CaseAddress/WIPSearch': accepted(),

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
  'CaseCondition/Add': refused('Object Id is Invalid. Condition Id is invalid'),
  'CaseCondition/ByCaObjectId': accepted(),
  'CaseCondition/Delete': serverError(),
  'CaseCondition/DeleteByCaObjectId': accepted(),
  'CaseCondition/Search': accepted(),
  'CaseCondition/SearchObject': accepted(),
  'CaseCondition/Update': refused('Applied By is null.'),

  // CaseContractor
  'CaseContractor/Add': refused('Object Id is Invalid. Contractor Type Id is Invalid.'),
  'CaseContractor/ByCaObjectId': refused('Object reference not set to an instance of an object.'),
  'CaseContractor/DeleteByCaObjectId': accepted(),
  'CaseContractor/Search': accepted(),
  'CaseContractor/SearchObject': accepted(),
  'CaseContractor/WIPInsert': refused('Contractor Type is null.'),
  'CaseContractor/WIPSearch': accepted(),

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
  'CaseDataDetail/Add': refused('String or binary data would be truncated in column \'CALC_RATE_FLAG\''),
  'CaseDataDetail/Search': accepted(),
  'CaseDataDetail/SearchObject': accepted(),
  'CaseDataDetail/Update': refused('CaDataDetailIdIsInvalid'),
  'CaseDataDetail/UpdateLock': refused('CaDataDetailIdIsInvalid'),
  'CaseDataDetail/WIPAdd': serverError(),

  // CaseDataDetailFeeInsert
  'CaseDataDetailFeeInsert/Add': refused('UnknownError'),
  'CaseDataDetailFeeInsert/Delete': accepted(),
  'CaseDataDetailFeeInsert/DeleteByCaseDataDetailId': accepted(),
  'CaseDataDetailFeeInsert/Update': accepted(),

  // CaseDataGroup
  'CaseDataGroup/Add': refused('String or binary data would be truncated in column \'GROUP_CODE\''),
  'CaseDataGroup/AddDefault': refused('BusCaseIdIsInvalid'),
  'CaseDataGroup/ByCaObjectId': accepted(),
  'CaseDataGroup/CheckGISChanges': refused('EntityTypeIsInvalid'),
  'CaseDataGroup/DeleteByCaObjectId': accepted(),
  'CaseDataGroup/GetWIPDefaultItemsForXml': accepted(),
  'CaseDataGroup/GetWIPItemsForXml': accepted(),
  'CaseDataGroup/Search': accepted(),
  'CaseDataGroup/UpdateFromAsset': refused('EntityTypeIsInvalid'),
  'CaseDataGroup/WIPInsert': accepted(),
  'CaseDataGroup/WIPUpdate': accepted(),

  // CaseDataListValues
  'CaseDataListValues/Add': refused('(no reason given)', [/^\$\.Value: expected array, got object$/]),
  'CaseDataListValues/Delete': serverError(),
  'CaseDataListValues/Search': accepted(),
  'CaseDataListValues/SearchObject': accepted(),

  // CaseDeposit
  'CaseDeposit/Add': serverError(),
  'CaseDeposit/AddDefault': refused('BusCaseIdIsInvalid'),
  'CaseDeposit/ByCaObjectId': accepted(),
  'CaseDeposit/Delete': accepted(),
  'CaseDeposit/DeleteByCaObjectId': accepted(),
  'CaseDeposit/Search': accepted(),
  'CaseDeposit/WIPDepositAmount': accepted(),
  'CaseDeposit/WIPInsert': accepted(),

  // CaseFees
  'CaseFees/Add': serverError(),
  'CaseFees/AddDefault': refused('BusCaseIdIsInvalid'),
  'CaseFees/ByCaObjectId': accepted(),
  'CaseFees/Delete': serverError(),
  'CaseFees/DeleteByCaObjectId': accepted(),
  'CaseFees/Search': accepted(),
  'CaseFees/SearchObject': accepted(),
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
  'CaseFlags/SearchObject': listed(),
  'CaseFlags/Update': refused('Ca Flag Id is null.'),
  'CaseFlags/UpdateFlagToComplete': accepted(),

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
  'CaseInstReleases/SearchObject': accepted(),

  // CaseInstrument
  'CaseInstrument/Add': refused('Ca Object Id is Invalid.'),
  'CaseInstrument/ByCaObjectId': accepted(),
  'CaseInstrument/Delete': accepted(),
  'CaseInstrument/DeleteByCaObjectId': accepted(),
  'CaseInstrument/GetList': accepted(),
  'CaseInstrument/Search': accepted(),
  'CaseInstrument/Update': refused('Case Number is null.'),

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
  'CaseNotes/Update': refused('Case Type could not be identified.'),

  // CaseObject
  'CaseObject/ByIds': accepted(),
  'CaseObject/CreateCaseFromServiceRequest': refused('Invalid ServiceRequestId'),
  'CaseObject/DeleteCase': accepted(),
  'CaseObject/FinalWIPSave': serverError(),
  'CaseObject/Move': accepted(),
  'CaseObject/Search': accepted(),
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
  'CasePayment/Add': refused('The INSERT statement conflicted with the FOREIGN KEY constraint on CA_OBJECT_ID'),
  'CasePayment/AddDeposit': refused('The INSERT statement conflicted with the FOREIGN KEY constraint on CA_OBJECT_ID'),
  'CasePayment/ByCaObjectId': accepted(),
  'CasePayment/Delete': serverError(),
  'CasePayment/DeleteByCaObjectId': accepted(),
  'CasePayment/DownloadReceipt': accepted(),
  'CasePayment/MakePayment': serverError(),
  'CasePayment/Search': accepted(),
  'CasePayment/SearchObject': accepted(),
  'CasePayment/Update': serverError(),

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
  'CasePeople/Update': serverError(),
  'CasePeople/UpdateRoles': serverError(),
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
  'CaseRelDocs/ByCaObjectId': accepted(),
  'CaseRelDocs/ByCaObjectIds': accepted(),
  'CaseRelDocs/ByWIPCaObjectId': knownDefect('Answers {"files": []} instead of the documented response envelope (no Status).'),
  'CaseRelDocs/Delete': accepted(),
  'CaseRelDocs/DeleteByCaObjectId': accepted(),
  'CaseRelDocs/DownloadCaRelDocs': knownDefect('Answers an empty body for an unknown document instead of an error response.'),
  'CaseRelDocs/Search': accepted(),
  'CaseRelDocs/Update': refused('Document is not Uploaded'),
  'CaseRelDocs/WIPAdd': refused('InvalidAttachmentFileExtension'),
  'CaseRelDocs/WIPDelete': accepted(),
  'CaseRelDocs/WIPUpdate': refused('UnknownError'),

  // CaseStatus
  'CaseStatus/Add': refused('Status Code is invalid.'),
  'CaseStatus/Delete': accepted(),
  'CaseStatus/Search': listed(),
  'CaseStatus/SearchObject': listed(),
  'CaseStatus/Update': serverError(),

  // CaseSubContractor
  'CaseSubContractor/WIPSearch': accepted(),

  // CaseTask
  'CaseTask/Add': serverError(),
  'CaseTask/AvailableInspectionTimes': refused('CaTaskIdIsInvalid'),
  'CaseTask/ByCaObjectId': accepted(),
  'CaseTask/ByIds': refused('CaTaskIdIsNull'),
  'CaseTask/CancelInspection': refused('An error occurred while performing db operation.'),
  'CaseTask/Delete': accepted(),
  'CaseTask/DeleteByCaObjectId': accepted(),
  'CaseTask/ScheduleInspection': serverError(),
  'CaseTask/Search': accepted(),
  'CaseTask/SetResult': serverError(),
  'CaseTask/Update': serverError(),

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
  'CaseType/Add': refused('Numbering Group Code is null.'),
  'CaseType/GetList': listed(),
  'CaseType/Search': listed(),
  'CaseType/SearchObject': listed(),
  'CaseType/Update': serverError(),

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

  // Conditions
  'Conditions/All': listed(),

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
  'Department/Add': refused('String or binary data would be truncated in column \'DEPARTMENT_CODE\''),

  // Deposit
  'Deposit/All': accepted(),
  'Deposit/Search': accepted(),

  // Discipline
  'Discipline/Add': refused('String or binary data would be truncated in column \'DISCIPLINE_CODE\''),
  'Discipline/All': accepted(),
  'Discipline/Update': serverError(),

  // Division
  'Division/Add': refused('Department Code is invalid.'),

  // EscrowPayment
  'EscrowPayment/Add': serverError(),
  'EscrowPayment/GetList': accepted(),
  'EscrowPayment/Update': serverError(),

  // EscrowPaymentReceipt
  'EscrowPaymentReceipt/Add': refused('UnknownError'),
  'EscrowPaymentReceipt/GetList': accepted(),
  'EscrowPaymentReceipt/Update': accepted(),

  // ExpirationType
  'ExpirationType/Add': refused('Eom Flag is invalid.'),

  // FeeSetup
  'FeeSetup/All': accepted(),
  'FeeSetup/Search': listed(),

  // FlagSeverity (observed contract)
  'FlagSeverity/All': listed(),

  // Flags (observed contract)
  'Flags/All': listed(),

  // GeneralComments
  'GeneralComments/Add': refused('String or binary data would be truncated in column \'COMMENT_CODE\''),
  'GeneralComments/Delete': accepted(),

  // GuidedAccess
  'GuidedAccess/GetList': accepted(),

  // InspectionTimeBlock
  'InspectionTimeBlock/Add': serverError(),

  // InstrumentType
  'InstrumentType/All': listed(),

  // MessageBoard
  'MessageBoard/GetListByUntilDate': accepted(),

  // NotificationCase
  'NotificationCase/GetNotificationCaseList': accepted(),

  // NotificationType
  'NotificationType/GetNotificationTypeList': accepted(),

  // NumberingGroup
  'NumberingGroup/Add': refused('String or binary data would be truncated in column \'NUM_GROUP_CODE\''),
  'NumberingGroup/Update': serverError(),

  // PaBusCaseLabel
  'PaBusCaseLabel/LabelTree': accepted(),

  // PaCaseProgress
  'PaCaseProgress/GetByCaObjectId': accepted(),
  'PaCaseProgress/UpdateByCaObjectId': refused('UnknownError'),

  // People
  'People/Add': refused('String or binary data would be truncated in column \'STATE_CODE\''),

  // PeopleRole
  'PeopleRole/All': listed(),
  'PeopleRole/Add': refused('String or binary data would be truncated in column \'ROLE_CODE\''),

  // ScreenFlow
  'ScreenFlow/GetPAControlsByBusCaseId': accepted(),

  // State
  'State/Add': refused('GenericResponseErrorMessage'),
  'State/Delete': accepted(),
  'State/Update': accepted(),

  // SubType
  'SubType/Add': refused('String or binary data would be truncated in column \'SUB_TYPE\''),
  'SubType/Update': serverError(),

  // TaskReports
  'TaskReports/Add': refused('UnknownError'),
  'TaskReports/Update': serverError(),

  // TaskResultDetail
  'TaskResultDetail/Add': refused('GenericResponseErrorMessage'),
  'TaskResultDetail/Update': serverError(),

  // TenderType
  'TenderType/Add': refused('Payment Gateway Flag is invalid.'),
  'TenderType/All': accepted(),
  'TenderType/Update': serverError(),

  // Violations
  'Violations/All': listed(),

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
    run: (api, context) => callNamed(api.Pll[operation.group][operation.name], {
      ...contractInputs(operation, context, inputOptions),
      ...INPUT_OVERRIDES[shortPath]
    })
  }
}

const PERMIT_HOLIDAY_DATE = '2099-07-15T00:00:00'

/** Add a tagged permit holiday and delete it, returning both responses. */
async function addAndDeleteHoliday (api, context) {
  const added = await callNamed(api.Pll.Holiday.Add, {
    HalfDayFlag: 'N',
    HolidayDate: PERMIT_HOLIDAY_DATE,
    HolidayDesc: context.tag
  })
  const deleted = await callNamed(api.Pll.Holiday.Delete, { HolidayId: added.Value.HolidayId })
  return { added, deleted }
}

// Holidays need no other records, so unlike the table above they run a full lifecycle.
const HOLIDAY = {
  '/Pll/Holiday/Add': {
    kind: 'write',
    expect: 'ok',
    note: 'Adds a tagged permit holiday in 2099, then deletes it.',
    run: async (api, context) => (await addAndDeleteHoliday(api, context)).added
  },
  '/Pll/Holiday/Delete': {
    kind: 'write',
    expect: 'ok',
    note: 'Deletes a permit holiday it added. An unknown HolidayId answers HTTP 500.',
    run: async (api, context) => (await addAndDeleteHoliday(api, context)).deleted
  }
}

module.exports = {
  ...Object.fromEntries(
    Object.entries(OUTCOMES).map(([shortPath, outcome]) => ['/Pll/' + shortPath, scenarioFor(shortPath, outcome)])
  ),
  ...HOLIDAY
}
