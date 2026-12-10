'use strict'

const { callNamed } = require('./callNamed.cjs')

/**
 * Live scenarios for General operations. See maintainLiveScenarios.cjs for the shape.
 *
 * The sandbox tenant has no work order, inspection or service request templates,
 * and the API cannot create them, so there are no activities to link, print or
 * attach weather to. LOS planning periods need a time period, and the API can
 * neither list nor create those. Scenarios for these operations send an ID that
 * does not exist and check that the response still matches the contract.
 * Operations that own their data (holidays, query boundaries) run full
 * create/read/update/delete lifecycles and clean up after themselves.
 */

// An ID no tenant record uses; still a valid int32.
const MISSING_ID = 2147483000
// A small square in downtown St. Louis. Boundaries must use Web Mercator: the
// tenant rejects WGS 84 (4326) and state plane references as invalid.
const BOUNDARY_JSON = JSON.stringify({
  rings: [[[-10046000, 4666000], [-10046000, 4666100], [-10045900, 4666100], [-10046000, 4666000]]],
  spatialReference: { wkid: 3857 }
})
// Token/RevokeUser cutoff age in milliseconds; see that scenario.
const REVOKE_CUTOFF_AGE = 60000
const employeeQuery = context => `Employee(EmployeeSid = ${context.session.EmployeeSid})`

const read = (note, run) => ({ kind: 'read', expect: 'ok', note, run })
const readError = (note, run) => ({ kind: 'read', expect: 'error', note, run })
const write = (note, run) => ({ kind: 'write', expect: 'ok', note, run })
const writeError = (note, run) => ({ kind: 'write', expect: 'error', note, run })

/** A holiday date far in the future, unique to this run so it never collides with real data. */
function holidayDate (context) {
  const dayOfYear = parseInt(context.tag.slice(-4), 16) % 365
  const date = new Date(Date.UTC(2099, 0, 1 + dayOfYear))
  return date.toISOString().slice(0, 10) + 'T00:00:00'
}

async function withHoliday (api, context, useHoliday) {
  const Holiday = holidayDate(context)
  await callNamed(api.General.Holidays.Add, { Description: context.tag, Holiday })
  try {
    return await useHoliday(Holiday)
  } finally {
    await callNamed(api.General.Holidays.Delete, { Holidays: [Holiday] })
  }
}

async function withBoundary (api, context, useBoundary) {
  const added = await callNamed(api.General.Query.AddBoundary, { Name: context.tag, Json: BOUNDARY_JSON })
  const boundaryId = added.Value.Id
  try {
    return await useBoundary(boundaryId)
  } finally {
    await callNamed(api.General.Query.DeleteBoundaries, { BoundaryIds: [boundaryId] })
  }
}

// The service maps an unknown template ID to null, which the contract does not allow.
const NULL_TEMPLATE_GROUPS = [/^\$\.Value\.\d+: is null but is not nullable$/]

const ACTIVITY_FIELD_VALIDATION = {
  '/General/ActivityFieldValidationConfiguration/InspectionTemplatesValidationGroups': {
    ...read(
      'No inspection templates on the tenant; an unknown template ID maps to null.',
      api => callNamed(api.General.ActivityFieldValidationConfiguration.InspectionTemplatesValidationGroups, { InspectionTemplateIds: [MISSING_ID] })
    ),
    deviations: NULL_TEMPLATE_GROUPS
  },
  '/General/ActivityFieldValidationConfiguration/ServiceRequestTemplatesValidationGroups': {
    ...read(
      'No service request templates on the tenant; an unknown template ID maps to null.',
      api => callNamed(api.General.ActivityFieldValidationConfiguration.ServiceRequestTemplatesValidationGroups, { ServiceRequestTemplateIds: [MISSING_ID] })
    ),
    deviations: NULL_TEMPLATE_GROUPS
  },
  '/General/ActivityFieldValidationConfiguration/WorkOrderTemplatesValidationGroups': {
    ...read(
      'No work order templates on the tenant; an unknown template ID maps to null.',
      api => callNamed(api.General.ActivityFieldValidationConfiguration.WorkOrderTemplatesValidationGroups, { WorkOrderTemplateIds: [MISSING_ID] })
    ),
    deviations: NULL_TEMPLATE_GROUPS
  }
}

const ACTIVITY_LINK = {
  '/General/ActivityLink/Add': writeError(
    'No activities exist to link; linking two unknown work orders is rejected.',
    api => callNamed(api.General.ActivityLink.Add, { SourceSid: MISSING_ID, SourceType: 1, DestSid: MISSING_ID - 1, DestType: 1, LinkType: 1 })
  ),
  '/General/ActivityLink/ByActivityIds': read(
    'Links for an unknown work order ID: an empty list.',
    api => callNamed(api.General.ActivityLink.ByActivityIds, { ActivityIds: [String(MISSING_ID)], ActivityType: 1 })
  ),
  '/General/ActivityLink/ByActivitySids': read(
    'Links for an unknown work order SID: an empty list.',
    api => callNamed(api.General.ActivityLink.ByActivitySids, { ActivitySids: [MISSING_ID], ActivityType: 1 })
  ),
  '/General/ActivityLink/CloneByActivitySid': write(
    'No activities exist; cloning links between unknown work orders clones nothing.',
    api => callNamed(api.General.ActivityLink.CloneByActivitySid, {
      SourceActivitySid: MISSING_ID,
      SourceActivityType: 1,
      DestinationActivitySid: MISSING_ID - 1,
      DestinationActivityType: 1
    })
  ),
  '/General/ActivityLink/Delete': {
    ...writeError(
      'Deleting an unknown link ID should be rejected.',
      api => callNamed(api.General.ActivityLink.Delete, { ActivityLinkId: MISSING_ID })
    ),
    known: 'The sandbox answers HTTP 500 for an unknown ActivityLinkId instead of an error response.'
  },
  '/General/ActivityLink/Remove': writeError(
    'Removing a link between unknown work orders is rejected.',
    api => callNamed(api.General.ActivityLink.Remove, { SourceSid: MISSING_ID, SourceType: 1, DestSid: MISSING_ID - 1, DestType: 1, LinkType: 1 })
  )
}

const ACTIVITY_NOTIFICATION = {
  '/General/ActivityNotification/User': read(
    'Notifications for the signed-in user.',
    api => api.General.ActivityNotification.User()
  ),
  '/General/ActivityNotification/UserWatching': read(
    'Whether the user watches an unknown work order: false.',
    api => callNamed(api.General.ActivityNotification.UserWatching, { ActivityId: MISSING_ID, ActivityType: 1 })
  )
}

const APP_DATA = {
  '/General/AppData/CurrentLocation': {
    ...read('Current location for the session.', api => api.General.AppData.CurrentLocation()),
    known: 'The sandbox answers HTTP 500 even with no inputs.'
  },
  '/General/AppData/SelectedEntities': {
    ...read('Selected entities for the session.', api => api.General.AppData.SelectedEntities()),
    known: 'The sandbox answers HTTP 500 even with no inputs.'
  }
}

const AUTHENTICATION = {
  '/General/Authentication/ApiVersion': read('Current API version.', api => api.General.Authentication.ApiVersion()),
  '/General/Authentication/Authenticate': read(
    'Signs in with the test credentials; the token is not stored by the wrapper.',
    (api, context) => callNamed(api.General.Authentication.Authenticate, context.credentials)
  ),
  '/General/Authentication/AuthenticateGisToken': readError(
    'An invalid GIS token is rejected.',
    (api, context) => callNamed(api.General.Authentication.AuthenticateGisToken, {
      LoginName: context.credentials.LoginName,
      GisToken: context.tag,
      GisTokenUrl: 'https://contract.test/arcgis/tokens'
    })
  ),
  '/General/Authentication/AuthenticateMfaToken': readError(
    'An invalid MFA token is rejected.',
    (api, context) => callNamed(api.General.Authentication.AuthenticateMfaToken, { Code: '000000', MfaToken: context.tag })
  ),
  '/General/Authentication/AuthenticateTidToken': readError(
    'An invalid Trimble ID access token is rejected.',
    (api, context) => callNamed(api.General.Authentication.AuthenticateTidToken, { AccessToken: context.tag, Url: 'https://id.trimble.com' })
  ),
  '/General/Authentication/CityworksOnlineAuthenticate': {
    ...read(
      'Signs in through Cityworks Online.',
      (api, context) => callNamed(api.General.Authentication.CityworksOnlineAuthenticate, context.credentials)
    ),
    known: 'Not deployed on Unity Maintain SaaS: the tenant answers HTTP 404.'
  },
  '/General/Authentication/CityworksOnlineSites': {
    ...read(
      'Lists the Cityworks Online sites for the test user.',
      (api, context) => callNamed(api.General.Authentication.CityworksOnlineSites, context.credentials)
    ),
    known: 'Not deployed on Unity Maintain SaaS: the tenant answers HTTP 404.'
  },
  '/General/Authentication/Domains': read('Domains on the tenant.', api => api.General.Authentication.Domains()),
  '/General/Authentication/GetToken': read('A new token for the current domain.', api => api.General.Authentication.GetToken()),
  '/General/Authentication/Groups': read('Groups in the current domain.', api => api.General.Authentication.Groups()),
  '/General/Authentication/SessionContext': read('Session context for the signed-in user.', api => api.General.Authentication.SessionContext()),
  '/General/Authentication/User': read('The signed-in user.', api => api.General.Authentication.User()),
  '/General/Authentication/Validate': read(
    'Validates a freshly issued token.',
    async api => {
      const issued = await api.General.Authentication.GetToken()
      return callNamed(api.General.Authentication.Validate, { Token: issued.Value.Token })
    }
  ),
  '/General/Authentication/Version': read('Current software version.', api => api.General.Authentication.Version())
}

const AUTHORIZATION = {
  '/General/Authorization/LicensedApiCheck': read(
    'Whether the user may call Ams/WorkOrder.',
    api => callNamed(api.General.Authorization.LicensedApiCheck, { Area: 'Ams', Service: 'WorkOrder' })
  ),
  '/General/Authorization/LicensedExtensionCheck': read(
    'Whether the site licenses the first extension.',
    api => callNamed(api.General.Authorization.LicensedExtensionCheck, { Extension: 0 })
  ),
  '/General/Authorization/LicensedExtensionsCheck': read(
    'Whether the site licenses the first two extensions.',
    api => callNamed(api.General.Authorization.LicensedExtensionsCheck, { Extensions: [0, 1] })
  ),
  '/General/Authorization/LicensedFeatureCheck': read(
    'Whether the user is licensed for the first feature.',
    api => callNamed(api.General.Authorization.LicensedFeatureCheck, { Feature: 0 })
  ),
  '/General/Authorization/LicensedFeaturesCheck': read(
    'Whether the user is licensed for the first two features.',
    api => callNamed(api.General.Authorization.LicensedFeaturesCheck, { Features: [0, 1] })
  ),
  '/General/Authorization/LicensedServicesCheck': read(
    'Whether the user may use the work order and case services.',
    api => callNamed(api.General.Authorization.LicensedServicesCheck, { Services: ['AMS/WorkOrder', 'PLL/Case'] })
  )
}

const BATCH = {
  '/General/Batch/Execute': read(
    'Runs two read-only requests in one batch, in parallel.',
    api => callNamed(api.General.Batch.Execute, {
      Requests: [
        { Id: 1, Method: 'General/Authentication/ApiVersion', Request: {} },
        { Id: 2, Method: 'General/Authentication/Version', Request: {} }
      ],
      RunInParallel: true,
      MaxDegreeOfParallelism: 2
    })
  )
}

const COST_SUMMARY = {
  '/General/CostSummary/WorkOrderEntity': read(
    'Cost summary for an unknown entity object ID: an empty list.',
    api => callNamed(api.General.CostSummary.WorkOrderEntity, { ObjectIds: [MISSING_ID] })
  ),
  '/General/CostSummary/WorkOrderEntitySearch': read(
    'An unknown search definition: no summary (null).',
    api => callNamed(api.General.CostSummary.WorkOrderEntitySearch, { SearchId: MISSING_ID })
  )
}

const CW_META_DATA = {
  '/General/CwMetaData/ByTableNameSids': read(
    'Metadata for the signed-in employee record.',
    (api, context) => callNamed(api.General.CwMetaData.ByTableNameSids, { TableName: 'EMPLOYEE', Ids: [context.session.EmployeeSid] })
  )
}

const EURL_QUERY = {
  '/General/EurlQuery/FindReplaceConfigurationText': write(
    'Scoped to an unknown query definition, and replaces the run tag with itself, so no saved query can change.',
    (api, context) => callNamed(api.General.EurlQuery.FindReplaceConfigurationText, {
      OldText: context.tag,
      NewText: context.tag,
      QueryDefinitionIds: [MISSING_ID]
    })
  )
}

const HOLIDAYS = {
  '/General/Holidays/Add': write(
    'Adds a tagged holiday in 2099, then deletes it.',
    async (api, context) => {
      const Holiday = holidayDate(context)
      const added = await callNamed(api.General.Holidays.Add, { Description: context.tag, Holiday })
      await callNamed(api.General.Holidays.Delete, { Holidays: [Holiday] })
      return added
    }
  ),
  '/General/Holidays/All': write(
    'Lists 2099 holidays while a tagged one exists.',
    (api, context) => withHoliday(api, context, () =>
      callNamed(api.General.Holidays.All, { StartDate: '2099-01-01T00:00:00', EndDate: '2099-12-31T00:00:00' })
    )
  ),
  '/General/Holidays/ByDate': write(
    'Reads back a tagged holiday by its date.',
    (api, context) => withHoliday(api, context, Holiday => callNamed(api.General.Holidays.ByDate, { Date: Holiday }))
  ),
  '/General/Holidays/Delete': write(
    'Adds a tagged holiday, then deletes it.',
    async (api, context) => {
      const Holiday = holidayDate(context)
      await callNamed(api.General.Holidays.Add, { Description: context.tag, Holiday })
      return callNamed(api.General.Holidays.Delete, { Holidays: [Holiday] })
    }
  )
}

const LOCALIZATION = {
  '/General/Localization/LocalizationSettings': read('Localization settings for the user.', api => api.General.Localization.LocalizationSettings()),
  '/General/Localization/TimeZones': read('Time zone options.', api => api.General.Localization.TimeZones())
}

const LOS_LIFE_EXPECTANCY = {
  '/General/LosLifeExpectancy/ById': readError(
    'An unknown life expectancy ID is rejected.',
    api => callNamed(api.General.LosLifeExpectancy.ById, { Id: MISSING_ID })
  ),
  '/General/LosLifeExpectancy/ByMqaSurveyTemplateObsvId': readError(
    'An unknown observation is rejected as not found.',
    api => callNamed(api.General.LosLifeExpectancy.ByMqaSurveyTemplateObsvId, { MqaSurveyTemplateObsvId: MISSING_ID })
  ),
  '/General/LosLifeExpectancy/Create': writeError(
    'No MQA survey templates on the tenant; creating against an unknown observation is rejected.',
    api => callNamed(api.General.LosLifeExpectancy.Create, { MqaSurveyTemplateObsvId: MISSING_ID, LifeExpectancy: 10 })
  ),
  '/General/LosLifeExpectancy/Delete': writeError(
    'Deleting an unknown life expectancy is rejected.',
    api => callNamed(api.General.LosLifeExpectancy.Delete, { Id: MISSING_ID })
  ),
  '/General/LosLifeExpectancy/Update': writeError(
    'Updating an unknown life expectancy is rejected.',
    api => callNamed(api.General.LosLifeExpectancy.Update, { Id: MISSING_ID, LifeExpectancy: 10 })
  )
}

const LOS_MULTIPLICATION_FACTOR = {
  '/General/LosMultiplicationFactor/ById': readError(
    'An unknown multiplication factor ID is rejected.',
    api => callNamed(api.General.LosMultiplicationFactor.ById, { Id: MISSING_ID })
  ),
  '/General/LosMultiplicationFactor/ByMqaSurveyTemplateObsvId': read(
    'Multiplication factors for an unknown observation: an empty list.',
    api => callNamed(api.General.LosMultiplicationFactor.ByMqaSurveyTemplateObsvId, { MqaSurveyTemplateObsvId: MISSING_ID })
  ),
  '/General/LosMultiplicationFactor/Create': writeError(
    'No MQA survey templates on the tenant; creating against an unknown observation is rejected.',
    api => callNamed(api.General.LosMultiplicationFactor.Create, { MqaSurveyTemplateObsvId: MISSING_ID, MultiplicationFactor: 1, ScoreId: MISSING_ID })
  ),
  '/General/LosMultiplicationFactor/Delete': writeError(
    'Deleting an unknown multiplication factor is rejected.',
    api => callNamed(api.General.LosMultiplicationFactor.Delete, { Id: MISSING_ID })
  ),
  '/General/LosMultiplicationFactor/Update': writeError(
    'Updating an unknown multiplication factor is rejected.',
    api => callNamed(api.General.LosMultiplicationFactor.Update, { Id: MISSING_ID, MultiplicationFactor: 1 })
  )
}

const LOS_OBSV_ACTIVITY_DETAIL = {
  '/General/LosObsvActivityDetail/All': read('All observation activity details.', api => api.General.LosObsvActivityDetail.All()),
  '/General/LosObsvActivityDetail/ById': readError(
    'An unknown observation activity detail ID is rejected.',
    api => callNamed(api.General.LosObsvActivityDetail.ById, { LosObsvActivityDetailId: MISSING_ID })
  ),
  '/General/LosObsvActivityDetail/ByScenarioDetailId': readError(
    'An unknown scenario detail is rejected as not found.',
    api => callNamed(api.General.LosObsvActivityDetail.ByScenarioDetailId, { ScenarioDetailId: MISSING_ID })
  ),
  '/General/LosObsvActivityDetail/ByScenarioId': readError(
    'An unknown scenario is rejected as not found.',
    api => callNamed(api.General.LosObsvActivityDetail.ByScenarioId, { ScenarioId: MISSING_ID })
  )
}

const LOS_PLANNING_PERIOD = {
  '/General/LosPlanningPeriod/All': read('All planning periods.', api => api.General.LosPlanningPeriod.All()),
  '/General/LosPlanningPeriod/ByIds': read(
    'An unknown planning period: an empty list.',
    api => callNamed(api.General.LosPlanningPeriod.ByIds, { Ids: [MISSING_ID] })
  ),
  '/General/LosPlanningPeriod/Create': writeError(
    'An unknown time period is rejected (InvalidTimePeriod), so nothing is created.',
    (api, context) => callNamed(api.General.LosPlanningPeriod.Create, { Name: context.tag, TimePeriodId: MISSING_ID })
  ),
  '/General/LosPlanningPeriod/Delete': writeError(
    'Deleting an unknown planning period is rejected.',
    api => callNamed(api.General.LosPlanningPeriod.Delete, { Id: MISSING_ID })
  ),
  '/General/LosPlanningPeriod/GetByTimePeriod': read(
    'An unknown time period: an empty list.',
    api => callNamed(api.General.LosPlanningPeriod.GetByTimePeriod, { TimePeriodId: MISSING_ID })
  ),
  '/General/LosPlanningPeriod/GetSummaries': readError(
    'An unknown planning period is rejected as not found.',
    api => callNamed(api.General.LosPlanningPeriod.GetSummaries, { Ids: [MISSING_ID] })
  ),
  '/General/LosPlanningPeriod/Update': writeError(
    'Updating an unknown planning period is rejected.',
    (api, context) => callNamed(api.General.LosPlanningPeriod.Update, { Id: MISSING_ID, Name: context.tag })
  )
}

const LOS_RELATED_SURVEY = {
  '/General/LosRelatedSurvey/GetActualWorkAccomplishedBySurveyId': read(
    'Work accomplished for an unknown survey: an empty list.',
    api => callNamed(api.General.LosRelatedSurvey.GetActualWorkAccomplishedBySurveyId, { SurveyId: MISSING_ID })
  ),
  '/General/LosRelatedSurvey/GetBySurveyId': read(
    'Related surveys for an unknown survey: an empty list.',
    api => callNamed(api.General.LosRelatedSurvey.GetBySurveyId, { SurveyId: MISSING_ID })
  )
}

const LOS_SCENARIO = {
  '/General/LosScenario/ById': readError(
    'An unknown scenario is rejected.',
    api => callNamed(api.General.LosScenario.ById, { Id: MISSING_ID })
  ),
  '/General/LosScenario/Create': writeError(
    'An unknown planning period is rejected, so nothing is created.',
    (api, context) => callNamed(api.General.LosScenario.Create, { Name: context.tag, AvailableBudget: 1000, PlanningPeriodId: MISSING_ID })
  ),
  '/General/LosScenario/Delete': writeError(
    'Deleting an unknown scenario is rejected.',
    api => callNamed(api.General.LosScenario.Delete, { Id: MISSING_ID })
  ),
  '/General/LosScenario/SummariesByPlanningPeriodId': readError(
    'An unknown planning period is rejected.',
    api => callNamed(api.General.LosScenario.SummariesByPlanningPeriodId, { PlanningPeriodId: MISSING_ID })
  ),
  '/General/LosScenario/Update': writeError(
    'Updating an unknown scenario is rejected.',
    (api, context) => callNamed(api.General.LosScenario.Update, { Id: MISSING_ID, Description: context.tag })
  ),
  '/General/LosScenario/UpdateStatus': writeError(
    'Updating the status of an unknown scenario is rejected.',
    api => callNamed(api.General.LosScenario.UpdateStatus, { Id: MISSING_ID, Status: 0 })
  )
}

const LOS_SCENARIO_DETAIL = {
  '/General/LosScenarioDetail/ById': readError(
    'An unknown scenario detail ID is rejected.',
    api => callNamed(api.General.LosScenarioDetail.ById, { Id: MISSING_ID })
  ),
  '/General/LosScenarioDetail/ByScenarioId': readError(
    'An unknown scenario is rejected.',
    api => callNamed(api.General.LosScenarioDetail.ByScenarioId, { ScenarioId: MISSING_ID })
  ),
  '/General/LosScenarioDetail/Delete': writeError(
    'Deleting an unknown scenario detail is rejected.',
    api => callNamed(api.General.LosScenarioDetail.Delete, { Id: MISSING_ID })
  ),
  '/General/LosScenarioDetail/Update': writeError(
    'Updating an unknown scenario detail is rejected.',
    api => callNamed(api.General.LosScenarioDetail.Update, { Id: MISSING_ID, TargetCost: 1 })
  )
}

const MESSAGE_QUEUE = {
  '/General/MessageQueue/ByIds': read(
    'An unknown message ID: an empty list.',
    api => callNamed(api.General.MessageQueue.ByIds, { Ids: [MISSING_ID] })
  ),
  '/General/MessageQueue/Delete': write(
    'Scoped to an unknown message ID so no queued message is removed.',
    api => callNamed(api.General.MessageQueue.Delete, { Ids: [MISSING_ID] })
  ),
  '/General/MessageQueue/Preferences': read('Message queue preferences.', api => api.General.MessageQueue.Preferences()),
  '/General/MessageQueue/Search': read(
    'Search limited to one result.',
    api => callNamed(api.General.MessageQueue.Search, { MaxResults: 1 })
  ),
  '/General/MessageQueue/Update': write(
    'Updating an unknown message changes nothing.',
    (api, context) => callNamed(api.General.MessageQueue.Update, { Id: MISSING_ID, Result: context.tag })
  ),
  '/General/MessageQueue/UpdateMessageStatus': write(
    'Scoped to an unknown message ID so no queued message changes.',
    api => callNamed(api.General.MessageQueue.UpdateMessageStatus, { Ids: [MISSING_ID], Status: 0 })
  ),
  '/General/MessageQueue/WebHooks': read('Configured web hooks.', api => api.General.MessageQueue.WebHooks())
}

const MOBILE_APP = {
  '/General/MobileApp/InfoByPlatform': read(
    'Version info for the first platform.',
    api => callNamed(api.General.MobileApp.InfoByPlatform, { Platform: 0 })
  ),
  '/General/MobileApp/Infos': read('Mobile app versions.', api => api.General.MobileApp.Infos())
}

const OAUTH2 = {
  '/General/Oauth2/LoginLinks': read('OAuth2 login links.', api => api.General.Oauth2.LoginLinks()),
  '/General/Oauth2/LogoutLinks': read('OAuth2 logout links.', api => api.General.Oauth2.LogoutLinks()),
  '/General/Oauth2/Scopes': read('OAuth2 scopes per client.', api => api.General.Oauth2.Scopes()),
  '/General/Oauth2/TidIntegrationName': read('GIS integration name from the TID configuration.', api => api.General.Oauth2.TidIntegrationName())
}

const OUTPUT = {
  '/General/Output/InspectionHtml': readError(
    'HTML for an unknown inspection is refused (NotAuthorizedToViewItem).',
    api => callNamed(api.General.Output.InspectionHtml, { Ids: [MISSING_ID] })
  ),
  '/General/Output/ServiceRequestHtml': readError(
    'HTML for an unknown service request is refused (NotAuthorizedToViewItem).',
    api => callNamed(api.General.Output.ServiceRequestHtml, { Ids: [MISSING_ID] })
  ),
  '/General/Output/WorkOrderHtml': readError(
    'HTML for an unknown work order is refused (NotAuthorizedToViewItem).',
    api => callNamed(api.General.Output.WorkOrderHtml, { Ids: [String(MISSING_ID)] })
  )
}

const PAVEMENT = {
  '/General/PavementManagementInterface/ExportInspections': read(
    'Export for an unknown branch: empty lists.',
    api => callNamed(api.General.PavementManagementInterface.ExportInspections, { BranchUids: [String(MISSING_ID)] })
  ),
  '/General/PavementManagementInterface/ExportInventory': read(
    'Export for an unknown branch: empty lists.',
    api => callNamed(api.General.PavementManagementInterface.ExportInventory, { BranchUids: [String(MISSING_ID)] })
  ),
  '/General/PavementManagementInterface/ExportWorkHistory': read(
    'Export for an unknown branch: empty lists.',
    api => callNamed(api.General.PavementManagementInterface.ExportWorkHistory, { BranchUids: [String(MISSING_ID)] })
  ),
  '/General/PavementManagementInterface/GeneratePaverData': read(
    'JSON export for an unknown branch.',
    api => callNamed(api.General.PavementManagementInterface.GeneratePaverData, { BranchUids: [String(MISSING_ID)], f: 'json' })
  ),
  '/General/PavementManagementInterface/GetPavementInspectionsByIds': read(
    'An unknown pavement inspection: an empty list.',
    api => callNamed(api.General.PavementManagementInterface.GetPavementInspectionsByIds, { InspectionSids: [MISSING_ID] })
  ),
  '/General/PavementManagementInterface/GISQueries': read('GIS queries for pavement entities.', api => api.General.PavementManagementInterface.GISQueries()),
  '/General/PavementManagementInterface/GISSavedSearches': read('Saved GIS searches for pavement entities.', api => api.General.PavementManagementInterface.GISSavedSearches()),
  '/General/PavementManagementInterface/ImportInspection': writeError(
    'No work orders exist; importing against an unknown work order is rejected.',
    api => callNamed(api.General.PavementManagementInterface.ImportInspection, {
      WorkOrderId: String(MISSING_ID),
      SectionClassName: 'PAVEMENT_SECTION',
      SectionUid: String(MISSING_ID)
    })
  ),
  '/General/PavementManagementInterface/ImportInspections': write(
    'Importing an empty inspection list creates nothing.',
    api => callNamed(api.General.PavementManagementInterface.ImportInspections, { WOTemplateId: String(MISSING_ID), InspectionData: [] })
  ),
  '/General/PavementManagementInterface/PavementInspectionSearch': read(
    'Search with no criteria.',
    api => api.General.PavementManagementInterface.PavementInspectionSearch()
  ),
  '/General/PavementManagementInterface/ProcessInspectionXmlFile': readError(
    'Malformed Paver XML is rejected.',
    api => callNamed(api.General.PavementManagementInterface.ProcessInspectionXmlFile, { Data: '<not-paver/>' })
  ),
  '/General/PavementManagementInterface/ProcessInventoryXmlFile': readError(
    'Malformed Paver XML is rejected.',
    api => callNamed(api.General.PavementManagementInterface.ProcessInventoryXmlFile, { Data: '<not-paver/>' })
  ),
  '/General/PavementManagementInterface/ProcessProjectXmlFile': readError(
    'Malformed Paver XML is rejected.',
    api => callNamed(api.General.PavementManagementInterface.ProcessProjectXmlFile, { Data: '<not-paver/>' })
  ),
  '/General/PavementManagementInterface/ProcessRecommendedWorkCsvFile': readError(
    'A CSV with no Paver columns is rejected.',
    api => callNamed(api.General.PavementManagementInterface.ProcessRecommendedWorkCsvFile, { Data: 'Branch,Section,Work', Delimiter: ',' })
  ),
  '/General/PavementManagementInterface/ProcessRecommendedWorkXmlFile': readError(
    'Malformed Paver XML is rejected.',
    api => callNamed(api.General.PavementManagementInterface.ProcessRecommendedWorkXmlFile, { Data: '<not-paver/>' })
  ),
  '/General/PavementManagementInterface/TemplateMapping': readError(
    'The sandbox has no pavement template mapping configured.',
    api => api.General.PavementManagementInterface.TemplateMapping()
  )
}

const QUERY = {
  '/General/Query/AddBoundary': write(
    'Adds a tagged boundary, then deletes it.',
    async (api, context) => {
      const added = await callNamed(api.General.Query.AddBoundary, { Name: context.tag, Json: BOUNDARY_JSON })
      await callNamed(api.General.Query.DeleteBoundaries, { BoundaryIds: [added.Value.Id] })
      return added
    }
  ),
  '/General/Query/Builder': {
    ...read(
      'Builds the SQL for a simple employee query.',
      (api, context) => callNamed(api.General.Query.Builder, { QueryValue: employeeQuery(context) })
    ),
    // The contract types parameter values as objects; the service returns the bound scalar.
    deviations: [/^\$\.Value\.Parameters\[\d+\]\.Value: expected object, got integer$/]
  },
  '/General/Query/ByIds': read(
    'An unknown query ID: an empty list.',
    api => callNamed(api.General.Query.ByIds, { QueryIds: [MISSING_ID] })
  ),
  '/General/Query/DeleteBoundaries': write(
    'Adds a tagged boundary, then deletes it.',
    async (api, context) => {
      const added = await callNamed(api.General.Query.AddBoundary, { Name: context.tag, Json: BOUNDARY_JSON })
      return callNamed(api.General.Query.DeleteBoundaries, { BoundaryIds: [added.Value.Id] })
    }
  ),
  '/General/Query/Query': read(
    'Finds the signed-in employee with the query language.',
    (api, context) => callNamed(api.General.Query.Query, { QueryValue: employeeQuery(context), PageSize: 1 })
  ),
  '/General/Query/QueryBoundaries': write(
    'Reads back a tagged boundary.',
    (api, context) => withBoundary(api, context, boundaryId => callNamed(api.General.Query.QueryBoundaries, { BoundaryIds: [boundaryId] }))
  ),
  '/General/Query/QueryBoundaryIdNames': write(
    'Lists boundary IDs and names in the user\'s domain while a tagged boundary exists. Filtering by BoundaryIds makes the sandbox answer HTTP 500, so the scenario filters by DomainId.',
    (api, context) => withBoundary(api, context, () => callNamed(api.General.Query.QueryBoundaryIdNames, { DomainId: context.session.DomainId }))
  ),
  '/General/Query/QuerySchema': read(
    'Schema for the Employee query type.',
    api => callNamed(api.General.Query.QuerySchema, { QueryType: 'Employee' })
  ),
  '/General/Query/QueryTypeInformation': read('Available query types with details.', api => api.General.Query.QueryTypeInformation()),
  '/General/Query/QueryTypes': read('Available query types.', api => api.General.Query.QueryTypes()),
  '/General/Query/RunById': readError(
    'No saved queries on the tenant; an unknown query ID is rejected.',
    api => callNamed(api.General.Query.RunById, { QueryId: MISSING_ID })
  ),
  '/General/Query/SavedQueries': read('Saved queries the user can access.', api => api.General.Query.SavedQueries()),
  '/General/Query/SearchToQuery': read(
    'An unknown search definition converts to no queries.',
    api => callNamed(api.General.Query.SearchToQuery, { SearchIds: [MISSING_ID] })
  ),
  '/General/Query/UpdateBoundary': write(
    'Renames a tagged boundary.',
    (api, context) => withBoundary(api, context, boundaryId =>
      callNamed(api.General.Query.UpdateBoundary, { Id: boundaryId, Name: context.tag + '-UPDATED' })
    )
  ),
  '/General/Query/ValidateQuery': read(
    'Validates a simple employee query.',
    (api, context) => callNamed(api.General.Query.ValidateQuery, { Query: employeeQuery(context) })
  ),
  '/General/Query/ValidateResponseDefinition': read(
    'Validates a response definition that returns one Employee field.',
    api => callNamed(api.General.Query.ValidateResponseDefinition, {
      QueryType: 'Employee',
      ResponseDefinition: { EmployeeSid: true }
    })
  )
}

const OTHER = {
  '/General/QuickSearch/QuickSearch': read(
    'Searches for the run tag, at most one result per activity type.',
    (api, context) => callNamed(api.General.QuickSearch.QuickSearch, { QuickSearchText: context.tag, MaxResults: 1 })
  ),
  '/General/ScheduleEvent/ByEmployeeSids': read(
    'Schedule events for the signed-in employee.',
    (api, context) => callNamed(api.General.ScheduleEvent.ByEmployeeSids, { EmployeeSids: [context.session.EmployeeSid] })
  ),
  '/General/ScheduleEvent/ByIds': read(
    'An unknown schedule event: an empty list.',
    api => callNamed(api.General.ScheduleEvent.ByIds, { ScheduleEventIds: [MISSING_ID] })
  ),
  '/General/ScheduleEvent/ByUserIds': read(
    'Schedule events for the signed-in user.',
    (api, context) => callNamed(api.General.ScheduleEvent.ByUserIds, { UserIds: [context.session.UserId] })
  ),
  '/General/Token/RevokeUser': write(
    'Revokes the test user\'s tokens issued over a minute ago, then signs in again. A cutoff of exactly now also revokes the new token, because of clock skew between client and server.',
    async (api, context) => {
      const revoked = await callNamed(api.General.Token.RevokeUser, { RevokeDate: Date.now() - REVOKE_CUTOFF_AGE })
      await context.reauthenticate()
      return revoked
    }
  ),
  '/General/WebHookEvent/ProcessMessages': write(
    'Scoped to an unknown message ID so no queued web hook is processed.',
    api => callNamed(api.General.WebHookEvent.ProcessMessages, { Ids: [MISSING_ID] })
  )
}

const WEATHER = {
  '/General/Weather/Add': writeError(
    'No activities exist; adding weather to an unknown work order is rejected.',
    (api, context) => callNamed(api.General.Weather.Add, { ActivityId: MISSING_ID, ActivityType: 1, Conditions: context.tag })
  ),
  '/General/Weather/Delete': write(
    'Deleting unknown weather data changes nothing.',
    api => callNamed(api.General.Weather.Delete, { WeatherId: MISSING_ID })
  ),
  '/General/Weather/GetByActivityTypeIds': read(
    'Weather for an unknown work order: an empty list.',
    api => callNamed(api.General.Weather.GetByActivityTypeIds, { ActivityIds: [MISSING_ID], ActivityType: 1 })
  ),
  '/General/Weather/GetByIds': read(
    'Unknown weather IDs: an empty list.',
    api => callNamed(api.General.Weather.GetByIds, { WeatherIds: [MISSING_ID] })
  ),
  '/General/Weather/GetByWorkOrderIds': readError(
    'Refused for an unknown work order (ErrorUnauthorized).',
    api => callNamed(api.General.Weather.GetByWorkOrderIds, { WorkOrderIds: [String(MISSING_ID)] })
  ),
  '/General/Weather/SetTemperatureScale': writeError(
    'The test user may not change weather settings, so setting Fahrenheit is refused (Status 2) and nothing changes.',
    api => callNamed(api.General.Weather.SetTemperatureScale, { TemperatureScale: 'F' })
  ),
  '/General/Weather/SetWindSpeedUnit': writeError(
    'The test user may not change weather settings, so setting MPH is refused (Status 2) and nothing changes.',
    api => callNamed(api.General.Weather.SetWindSpeedUnit, { WindSpeedUnit: 'MPH' })
  ),
  '/General/Weather/Update': writeError(
    'Updating unknown weather data is rejected.',
    (api, context) => callNamed(api.General.Weather.Update, { WeatherId: MISSING_ID, Conditions: context.tag })
  )
}

module.exports = {
  ...ACTIVITY_FIELD_VALIDATION,
  ...ACTIVITY_LINK,
  ...ACTIVITY_NOTIFICATION,
  ...APP_DATA,
  ...AUTHENTICATION,
  ...AUTHORIZATION,
  ...BATCH,
  ...COST_SUMMARY,
  ...CW_META_DATA,
  ...EURL_QUERY,
  ...HOLIDAYS,
  ...LOCALIZATION,
  ...LOS_LIFE_EXPECTANCY,
  ...LOS_MULTIPLICATION_FACTOR,
  ...LOS_OBSV_ACTIVITY_DETAIL,
  ...LOS_PLANNING_PERIOD,
  ...LOS_RELATED_SURVEY,
  ...LOS_SCENARIO,
  ...LOS_SCENARIO_DETAIL,
  ...MESSAGE_QUEUE,
  ...MOBILE_APP,
  ...OAUTH2,
  ...OUTPUT,
  ...PAVEMENT,
  ...QUERY,
  ...OTHER,
  ...WEATHER
}
