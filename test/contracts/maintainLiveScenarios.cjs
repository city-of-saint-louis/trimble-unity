'use strict'

/**
 * Live contract scenarios for Unity Maintain & Permit operations, keyed by
 * contract path. Every operation with a snapshot in test/contracts/maintain/
 * must have an entry; 04.maintainLiveContractTest.cjs enforces that.
 *
 * Scenarios live in test/contracts/liveScenarios/, one file per area. A scenario is:
 *
 *   {
 *     kind: 'read' | 'write',   // write scenarios run only with MAINTAIN_ALLOW_WRITES=true
 *     expect: 'ok' | 'error',   // 'error' checks a rejected call still matches the contract
 *     note: string,             // why the scenario calls the operation this way
 *     known?: string,           // a known service defect; the test is reported as pending
 *     deviations?: RegExp[],    // contract mismatches the live service is known to produce;
 *                               // any other mismatch fails, and so does a listed one that stops occurring
 *     run: async (api, context) => response
 *   }
 *
 * `api` is maintain.API. `context` carries:
 *   - tag: a unique `TU-CONTRACT-…` marker for records the run creates,
 *   - session: the signed-in user's General/Authentication/SessionContext value,
 *   - credentials: { LoginName, Password } for authentication scenarios,
 *   - reauthenticate(): signs in again, for scenarios that revoke the token.
 *
 * Write scenarios must only touch records they create, and must delete them
 * before returning, even when the call under test fails.
 */

module.exports = {
  ...require('./liveScenarios/gis.cjs'),
  ...require('./liveScenarios/general.cjs'),
  ...require('./liveScenarios/pll.cjs'),
  ...require('./liveScenarios/ams.cjs')
}
