'use strict'

/**
 * Live contract scenarios for Unity Maintain & Permit operations, keyed by
 * contract path. Every operation with a snapshot in test/contracts/maintain/
 * must have an entry here; 04.maintainLiveContractTest.cjs enforces that.
 *
 * A scenario is:
 *
 *   {
 *     kind: 'read' | 'write',   // write scenarios run only with MAINTAIN_ALLOW_WRITES=true
 *     expect: 'ok' | 'error',   // 'error' checks a rejected call still matches the contract
 *     note: string,             // why the scenario calls the operation this way
 *     run: async (api, context) => response
 *   }
 *
 * `api` is maintain.API. `context` is shared by the scenarios of one run, so a
 * write scenario can create a record that later scenarios read, update, and
 * delete. Write scenarios must only touch records they created, and must tag
 * them with `context.tag` so leftovers are easy to find.
 */

const GIS_SCENARIOS = {
  '/Gis/GisIntegration/Assignments': {
    kind: 'read',
    expect: 'ok',
    note: 'Assignments for the signed-in user.',
    run: api => api.Gis.GisIntegration.Assignments()
  },
  '/Gis/MapService/Configuration': {
    kind: 'read',
    expect: 'ok',
    note: 'Configuration for the signed-in user.',
    run: api => api.Gis.MapService.Configuration()
  },
  '/Gis/MapService/Domain': {
    kind: 'read',
    expect: 'ok',
    note: 'Map services for the signed-in user\'s domain.',
    run: api => api.Gis.MapService.Domain()
  },
  '/Gis/MapService/DownloadMobileMapCache': {
    kind: 'read',
    expect: 'error',
    note: 'The sandbox has no mobile map caches, so an unknown ID checks the download route and the error response shape.',
    run: api => api.Gis.MapService.DownloadMobileMapCache(-1)
  },
  '/Gis/MapService/InitialExtent': {
    kind: 'read',
    expect: 'ok',
    note: 'Initial extent for the signed-in user (null when none is saved).',
    run: api => api.Gis.MapService.InitialExtent()
  },
  '/Gis/MapService/InspectionConfiguration': {
    kind: 'read',
    expect: 'ok',
    note: 'No InspectionId: the service answers Status 0 with an empty list and a warning.',
    run: api => api.Gis.MapService.InspectionConfiguration()
  },
  '/Gis/MapService/ServiceRequestConfiguration': {
    kind: 'read',
    expect: 'ok',
    note: 'No RequestId: the service answers Status 0 with an empty list and a warning.',
    run: api => api.Gis.MapService.ServiceRequestConfiguration()
  },
  '/Gis/MapService/User': {
    kind: 'read',
    expect: 'ok',
    note: 'Map services for the signed-in user, with every optional input left out.',
    run: api => api.Gis.MapService.User()
  },
  '/Gis/MapService/WorkOrderConfiguration': {
    kind: 'read',
    expect: 'ok',
    note: 'No WorkOrderSid: the service answers Status 0 with an empty list and a warning.',
    run: api => api.Gis.MapService.WorkOrderConfiguration()
  }
}

module.exports = {
  ...GIS_SCENARIOS
}
