'use strict'

// Load .env before the scenarios: some read configuration when they are built.
try {
  require('dotenv').config({ quiet: true })
} catch (_) {}

const crypto = require('node:crypto')
const { expect } = require('chai')
const tu = require('../dist/index.js')
const { validate } = require('./contracts/openapiValidator.cjs')
const { loadMaintainOperations } = require('./contracts/maintainContracts.cjs')
const scenarios = require('./contracts/maintainLiveScenarios.cjs')

/**
 * Live contract suites for Unity Maintain & Permit.
 *
 * Each operation with a snapshot in test/contracts/maintain/ runs its scenario
 * from test/contracts/maintainLiveScenarios.cjs against a real tenant, and its
 * response is checked against the snapshot's response schema.
 *
 * Read scenarios run when MAINTAIN_HOST, MAINTAIN_LOGIN and MAINTAIN_PASSWORD
 * are set. Write scenarios also need MAINTAIN_ALLOW_WRITES=true; use a
 * non-production tenant only.
 */

const maintain = tu.maintain
const operations = loadMaintainOperations()
const LIVE_TIMEOUT = 60000

function isServiceResponse (value) {
  return value !== null && typeof value === 'object' && typeof value.Status === 'number'
}

/** Run a scenario and return the service response, whether it resolved or rejected. */
async function runScenario (scenario, context) {
  try {
    return { resolved: true, response: await scenario.run(maintain.API, context) }
  } catch (error) {
    if (!isServiceResponse(error?.Response)) {
      throw error
    }
    return { resolved: false, response: error.Response }
  }
}

describe('Maintain & Permit: OpenAPI contracts (live)', function () {
  describe('scenario coverage', function () {
    it('every contract operation has a live scenario', function () {
      const missing = operations.map(operation => operation.path).filter(path => !scenarios[path])
      expect(missing).to.deep.equal([])
    })

    it('every live scenario belongs to a contract operation', function () {
      const contractPaths = new Set(operations.map(operation => operation.path))
      const orphaned = Object.keys(scenarios).filter(path => !contractPaths.has(path))
      expect(orphaned).to.deep.equal([])
    })

    it('every live scenario declares kind, expect, note and run', function () {
      for (const [path, scenario] of Object.entries(scenarios)) {
        expect(scenario.kind, path).to.be.oneOf(['read', 'write'])
        expect(scenario.expect, path).to.be.oneOf(['ok', 'error'])
        expect(scenario.note, path).to.be.a('string').and.not.be.empty
        if ('known' in scenario) {
          expect(scenario.known, path).to.be.a('string').and.not.be.empty
        }
        if ('deviations' in scenario) {
          expect(scenario.deviations, path).to.be.an('array').that.is.not.empty
          for (const pattern of scenario.deviations) {
            expect(pattern, path).to.be.instanceOf(RegExp)
          }
        }
        expect(scenario.run, path).to.be.a('function')
      }
    })
  })

  describe('tenant', function () {
    const baseUrl = process.env.MAINTAIN_HOST
    const login = process.env.MAINTAIN_LOGIN
    const password = process.env.MAINTAIN_PASSWORD
    const gatewayEnabled = process.env.MAINTAIN_GATEWAY_ENABLED === 'true'
    const allowWrites = process.env.MAINTAIN_ALLOW_WRITES === 'true'
    const context = {
      tag: `TU-CONTRACT-${crypto.randomBytes(3).toString('hex').toUpperCase()}`,
      credentials: { LoginName: login, Password: password },
      reauthenticate: () => maintain.authenticate(login, password)
    }

    this.timeout(LIVE_TIMEOUT)

    before(async function () {
      if (!baseUrl || !login || !password) {
        this.skip()
      }
      maintain.configure(baseUrl, { gatewayEnabled })
      await maintain.authenticate(login, password)
      const sessionContext = await maintain.API.General.Authentication.SessionContext()
      context.session = sessionContext.Value
    })

    for (const operation of operations) {
      const scenario = scenarios[operation.path]
      if (!scenario) {
        continue
      }

      if (scenario.known) {
        it(`${operation.path}: known service defect: ${scenario.known}`)
        continue
      }

      it(`${operation.path} (${scenario.kind}, expects ${scenario.expect})`, async function () {
        if (scenario.kind === 'write' && !allowWrites) {
          this.skip()
        }

        const { resolved, response } = await runScenario(scenario, context)
        expect(resolved, `resolved: ${JSON.stringify(response).slice(0, 300)}`).to.equal(scenario.expect === 'ok')
        if (scenario.expect === 'ok') {
          expect(response.Status).to.equal(0)
        } else {
          expect(response.Status).to.not.equal(0)
        }
        const deviations = scenario.deviations ?? []
        const schemaErrors = validate(operation.responseSchema, response, operation.document)
        const unexpectedErrors = schemaErrors.filter(error => !deviations.some(pattern => pattern.test(error)))
        expect(unexpectedErrors, 'response does not match the contract').to.deep.equal([])
        for (const pattern of deviations) {
          expect(schemaErrors.some(error => pattern.test(error)), `documented deviation ${pattern} no longer occurs`).to.equal(true)
        }
      })
    }
  })
})
