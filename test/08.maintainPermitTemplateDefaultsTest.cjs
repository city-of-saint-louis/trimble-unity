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
        const response = responseFor(req.url)
        if (response.httpStatus) {
          res.writeHead(response.httpStatus, { 'Content-Type': 'text/html' })
          res.end('<html>Server Error</html>')
          return
        }
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify(response))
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

    it('rejects with an API error when the template does not exist', async function () {
      // Unity Maintain answers Pll/Case/GetDefaultItems with HTTP 500 for an unknown BusCaseId.
      overrides.defaultItems = { httpStatus: 500 }
      let rejection
      try {
        await getDefaults(999999)
      } catch (error) {
        rejection = error
      }
      expect(rejection).to.be.an('object')
      expect(rejection.Message).to.equal('API error: 500')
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

  describe('dataGroups', function () {
    const groupByCode = (result, code) => result.dataGroups.find(group => group.code === code)
    const detailByCode = (result, code) => result.dataGroups
      .flatMap(group => group.details)
      .find(detail => detail.code === code)

    it('orders groups as DataGroup lists them and details by DetailSequence', async function () {
      const result = await getDefaults()
      expect(result.dataGroups.map(group => group.code)).to.deep.equal(['PROJ', 'SITE'])
      expect(groupByCode(result, 'PROJ').details.map(detail => detail.code))
        .to.deep.equal(['DESC', 'START', 'OCC', 'WORK', 'VAL'])
      expect(groupByCode(result, 'PROJ')).to.include({ caseDataGroupId: 10, description: 'Project' })
      expect(detailByCode(result, 'DESC')).to.include({ caseDataDetailId: 101, description: 'Description', sequence: 1 })
    })

    it('maps ItemValue tokens to inputs in order', async function () {
      const result = await getDefaults()
      expect(detailByCode(result, 'OCC').inputs).to.deep.equal(['yesNo', 'comment'])
      expect(detailByCode(result, 'SEPT').inputs).to.deep.equal(['dateCount'])
      expect(detailByCode(result, 'DESC').inputs).to.deep.equal(['text'])
      expect(detailByCode(result, 'WORK').inputs).to.deep.equal(['list'])
      expect(detailByCode(result, 'VAL').inputs).to.deep.equal(['currency'])
      expect(detailByCode(result, 'START').inputs).to.deep.equal(['date'])
    })

    it('passes unknown ItemValue tokens through in lower camel case', async function () {
      fixture.dataDetails[0].ItemValue = ['MULTI_LIST_VALUE_FLAG', 'Q1_Q2_Q3_FLAG']
      const result = await getDefaults()
      expect(detailByCode(result, 'OCC').inputs).to.deep.equal(['multiListValue', 'q1Q2Q3'])
    })

    it('drops empty list values', async function () {
      const result = await getDefaults()
      expect(detailByCode(result, 'WORK').listValues).to.deep.equal(['A', 'B'])
      expect(detailByCode(result, 'DESC').listValues).to.deep.equal([])
    })

    it('reads multi-list options from MultiListValues', async function () {
      fixture.dataDetails[2].ItemValue = ['MULTI_LIST_VALUE_FLAG']
      fixture.dataDetails[2].ListValues = ['']
      fixture.dataDetails[2].MultiListValues = ['Red', '', 'Blue']
      const result = await getDefaults()
      expect(detailByCode(result, 'WORK').listValues).to.deep.equal(['Red', 'Blue'])
    })

    it('marks required from a leading asterisk or IntakeFlag', async function () {
      const result = await getDefaults()
      expect(detailByCode(result, 'DESC').required).to.equal(true)
      expect(detailByCode(result, 'VAL').required).to.equal(true)
      expect(detailByCode(result, 'START').required).to.equal(true)
      expect(detailByCode(result, 'OCC').required).to.equal(false)
      expect(detailByCode(result, 'WORK').required).to.equal(false)
    })

    it('strips the required marker from helpText', async function () {
      fixture.dataDetails[2].PAHelpQuestion = '*'
      fixture.dataDetails[5].PAHelpQuestion = '  *  '
      const result = await getDefaults()
      expect(detailByCode(result, 'VAL').helpText).to.equal('Total cost')
      expect(detailByCode(result, 'DESC').helpText).to.equal('Describe the work')
      expect(detailByCode(result, 'OCC').helpText).to.equal('Explain if yes')
      expect(detailByCode(result, 'WORK')).to.include({ helpText: null, required: true })
      expect(detailByCode(result, 'SEPT')).to.include({ helpText: null, required: true })
      expect(detailByCode(result, 'START').helpText).to.equal(null)
    })

    it('lower-cases GroupDetailFlag into selection', async function () {
      fixture.defaultItems.DataGroup.push({ CaseDataGroupId: 30, GroupCode: 'EMPTY', GroupDesc: 'No details' })
      const result = await getDefaults()
      expect(groupByCode(result, 'SITE').selection).to.equal('radio')
      expect(groupByCode(result, 'PROJ').selection).to.equal('none')
      expect(groupByCode(result, 'EMPTY')).to.deep.include({ selection: 'none', details: [] })
    })

    it('reads defaults from Default* then the plain column', async function () {
      const result = await getDefaults()
      expect(detailByCode(result, 'VAL')).to.include({ defaultRate: 2.5, defaultQuantity: 1, defaultValue: null })
      expect(detailByCode(result, 'DESC')).to.include({ defaultRate: null, defaultQuantity: null, defaultValue: null })
    })

    it('keeps a detail whose group is missing from DataGroup', async function () {
      fixture.dataDetails.push(detailRow({
        CaseDataDetailId: 901, DetailSequence: 1, DetailCode: 'LOST', DetailDesc: 'Orphaned detail',
        CaseDataGroupId: 99, GroupCode: 'ORPH', GroupDesc: 'Orphan'
      }))
      const result = await getDefaults()
      const orphanGroup = result.dataGroups[result.dataGroups.length - 1]
      expect(orphanGroup).to.include({ caseDataGroupId: 99, code: 'ORPH', description: 'Orphan' })
      expect(orphanGroup.details.map(detail => detail.code)).to.deep.equal(['LOST'])
    })

    it('keeps the source row on raw', async function () {
      const result = await getDefaults()
      expect(detailByCode(result, 'OCC').raw).to.deep.equal(fixture.dataDetails[0])
    })
  })

  describe('template fields', function () {
    it('reads case type, subtype and initial status from GetDefaultItems.Object', async function () {
      const result = await getDefaults()
      expect(result.caseType).to.deep.equal({ caseTypeId: 3, code: 'BLDG', description: 'Building' })
      expect(result.subType).to.deep.equal({ subTypeId: 4, code: 'RES', description: 'Residential' })
      expect(result.initialStatus).to.deep.equal({ caseStatusId: 1, code: 'OPEN' })
    })

    it('returns a null subType when the template has none', async function () {
      fixture.defaultItems.Object.SubTypeId = null
      const result = await getDefaults()
      expect(result.subType).to.equal(null)
    })

    it('takes busCaseCode and busCaseDesc from screens, then roles', async function () {
      const result = await getDefaults()
      expect(result.busCaseCode).to.equal('TPL')
      expect(result.busCaseDesc).to.equal('Test template')

      fixture.screens = []
      const withoutScreens = await getDefaults()
      expect(withoutScreens.busCaseCode).to.equal('TPL')
      expect(withoutScreens.busCaseDesc).to.equal(null)
    })

    it('maps fees', async function () {
      const result = await getDefaults()
      expect(result.fees).to.deep.equal([{ feeSetupId: 5, feeTypeId: 1, code: 'PLAN', description: 'Plan review' }])
    })

    it('splits role field lists and flags required roles', async function () {
      const result = await getDefaults()
      expect(result.roles).to.deep.equal([
        {
          roleId: 1,
          code: 'APPL',
          description: 'Applicant',
          sequence: 1,
          required: true,
          requiredFields: ['name', 'address'],
          visibleFields: ['name', 'address', 'city']
        },
        {
          roleId: 2,
          code: null,
          description: null,
          sequence: null,
          required: true,
          requiredFields: [],
          visibleFields: []
        }
      ])
    })

    it('marks a default role not on the required list as not required', async function () {
      fixture.requiredRoles = []
      const result = await getDefaults()
      expect(result.roles).to.have.lengthOf(1)
      expect(result.roles[0]).to.include({ code: 'APPL', required: false })
    })

    it('orders default roles by Sequence', async function () {
      fixture.roles.unshift({ RoleId: 3, RoleCode: 'OWNR', RoleDesc: 'Owner', Sequence: 2, RequiredFields: null, PAFields: null })
      const result = await getDefaults()
      expect(result.roles.map(role => role.roleId)).to.deep.equal([1, 3, 2])
      expect(result.roles[1]).to.deep.include({ requiredFields: [], visibleFields: [] })
    })

    it('trims screen names and detects the address step', async function () {
      const result = await getDefaults()
      expect(result.screens[0]).to.deep.equal({
        functionName: 'Case Address', tabPageName: 'Address', fileName: 'CUFAddress.aspx', sequence: 1
      })
      expect(result.showAddress).to.equal(true)
    })

    it('does not report an asset step', async function () {
      fixture.screens.push({ Sequence: 3, FunctionName: 'Case Asset', TabPageName: 'Asset', FileName: 'CUFAsset.aspx' })
      const result = await getDefaults()
      expect(result).to.not.have.property('showAsset')
    })

    it('shows the address step only for the Case Address screen', async function () {
      fixture.screens = [
        { Sequence: 1, FunctionName: 'Mailing Address Notes', TabPageName: 'Notes', FileName: 'Other.aspx' },
        { Sequence: 2, FunctionName: 'Case Fees', TabPageName: 'Fees', FileName: 'CUFfees.aspx' }
      ]
      const withoutAddressStep = await getDefaults()
      expect(withoutAddressStep.showAddress).to.equal(false)

      fixture.screens.push({ Sequence: 3, FunctionName: ' case address ', TabPageName: 'Address', FileName: 'CUFAddress.aspx' })
      const withAddressStep = await getDefaults()
      expect(withAddressStep.showAddress).to.equal(true)
    })

    it('resolves an empty template', async function () {
      fixture.defaultItems = { BusCaseId: 7, Object: fixture.defaultItems.Object, DataGroup: null, Fee: null }
      fixture.dataDetails = null
      fixture.roles = null
      fixture.screens = null
      fixture.requiredRoles = null
      const result = await getDefaults()
      expect(result).to.deep.include({
        busCaseCode: null,
        busCaseDesc: null,
        dataGroups: [],
        fees: [],
        roles: [],
        screens: [],
        showAddress: false
      })
    })
  })
})

/**
 * Live check against a real template. Runs only when MAINTAIN_TEMPLATE_BUS_CASE_ID
 * names a template on the configured tenant. It also shows when Trimble changes
 * or removes the undocumented Pll/BusCaseReqRole/GetByBusCaseId endpoint.
 */
describe('Maintain: permit.getTemplateDefaults (live)', function () {
  const baseUrl = process.env.MAINTAIN_HOST
  const gatewayEnabled = process.env.MAINTAIN_GATEWAY_ENABLED === 'true'
  const login = process.env.MAINTAIN_LOGIN
  const password = process.env.MAINTAIN_PASSWORD
  const busCaseId = Number(process.env.MAINTAIN_TEMPLATE_BUS_CASE_ID)

  this.timeout(60000)

  before(async function () {
    if (!baseUrl || !login || !password || !process.env.MAINTAIN_TEMPLATE_BUS_CASE_ID) {
      this.skip()
    }
    maintain.configure(baseUrl, { gatewayEnabled })
    await maintain.authenticate(login, password)
  })

  it('describes the configured template', async function () {
    const result = await maintain.permit.getTemplateDefaults(busCaseId)
    expect(result.busCaseId).to.equal(busCaseId)
    expect(result.caseType.code).to.be.a('string').and.not.be.empty
    expect(result.dataGroups).to.be.an('array')
    for (const group of result.dataGroups) {
      for (const detail of group.details) {
        expect(detail.inputs, detail.code).to.be.an('array')
        for (const input of detail.inputs) {
          expect(input, detail.code).to.be.a('string')
        }
        expect(detail.required, detail.code).to.be.a('boolean')
      }
    }
    expect(result.roles).to.be.an('array')
    for (const role of result.roles) {
      expect(role.required, String(role.roleId)).to.be.a('boolean')
    }
  })
})
