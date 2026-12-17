'use strict'

const http = require('node:http')
const { expect } = require('chai')
const tu = require('../dist/index.js')

try {
  require('dotenv').config({ quiet: true })
} catch (_) {}

/**
 * Tests for tu.maintain.permit.getTemplateDefaults(busCaseId).
 *
 * The offline suites run the built package against a local HTTP server that
 * answers each Pll request from a fixture keyed by its path. Fixture values are
 * synthetic; real tenant responses carry user logins and must not be copied here.
 */

const maintain = tu.maintain
const OK = { Status: 0, Message: null, ErrorMessages: [], WarningMessages: [], SuccessMessages: [] }
const envelope = value => ({ ...OK, Value: value })

const PATHS = {
  defaultItems: 'Pll/Case/GetDefaultItems',
  dataDetails: 'Pll/CaseDataGroup/GetWIPDefaultItemsForXml',
  roles: 'Pll/DefaultRole/Search',
  screens: 'Pll/ScreenFlow/GetPAControlsByBusCaseId',
  requiredRoles: 'Pll/BusCaseReqRole/GetByBusCaseId'
}

/** A detail row as GetWIPDefaultItemsForXml returns it; only the fields the method reads. */
const detailRow = fields => ({
  CaseDataGroupId: 10,
  GroupCode: 'PROJ',
  GroupDesc: 'Project',
  GroupDetailFlag: 'NONE',
  IntakeFlag: 'N',
  PAHelpQuestion: null,
  ItemValue: ['TEXT_FLAG'],
  ListValues: [''],
  DefaultRate: null,
  DefaultQuantity: null,
  DefaultValue: null,
  Rate: null,
  Quantity: null,
  Value: null,
  DateCountFlag: null,
  ...fields
})

/** A synthetic template: two groups, six details, one fee, one role, two screens. */
function templateFixture () {
  return {
    defaultItems: {
      BusCaseId: 7,
      Object: {
        CaseTypeId: 3,
        CaseType: 'BLDG',
        CaseTypeDesc: 'Building',
        SubTypeId: 4,
        SubType: 'RES',
        SubTypeDesc: 'Residential',
        CaseStatusId: 1,
        StatusCode: 'OPEN',
        BusCaseCode: null,
        BusCaseDesc: null
      },
      DataGroup: [
        { CaseDataGroupId: 10, GroupCode: 'PROJ', GroupDesc: 'Project' },
        { CaseDataGroupId: 20, GroupCode: 'SITE', GroupDesc: 'Site' }
      ],
      Fee: [{ FeeSetupId: 5, FeeTypeId: 1, FeeCode: 'PLAN', FeeDesc: 'Plan review' }],
      People: null,
      Deposit: null,
      Conditions: null,
      Flags: null,
      Tasks: null
    },
    dataDetails: [
      detailRow({
        CaseDataDetailId: 104, DetailSequence: 4, DetailCode: 'OCC', DetailDesc: 'Occupied?',
        ItemValue: ['YES_NO_FLAG', 'COMMENT_FLAG'], PAHelpQuestion: 'Explain if yes'
      }),
      detailRow({
        CaseDataDetailId: 101, DetailSequence: 1, DetailCode: 'DESC', DetailDesc: 'Description',
        PAHelpQuestion: '*Describe the work'
      }),
      detailRow({
        CaseDataDetailId: 105, DetailSequence: 5, DetailCode: 'WORK', DetailDesc: 'Type of work',
        ItemValue: ['LIST_VALUE_FLAG'], ListValues: ['A', 'B', '']
      }),
      detailRow({
        CaseDataDetailId: 106, DetailSequence: 6, DetailCode: 'VAL', DetailDesc: 'Valuation',
        ItemValue: ['CURRENCY_FLAG'], Rate: 2.5, DefaultQuantity: 1, PAHelpQuestion: '* Total cost'
      }),
      detailRow({
        CaseDataDetailId: 103, DetailSequence: 3, DetailCode: 'START', DetailDesc: 'Start date',
        ItemValue: ['DATE_FLAG'], IntakeFlag: 'Y'
      }),
      detailRow({
        CaseDataDetailId: 201, DetailSequence: 1, DetailCode: 'SEPT', DetailDesc: 'Septic',
        CaseDataGroupId: 20, GroupCode: 'SITE', GroupDesc: 'Site', GroupDetailFlag: 'RADIO',
        ItemValue: ['DATE_COUNT_FLAG'], DateCountFlag: null
      })
    ],
    roles: [{
      RoleId: 1, RoleCode: 'APPL', RoleDesc: 'Applicant', Sequence: 1, BusCaseCode: 'TPL',
      RequiredFields: 'name|address', PAFields: 'name|address|city'
    }],
    screens: [
      { Sequence: 1, FunctionName: 'Case Address', TabPageName: ' Address', FileName: 'CUFAddress.aspx', BusCaseCode: 'TPL', BusCaseDesc: 'Test template' },
      { Sequence: 2, FunctionName: 'Case Fees', TabPageName: 'Fees', FileName: 'CUFfees.aspx', BusCaseCode: 'TPL', BusCaseDesc: 'Test template' }
    ],
    requiredRoles: [{ RoleId: 1 }, { RoleId: 2 }]
  }
}

describe('Maintain: permit.getTemplateDefaults (offline)', function () {
  let server
  let savedHost
  let requests
  let fixture
  let overrides

  /** Responses keyed by path; `overrides` replaces whole envelopes for a path. */
  const responseFor = path => {
    const key = Object.keys(PATHS).find(name => path.endsWith(PATHS[name]))
    if (!key) {
      return { Status: 1, Message: `Unexpected path ${path}`, ErrorMessages: [] }
    }
    if (overrides[key]) {
      return overrides[key]
    }
    return envelope(fixture[key])
  }

  before(function (done) {
    savedHost = maintain.getBaseUrl()
    server = http.createServer((req, res) => {
      let body = ''
      req.on('data', chunk => { body += chunk })
      req.on('end', () => {
        const form = new URLSearchParams(body)
        const data = form.has('data') ? JSON.parse(form.get('data')) : undefined
        requests.push({ path: req.url, data })
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify(responseFor(req.url)))
      })
    })
    server.listen(0, '127.0.0.1', () => {
      maintain.configure(`http://127.0.0.1:${server.address().port}/v1/TENANT`, { gatewayEnabled: true })
      maintain.setToken('contract-test-token')
      done()
    })
  })

  after(function (done) {
    maintain.setToken('')
    if (savedHost) {
      maintain.configure(savedHost)
    }
    server.close(done)
  })

  beforeEach(function () {
    requests = []
    fixture = templateFixture()
    overrides = {}
    maintain.setToken('contract-test-token')
  })

  const getDefaults = (busCaseId = 7) => maintain.permit.getTemplateDefaults(busCaseId)

  describe('requests', function () {
    it('posts the five requests with the BusCaseId', async function () {
      await getDefaults(7)
      const bodyFor = path => requests.find(request => request.path.endsWith(path)).data
      expect(requests).to.have.lengthOf(5)
      for (const path of Object.values(PATHS)) {
        expect(requests.some(request => request.path.endsWith(path)), path).to.equal(true)
      }
      expect(bodyFor(PATHS.dataDetails)).to.deep.equal({ BusCaseId: 7, CaObjectId: 0 })
      for (const path of [PATHS.defaultItems, PATHS.roles, PATHS.screens, PATHS.requiredRoles]) {
        expect(bodyFor(path), path).to.deep.equal({ BusCaseId: 7 })
      }
    })

    it('keeps each response Value on raw', async function () {
      const result = await getDefaults(7)
      expect(result.busCaseId).to.equal(7)
      expect(result.raw.dataDetails).to.deep.equal(fixture.dataDetails)
      expect(result.raw.defaultItems).to.deep.equal(fixture.defaultItems)
      expect(result.raw.roles).to.deep.equal(fixture.roles)
      expect(result.raw.screens).to.deep.equal(fixture.screens)
      expect(result.raw.requiredRoles).to.deep.equal(fixture.requiredRoles)
    })

    it('rejects with the service error when one request fails', async function () {
      overrides.screens = { Status: 1, Message: 'NoViewPermission', ErrorMessages: [] }
      let rejection
      try {
        await getDefaults(7)
      } catch (error) {
        rejection = error
      }
      expect(rejection).to.be.an('object')
      expect(rejection.Message).to.equal('NoViewPermission')
    })

    it('rejects a non-positive-integer id without sending', async function () {
      for (const badId of [0, -1, 1.5, '1', NaN]) {
        let rejection
        try {
          await getDefaults(badId)
        } catch (error) {
          rejection = error
        }
        expect(rejection, String(badId)).to.be.instanceOf(TypeError)
        expect(rejection.message, String(badId)).to.equal('busCaseId must be a positive integer.')
      }
      expect(requests).to.have.lengthOf(0)
    })
  })
})
