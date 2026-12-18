'use strict'

const fs = require('node:fs/promises')
const http = require('node:http')
const os = require('node:os')
const path = require('node:path')
const { expect } = require('chai')
const tu = require('../dist/index.js')

try {
  require('dotenv').config({ quiet: true })
} catch (_) {}

/**
 * Tests for tu.maintain.permit.submitCase and its transport.
 *
 * The suite runs the built package against a local HTTP server. Responses are
 * keyed by request path; every request is captured, multipart bodies included.
 * All data is synthetic.
 */

const maintain = tu.maintain
const OK = { Status: 0, Message: null, ErrorMessages: [], WarningMessages: [], SuccessMessages: [] }
const envelope = value => ({ ...OK, Value: value })

describe('09 maintain permit submitCase', function () {
  let server
  let savedHost
  let requests
  let responses
  let hangPaths
  let cacheDir
  const openSockets = new Set()

  /** The response for a path: an envelope, `{ httpStatus }` for a raw HTTP error, or a function of the captured request returning either. */
  const responseFor = requestPath => {
    const key = Object.keys(responses).find(pathKey => requestPath.endsWith(pathKey))
    if (!key) {
      return { Status: 1, Message: `Unexpected path ${requestPath}`, ErrorMessages: [] }
    }
    return responses[key]
  }

  before(function (done) {
    savedHost = maintain.getBaseUrl()
    server = http.createServer((req, res) => {
      const chunks = []
      req.on('data', chunk => chunks.push(chunk))
      req.on('end', async () => {
        const rawBody = Buffer.concat(chunks).toString('latin1')
        const contentType = req.headers['content-type'] ?? ''
        const captured = { path: req.url, headers: req.headers, rawBody }
        if (contentType.startsWith('application/x-www-form-urlencoded')) {
          const form = new URLSearchParams(rawBody)
          captured.data = form.has('data') ? JSON.parse(form.get('data')) : undefined
        }
        requests.push(captured)
        if (hangPaths.some(hangPath => req.url.endsWith(hangPath))) {
          return
        }
        let response = responseFor(req.url)
        if (typeof response === 'function') {
          response = await response(captured)
        }
        if (response.httpStatus) {
          res.writeHead(response.httpStatus, { 'Content-Type': 'text/html' })
          res.end('<html>Server Error</html>')
          return
        }
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify(response))
      })
    })
    server.on('connection', socket => {
      openSockets.add(socket)
      socket.on('close', () => openSockets.delete(socket))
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
    // Hung requests keep sockets open; destroy them so close() can finish.
    for (const socket of openSockets) {
      socket.destroy()
    }
    server.close(done)
  })

  beforeEach(async function () {
    requests = []
    responses = {}
    hangPaths = []
    maintain.setToken('contract-test-token')
    cacheDir = await fs.mkdtemp(path.join(os.tmpdir(), 'tu-submit-'))
  })

  afterEach(async function () {
    await fs.rm(cacheDir, { recursive: true, force: true })
  })

  describe('transport', function () {
    it('sends multipart with the file part before the data part', async function () {
      responses['Pll/Upload'] = envelope({ CaRelDocId: 5 })
      const form = new FormData()
      form.append('file', new Blob(['%PDF-synthetic']), 'a.pdf')
      form.append('data', JSON.stringify({ CaObjectId: 7, DocName: 'a.pdf', LocationType: '' }))

      const result = await maintain.runUploadRequest('Pll/Upload', form)

      expect(result.Value.CaRelDocId).to.equal(5)
      const { rawBody, headers } = requests[0]
      expect(headers['content-type']).to.match(/^multipart\/form-data; boundary=/)
      expect(headers.authorization).to.equal('bearer contract-test-token')
      const filePartIndex = rawBody.indexOf('name="file"; filename="a.pdf"')
      const dataPartIndex = rawBody.indexOf('name="data"')
      expect(filePartIndex).to.be.greaterThan(-1)
      expect(dataPartIndex).to.be.greaterThan(filePartIndex)
      expect(rawBody).to.include('{"CaObjectId":7,"DocName":"a.pdf","LocationType":""}')
    })

    it('rejects an upload with the body when Status is not 0', async function () {
      responses['Pll/Upload'] = { Status: 1, Message: 'Upload refused', ErrorMessages: [] }
      const form = new FormData()
      form.append('file', new Blob(['x']), 'a.pdf')

      let rejection
      try {
        await maintain.runUploadRequest('Pll/Upload', form)
      } catch (error) {
        rejection = error
      }

      expect(rejection.Status).to.equal(1)
      expect(rejection.Message).to.equal('Upload refused')
    })

    it('rejects with TUError 7 when a request outlives its timeoutMs', async function () {
      hangPaths.push('Pll/Any')

      let rejection
      try {
        await maintain.runRequest('Pll/Any', {}, { timeoutMs: 200 })
      } catch (error) {
        rejection = error
      }

      expect(rejection.Code).to.equal(7)
    })
  })

  describe('Maintain: permit.submitCase (offline)', function () {
    const CREATE_PATH = 'Pll/Case/CreateFromIntake'
    const ADD_PATH = 'Pll/CaseRelDocs/Add'
    const UPDATE_PATH = 'Pll/CaseRelDocs/Update'

    /** CaseRelDocs/Add answers with a files list rather than a Value. */
    const uploadReply = reldocsId => ({ ...OK, files: [{ name: 'plan.pdf', size: 14, reldocsId }] })

    /** A detail row as GetWIPDefaultItemsForXml returns it; only the fields the SDK reads. */
    const detailRow = fields => ({
      CaseDataGroupId: 10,
      GroupCode: 'PROJ',
      GroupDesc: 'Project',
      GroupDetailFlag: 'NONE',
      IntakeFlag: 'N',
      PAHelpQuestion: null,
      ItemValue: ['TEXT_FLAG'],
      ListValues: [''],
      ...fields
    })

    /** The synthetic template: PROJ group, radio SITE group, APPL role, address step, one required label. */
    function installTemplate (overrides = {}) {
      const roleFields = overrides.requiredFields ?? 'name|email'
      responses['Pll/Case/GetDefaultItems'] = envelope({
        BusCaseId: 7,
        Object: { CaseTypeId: 3, CaseType: 'BLDG', SubTypeId: 4, SubType: 'RES', CaseStatusId: 1, StatusCode: 'OPEN' },
        DataGroup: [
          { CaseDataGroupId: 10, GroupCode: 'PROJ', GroupDesc: 'Project' },
          { CaseDataGroupId: 20, GroupCode: 'SITE', GroupDesc: 'Site' }
        ],
        Fee: []
      })
      responses['Pll/CaseDataGroup/GetWIPDefaultItemsForXml'] = envelope([
        detailRow({ CaseDataDetailId: 101, DetailSequence: 1, DetailCode: 'DESC', DetailDesc: 'Description', PAHelpQuestion: '*Describe the work' }),
        detailRow({ CaseDataDetailId: 102, DetailSequence: 2, DetailCode: 'SQFT', DetailDesc: 'Square feet', ItemValue: ['NUMBER_FLAG'] }),
        detailRow({ CaseDataDetailId: 103, DetailSequence: 3, DetailCode: 'OCC', DetailDesc: 'Occupied?', ItemValue: ['YES_NO_FLAG', 'COMMENT_FLAG'] }),
        detailRow({ CaseDataDetailId: 104, DetailSequence: 4, DetailCode: 'WORK', DetailDesc: 'Type of work', ItemValue: ['LIST_VALUE_FLAG'], ListValues: ['A', 'B', ''] }),
        detailRow({ CaseDataDetailId: 201, DetailSequence: 1, DetailCode: 'S1', DetailDesc: 'Site one', CaseDataGroupId: 20, GroupCode: 'SITE', GroupDesc: 'Site', GroupDetailFlag: 'RADIO' }),
        detailRow({ CaseDataDetailId: 202, DetailSequence: 2, DetailCode: 'S2', DetailDesc: 'Site two', CaseDataGroupId: 20, GroupCode: 'SITE', GroupDesc: 'Site', GroupDetailFlag: 'RADIO' })
      ])
      responses['Pll/DefaultRole/Search'] = envelope([
        { RoleId: 1, RoleCode: 'APPL', RoleDesc: 'Applicant', Sequence: 1, RequiredFields: roleFields, PAFields: 'name|email' }
      ])
      responses['Pll/ScreenFlow/GetPAControlsByBusCaseId'] = envelope([
        { Sequence: 1, FunctionName: overrides.addressScreen ?? 'Case Address', TabPageName: 'Address', FileName: 'a.aspx' }
      ])
      responses['Pll/BusCaseReqRole/GetByBusCaseId'] = envelope([{ RoleId: 1 }])
      responses['Pll/BusCaseDocLabel/GetByBusCaseId'] = envelope([
        { LabelId: 1, LabelText: 'Site Plan', RequiredFlag: 'Y' },
        { LabelId: 2, LabelText: 'Photos', RequiredFlag: 'N' }
      ])
      responses['Ams/Designer/GlobalPreference'] = envelope('pdf|txt')
    }

    /** A submission that passes every rule; tests change one thing at a time. */
    const validSubmission = (changes = {}) => ({
      busCaseId: 7,
      caseName: 'TU-SPIKE offline',
      addresses: [{ streetNumber: '1', streetName: 'MAIN' }],
      people: [{ role: 'APPL', name: 'Pat Example', email: 'pat@example.com' }],
      dataDetails: { DESC: 'Build a deck' },
      documents: [{ label: 'Site Plan', fileName: 'plan.pdf', content: Buffer.from('%PDF-synthetic') }],
      ...changes
    })

    const submit = (changes, options = {}) =>
      maintain.permit.submitCase(validSubmission(changes), { cacheDir, ...options })

    const createCalls = () => requests.filter(captured => captured.path.endsWith(CREATE_PATH)).length

    const rejectionOf = async promise => {
      try {
        await promise
      } catch (error) {
        return error
      }
      return null
    }

    const ADDRESS_READ_PATH = 'Pll/CaseAddress/ByCaObjectId'
    const PEOPLE_READ_PATH = 'Pll/CasePeople/ByCaObjectId'
    const DOCS_READ_PATH = 'Pll/CaseRelDocs/ByCaObjectId'
    const DETAIL_READ_PATH = 'Pll/CaseDataDetail/SearchObject'

    const lastCreateBody = () => requests.filter(captured => captured.path.endsWith(CREATE_PATH)).pop()?.data ?? {}

    /** Default read-back fixtures: Permit answers with exactly what was sent and uploaded. */
    function installReadBack () {
      responses[ADDRESS_READ_PATH] = () => envelope(lastCreateBody().CaseAddresses ?? [])
      responses[PEOPLE_READ_PATH] = () => envelope(lastCreateBody().CasePeoples ?? [])
      responses[DETAIL_READ_PATH] = () =>
        envelope((lastCreateBody().CaseDataDetails ?? []).map(row => ({ ...row, CaObjectId: 42 })))
      responses[DOCS_READ_PATH] = () => {
        const labelled = new Map()
        for (const captured of requests.filter(item => item.path.endsWith(UPDATE_PATH))) {
          labelled.set(String(captured.data.CaRelDocId), captured.data.LabelText)
        }
        const files = [...labelled].map(([reldocsId, LabelText]) => ({ reldocsId, name: 'x', size: 0, LabelText }))
        return { ...OK, files }
      }
    }

    beforeEach(function () {
      installTemplate()
      responses[CREATE_PATH] = envelope({ CaObjectId: 42, CaseNumber: '000042' })
      responses[ADD_PATH] = uploadReply(7)
      responses[UPDATE_PATH] = envelope(null)
      installReadBack()
    })

    describe('arguments and cache', function () {
      it('rejects without an absolute cacheDir and sends nothing', async function () {
        for (const badDir of [undefined, 'relative/dir']) {
          const rejection = await rejectionOf(maintain.permit.submitCase(validSubmission(), { cacheDir: badDir }))
          expect(rejection).to.be.instanceOf(TypeError)
        }
        expect(requests).to.have.length(0)
        expect(await fs.readdir(cacheDir)).to.deep.equal([])
      })

      it('rejects a busCaseId that is not a positive integer', async function () {
        const rejection = await rejectionOf(submit({ busCaseId: 0 }))
        expect(rejection).to.be.instanceOf(TypeError)
        expect(requests).to.have.length(0)
      })

      it('rejects a submissionId that could leave the cache', async function () {
        for (const submissionId of ['../x', 'a/b', '.hidden', 'x'.repeat(101)]) {
          const rejection = await rejectionOf(submit({}, { submissionId }))
          expect(rejection, submissionId).to.be.instanceOf(TypeError)
        }
        expect(requests).to.have.length(0)
        expect(await fs.readdir(cacheDir)).to.deep.equal([])
      })

      it('rejects a submissionId ending in "." or naming a Windows reserved device', async function () {
        for (const submissionId of ['form.', 'form-1..', 'CON', 'con', 'Aux', 'nul.txt', 'PRN.log', 'COM1', 'lpt9.json']) {
          const rejection = await rejectionOf(submit({}, { submissionId }))
          expect(rejection, submissionId).to.be.instanceOf(TypeError)
        }
        expect(requests).to.have.length(0)
        expect(await fs.readdir(cacheDir)).to.deep.equal([])

        const allowed = await submit({}, { submissionId: 'com10.console' })
        expect(allowed.status).to.equal('complete')
      })

      it('rejects a createTimeoutMs outside 1000 to 840000 whole milliseconds before writing anything', async function () {
        for (const createTimeoutMs of [0, 999, 1e9, 840001, 1.5, '5000', NaN, Infinity, null]) {
          const rejection = await rejectionOf(submit({}, { submissionId: 'bad-timeout', createTimeoutMs }))
          expect(rejection, String(createTimeoutMs)).to.be.instanceOf(TypeError)
        }
        expect(requests).to.have.length(0)
        expect(await fs.readdir(cacheDir)).to.deep.equal([])

        for (const createTimeoutMs of [1000, 840000]) {
          const result = await submit({}, { submissionId: `timeout-${createTimeoutMs}`, createTimeoutMs })
          expect(result.status, String(createTimeoutMs)).to.equal('complete')
        }
      })

      it('rejects list elements that are not objects before writing anything', async function () {
        const badLists = [
          { people: [null] },
          { people: ['Pat Example'] },
          { addresses: [null] },
          { addresses: [[]] },
          { documents: [null] },
          { documents: [[]] }
        ]
        for (const changes of badLists) {
          const rejection = await rejectionOf(submit(changes, { submissionId: 'bad-element' }))
          expect(rejection, JSON.stringify(changes)).to.be.instanceOf(TypeError)
        }
        expect(requests).to.have.length(0)
        expect(await fs.readdir(cacheDir)).to.deep.equal([])
      })

      it('rejects a document with neither content nor path', async function () {
        const rejection = await rejectionOf(submit({ documents: [{ label: 'Site Plan', fileName: 'plan.pdf' }] }))
        expect(rejection).to.be.instanceOf(TypeError)
        expect(requests).to.have.length(0)
      })

      it('rejects an unreadable document path before writing anything to the cache', async function () {
        const missing = path.join(cacheDir, 'no-such-file.pdf')
        const directory = path.join(cacheDir, 'a-directory')
        await fs.mkdir(directory)
        const before = (await fs.readdir(cacheDir)).sort()

        for (const badPath of [missing, directory]) {
          const documents = [{ label: 'Site Plan', fileName: 'plan.pdf', path: badPath }]
          const rejection = await rejectionOf(submit({ documents }, { submissionId: 'bad-path' }))
          expect(rejection, badPath).to.be.instanceOf(TypeError)
        }

        expect((await fs.readdir(cacheDir)).sort()).to.deep.equal(before)
        expect(requests).to.have.length(0)
      })

      it('writes submission.json, files and status.json under YYYY-MM/DD/<id>', async function () {
        const result = await submit({}, { submissionId: 'form-1' })

        const now = new Date().toISOString()
        const folder = path.join(cacheDir, now.slice(0, 7), now.slice(8, 10), 'form-1')
        const savedSubmission = JSON.parse(await fs.readFile(path.join(folder, 'submission.json'), 'utf8'))
        expect(savedSubmission.caseName).to.equal('TU-SPIKE offline')
        expect(savedSubmission.documents[0]).to.not.have.property('content')
        expect(savedSubmission.documents[0].fileName).to.equal('plan.pdf')
        const savedFile = await fs.readFile(path.join(folder, 'files', '0-plan.pdf'))
        expect(savedFile.equals(Buffer.from('%PDF-synthetic'))).to.equal(true)
        const status = JSON.parse(await fs.readFile(path.join(folder, 'status.json'), 'utf8'))
        expect(status).to.include({ submissionId: 'form-1', attempts: 1, caObjectId: 42 })
        expect(status.documents[0]).to.include({ labelText: 'Site Plan', cachedFile: 'files/0-plan.pdf', uploadState: 'ok' })
        expect(result.submissionId).to.equal('form-1')
        const lockExists = await fs.access(path.join(folder, 'lock')).then(() => true, () => false)
        expect(lockExists).to.equal(false)
      })

      it('ends a submission that passes validation as complete once the case is created', async function () {
        const result = await submit()

        expect(result.status).to.equal('complete')
        expect(result.sections.validation.ok).to.equal(true)
        expect(createCalls()).to.equal(1)
      })

      it('rejects a second submission with the same submissionId', async function () {
        await submit({}, { submissionId: 'dup' })

        const rejection = await rejectionOf(submit({}, { submissionId: 'dup' }))

        expect(rejection.Message).to.match(/^SUBMISSION_EXISTS/)
      })

      it('copies a document given by path into the cache', async function () {
        const sourceFile = path.join(cacheDir, 'source.txt')
        await fs.writeFile(sourceFile, 'synthetic notes')

        await submit({ documents: [{ label: 'Site Plan', fileName: 'notes.txt', path: sourceFile }] }, { submissionId: 'by-path' })

        const now = new Date().toISOString()
        const cached = path.join(cacheDir, now.slice(0, 7), now.slice(8, 10), 'by-path', 'files', '0-notes.txt')
        expect(await fs.readFile(cached, 'utf8')).to.equal('synthetic notes')
      })

      it('reduces a document file name to a safe base name', async function () {
        await submit({ documents: [{ label: 'Site Plan', fileName: '../../evil.pdf', content: Buffer.from('x') }] }, { submissionId: 'evil' })

        const now = new Date().toISOString()
        const folder = path.join(cacheDir, now.slice(0, 7), now.slice(8, 10), 'evil')
        expect(await fs.readdir(path.join(folder, 'files'))).to.deep.equal(['0-evil.pdf'])
        const outside = await fs.readdir(cacheDir)
        expect(outside).to.have.length(1)
      })
    })

    describe('validation', function () {
      /** Submits and expects an invalid result carrying an issue that matches `expected`. */
      async function expectInvalid (changes, expected) {
        const result = await submit(changes)
        expect(result.status).to.equal('invalid')
        const found = result.issues.find(item => item.code === expected.code && item.field === expected.field && item.index === expected.index)
        expect(found, JSON.stringify(result.issues)).to.not.equal(undefined)
        expect(found).to.include({ section: 'validation', severity: 'error', ...expected })
        expect(createCalls()).to.equal(0)
        return result
      }

      it('reports REQUIRED_DETAIL_MISSING when a required detail has no value', async function () {
        await expectInvalid({ dataDetails: {} }, { code: 'REQUIRED_DETAIL_MISSING', dataSet: 'dataDetails', field: 'DESC' })
      })

      it('reports UNKNOWN_DETAIL for a detail code the template lacks', async function () {
        await expectInvalid({ dataDetails: { DESC: 'x', NOPE: 'y' } }, { code: 'UNKNOWN_DETAIL', dataSet: 'dataDetails', field: 'NOPE' })
      })

      it('reports INVALID_DETAIL_VALUE for values of the wrong shape', async function () {
        const cases = [
          [{ DESC: 'x', SQFT: 'big' }, 'SQFT'],
          [{ DESC: 'x', OCC: { yesNo: 'yes' } }, 'OCC'],
          [{ DESC: 'x', WORK: 'C' }, 'WORK'],
          [{ DESC: 'x', OCC: true }, 'OCC']
        ]
        for (const [dataDetails, field] of cases) {
          requests.length = 0
          await expectInvalid({ dataDetails }, { code: 'INVALID_DETAIL_VALUE', dataSet: 'dataDetails', field })
        }
      })

      it('names the input in an INVALID_DETAIL_VALUE message', async function () {
        const result = await expectInvalid({ dataDetails: { DESC: 'x', OCC: { yesNo: 'yes' } } }, { code: 'INVALID_DETAIL_VALUE', field: 'OCC' })
        expect(result.issues.find(item => item.code === 'INVALID_DETAIL_VALUE').message).to.include('"yesNo"')
      })

      it('accepts well-formed values for every input type', async function () {
        const result = await submit({
          dataDetails: { DESC: 'x', SQFT: 240, OCC: { yesNo: 'N', comment: 'vacant' }, WORK: 'A' }
        })
        expect(result.status).to.equal('complete')
        expect(result.issues).to.deep.equal([])
      })

      it('reports RADIO_GROUP_MULTIPLE when two details of a radio group have values', async function () {
        await expectInvalid({ dataDetails: { DESC: 'x', S1: 'a', S2: 'b' } }, { code: 'RADIO_GROUP_MULTIPLE', dataSet: 'dataDetails', field: 'SITE' })
      })

      it('reports REQUIRED_DOCUMENT_MISSING when a required label has no document', async function () {
        await expectInvalid({ documents: [] }, { code: 'REQUIRED_DOCUMENT_MISSING', dataSet: 'documents', field: 'Site Plan' })
      })

      it('reports UNKNOWN_DOCUMENT_LABEL for a label the template lacks', async function () {
        const documents = [
          { label: 'Site Plan', fileName: 'plan.pdf', content: Buffer.from('x') },
          { label: 'Elevations', fileName: 'e.pdf', content: Buffer.from('x') }
        ]
        await expectInvalid({ documents }, { code: 'UNKNOWN_DOCUMENT_LABEL', dataSet: 'documents', index: 1, field: 'label' })
      })

      it('reports FILE_TYPE_NOT_ALLOWED for an extension that is not on the allowed list', async function () {
        await expectInvalid(
          { documents: [{ label: 'Site Plan', fileName: 'run.exe', content: Buffer.from('x') }] },
          { code: 'FILE_TYPE_NOT_ALLOWED', dataSet: 'documents', index: 0, field: 'fileName' }
        )
      })

      it('reports EMPTY_FILE for a zero-byte document', async function () {
        await expectInvalid(
          { documents: [{ label: 'Site Plan', fileName: 'plan.pdf', content: Buffer.alloc(0) }] },
          { code: 'EMPTY_FILE', dataSet: 'documents', index: 0, field: 'content' }
        )
      })

      it('reports REQUIRED_ROLE_MISSING when no person has a required role', async function () {
        await expectInvalid({ people: [] }, { code: 'REQUIRED_ROLE_MISSING', dataSet: 'people', field: 'APPL' })
      })

      it('reports UNKNOWN_ROLE for a role code or id the template lacks', async function () {
        const people = [
          { role: 'APPL', name: 'Pat Example', email: 'pat@example.com' },
          { role: 'NOPE', name: 'Sam Example', email: 'sam@example.com' },
          { role: 99, name: 'Lee Example', email: 'lee@example.com' }
        ]
        await expectInvalid({ people }, { code: 'UNKNOWN_ROLE', dataSet: 'people', index: 1, field: 'role' })
        await expectInvalid({ people }, { code: 'UNKNOWN_ROLE', dataSet: 'people', index: 2, field: 'role' })
      })

      it('accepts a role given by its numeric id', async function () {
        const result = await submit({ people: [{ role: 1, name: 'Pat Example', email: 'pat@example.com' }] })
        expect(result.status).to.equal('complete')
      })

      it('reports REQUIRED_PERSON_FIELD_MISSING when a required person field is blank', async function () {
        await expectInvalid(
          { people: [{ role: 'APPL', name: 'Pat Example' }] },
          { code: 'REQUIRED_PERSON_FIELD_MISSING', dataSet: 'people', index: 0, field: 'email' }
        )
      })

      it('reports ADDRESS_INCOMPLETE when an address has no streetName', async function () {
        await expectInvalid(
          { addresses: [{ streetNumber: '1' }] },
          { code: 'ADDRESS_INCOMPLETE', dataSet: 'addresses', index: 0, field: 'streetName' }
        )
      })

      it('accepts an address with a crossStreet instead of a streetNumber', async function () {
        const result = await submit({ addresses: [{ streetName: 'MAIN', crossStreet: 'OAK' }] })
        expect(result.status).to.equal('complete')
      })

      it('accepts an address with only an assetId and assetType', async function () {
        const result = await submit({ addresses: [{ assetId: 'HYD-0001', assetType: 'HYDRANT' }] })
        expect(result.status).to.equal('complete')
      })

      it('reports ADDRESS_INCOMPLETE for an assetId without an assetType', async function () {
        await expectInvalid(
          { addresses: [{ assetId: 'HYD-0001', streetNumber: '1', streetName: 'MAIN' }] },
          { code: 'ADDRESS_INCOMPLETE', dataSet: 'addresses', index: 0, field: 'assetType' }
        )
      })

      it('reports ADDRESS_INCOMPLETE for an assetType without an assetId', async function () {
        await expectInvalid(
          { addresses: [{ assetType: 'HYDRANT' }] },
          { code: 'ADDRESS_INCOMPLETE', dataSet: 'addresses', index: 0, field: 'assetId' }
        )
      })

      it('does not count featureAssetId and featureClass as an asset on their own', async function () {
        await expectInvalid(
          { addresses: [{ featureAssetId: 'HYD-0001', featureClass: 'HYDRANT' }] },
          { code: 'ADDRESS_INCOMPLETE', dataSet: 'addresses', index: 0, field: 'streetName' }
        )
      })

      it('reports ADDRESS_REQUIRED when the template shows the address step and none is given', async function () {
        await expectInvalid({ addresses: [] }, { code: 'ADDRESS_REQUIRED', dataSet: 'addresses' })
      })

      it('does not require an address when the template has no address step', async function () {
        installTemplate({ addressScreen: 'Case Fees' })
        const result = await submit({ addresses: [] })
        expect(result.status).to.equal('complete')
      })

      it('reports an unknown required-field token as a warning without blocking', async function () {
        installTemplate({ requiredFields: 'fax' })

        const result = await submit()

        expect(result.status).to.not.equal('invalid')
        const warning = result.issues.find(item => item.code === 'UNKNOWN_REQUIRED_FIELD')
        expect(warning).to.include({ severity: 'warning', section: 'validation', dataSet: 'people', field: 'fax' })
      })

      it('returns failed with TEMPLATE_LOAD_FAILED when a rule request fails', async function () {
        responses['Pll/BusCaseDocLabel/GetByBusCaseId'] = { Status: 1, Message: 'Label lookup refused', ErrorMessages: [] }

        const result = await submit({}, { submissionId: 'rules-down' })

        expect(result.status).to.equal('failed')
        expect(result.issues).to.have.length(1)
        expect(result.issues[0]).to.include({
          code: 'TEMPLATE_LOAD_FAILED',
          section: 'template',
          severity: 'error',
          call: 'Pll/BusCaseDocLabel/GetByBusCaseId',
          permitMessage: 'Label lookup refused'
        })
        expect(createCalls()).to.equal(0)
        const now = new Date().toISOString()
        const statusPath = path.join(cacheDir, now.slice(0, 7), now.slice(8, 10), 'rules-down', 'status.json')
        expect(JSON.parse(await fs.readFile(statusPath, 'utf8')).status).to.equal('failed')
      })

      it('names the template lookup when getTemplateDefaults fails', async function () {
        responses['Pll/Case/GetDefaultItems'] = { httpStatus: 500 }

        const result = await submit()

        expect(result.status).to.equal('failed')
        expect(result.issues[0]).to.include({ code: 'TEMPLATE_LOAD_FAILED', call: 'permit.getTemplateDefaults' })
      })
    })

    describe('create call', function () {
      const statusPathOf = submissionId => {
        const now = new Date().toISOString()
        return path.join(cacheDir, now.slice(0, 7), now.slice(8, 10), submissionId, 'status.json')
      }
      const readStatus = async submissionId => JSON.parse(await fs.readFile(statusPathOf(submissionId), 'utf8'))
      const createBody = () => requests.find(captured => captured.path.endsWith(CREATE_PATH)).data

      it('sends the template rows with values merged and stamps stripped', async function () {
        // Stamps on the template rows must not be echoed back.
        const templateRows = responses['Pll/CaseDataGroup/GetWIPDefaultItemsForXml'].Value
        templateRows[0].CreatedByLoginId = 'synthetic.login'
        templateRows[0].DateModified = '2026-01-01T00:00:00'

        const result = await submit({ dataDetails: { DESC: 'Build a deck', OCC: { yesNo: false, comment: 'vacant' } } })

        expect(result.status).to.equal('complete')
        const details = createBody().CaseDataDetails
        const projRows = details.filter(row => row.GroupCode === 'PROJ')
        expect(projRows.map(row => row.DetailCode)).to.deep.equal(['DESC', 'SQFT', 'OCC', 'WORK'])
        expect(projRows.find(row => row.DetailCode === 'DESC').TextValue).to.equal('Build a deck')
        const occupied = projRows.find(row => row.DetailCode === 'OCC')
        expect(occupied.YesNoValue).to.equal('N')
        expect(occupied.CommentValue).to.equal('vacant')
        expect(projRows.find(row => row.DetailCode === 'SQFT')).to.not.have.property('NumberValue')
        expect(projRows.find(row => row.DetailCode === 'DESC')).to.not.have.property('CreatedByLoginId')
        expect(projRows.find(row => row.DetailCode === 'DESC')).to.not.have.property('DateModified')
        expect(projRows.find(row => row.DetailCode === 'DESC').CaseDataDetailId).to.equal(101)
        expect(createBody().CaseObject).to.include({ BusCaseId: 7, CaseTypeId: 3, SubTypeId: 4, CaseStatusId: 1, CaseName: 'TU-SPIKE offline' })
        expect(createBody().CaseDataGroups.map(group => group.GroupCode)).to.include('PROJ')
      })

      it('sends only the chosen row of a radio group', async function () {
        await submit({ dataDetails: { DESC: 'x', S2: 'chosen' } })

        const siteRows = createBody().CaseDataDetails.filter(row => row.GroupCode === 'SITE')
        expect(siteRows.map(row => row.DetailCode)).to.deep.equal(['S2'])
        expect(siteRows[0].Value).to.equal(undefined)
      })

      it('sends nothing for a radio group with no choice, and no group entry for it', async function () {
        await submit({ dataDetails: { DESC: 'x' } })

        const body = createBody()
        expect(body.CaseDataDetails.some(row => row.GroupCode === 'SITE')).to.equal(false)
        expect(body.CaseDataGroups.map(group => group.GroupCode)).to.deep.equal(['PROJ'])
      })

      it('maps addresses and people', async function () {
        await submit({
          addresses: [
            { streetNumber: '1', streetName: 'MAIN', streetType: 'ST', city: 'SPRINGFIELD', state: 'MO', zip: '65801' },
            { streetName: 'OAK', crossStreet: 'ELM' }
          ],
          people: [{ role: 'APPL', name: 'Pat Example', company: 'Example Co', email: 'pat@example.com', phone: '555-0100', mobile: '555-0101' }]
        })

        const { CaseAddresses, CasePeoples } = createBody()
        expect(CaseAddresses[0]).to.include({ StreetNumber: '1', StreetName: 'MAIN', StreetType: 'ST', CityName: 'SPRINGFIELD', StateCode: 'MO', ZipCode: '65801', MasterFlag: 'Y' })
        expect(CaseAddresses[1]).to.include({ StreetName: 'OAK', CrossStreet: 'ELM' })
        expect(CaseAddresses[1]).to.not.have.property('MasterFlag')
        expect(CasePeoples[0]).to.include({ Name: 'Pat Example', CompanyName: 'Example Co', Email: 'pat@example.com', PhoneWork: '555-0100', PhoneMobile: '555-0101' })
        expect(CasePeoples[0].Roles[0].RoleId).to.equal(1)
        expect(CasePeoples[0].Roles[0].RoleCode).to.equal('APPL')
      })

      it('sends an asset as AssetId and AssetType, and copies them to FeatureAssetId and FeatureClass', async function () {
        await submit({ addresses: [{ assetId: 'HYD-0001', assetType: 'HYDRANT' }] })

        const [address] = createBody().CaseAddresses
        expect(address).to.deep.equal({
          AssetId: 'HYD-0001',
          AssetType: 'HYDRANT',
          FeatureAssetId: 'HYD-0001',
          FeatureClass: 'HYDRANT',
          MasterFlag: 'Y'
        })
      })

      it('sends featureAssetId and featureClass in place of the copies when given', async function () {
        await submit({
          addresses: [{ assetId: 'HYD-0001', assetType: 'HYDRANT', featureAssetId: '9001', featureClass: 'wHydrant' }]
        })

        const [address] = createBody().CaseAddresses
        expect(address).to.include({ AssetId: 'HYD-0001', AssetType: 'HYDRANT', FeatureAssetId: '9001', FeatureClass: 'wHydrant' })
      })

      it('sends street fields alongside an asset', async function () {
        await submit({ addresses: [{ assetId: 'HYD-0001', assetType: 'HYDRANT', streetNumber: '1', streetName: 'MAIN' }] })

        const [address] = createBody().CaseAddresses
        expect(address).to.include({ AssetId: 'HYD-0001', StreetNumber: '1', StreetName: 'MAIN' })
      })

      it('sends no asset fields for a street-only address', async function () {
        await submit({ addresses: [{ streetNumber: '1', streetName: 'MAIN' }] })

        const [address] = createBody().CaseAddresses
        for (const field of ['AssetId', 'AssetType', 'FeatureAssetId', 'FeatureClass']) {
          expect(address).to.not.have.property(field)
        }
      })

      it('resolves a numeric role id to the template role', async function () {
        await submit({ people: [{ role: 1, name: 'Pat Example', email: 'pat@example.com' }] })

        expect(createBody().CasePeoples[0].Roles).to.deep.equal([{ RoleId: 1, RoleCode: 'APPL' }])
      })

      it('writes sending before the call and saves caObjectId and caseNumber after', async function () {
        let statusDuringCall
        responses[CREATE_PATH] = async () => {
          statusDuringCall = await readStatus('sending-1')
          return envelope({ CaObjectId: 42, CaseNumber: '000042' })
        }

        const result = await submit({}, { submissionId: 'sending-1' })

        expect(statusDuringCall.status).to.equal('sending')
        expect(statusDuringCall.attempts).to.equal(1)
        expect(statusDuringCall.attemptStartedAt).to.be.a('string')
        expect(result).to.include({ status: 'complete', caObjectId: 42, caseNumber: '000042' })
        expect(result.sections.case.ok).to.equal(true)
        const saved = await readStatus('sending-1')
        expect(saved).to.include({ status: 'complete', caObjectId: 42, caseNumber: '000042', attempts: 1 })
      })

      it('accepts the create reply Value as a one-item array', async function () {
        responses[CREATE_PATH] = envelope([{ CaObjectId: 43, CaseNumber: '000043' }])
        responses[DETAIL_READ_PATH] = () => envelope(lastCreateBody().CaseDataDetails.map(row => ({ ...row, CaObjectId: 43 })))

        const result = await submit()

        expect(result).to.include({ status: 'complete', caObjectId: 43, caseNumber: '000043' })
      })

      it('returns unknown when a successful reply carries no CaObjectId', async function () {
        responses[CREATE_PATH] = envelope({})

        const result = await submit()

        expect(result.status).to.equal('unknown')
        expect(result.issues.map(item => item.code)).to.include('CREATE_UNKNOWN')
      })

      it("returns failed with CREATE_FAILED and Permit's message when Status is 1", async function () {
        responses[CREATE_PATH] = { Status: 1, Message: 'Detail Sequence is null.', ErrorMessages: [] }

        const result = await submit({}, { submissionId: 'refused' })

        expect(result.status).to.equal('failed')
        expect(result.caObjectId).to.equal(null)
        const found = result.issues.find(item => item.code === 'CREATE_FAILED')
        expect(found).to.include({ section: 'case', severity: 'error', call: CREATE_PATH, permitMessage: 'Detail Sequence is null.' })
        expect(result.sections.case.ok).to.equal(false)
        expect((await readStatus('refused')).status).to.equal('failed')
      })

      it("joins Permit's ErrorMessages into the CREATE_FAILED permitMessage", async function () {
        responses[CREATE_PATH] = {
          Status: 1,
          Message: 'Validation failed.',
          ErrorMessages: [{ Message: 'Detail Sequence is null.' }, { Message: 'Role is required.' }]
        }
        const withMessage = await submit({}, { submissionId: 'refused-with-errors' })
        responses[CREATE_PATH] = { Status: 1, Message: null, ErrorMessages: [{ Message: 'Case type is retired.' }] }
        const errorsOnly = await submit({}, { submissionId: 'refused-errors-only' })

        const permitMessageOf = result => result.issues.find(item => item.code === 'CREATE_FAILED').permitMessage
        expect(permitMessageOf(withMessage)).to.equal('Validation failed. Detail Sequence is null. Role is required.')
        expect(permitMessageOf(errorsOnly)).to.equal('Case type is retired.')
      })

      it('returns unknown with CREATE_UNKNOWN for HTTP 500, 502 and 504', async function () {
        for (const httpStatus of [500, 502, 504]) {
          responses[CREATE_PATH] = { httpStatus }

          const result = await submit()

          expect(result.status, String(httpStatus)).to.equal('unknown')
          const found = result.issues.find(item => item.code === 'CREATE_UNKNOWN')
          expect(found, String(httpStatus)).to.include({ section: 'case', severity: 'error', call: CREATE_PATH })
          expect(result.caObjectId).to.equal(null)
        }
      })

      it('returns unknown when the create call outlives createTimeoutMs', async function () {
        hangPaths.push(CREATE_PATH)

        const result = await submit({}, { createTimeoutMs: 1000, submissionId: 'slow' })

        expect(result.status).to.equal('unknown')
        expect(result.issues.map(item => item.code)).to.include('CREATE_UNKNOWN')
        expect((await readStatus('slow')).status).to.equal('unknown')
      })

      it('stops before the create call when the signal is aborted', async function () {
        // Aborts once the last rule request has been served, i.e. after validation.
        const signal = {
          get aborted () {
            return requests.some(captured => captured.path.endsWith('Ams/Designer/GlobalPreference'))
          }
        }

        const result = await submit({}, { signal, submissionId: 'aborted' })

        expect(result.status).to.equal('pending')
        expect(result.issues.map(item => item.code)).to.include('ABORTED')
        expect(createCalls()).to.equal(0)
        expect((await readStatus('aborted')).status).to.equal('pending')
      })
    })

    describe('documents', function () {
      const statusPathOf = submissionId => {
        const now = new Date().toISOString()
        return path.join(cacheDir, now.slice(0, 7), now.slice(8, 10), submissionId, 'status.json')
      }
      const readStatus = async submissionId => JSON.parse(await fs.readFile(statusPathOf(submissionId), 'utf8'))
      const callsTo = suffix => requests.filter(captured => captured.path.endsWith(suffix))
      const twoDocuments = () => ({
        documents: [
          { label: 'Site Plan', fileName: 'plan.pdf', content: Buffer.from('%PDF-one') },
          { label: 'Photos', fileName: 'photo.txt', content: Buffer.from('two') }
        ]
      })

      it('uploads each document then labels it', async function () {
        const result = await submit({}, { submissionId: 'docs-ok' })

        expect(result.status).to.equal('complete')
        expect(result.sections.documents[0]).to.include({ index: 0, labelText: 'Site Plan', fileName: 'plan.pdf' })
        expect(result.sections.documents[0].upload).to.deep.equal({ ok: true, caRelDocId: 7 })
        expect(result.sections.documents[0].label).to.deep.equal({ ok: true })
        const upload = callsTo(ADD_PATH)[0]
        expect(upload.rawBody).to.include('name="file"; filename="plan.pdf"')
        expect(upload.rawBody).to.include('application/octet-stream')
        expect(upload.rawBody).to.include('{"CaObjectId":42,"DocName":"plan.pdf","LocationType":""}')
        expect(callsTo(UPDATE_PATH)[0].data).to.deep.equal({ CaRelDocId: 7, LabelText: 'Site Plan' })
        const status = await readStatus('docs-ok')
        expect(status.documents[0]).to.include({ uploadState: 'ok', labelState: 'ok', caRelDocId: 7 })
      })

      it('sends the document contentType as the part type', async function () {
        await submit({ documents: [{ label: 'Site Plan', fileName: 'plan.pdf', content: Buffer.from('x'), contentType: 'application/pdf' }] })

        expect(callsTo(ADD_PATH)[0].rawBody).to.include('Content-Type: application/pdf')
      })

      it('records UPLOAD_FAILED and keeps going with the next document', async function () {
        let addCount = 0
        responses[ADD_PATH] = () => {
          addCount += 1
          if (addCount === 1) {
            return { Status: 1, Message: 'Upload refused', ErrorMessages: [] }
          }
          return uploadReply(9)
        }

        const result = await submit(twoDocuments(), { submissionId: 'up-failed' })

        expect(result.status).to.equal('partial')
        expect(result.sections.documents[0].upload).to.deep.equal({ ok: false, caRelDocId: null })
        expect(result.sections.documents[1].upload).to.deep.equal({ ok: true, caRelDocId: 9 })
        const found = result.issues.find(item => item.code === 'UPLOAD_FAILED')
        expect(found).to.include({ section: 'documents', index: 0, severity: 'error', permitMessage: 'Upload refused' })
        expect(callsTo(UPDATE_PATH)).to.have.length(1)
        const status = await readStatus('up-failed')
        expect(status.documents[0]).to.include({ uploadState: 'failed', labelState: 'pending' })
      })

      it('records UPLOAD_UNKNOWN for HTTP 502', async function () {
        responses[ADD_PATH] = { httpStatus: 502 }

        const result = await submit({}, { submissionId: 'up-unknown' })

        expect(result.status).to.equal('partial')
        expect(result.issues.map(item => item.code)).to.include('UPLOAD_UNKNOWN')
        expect((await readStatus('up-unknown')).documents[0].uploadState).to.equal('unknown')
        expect(callsTo(UPDATE_PATH)).to.have.length(0)
      })

      it('records LABEL_NOT_PERMITTED when Permit answers No permissions', async function () {
        responses[UPDATE_PATH] = { Status: 1, Message: 'No permissions to perform this action.', ErrorMessages: [] }

        const result = await submit({}, { submissionId: 'no-perm' })

        expect(result.status).to.equal('partial')
        const found = result.issues.find(item => item.code === 'LABEL_NOT_PERMITTED')
        expect(found).to.include({ section: 'documents', index: 0 })
        expect(found.message).to.include('Related Documents')
        expect(result.sections.documents[0].upload.ok).to.equal(true)
        expect(result.sections.documents[0].label.ok).to.equal(false)
        const status = await readStatus('no-perm')
        expect(status.documents[0]).to.include({ uploadState: 'ok', labelState: 'notPermitted' })
        expect(status.status).to.equal('partial')
      })

      it('records LABEL_FAILED for other label errors', async function () {
        responses[UPDATE_PATH] = { Status: 1, Message: 'Label is retired.', ErrorMessages: [] }

        const result = await submit({}, { submissionId: 'label-failed' })

        expect(result.status).to.equal('partial')
        const found = result.issues.find(item => item.code === 'LABEL_FAILED')
        expect(found).to.include({ permitMessage: 'Label is retired.' })
        expect((await readStatus('label-failed')).documents[0].labelState).to.equal('failed')
      })

      it('shows partial with the document unknown in status.json while an upload is in flight', async function () {
        let seenDuringUpload
        responses[ADD_PATH] = async () => {
          seenDuringUpload = await readStatus('in-flight')
          return uploadReply(7)
        }

        await submit({}, { submissionId: 'in-flight' })

        expect(seenDuringUpload.status).to.equal('partial')
        expect(seenDuringUpload.caObjectId).to.equal(42)
        expect(seenDuringUpload.documents[0].uploadState).to.equal('unknown')
      })

      it('records UPLOAD_FAILED for an unreadable cached file and uploads the next document', async function () {
        responses[CREATE_PATH] = async () => {
          await fs.rm(path.join(path.dirname(statusPathOf('no-file')), 'files', '0-plan.pdf'))
          return envelope({ CaObjectId: 42, CaseNumber: '000042' })
        }

        const result = await submit(twoDocuments(), { submissionId: 'no-file' })

        expect(result.status).to.equal('partial')
        const found = result.issues.find(item => item.code === 'UPLOAD_FAILED')
        expect(found).to.include({ section: 'documents', index: 0, severity: 'error' })
        expect(result.sections.documents[1].upload.ok).to.equal(true)
        expect(callsTo(ADD_PATH)).to.have.length(1)
        expect((await readStatus('no-file')).documents[0].uploadState).to.equal('failed')
      })

      it('sends no uploads when the case was not created', async function () {
        responses[CREATE_PATH] = { Status: 1, Message: 'Refused', ErrorMessages: [] }

        await submit()

        expect(callsTo(ADD_PATH)).to.have.length(0)
      })
    })

    describe('read-back', function () {
      const statusPathOf = submissionId => {
        const now = new Date().toISOString()
        return path.join(cacheDir, now.slice(0, 7), now.slice(8, 10), submissionId, 'status.json')
      }
      const readStatus = async submissionId => JSON.parse(await fs.readFile(statusPathOf(submissionId), 'utf8'))
      const callsTo = suffix => requests.filter(captured => captured.path.endsWith(suffix))

      it('returns complete when everything reads back', async function () {
        const result = await submit({}, { submissionId: 'rb-ok' })

        expect(result.status).to.equal('complete')
        expect(result.sections.verification).to.deep.equal({ ok: true, issues: [] })
        for (const readPath of [ADDRESS_READ_PATH, PEOPLE_READ_PATH, DOCS_READ_PATH, DETAIL_READ_PATH]) {
          expect(callsTo(readPath), readPath).to.have.length(1)
        }
        expect(callsTo(ADDRESS_READ_PATH)[0].data).to.deep.equal({ CaObjectId: 42 })
        expect(callsTo(DETAIL_READ_PATH)[0].data).to.deep.equal({ CaObjectId: 42 })
        expect((await readStatus('rb-ok')).status).to.equal('complete')
      })

      it('reads the case back when there are no documents', async function () {
        responses['Pll/BusCaseDocLabel/GetByBusCaseId'] = envelope([{ LabelId: 2, LabelText: 'Photos', RequiredFlag: 'N' }])
        const result = await submit({ documents: [] })

        expect(result.status).to.equal('complete')
        expect(callsTo(ADDRESS_READ_PATH)).to.have.length(1)
      })

      it('returns needsReview when an address is missing on read-back', async function () {
        responses[ADDRESS_READ_PATH] = envelope([])

        const result = await submit({}, { submissionId: 'rb-address' })

        expect(result.status).to.equal('needsReview')
        expect(result.sections.verification.ok).to.equal(false)
        const found = result.issues.find(item => item.code === 'NOT_SAVED')
        expect(found).to.include({ section: 'verification', dataSet: 'addresses', severity: 'error' })
        expect((await readStatus('rb-address')).status).to.equal('needsReview')
      })

      it('returns needsReview when a person role is missing on read-back', async function () {
        responses[PEOPLE_READ_PATH] = envelope([{ Name: 'Pat Example', Roles: [{ RoleId: 99 }] }])

        const result = await submit()

        expect(result.status).to.equal('needsReview')
        expect(result.issues.find(item => item.code === 'NOT_SAVED')).to.include({ dataSet: 'people' })
      })

      it('returns needsReview when a detail value differs', async function () {
        responses[DETAIL_READ_PATH] = () => envelope(
          lastCreateBody().CaseDataDetails.map(row => ({ ...row, CaObjectId: 42, TextValue: 'Something else' }))
        )

        const result = await submit()

        expect(result.status).to.equal('needsReview')
        const found = result.issues.find(item => item.code === 'NOT_SAVED')
        expect(found).to.include({ dataSet: 'dataDetails', field: 'DESC' })
      })

      it('returns partial when a document is missing on read-back', async function () {
        responses[DOCS_READ_PATH] = { ...OK, files: [] }

        const result = await submit({}, { submissionId: 'rb-doc' })

        expect(result.status).to.equal('partial')
        expect(result.issues.find(item => item.code === 'NOT_SAVED')).to.include({ dataSet: 'documents', index: 0 })
        expect((await readStatus('rb-doc')).status).to.equal('partial')
      })

      it('returns partial when a document is attached with a different label', async function () {
        responses[DOCS_READ_PATH] = { ...OK, files: [{ reldocsId: '7', name: 'plan.pdf', size: 0, LabelText: 'Photos' }] }

        const result = await submit()

        expect(result.status).to.equal('partial')
      })

      it('prefers needsReview over partial when both apply', async function () {
        responses[ADDRESS_READ_PATH] = envelope([])
        responses[DOCS_READ_PATH] = { ...OK, files: [] }

        const result = await submit()

        expect(result.status).to.equal('needsReview')
      })

      it('keeps partial when an upload failed even though read-back is clean', async function () {
        responses[ADD_PATH] = { Status: 1, Message: 'Refused', ErrorMessages: [] }

        const result = await submit()

        expect(result.status).to.equal('partial')
        expect(result.sections.verification.ok).to.equal(true)
      })

      it('returns partial with the call and message when a read-back request fails', async function () {
        responses[PEOPLE_READ_PATH] = { Status: 1, Message: 'Cannot read people', ErrorMessages: [] }

        const result = await submit({}, { submissionId: 'rb-fail' })

        expect(result.status).to.equal('partial')
        const found = result.sections.verification.issues[0]
        expect(found).to.include({ section: 'verification', severity: 'error', call: PEOPLE_READ_PATH, permitMessage: 'Cannot read people' })
        expect((await readStatus('rb-fail')).status).to.equal('partial')
      })

      /** Reads the sent rows back with some fields rewritten, as Permit might store them. */
      const readBackWith = rewrite => {
        responses[DETAIL_READ_PATH] = () => envelope(
          lastCreateBody().CaseDataDetails.map(row => ({ ...row, CaObjectId: 42, ...rewrite(row) }))
        )
      }
      const withDateDetail = () => {
        responses['Pll/CaseDataGroup/GetWIPDefaultItemsForXml'].Value.push(
          detailRow({ CaseDataDetailId: 105, DetailSequence: 5, DetailCode: 'START', DetailDesc: 'Start date', ItemValue: ['DATE_FLAG'] })
        )
      }

      it('treats a number read back as a numeric string as the same value', async function () {
        readBackWith(row => (row.DetailCode === 'SQFT' ? { NumberValue: '1200.00' } : {}))

        const result = await submit({ dataDetails: { DESC: 'Build a deck', SQFT: 1200 } })

        expect(result.status).to.equal('complete')
      })

      it('treats a date-only value read back with a time as the same day', async function () {
        withDateDetail()
        readBackWith(row => (row.DetailCode === 'START' ? { DateValue: '2026-01-05T00:00:00' } : {}))

        const result = await submit({ dataDetails: { DESC: 'Build a deck', START: '2026-01-05' } })

        expect(result.status).to.equal('complete')
      })

      it('treats a date read back in another format as the same day', async function () {
        withDateDetail()
        readBackWith(row => (row.DetailCode === 'START' ? { DateValue: '2026-01-05T12:00:00Z' } : {}))

        const result = await submit({ dataDetails: { DESC: 'Build a deck', START: '2026-01-05' } })

        expect(result.status).to.equal('complete')
      })

      it('treats a boolean yes/no read back as Y or Yes as the same answer', async function () {
        for (const savedAnswer of ['Y', 'yes']) {
          readBackWith(row => (row.DetailCode === 'OCC' ? { YesNoValue: savedAnswer } : {}))

          const result = await submit({ dataDetails: { DESC: 'Build a deck', OCC: { yesNo: true } } })

          expect(result.status, savedAnswer).to.equal('complete')
        }
      })

      it('ignores trailing spaces on text read back', async function () {
        readBackWith(row => (row.DetailCode === 'DESC' ? { TextValue: 'Build a deck ' } : {}))

        const result = await submit()

        expect(result.status).to.equal('complete')
      })

      it('still reports a text value whose case changed', async function () {
        readBackWith(row => (row.DetailCode === 'DESC' ? { TextValue: 'BUILD A DECK' } : {}))

        const result = await submit()

        expect(result.status).to.equal('needsReview')
      })

      it('still reports a genuinely different yes/no answer', async function () {
        readBackWith(row => (row.DetailCode === 'OCC' ? { YesNoValue: 'N' } : {}))

        const result = await submit({ dataDetails: { DESC: 'Build a deck', OCC: { yesNo: true } } })

        expect(result.status).to.equal('needsReview')
      })

      it('filters detail rows to the case', async function () {
        responses[DETAIL_READ_PATH] = () => envelope(
          lastCreateBody().CaseDataDetails.map(row => ({ ...row, CaObjectId: 999 }))
        )

        const result = await submit()

        expect(result.status).to.equal('needsReview')
        expect(result.issues.find(item => item.code === 'NOT_SAVED')).to.include({ dataSet: 'dataDetails' })
      })

      it('warns DETAILS_NOT_VERIFIED when detail rows exceed the limit', async function () {
        responses[DETAIL_READ_PATH] = () => envelope(
          Array.from({ length: 5001 }, (unused, index) => ({ CaObjectId: 1000 + index, DetailCode: 'DESC', TextValue: 'other case' }))
        )

        const result = await submit()

        expect(result.status).to.equal('complete')
        const found = result.sections.verification.issues.find(item => item.code === 'DETAILS_NOT_VERIFIED')
        expect(found).to.include({ severity: 'warning' })
        expect(result.sections.verification.ok).to.equal(true)
      })
    })

    describe('listSubmissions and getSubmission', function () {
      /** Writes a cache folder by hand so a test controls its date, status and lock. */
      async function seedSubmission (submissionId, createdAt, fields = {}) {
        const iso = createdAt.toISOString()
        const folder = path.join(cacheDir, iso.slice(0, 7), iso.slice(8, 10), submissionId)
        await fs.mkdir(path.join(folder, 'files'), { recursive: true })
        const statusFile = {
          submissionId,
          status: 'complete',
          createdAt: iso,
          updatedAt: iso,
          attempts: 1,
          attemptStartedAt: null,
          caObjectId: 42,
          caseNumber: '000042',
          documents: [],
          issues: [],
          ...fields
        }
        await fs.writeFile(path.join(folder, 'status.json'), JSON.stringify(statusFile))
        await fs.writeFile(path.join(folder, 'submission.json'), JSON.stringify({ busCaseId: 7, caseName: `case ${submissionId}` }))
        return folder
      }

      const idsOf = list => list.map(item => item.submissionId)

      it('lists submissions newest first and filters by status', async function () {
        await seedSubmission('old', new Date('2026-11-02T10:00:00Z'), { status: 'failed' })
        await seedSubmission('new', new Date('2026-12-10T10:00:00Z'), { status: 'complete' })
        await seedSubmission('mid', new Date('2026-11-20T10:00:00Z'), { status: 'failed' })

        const all = await maintain.permit.listSubmissions({ cacheDir })
        expect(idsOf(all)).to.deep.equal(['new', 'mid', 'old'])
        expect(all[0]).to.include({ status: 'complete', caObjectId: 42, caseNumber: '000042', attempts: 1 })
        expect(all[0].folder).to.include(path.join('2026-12', '10', 'new'))

        const failed = await maintain.permit.listSubmissions({ cacheDir, status: 'failed' })
        expect(idsOf(failed)).to.deep.equal(['mid', 'old'])

        const either = await maintain.permit.listSubmissions({ cacheDir, status: ['failed', 'complete'] })
        expect(either).to.have.length(3)
      })

      it('filters by UTC date range', async function () {
        await seedSubmission('before', new Date('2026-11-30T23:59:59Z'))
        await seedSubmission('start', new Date('2026-12-01T00:00:00Z'))
        await seedSubmission('end', new Date('2026-12-02T23:59:59Z'))
        await seedSubmission('after', new Date('2026-12-03T00:00:00Z'))

        const inRange = await maintain.permit.listSubmissions({
          cacheDir,
          from: new Date('2026-12-01T00:00:00Z'),
          to: new Date('2026-12-02T23:59:59Z')
        })

        expect(idsOf(inRange)).to.deep.equal(['end', 'start'])
      })

      it('returns an empty list for a cache that does not exist', async function () {
        const list = await maintain.permit.listSubmissions({ cacheDir: path.join(cacheDir, 'nothing') })
        expect(list).to.deep.equal([])
      })

      it('requires an absolute cacheDir', async function () {
        const error = await rejectionOf(maintain.permit.listSubmissions({ cacheDir: 'relative' }))
        expect(error).to.be.instanceOf(TypeError)
        const getError = await rejectionOf(maintain.permit.getSubmission({ submissionId: 'x' }))
        expect(getError).to.be.instanceOf(TypeError)
      })

      it('reports an unreadable status.json as unreadable', async function () {
        const folder = await seedSubmission('broken', new Date('2026-12-05T10:00:00Z'))
        await fs.writeFile(path.join(folder, 'status.json'), '{ not json')
        const missingFolder = await seedSubmission('missing', new Date('2026-12-06T10:00:00Z'))
        await fs.rm(path.join(missingFolder, 'status.json'))

        const list = await maintain.permit.listSubmissions({ cacheDir })

        expect(idsOf(list)).to.deep.equal(['missing', 'broken'])
        expect(list[1]).to.include({ status: 'unreadable', createdAt: null, updatedAt: null, caObjectId: null, caseNumber: null, attempts: 0 })
        expect(list[1].folder).to.equal(folder)
      })

      it('lists a folder whose status.json cannot be read as unreadable and still submits', async function () {
        const folder = await seedSubmission('bad-folder', new Date('2026-12-05T10:00:00Z'))
        await fs.rm(path.join(folder, 'status.json'))
        // A directory in place of status.json makes the read fail with EISDIR rather than ENOENT.
        await fs.mkdir(path.join(folder, 'status.json'))

        const result = await submit({}, { submissionId: 'after-bad-folder' })
        const list = await maintain.permit.listSubmissions({ cacheDir })
        const getError = await rejectionOf(maintain.permit.getSubmission({ cacheDir, submissionId: 'bad-folder' }))
        const resubmitError = await rejectionOf(maintain.permit.resubmit({ cacheDir, submissionId: 'bad-folder' }))

        expect(result.status).to.equal('complete')
        expect(list.find(item => item.submissionId === 'bad-folder').status).to.equal('unreadable')
        expect(getError).to.be.instanceOf(Error)
        expect(resubmitError).to.be.instanceOf(Error)
      })

      it('ignores folders that are not part of the cache layout', async function () {
        await seedSubmission('real', new Date('2026-12-05T10:00:00Z'))
        await fs.mkdir(path.join(cacheDir, 'notes', '05', 'stray'), { recursive: true })
        await fs.mkdir(path.join(cacheDir, '2026-12', 'x'), { recursive: true })
        await fs.writeFile(path.join(cacheDir, '2026-12', '05', 'file.txt'), 'x')

        const list = await maintain.permit.listSubmissions({ cacheDir })

        expect(idsOf(list)).to.deep.equal(['real'])
      })

      const ageLock = async (folder, minutes) => {
        const lockFile = path.join(folder, 'lock')
        await fs.writeFile(lockFile, '')
        const past = new Date(Date.now() - minutes * 60000)
        await fs.utimes(lockFile, past, past)
      }

      it('shows a stale-locked or unlocked sending submission as unknown and pending as failed', async function () {
        const sending = await seedSubmission('sending-stale', new Date('2026-12-05T10:00:00Z'), { status: 'sending' })
        const pending = await seedSubmission('pending-stale', new Date('2026-12-05T11:00:00Z'), { status: 'pending' })
        const fresh = await seedSubmission('sending-fresh', new Date('2026-12-05T12:00:00Z'), { status: 'sending' })
        const freshPending = await seedSubmission('pending-fresh', new Date('2026-12-05T12:30:00Z'), { status: 'pending' })
        await seedSubmission('sending-unlocked', new Date('2026-12-05T13:00:00Z'), { status: 'sending' })
        await seedSubmission('pending-unlocked', new Date('2026-12-05T14:00:00Z'), { status: 'pending' })
        await ageLock(sending, 20)
        await ageLock(pending, 20)
        await ageLock(fresh, 1)
        await ageLock(freshPending, 1)

        const list = await maintain.permit.listSubmissions({ cacheDir })
        const statusOf = submissionId => list.find(item => item.submissionId === submissionId).status

        expect(statusOf('sending-stale')).to.equal('unknown')
        expect(statusOf('pending-stale')).to.equal('failed')
        expect(statusOf('sending-fresh')).to.equal('sending')
        expect(statusOf('pending-fresh')).to.equal('pending')
        // Every writer holds the lock while status.json says pending or sending, so no lock means a crashed call.
        expect(statusOf('sending-unlocked')).to.equal('unknown')
        expect(statusOf('pending-unlocked')).to.equal('failed')

        const unknownOnly = await maintain.permit.listSubmissions({ cacheDir, status: 'unknown' })
        expect(idsOf(unknownOnly)).to.deep.equal(['sending-unlocked', 'sending-stale'])
      })

      it('lists a submission made by submitCase', async function () {
        installReadBack()
        const result = await submit({}, { submissionId: 'made-by-submit' })

        const [listed] = await maintain.permit.listSubmissions({ cacheDir })

        expect(listed).to.include({ submissionId: 'made-by-submit', status: result.status, caObjectId: 42 })
      })

      it('getSubmission returns the status file and the submission', async function () {
        await seedSubmission('known', new Date('2026-12-05T10:00:00Z'), { status: 'partial' })

        const found = await maintain.permit.getSubmission({ cacheDir, submissionId: 'known' })

        expect(found).to.include({ submissionId: 'known', status: 'partial', caObjectId: 42 })
        expect(found.submission).to.deep.equal({ busCaseId: 7, caseName: 'case known' })
      })

      it('getSubmission returns null for an unknown id', async function () {
        await seedSubmission('known', new Date('2026-12-05T10:00:00Z'))

        const found = await maintain.permit.getSubmission({ cacheDir, submissionId: 'nope' })

        expect(found).to.equal(null)
      })

      it('getSubmission rejects an id that tries to leave the cache', async function () {
        const error = await rejectionOf(maintain.permit.getSubmission({ cacheDir, submissionId: '../x' }))
        expect(error).to.be.instanceOf(TypeError)
      })

      it('getSubmission rejects with a clear error when status.json is unreadable', async function () {
        const folder = await seedSubmission('broken', new Date('2026-12-05T10:00:00Z'))
        await fs.writeFile(path.join(folder, 'status.json'), '{ not json')

        const error = await rejectionOf(maintain.permit.getSubmission({ cacheDir, submissionId: 'broken' }))

        expect(error).to.be.instanceOf(Error)
        expect(error.message).to.include('status.json')
      })
    })

    describe('resubmit', function () {
      const SEARCH_PATH = 'Pll/CaseObject/Search'
      const BY_IDS_PATH = 'Pll/CaseObject/ByIds'

      const folderOf = submissionId => {
        const now = new Date().toISOString()
        return path.join(cacheDir, now.slice(0, 7), now.slice(8, 10), submissionId)
      }
      const readStatus = async submissionId =>
        JSON.parse(await fs.readFile(path.join(folderOf(submissionId), 'status.json'), 'utf8'))
      const editStatus = async (submissionId, changes) => {
        const status = await readStatus(submissionId)
        await fs.writeFile(path.join(folderOf(submissionId), 'status.json'), JSON.stringify({ ...status, ...changes }))
      }
      /** Counts calls made after `mark`, so the first submitCase's calls are left out. */
      const callsSince = (mark, suffix) => requests.slice(mark).filter(captured => captured.path.endsWith(suffix))
      const resubmit = (submissionId, options = {}) => maintain.permit.resubmit({ cacheDir, submissionId, ...options })

      /** A case row as ByIds returns it; only the fields the SDK reads. */
      const caseRow = fields => ({
        CaObjectId: 42,
        CaseNumber: '000042',
        CaseName: 'TU-SPIKE offline',
        BusCaseId: 7,
        DateCreated: new Date().toISOString(),
        ...fields
      })

      /** Moves the cached attempt's start back, so a test is past the quiet period without waiting. */
      const backdateAttempt = async (submissionId, minutes) => {
        const status = await readStatus(submissionId)
        const attemptStartedAt = new Date(Date.parse(status.attemptStartedAt) - minutes * 60000).toISOString()
        await editStatus(submissionId, { attemptStartedAt })
      }

      /**
       * Leaves submission `submissionId` at unknown (the create call answers HTTP 502), with its attempt
       * started 16 minutes ago so the quiet period is over.
       */
      async function submitUnknown (submissionId, changes = {}) {
        responses[CREATE_PATH] = { httpStatus: 502 }
        const first = await submit(changes, { submissionId })
        expect(first.status).to.equal('unknown')
        responses[CREATE_PATH] = envelope({ CaObjectId: 42, CaseNumber: '000042' })
        await backdateAttempt(submissionId, 16)
        return requests.length
      }

      /** The index in `requests` of the first call after `mark` whose path ends with `suffix`, or -1. */
      const firstCallIndex = (mark, suffix) => {
        const index = requests.slice(mark).findIndex(captured => captured.path.endsWith(suffix))
        return index === -1 ? -1 : mark + index
      }

      it('retries a failed submission from the start after the duplicate check finds nothing', async function () {
        responses[CREATE_PATH] = { Status: 1, Message: 'Detail Sequence is null.', ErrorMessages: [] }
        await submit({}, { submissionId: 'retry' })
        responses[CREATE_PATH] = envelope({ CaObjectId: 42, CaseNumber: '000042' })
        responses[SEARCH_PATH] = envelope([])
        const mark = requests.length

        const result = await resubmit('retry')

        expect(result.status).to.equal('complete')
        expect(result.caObjectId).to.equal(42)
        expect(result.issues.map(item => item.code)).to.not.include('CREATE_FAILED')
        expect(callsSince(mark, 'Pll/BusCaseDocLabel/GetByBusCaseId')).to.have.length(1)
        expect(callsSince(mark, CREATE_PATH)).to.have.length(1)
        expect(callsSince(mark, ADD_PATH)).to.have.length(1)
        expect(callsSince(mark, ADD_PATH)[0].rawBody).to.include('%PDF-synthetic')
        expect(callsSince(mark, SEARCH_PATH)).to.have.length(1)
        expect(firstCallIndex(mark, SEARCH_PATH)).to.be.lessThan(firstCallIndex(mark, CREATE_PATH))
        const status = await readStatus('retry')
        expect(status).to.include({ status: 'complete', attempts: 2 })
        const lockExists = await fs.access(path.join(folderOf('retry'), 'lock')).then(() => true, () => false)
        expect(lockExists).to.equal(false)
      })

      it('searches with the trimmed caseName and adopts the case Permit stored trimmed', async function () {
        const mark = await submitUnknown('padded-name', { caseName: '  TU-SPIKE offline  ' })
        // Like Permit, this Search matches the stored (trimmed) name only.
        responses[SEARCH_PATH] = captured => envelope('TU-SPIKE offline'.includes(captured.data.CaseName) ? [42] : [])
        responses[BY_IDS_PATH] = envelope([caseRow()])

        const result = await resubmit('padded-name')

        expect(callsSince(mark, SEARCH_PATH)[0].data).to.deep.equal({ CaseName: 'TU-SPIKE offline' })
        expect(result.status).to.equal('complete')
        expect(result.caObjectId).to.equal(42)
        expect(callsSince(mark, CREATE_PATH)).to.have.length(0)
      })

      it('adopts the one matching case after unknown and sends no create call', async function () {
        const mark = await submitUnknown('adopt')
        responses[SEARCH_PATH] = envelope([42, 43])
        responses[BY_IDS_PATH] = envelope([caseRow(), caseRow({ CaObjectId: 43, BusCaseId: 8 })])

        const result = await resubmit('adopt')

        expect(result.status).to.equal('complete')
        expect(result).to.include({ caObjectId: 42, caseNumber: '000042' })
        expect(result.issues.map(item => item.code)).to.not.include('CREATE_UNKNOWN')
        expect(callsSince(mark, CREATE_PATH)).to.have.length(0)
        expect(callsSince(mark, SEARCH_PATH)[0].data).to.deep.equal({ CaseName: 'TU-SPIKE offline' })
        expect(callsSince(mark, BY_IDS_PATH)[0].data).to.deep.equal({ CaObjectIds: [42, 43] })
        expect(callsSince(mark, ADD_PATH)).to.have.length(1)
        expect(callsSince(mark, ADD_PATH)[0].rawBody).to.include('"CaObjectId":42')
        expect(await readStatus('adopt')).to.include({ status: 'complete', caObjectId: 42, caseNumber: '000042' })
      })

      it('sends nothing for an unknown submission inside the quiet period', async function () {
        responses[CREATE_PATH] = { httpStatus: 502 }
        await submit({}, { submissionId: 'too-soon' })
        responses[CREATE_PATH] = envelope({ CaObjectId: 42, CaseNumber: '000042' })
        responses[SEARCH_PATH] = envelope([])
        const { attemptStartedAt } = await readStatus('too-soon')
        const mark = requests.length

        const result = await resubmit('too-soon')

        expect(result.status).to.equal('unknown')
        expect(result.caObjectId).to.equal(null)
        const found = result.issues.find(item => item.code === 'DUPLICATE_CHECK_TOO_SOON')
        expect(found).to.include({ section: 'case', severity: 'error' })
        const retryAfter = new Date(Date.parse(attemptStartedAt) + 15 * 60000).toISOString()
        expect(found.message).to.include(retryAfter)
        expect(requests.length).to.equal(mark)
        const status = await readStatus('too-soon')
        expect(status).to.include({ status: 'unknown', attempts: 1, attemptStartedAt })
      })

      it('sends nothing for a crashed sending submission inside the quiet period and saves it as unknown', async function () {
        responses[CREATE_PATH] = { httpStatus: 502 }
        await submit({}, { submissionId: 'sending-too-soon' })
        await editStatus('sending-too-soon', { status: 'sending', issues: [] })
        const mark = requests.length

        const result = await resubmit('sending-too-soon')

        expect(result.status).to.equal('unknown')
        expect(result.issues.map(item => item.code)).to.deep.equal(['DUPLICATE_CHECK_TOO_SOON'])
        expect(requests.length).to.equal(mark)
        expect((await readStatus('sending-too-soon')).status).to.equal('unknown')
      })

      it('runs the duplicate check once the quiet period is over and sends again when nothing matches', async function () {
        responses[CREATE_PATH] = { httpStatus: 502 }
        await submit({}, { submissionId: 'after-quiet' })
        responses[CREATE_PATH] = envelope({ CaObjectId: 42, CaseNumber: '000042' })
        await resubmit('after-quiet')
        await backdateAttempt('after-quiet', 16)
        responses[SEARCH_PATH] = envelope([])
        const mark = requests.length

        const result = await resubmit('after-quiet')

        expect(result.status).to.equal('complete')
        expect(result.issues.map(item => item.code)).to.not.include('DUPLICATE_CHECK_TOO_SOON')
        expect(callsSince(mark, SEARCH_PATH)).to.have.length(1)
        expect(callsSince(mark, CREATE_PATH)).to.have.length(1)
        expect(firstCallIndex(mark, SEARCH_PATH)).to.be.lessThan(firstCallIndex(mark, CREATE_PATH))
      })

      it('runs the duplicate check before resending a failed submission whose rules reload failed after unknown', async function () {
        const mark = await submitUnknown('reload-failed')
        responses[SEARCH_PATH] = envelope([])
        responses['Pll/BusCaseDocLabel/GetByBusCaseId'] = { httpStatus: 502 }
        const afterReload = await resubmit('reload-failed')
        expect(afterReload.status).to.equal('failed')
        expect(callsSince(mark, CREATE_PATH)).to.have.length(0)
        installTemplate()
        // A case made by the first attempt has appeared since.
        responses[SEARCH_PATH] = envelope([42])
        responses[BY_IDS_PATH] = envelope([caseRow()])
        const secondMark = requests.length

        const result = await resubmit('reload-failed')

        expect(result.status).to.equal('complete')
        expect(result.caObjectId).to.equal(42)
        expect(callsSince(secondMark, SEARCH_PATH)).to.have.length(1)
        expect(callsSince(secondMark, CREATE_PATH)).to.have.length(0)
      })

      it('sends again after unknown when no case matches', async function () {
        const mark = await submitUnknown('no-match')
        responses[SEARCH_PATH] = envelope([])

        const result = await resubmit('no-match')

        expect(result.status).to.equal('complete')
        expect(callsSince(mark, SEARCH_PATH)).to.have.length(1)
        expect(callsSince(mark, BY_IDS_PATH)).to.have.length(0)
        expect(callsSince(mark, CREATE_PATH)).to.have.length(1)
        expect((await readStatus('no-match')).attempts).to.equal(2)
      })

      it('adopts a case whose name differs only by case or surrounding spaces', async function () {
        const mark = await submitUnknown('name-variant')
        responses[SEARCH_PATH] = envelope([42])
        responses[BY_IDS_PATH] = envelope([caseRow({ CaseName: '  tu-spike OFFLINE ' })])

        const result = await resubmit('name-variant')

        expect(result.status).to.equal('complete')
        expect(result.caObjectId).to.equal(42)
        expect(callsSince(mark, CREATE_PATH)).to.have.length(0)
      })

      it('marks needsReview for an in-window case of the same type whose name contains the caseName', async function () {
        const mark = await submitUnknown('contains-name', { caseName: 'X' })
        responses[SEARCH_PATH] = envelope([42])
        responses[BY_IDS_PATH] = envelope([caseRow({ CaseName: 'X valid' })])

        const result = await resubmit('contains-name')

        expect(result.status).to.equal('needsReview')
        expect(result.issues.find(item => item.code === 'DUPLICATE_AMBIGUOUS')).to.include({ section: 'case', call: BY_IDS_PATH })
        expect(callsSince(mark, CREATE_PATH)).to.have.length(0)
      })

      it('marks needsReview for a case row with no BusCaseId', async function () {
        const mark = await submitUnknown('no-bus-case')
        responses[SEARCH_PATH] = envelope([42])
        responses[BY_IDS_PATH] = envelope([caseRow({ BusCaseId: undefined })])

        const result = await resubmit('no-bus-case')

        expect(result.status).to.equal('needsReview')
        expect(result.issues.map(item => item.code)).to.include('DUPLICATE_AMBIGUOUS')
        expect(callsSince(mark, CREATE_PATH)).to.have.length(0)
      })

      it('ignores a contains-match of another case type and a name that does not contain the caseName', async function () {
        const mark = await submitUnknown('unrelated-names', { caseName: 'X' })
        responses[SEARCH_PATH] = envelope([42, 43])
        responses[BY_IDS_PATH] = envelope([
          caseRow({ CaseName: 'X valid', BusCaseId: 8 }),
          caseRow({ CaObjectId: 43, CaseName: 'Y other' })
        ])

        const result = await resubmit('unrelated-names')

        expect(result.status).to.equal('complete')
        expect(callsSince(mark, CREATE_PATH)).to.have.length(1)
      })

      it('ignores a case created before the attempt started, less five minutes', async function () {
        const mark = await submitUnknown('old-case')
        const status = await readStatus('old-case')
        const sixMinutesEarlier = new Date(Date.parse(status.attemptStartedAt) - 6 * 60000).toISOString()
        responses[SEARCH_PATH] = envelope([42])
        responses[BY_IDS_PATH] = envelope([caseRow({ DateCreated: sixMinutesEarlier })])

        await resubmit('old-case')

        expect(callsSince(mark, CREATE_PATH)).to.have.length(1)
      })

      it('marks needsReview when several cases match', async function () {
        const mark = await submitUnknown('several')
        responses[SEARCH_PATH] = envelope([42, 43])
        responses[BY_IDS_PATH] = envelope([caseRow(), caseRow({ CaObjectId: 43, CaseNumber: '000043' })])

        const result = await resubmit('several')

        expect(result.status).to.equal('needsReview')
        expect(result.caObjectId).to.equal(null)
        const found = result.issues.find(item => item.code === 'DUPLICATE_AMBIGUOUS')
        expect(found).to.include({ section: 'case', severity: 'error' })
        expect(callsSince(mark, CREATE_PATH)).to.have.length(0)
        expect((await readStatus('several')).status).to.equal('needsReview')
      })

      it('marks needsReview after unknown when there is no caseName', async function () {
        const mark = await submitUnknown('nameless', { caseName: undefined })

        const result = await resubmit('nameless')

        expect(result.status).to.equal('needsReview')
        expect(result.issues.map(item => item.code)).to.include('DUPLICATE_AMBIGUOUS')
        expect(callsSince(mark, SEARCH_PATH)).to.have.length(0)
        expect(callsSince(mark, CREATE_PATH)).to.have.length(0)
      })

      it('stays unknown with DUPLICATE_CHECK_FAILED when Search answers HTTP 502', async function () {
        const mark = await submitUnknown('search-502')
        responses[SEARCH_PATH] = { httpStatus: 502 }

        const result = await resubmit('search-502')

        expect(result.status).to.equal('unknown')
        const found = result.issues.find(item => item.code === 'DUPLICATE_CHECK_FAILED')
        expect(found).to.include({ section: 'case', severity: 'error', call: SEARCH_PATH })
        expect(found).to.have.property('permitMessage')
        expect(result.issues.map(item => item.code)).to.not.include('DUPLICATE_AMBIGUOUS')
        expect(callsSince(mark, CREATE_PATH)).to.have.length(0)
        expect((await readStatus('search-502')).status).to.equal('unknown')
      })

      it('stays unknown with DUPLICATE_CHECK_FAILED when Search is refused, and retries the check next time', async function () {
        const mark = await submitUnknown('no-search')
        responses[SEARCH_PATH] = { Status: 1, Message: 'No permissions', ErrorMessages: [] }

        const result = await resubmit('no-search')

        expect(result.status).to.equal('unknown')
        const found = result.issues.find(item => item.code === 'DUPLICATE_CHECK_FAILED')
        expect(found).to.include({ call: SEARCH_PATH, permitMessage: 'No permissions' })
        expect(found.message).to.include('could not run')
        expect(callsSince(mark, CREATE_PATH)).to.have.length(0)

        responses[SEARCH_PATH] = envelope([])
        const retried = await resubmit('no-search')
        expect(retried.status).to.equal('complete')
        expect(retried.issues.map(item => item.code)).to.not.include('DUPLICATE_CHECK_FAILED')
        expect(callsSince(mark, CREATE_PATH)).to.have.length(1)
      })

      it('stays unknown with DUPLICATE_CHECK_FAILED when ByIds fails', async function () {
        const mark = await submitUnknown('no-by-ids')
        responses[SEARCH_PATH] = envelope([42])
        responses[BY_IDS_PATH] = { httpStatus: 502 }

        const result = await resubmit('no-by-ids')

        expect(result.status).to.equal('unknown')
        expect(result.issues.find(item => item.code === 'DUPLICATE_CHECK_FAILED')).to.include({ call: BY_IDS_PATH })
        expect(callsSince(mark, CREATE_PATH)).to.have.length(0)
      })

      it('stays unknown with DUPLICATE_CHECK_FAILED when ByIds returns fewer rows than Search found', async function () {
        const mark = await submitUnknown('rows-missing')
        responses[SEARCH_PATH] = envelope([42])
        responses[BY_IDS_PATH] = envelope([])

        const result = await resubmit('rows-missing')

        expect(result.status).to.equal('unknown')
        expect(result.issues.find(item => item.code === 'DUPLICATE_CHECK_FAILED')).to.include({ call: BY_IDS_PATH })
        expect(callsSince(mark, CREATE_PATH)).to.have.length(0)
      })

      it('stays unknown with DUPLICATE_CHECK_FAILED when Search answers with something other than a list of ids', async function () {
        for (const value of [null, { CaObjectId: 42 }, ['abc'], [42.5]]) {
          const submissionId = `bad-search-${requests.length}`
          const mark = await submitUnknown(submissionId)
          responses[SEARCH_PATH] = envelope(value)
          responses[BY_IDS_PATH] = envelope([caseRow()])

          const result = await resubmit(submissionId)

          expect(result.status, JSON.stringify(value)).to.equal('unknown')
          expect(result.issues.find(item => item.code === 'DUPLICATE_CHECK_FAILED'), JSON.stringify(value)).to.include({ call: SEARCH_PATH })
          expect(callsSince(mark, CREATE_PATH), JSON.stringify(value)).to.have.length(0)
        }
      })

      it('accepts ids Search sends as numeric strings', async function () {
        const mark = await submitUnknown('string-ids')
        responses[SEARCH_PATH] = envelope(['42'])
        responses[BY_IDS_PATH] = envelope([caseRow()])

        const result = await resubmit('string-ids')

        expect(result.status).to.equal('complete')
        expect(callsSince(mark, BY_IDS_PATH)[0].data).to.deep.equal({ CaObjectIds: [42] })
        expect(callsSince(mark, CREATE_PATH)).to.have.length(0)
      })

      it('marks needsReview for a matching case whose DateCreated has no time zone', async function () {
        const mark = await submitUnknown('zone-less')
        const zoneLess = new Date().toISOString().replace('Z', '')
        responses[SEARCH_PATH] = envelope([42])
        responses[BY_IDS_PATH] = envelope([caseRow({ DateCreated: zoneLess })])

        const result = await resubmit('zone-less')

        expect(result.status).to.equal('needsReview')
        expect(result.issues.map(item => item.code)).to.include('DUPLICATE_AMBIGUOUS')
        expect(callsSince(mark, CREATE_PATH)).to.have.length(0)
      })

      it('treats a crashed sending submission as unknown', async function () {
        const mark = await submitUnknown('crashed')
        await editStatus('crashed', { status: 'sending', issues: [] })
        const lockFile = path.join(folderOf('crashed'), 'lock')
        await fs.writeFile(lockFile, '')
        const sixteenMinutesAgo = new Date(Date.now() - 16 * 60000)
        await fs.utimes(lockFile, sixteenMinutesAgo, sixteenMinutesAgo)
        responses[SEARCH_PATH] = envelope([42])
        responses[BY_IDS_PATH] = envelope([caseRow()])

        const result = await resubmit('crashed')

        expect(result.status).to.equal('complete')
        expect(result.caObjectId).to.equal(42)
        expect(callsSince(mark, SEARCH_PATH)).to.have.length(1)
        expect(callsSince(mark, CREATE_PATH)).to.have.length(0)
      })

      it('reruns a crashed pending submission from the start', async function () {
        responses[CREATE_PATH] = { Status: 1, Message: 'Refused', ErrorMessages: [] }
        await submit({}, { submissionId: 'crashed-pending' })
        await editStatus('crashed-pending', { status: 'pending', attempts: 0, attemptStartedAt: null, issues: [] })
        responses[CREATE_PATH] = envelope({ CaObjectId: 42, CaseNumber: '000042' })
        const mark = requests.length

        const result = await resubmit('crashed-pending')

        expect(result.status).to.equal('complete')
        expect(callsSince(mark, SEARCH_PATH)).to.have.length(0)
        expect(callsSince(mark, CREATE_PATH)).to.have.length(1)
      })

      it('redoes only the failed label on a partial submission', async function () {
        responses[UPDATE_PATH] = { Status: 1, Message: 'Label is retired.', ErrorMessages: [] }
        const first = await submit({}, { submissionId: 'label-retry' })
        expect(first.status).to.equal('partial')
        responses[UPDATE_PATH] = envelope(null)
        const mark = requests.length

        const result = await resubmit('label-retry')

        expect(result.status).to.equal('complete')
        expect(result.issues.map(item => item.code)).to.not.include('LABEL_FAILED')
        expect(callsSince(mark, CREATE_PATH)).to.have.length(0)
        expect(callsSince(mark, ADD_PATH)).to.have.length(0)
        expect(callsSince(mark, UPDATE_PATH)).to.have.length(1)
        expect(callsSince(mark, UPDATE_PATH)[0].data).to.deep.equal({ CaRelDocId: 7, LabelText: 'Site Plan' })
        expect(callsSince(mark, ADDRESS_READ_PATH)).to.have.length(1)
        expect((await readStatus('label-retry')).documents[0]).to.include({ uploadState: 'ok', labelState: 'ok' })
      })

      it('retries a label refused with No permissions', async function () {
        responses[UPDATE_PATH] = { Status: 1, Message: 'No permissions to perform this action.', ErrorMessages: [] }
        await submit({}, { submissionId: 'no-perm-retry' })
        responses[UPDATE_PATH] = envelope(null)
        const mark = requests.length

        const result = await resubmit('no-perm-retry')

        expect(result.status).to.equal('complete')
        expect(callsSince(mark, UPDATE_PATH)).to.have.length(1)
      })

      /** Docs read for a case whose upload of plan.pdf landed as `reldocsIds` despite the unknown reply. */
      const landedFiles = reldocsIds => () => {
        const labelled = new Set(requests.filter(item => item.path.endsWith(UPDATE_PATH)).map(item => String(item.data.CaRelDocId)))
        const files = reldocsIds.map(reldocsId => ({
          reldocsId,
          name: 'plan.pdf',
          size: 14,
          LabelText: labelled.has(reldocsId) ? 'Site Plan' : null
        }))
        return { ...OK, files }
      }

      it('adopts an upload that landed after an unknown upload', async function () {
        responses[ADD_PATH] = { httpStatus: 502 }
        await submit({}, { submissionId: 'adopt-upload' })
        responses[ADD_PATH] = uploadReply(7)
        responses[DOCS_READ_PATH] = landedFiles(['77'])
        const mark = requests.length

        const result = await resubmit('adopt-upload')

        expect(result.status).to.equal('complete')
        expect(result.sections.documents[0].upload).to.deep.equal({ ok: true, caRelDocId: 77 })
        expect(result.issues.map(item => item.code)).to.not.include('UPLOAD_UNKNOWN')
        expect(callsSince(mark, ADD_PATH)).to.have.length(0)
        expect(callsSince(mark, UPDATE_PATH)[0].data).to.deep.equal({ CaRelDocId: 77, LabelText: 'Site Plan' })
      })

      it('does not upload again when the case files reply has no files list', async function () {
        responses[ADD_PATH] = { httpStatus: 502 }
        await submit({}, { submissionId: 'files-unreadable' })
        responses[ADD_PATH] = uploadReply(7)
        responses[DOCS_READ_PATH] = { ...OK, files: null }
        const mark = requests.length

        const result = await resubmit('files-unreadable')

        expect(result.status).to.equal('partial')
        expect(result.issues.find(item => item.code === 'UPLOAD_UNKNOWN')).to.include({ section: 'documents', index: 0, call: DOCS_READ_PATH })
        expect(callsSince(mark, ADD_PATH)).to.have.length(0)
      })

      it('uploads again when an unknown upload did not land', async function () {
        responses[ADD_PATH] = { httpStatus: 502 }
        await submit({}, { submissionId: 'reupload' })
        responses[ADD_PATH] = uploadReply(7)
        const mark = requests.length

        const result = await resubmit('reupload')

        expect(result.status).to.equal('complete')
        expect(callsSince(mark, ADD_PATH)).to.have.length(1)
      })

      it('marks needsReview when several files could be the unknown upload', async function () {
        responses[ADD_PATH] = { httpStatus: 502 }
        await submit({}, { submissionId: 'two-landed' })
        responses[DOCS_READ_PATH] = landedFiles(['77', '78'])
        const mark = requests.length

        const result = await resubmit('two-landed')

        expect(result.status).to.equal('needsReview')
        const found = result.issues.find(item => item.code === 'DUPLICATE_AMBIGUOUS')
        expect(found).to.include({ section: 'documents', index: 0, call: DOCS_READ_PATH })
        expect(callsSince(mark, ADD_PATH)).to.have.length(0)
        expect(callsSince(mark, UPDATE_PATH)).to.have.length(0)
      })

      it('refuses complete, invalid and needsReview submissions', async function () {
        await submit({}, { submissionId: 'done' })
        for (const status of ['complete', 'invalid', 'needsReview']) {
          await editStatus('done', { status })
          const mark = requests.length

          const error = await rejectionOf(resubmit('done'))

          expect(error.Code, status).to.equal(202)
          expect(error.Message, status).to.match(new RegExp(`^NOT_RESUBMITTABLE: ${status}`))
          expect(requests.length, status).to.equal(mark)
        }
      })

      it('rejects for an unreadable status.json, an unknown id and a bad cacheDir', async function () {
        await submit({}, { submissionId: 'broken' })
        await fs.writeFile(path.join(folderOf('broken'), 'status.json'), '{ not json')
        const mark = requests.length

        const unreadable = await rejectionOf(resubmit('broken'))
        expect(unreadable).to.be.instanceOf(Error)
        expect(unreadable.message).to.include('status.json')

        const unknownId = await rejectionOf(resubmit('nope'))
        expect(unknownId).to.be.instanceOf(Error)
        expect(unknownId.message).to.include('nope')

        const badDir = await rejectionOf(maintain.permit.resubmit({ cacheDir: 'relative', submissionId: 'broken' }))
        expect(badDir).to.be.instanceOf(TypeError)
        const badId = await rejectionOf(resubmit('../x'))
        expect(badId).to.be.instanceOf(TypeError)
        expect(requests.length).to.equal(mark)
      })

      it('rejects a bad createTimeoutMs before touching the cache or the network', async function () {
        responses[CREATE_PATH] = { Status: 1, Message: 'Refused', ErrorMessages: [] }
        await submit({}, { submissionId: 'bad-timeout' })
        const statusBefore = await fs.readFile(path.join(folderOf('bad-timeout'), 'status.json'), 'utf8')
        const mark = requests.length

        for (const createTimeoutMs of [0, 999, 1e9, 1.5, '5000']) {
          const rejection = await rejectionOf(resubmit('bad-timeout', { createTimeoutMs }))
          expect(rejection, String(createTimeoutMs)).to.be.instanceOf(TypeError)
        }

        expect(requests.length).to.equal(mark)
        expect(await fs.readFile(path.join(folderOf('bad-timeout'), 'status.json'), 'utf8')).to.equal(statusBefore)
        expect(await fs.readdir(folderOf('bad-timeout'))).to.not.include('lock')
      })

      it('rejects a second concurrent resubmit with SUBMISSION_LOCKED and sends one create', async function () {
        responses[CREATE_PATH] = { Status: 1, Message: 'Refused', ErrorMessages: [] }
        await submit({}, { submissionId: 'race' })
        responses[SEARCH_PATH] = envelope([])
        const mark = requests.length

        // The first call's create request is held open until the second call has rejected.
        let createReceived
        const createArrived = new Promise(resolve => {
          createReceived = resolve
        })
        let releaseCreate
        const createReleased = new Promise(resolve => {
          releaseCreate = resolve
        })
        responses[CREATE_PATH] = async () => {
          createReceived()
          await createReleased
          return envelope({ CaObjectId: 42, CaseNumber: '000042' })
        }

        const firstCall = resubmit('race')
        await createArrived
        const secondError = await rejectionOf(resubmit('race'))
        releaseCreate()
        const firstResult = await firstCall

        expect(secondError.Code).to.equal(201)
        expect(secondError.Message).to.match(/^SUBMISSION_LOCKED/)
        expect(firstResult.status).to.equal('complete')
        expect(callsSince(mark, CREATE_PATH)).to.have.length(1)
      })
    })

    describe('resubmitFailed', function () {
      const SEARCH_PATH = 'Pll/CaseObject/Search'
      const retryAll = (options = {}) => maintain.permit.resubmitFailed({ cacheDir, ...options })
      const readStatusOf = async submissionId => {
        const now = new Date().toISOString()
        const file = path.join(cacheDir, now.slice(0, 7), now.slice(8, 10), submissionId, 'status.json')
        return JSON.parse(await fs.readFile(file, 'utf8'))
      }

      // A failed submission that was sent before runs the duplicate check first; it finds nothing here.
      beforeEach(function () {
        responses[SEARCH_PATH] = envelope([])
      })

      it('resubmits failed, unknown and partial submissions in turn', async function () {
        responses[CREATE_PATH] = { Status: 1, Message: 'Refused', ErrorMessages: [] }
        await submit({}, { submissionId: 'a-failed' })
        responses[CREATE_PATH] = { httpStatus: 502 }
        await submit({}, { submissionId: 'b-unknown' })
        const unknownStatus = await readStatusOf('b-unknown')
        const sixteenMinutesEarlier = new Date(Date.parse(unknownStatus.attemptStartedAt) - 16 * 60000).toISOString()
        const now = new Date().toISOString()
        const unknownFile = path.join(cacheDir, now.slice(0, 7), now.slice(8, 10), 'b-unknown', 'status.json')
        await fs.writeFile(unknownFile, JSON.stringify({ ...unknownStatus, attemptStartedAt: sixteenMinutesEarlier }))
        responses[CREATE_PATH] = envelope({ CaObjectId: 42, CaseNumber: '000042' })
        responses[ADD_PATH] = { Status: 1, Message: 'Upload refused', ErrorMessages: [] }
        await submit({}, { submissionId: 'c-partial' })
        expect((await readStatusOf('c-partial')).status).to.equal('partial')

        responses[ADD_PATH] = uploadReply(7)
        responses[SEARCH_PATH] = envelope([])
        const results = await retryAll()

        expect(results.map(item => item.submissionId)).to.deep.equal(['a-failed', 'b-unknown', 'c-partial'])
        expect(results.map(item => item.result.status)).to.deep.equal(['complete', 'complete', 'complete'])
        expect(results.every(item => item.skipped === undefined && item.error === undefined)).to.equal(true)
      })

      it('picks up a crashed submission whose lock has gone stale', async function () {
        responses[CREATE_PATH] = { Status: 1, Message: 'Refused', ErrorMessages: [] }
        await submit({}, { submissionId: 'crashed' })
        const now = new Date().toISOString()
        const folder = path.join(cacheDir, now.slice(0, 7), now.slice(8, 10), 'crashed')
        const status = await readStatusOf('crashed')
        await fs.writeFile(path.join(folder, 'status.json'), JSON.stringify({ ...status, status: 'pending' }))
        await fs.writeFile(path.join(folder, 'lock'), '')
        const longAgo = new Date(Date.now() - 3600000)
        await fs.utimes(path.join(folder, 'lock'), longAgo, longAgo)
        responses[CREATE_PATH] = envelope({ CaObjectId: 42, CaseNumber: '000042' })

        const results = await retryAll()

        expect(results).to.have.length(1)
        expect(results[0].result.status).to.equal('complete')
      })

      it('skips label-permission-only partial submissions with the reason', async function () {
        responses[UPDATE_PATH] = { Status: 1, Message: 'No permissions to perform this action.', ErrorMessages: [] }
        const first = await submit({}, { submissionId: 'no-label-rights' })
        expect(first.status).to.equal('partial')
        const mark = requests.length

        const results = await retryAll()

        expect(results).to.deep.equal([
          {
            submissionId: 'no-label-rights',
            skipped: 'LABEL_NOT_PERMITTED: grant Related Documents \u2013 Edit, then call resubmit'
          }
        ])
        expect(requests.length).to.equal(mark)
      })

      it('skips a locked submission and carries on after an error', async function () {
        responses[CREATE_PATH] = { Status: 1, Message: 'Refused', ErrorMessages: [] }
        await submit({}, { submissionId: 'a-locked' })
        await submit({}, { submissionId: 'b-broken' })
        await submit({}, { submissionId: 'c-fine' })
        const now = new Date().toISOString()
        const dayFolder = path.join(cacheDir, now.slice(0, 7), now.slice(8, 10))
        await fs.writeFile(path.join(dayFolder, 'a-locked', 'lock'), '')
        await fs.unlink(path.join(dayFolder, 'b-broken', 'submission.json'))
        responses[CREATE_PATH] = envelope({ CaObjectId: 42, CaseNumber: '000042' })

        const results = await retryAll()

        expect(results).to.have.length(3)
        expect(results[0]).to.deep.equal({ submissionId: 'a-locked', skipped: 'SUBMISSION_LOCKED' })
        expect(results[1].submissionId).to.equal('b-broken')
        expect(results[1].error).to.include('submission.json')
        expect(results[2].result.status).to.equal('complete')
      })

      it('respects limit and the statuses option', async function () {
        responses[CREATE_PATH] = { Status: 1, Message: 'Refused', ErrorMessages: [] }
        await submit({}, { submissionId: 'one' })
        await submit({}, { submissionId: 'two' })
        await submit({}, { submissionId: 'three' })
        responses[CREATE_PATH] = envelope({ CaObjectId: 42, CaseNumber: '000042' })

        const limited = await retryAll({ limit: 2 })
        expect(limited.map(item => item.submissionId)).to.deep.equal(['one', 'two'])
        expect((await readStatusOf('three')).status).to.equal('failed')

        const none = await retryAll({ statuses: ['unknown'] })
        expect(none).to.deep.equal([])
        expect((await readStatusOf('three')).status).to.equal('failed')

        const rest = await retryAll()
        expect(rest.map(item => item.submissionId)).to.deep.equal(['three'])
      })

      it('rejects a bad cacheDir or limit', async function () {
        const badDir = await rejectionOf(maintain.permit.resubmitFailed({ cacheDir: 'relative' }))
        expect(badDir).to.be.instanceOf(TypeError)
        const badLimit = await rejectionOf(retryAll({ limit: 0 }))
        expect(badLimit).to.be.instanceOf(TypeError)
      })
    })

    describe('submission lock', function () {
      /**
       * The lock functions are not exported from the package, so cache.ts is transpiled from src and
       * loaded directly; that lets two claims run against the same stale lock without timing tricks.
       */
      function loadSourceModule (sourceFile) {
        const ts = require('typescript')
        const Module = require('node:module')
        const { readFileSync, existsSync } = require('node:fs')
        const { outputText } = ts.transpileModule(readFileSync(sourceFile, 'utf8'), {
          compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true }
        })
        const loaded = new Module(sourceFile, module)
        loaded.filename = sourceFile
        loaded.paths = Module._nodeModulePaths(path.dirname(sourceFile))
        loaded.require = request => {
          const sourceCandidate = path.resolve(path.dirname(sourceFile), `${request}.ts`)
          if (request.startsWith('.') && existsSync(sourceCandidate)) {
            return loadSourceModule(sourceCandidate)
          }
          return Module.prototype.require.call(loaded, request)
        }
        loaded._compile(outputText, sourceFile)
        return loaded.exports
      }

      const cache = loadSourceModule(path.join(__dirname, '..', 'src', 'maintain', 'permitSubmission', 'cache.ts'))
      const FIFTEEN_MINUTES_MS = 15 * 60000

      let folder
      let lockFile
      beforeEach(async function () {
        folder = path.join(cacheDir, '2026-12', '17', 'locked')
        lockFile = path.join(folder, 'lock')
        await fs.mkdir(folder, { recursive: true })
      })

      const ageFile = async (file, minutes) => {
        const past = new Date(Date.now() - minutes * 60000)
        await fs.utimes(file, past, past)
      }

      it('writes a random token into the lock file', async function () {
        const lock = await cache.acquireLock(folder)

        const token = await fs.readFile(lockFile, 'utf8')
        await lock.release()

        expect(token).to.match(/^[0-9a-f]{32}$/)
        expect(await fs.access(lockFile).then(() => true, () => false)).to.equal(false)
      })

      it('leaves a lock whose token is not its own when releasing', async function () {
        const lock = await cache.acquireLock(folder)
        await fs.writeFile(lockFile, 'another-callers-token')

        await lock.release()

        expect(await fs.readFile(lockFile, 'utf8')).to.equal('another-callers-token')
      })

      it('refreshes the lock time', async function () {
        const lock = await cache.acquireLock(folder)
        await ageFile(lockFile, 10)

        await lock.refresh()

        const lockAgeMs = Date.now() - (await fs.stat(lockFile)).mtimeMs
        await lock.release()
        expect(lockAgeMs).to.be.lessThan(60000)
      })

      it('lets only one of two callers claim the same stale lock', async function () {
        await fs.writeFile(lockFile, 'crashed-callers-token')
        await ageFile(lockFile, 20)

        const outcomes = await Promise.all([
          cache.claimStaleLock(lockFile, FIFTEEN_MINUTES_MS),
          cache.claimStaleLock(lockFile, FIFTEEN_MINUTES_MS)
        ])

        expect(outcomes.filter(outcome => outcome === 'claimed')).to.have.length(1)
        expect(await fs.readdir(folder)).to.deep.equal([])
      })

      it('puts back a fresh lock that replaced the stale one before the claim', async function () {
        await fs.writeFile(lockFile, 'fresh-callers-token')

        const outcome = await cache.claimStaleLock(lockFile, FIFTEEN_MINUTES_MS)

        expect(outcome).to.equal('held')
        expect(await fs.readFile(lockFile, 'utf8')).to.equal('fresh-callers-token')
      })

      it('lets only one of two acquirers take over a stale lock', async function () {
        await fs.writeFile(lockFile, 'crashed-callers-token')
        await ageFile(lockFile, 20)

        const outcomes = await Promise.allSettled([cache.acquireLock(folder), cache.acquireLock(folder)])

        const winners = outcomes.filter(outcome => outcome.status === 'fulfilled')
        const losers = outcomes.filter(outcome => outcome.status === 'rejected')
        expect(winners).to.have.length(1)
        expect(losers).to.have.length(1)
        expect(losers[0].reason.Code).to.equal(201)
        const token = await fs.readFile(lockFile, 'utf8')
        expect(token).to.not.equal('crashed-callers-token')
        await winners[0].value.release()
      })

      it('refuses to refresh a lock whose token is not its own', async function () {
        const lock = await cache.acquireLock(folder)
        await fs.writeFile(lockFile, 'another-callers-token')
        await ageFile(lockFile, 10)

        await lock.refresh()

        const lockAgeMs = Date.now() - (await fs.stat(lockFile)).mtimeMs
        expect(lockAgeMs).to.be.greaterThan(9 * 60000)
      })

      it('rejects assertHeld with SUBMISSION_LOCKED once the lock is taken over or gone', async function () {
        const lock = await cache.acquireLock(folder)
        await lock.assertHeld()

        await fs.writeFile(lockFile, 'another-callers-token')
        const takenOver = await rejectionOf(lock.assertHeld())
        await fs.rm(lockFile)
        const gone = await rejectionOf(lock.assertHeld())

        expect(takenOver.Code).to.equal(201)
        expect(takenOver.Message).to.match(/^SUBMISSION_LOCKED/)
        expect(gone.Code).to.equal(201)
      })

      it('stops before the create call when another call took the lock over meanwhile', async function () {
        let statusAtTakeover = null
        let lockedFolder = null
        // The last rule request is the gate: the lock is replaced as if a stalled call lost it.
        responses['Ams/Designer/GlobalPreference'] = async () => {
          ;[lockedFolder] = await findLockedFolders()
          await fs.writeFile(path.join(lockedFolder, 'lock'), 'another-callers-token')
          statusAtTakeover = await fs.readFile(path.join(lockedFolder, 'status.json'), 'utf8')
          return envelope('pdf|txt')
        }

        const rejection = await rejectionOf(submit({}, { submissionId: 'taken-over' }))

        expect(rejection.Code).to.equal(201)
        expect(rejection.Message).to.match(/^SUBMISSION_LOCKED/)
        expect(createCalls()).to.equal(0)
        expect(await fs.readFile(path.join(lockedFolder, 'status.json'), 'utf8')).to.equal(statusAtTakeover)
        expect(await fs.readFile(path.join(lockedFolder, 'lock'), 'utf8')).to.equal('another-callers-token')
      })

      it('stops before the next document upload when another call took the lock over meanwhile', async function () {
        const twoDocuments = [
          { label: 'Site Plan', fileName: 'plan.pdf', content: Buffer.from('%PDF-one') },
          { label: 'Photos', fileName: 'photo.pdf', content: Buffer.from('%PDF-two') }
        ]
        responses[ADD_PATH] = { Status: 1, Message: 'Upload refused', ErrorMessages: [] }
        const first = await submit({ documents: twoDocuments }, { submissionId: 'upload-taken-over' })
        expect(first.status).to.equal('partial')
        const mark = requests.length
        let lockedFolder = null
        let statusAtTakeover = null
        responses[ADD_PATH] = async () => {
          ;[lockedFolder] = await findLockedFolders()
          await fs.writeFile(path.join(lockedFolder, 'lock'), 'another-callers-token')
          statusAtTakeover = await fs.readFile(path.join(lockedFolder, 'status.json'), 'utf8')
          return uploadReply(7)
        }

        const rejection = await rejectionOf(maintain.permit.resubmit({ cacheDir, submissionId: 'upload-taken-over' }))

        expect(rejection.Code).to.equal(201)
        expect(requests.slice(mark).filter(captured => captured.path.endsWith(ADD_PATH))).to.have.length(1)
        expect(await fs.readFile(path.join(lockedFolder, 'status.json'), 'utf8')).to.equal(statusAtTakeover)
      })

      /**
       * Simulates another call taking the lock over and finishing the submission: a foreign token in the
       * lock and the winner's own status.json. Resolves with the winner's status.json text.
       */
      async function takeOverAndFinish (lockedFolder) {
        await fs.writeFile(path.join(lockedFolder, 'lock'), 'winning-callers-token')
        const winnerStatus = JSON.stringify({ submissionId: path.basename(lockedFolder), status: 'complete', caObjectId: 99, winner: true })
        await fs.writeFile(path.join(lockedFolder, 'status.json'), winnerStatus)
        return winnerStatus
      }

      it('writes nothing after a takeover during rule loading, even when the rule request then fails', async function () {
        let lockedFolder = null
        let winnerStatus = null
        responses['Ams/Designer/GlobalPreference'] = async () => {
          ;[lockedFolder] = await findLockedFolders()
          winnerStatus = await takeOverAndFinish(lockedFolder)
          return { httpStatus: 502 }
        }

        const rejection = await rejectionOf(submit({}, { submissionId: 'rules-taken-over' }))

        expect(rejection?.Code).to.equal(201)
        expect(createCalls()).to.equal(0)
        expect(requests.filter(captured => captured.path.endsWith(ADD_PATH))).to.have.length(0)
        expect(await fs.readFile(path.join(lockedFolder, 'status.json'), 'utf8')).to.equal(winnerStatus)
      })

      it('writes nothing after a takeover during a document upload', async function () {
        const twoDocuments = [
          { label: 'Site Plan', fileName: 'plan.pdf', content: Buffer.from('%PDF-one') },
          { label: 'Photos', fileName: 'photo.pdf', content: Buffer.from('%PDF-two') }
        ]
        let lockedFolder = null
        let winnerStatus = null
        responses[ADD_PATH] = async () => {
          ;[lockedFolder] = await findLockedFolders()
          winnerStatus = await takeOverAndFinish(lockedFolder)
          return uploadReply(7)
        }

        const rejection = await rejectionOf(submit({ documents: twoDocuments }, { submissionId: 'doc-taken-over' }))

        expect(rejection?.Code).to.equal(201)
        expect(createCalls()).to.equal(1)
        expect(requests.filter(captured => captured.path.endsWith(ADD_PATH))).to.have.length(1)
        expect(await fs.readFile(path.join(lockedFolder, 'status.json'), 'utf8')).to.equal(winnerStatus)
      })

      it('writes nothing after a takeover during the create call, which then fails', async function () {
        let lockedFolder = null
        let winnerStatus = null
        responses[CREATE_PATH] = async () => {
          ;[lockedFolder] = await findLockedFolders()
          winnerStatus = await takeOverAndFinish(lockedFolder)
          return { httpStatus: 502 }
        }

        const rejection = await rejectionOf(submit({}, { submissionId: 'create-taken-over' }))

        expect(rejection?.Code).to.equal(201)
        expect(createCalls()).to.equal(1)
        expect(requests.filter(captured => captured.path.endsWith(ADD_PATH))).to.have.length(0)
        expect(await fs.readFile(path.join(lockedFolder, 'status.json'), 'utf8')).to.equal(winnerStatus)
      })

      it('refreshes the lock before the create call', async function () {
        let lockAgeAtCreateMs = null
        responses['Pll/BusCaseDocLabel/GetByBusCaseId'] = async () => {
          const [lockedFolder] = await findLockedFolders()
          await ageFile(path.join(lockedFolder, 'lock'), 10)
          return envelope([{ LabelId: 1, LabelText: 'Site Plan', RequiredFlag: 'Y' }])
        }
        responses[CREATE_PATH] = async () => {
          const [lockedFolder] = await findLockedFolders()
          lockAgeAtCreateMs = Date.now() - (await fs.stat(path.join(lockedFolder, 'lock'))).mtimeMs
          return envelope({ CaObjectId: 42, CaseNumber: '000042' })
        }

        const result = await submit({}, { submissionId: 'refreshed' })

        expect(result.status).to.equal('complete')
        expect(lockAgeAtCreateMs).to.be.a('number')
        expect(lockAgeAtCreateMs).to.be.lessThan(60000)
      })

      /** Submission folders under today's date that hold a lock file. */
      async function findLockedFolders () {
        const now = new Date().toISOString()
        const dayFolder = path.join(cacheDir, now.slice(0, 7), now.slice(8, 10))
        const found = []
        for (const name of await fs.readdir(dayFolder)) {
          if (await fs.access(path.join(dayFolder, name, 'lock')).then(() => true, () => false)) {
            found.push(path.join(dayFolder, name))
          }
        }
        return found
      }
    })

    describe('rotateSubmissions', function () {
      const DAY_MS = 86400000
      const daysAgo = days => new Date(Date.now() - days * DAY_MS)
      const rotate = options => maintain.permit.rotateSubmissions({ cacheDir, ...options })
      const exists = target => fs.access(target).then(() => true, () => false)

      /** Writes a cache folder by hand so a test controls its date, status and lock. */
      async function seedSubmission (submissionId, createdAt, status) {
        const iso = createdAt.toISOString()
        const folder = path.join(cacheDir, iso.slice(0, 7), iso.slice(8, 10), submissionId)
        await fs.mkdir(path.join(folder, 'files'), { recursive: true })
        const statusFile = {
          submissionId,
          status,
          createdAt: iso,
          updatedAt: iso,
          attempts: 1,
          attemptStartedAt: null,
          caObjectId: 42,
          caseNumber: '000042',
          documents: [],
          issues: []
        }
        await fs.writeFile(path.join(folder, 'status.json'), JSON.stringify(statusFile))
        return folder
      }

      it('removes complete and invalid submissions older than the cutoff', async function () {
        const oldComplete = await seedSubmission('old-complete', daysAgo(40), 'complete')
        const oldInvalid = await seedSubmission('old-invalid', daysAgo(35), 'invalid')
        const newComplete = await seedSubmission('new-complete', daysAgo(2), 'complete')

        const outcome = await rotate({ olderThanDays: 30 })

        expect(outcome.removed.sort()).to.deep.equal(['old-complete', 'old-invalid'])
        expect(outcome.kept).to.deep.equal(['new-complete'])
        expect(await exists(oldComplete)).to.equal(false)
        expect(await exists(oldInvalid)).to.equal(false)
        expect(await exists(newComplete)).to.equal(true)
      })

      it('keeps unfinished submissions unless includeUnfinished is true', async function () {
        const statuses = ['failed', 'unknown', 'partial', 'needsReview', 'pending', 'sending']
        for (const status of statuses) {
          await seedSubmission(`old-${status}`, daysAgo(60), status)
        }

        const kept = await rotate({ olderThanDays: 30 })
        expect(kept.removed).to.deep.equal([])
        expect(kept.kept).to.have.length(statuses.length)

        const removed = await rotate({ olderThanDays: 30, includeUnfinished: true })
        expect(removed.removed).to.have.length(statuses.length)
        expect(removed.kept).to.deep.equal([])
      })

      it('skips a folder with a fresh lock but not one with a stale lock', async function () {
        const freshLocked = await seedSubmission('fresh-lock', daysAgo(60), 'complete')
        const staleLocked = await seedSubmission('stale-lock', daysAgo(60), 'complete')
        await fs.writeFile(path.join(freshLocked, 'lock'), '')
        await fs.writeFile(path.join(staleLocked, 'lock'), '')
        const longAgo = new Date(Date.now() - 3600000)
        await fs.utimes(path.join(staleLocked, 'lock'), longAgo, longAgo)

        const outcome = await rotate({ olderThanDays: 30 })

        expect(outcome.removed).to.deep.equal(['stale-lock'])
        expect(outcome.kept).to.deep.equal(['fresh-lock'])
        expect(await exists(freshLocked)).to.equal(true)
      })

      it('removes empty day and month folders', async function () {
        const oldFolder = await seedSubmission('old', new Date('2026-01-05T10:00:00Z'), 'complete')
        const keptFolder = await seedSubmission('keeper', new Date('2026-02-05T10:00:00Z'), 'failed')
        await fs.mkdir(path.join(cacheDir, '2025-12', '01'), { recursive: true })

        await rotate({ olderThanDays: 30 })

        expect(await exists(oldFolder)).to.equal(false)
        expect(await exists(path.join(cacheDir, '2026-01'))).to.equal(false)
        expect(await exists(path.join(cacheDir, '2025-12'))).to.equal(false)
        expect(await exists(keptFolder)).to.equal(true)
        expect(await exists(path.join(cacheDir, '2026-02', '05'))).to.equal(true)
      })

      it('leaves unrelated files and folders in cacheDir alone', async function () {
        await seedSubmission('old', daysAgo(60), 'complete')
        await fs.mkdir(path.join(cacheDir, 'notes'))
        await fs.writeFile(path.join(cacheDir, 'readme.txt'), 'keep')

        await rotate({ olderThanDays: 30 })

        expect(await exists(path.join(cacheDir, 'notes'))).to.equal(true)
        expect(await exists(path.join(cacheDir, 'readme.txt'))).to.equal(true)
      })

      it('dates an unreadable submission from its folder and keeps it by default', async function () {
        const folder = await seedSubmission('broken', new Date('2026-01-05T10:00:00Z'), 'complete')
        await fs.writeFile(path.join(folder, 'status.json'), '{ not json')
        const recent = await seedSubmission('recent-broken', daysAgo(1), 'complete')
        await fs.writeFile(path.join(recent, 'status.json'), '{ not json')

        const byDefault = await rotate({ olderThanDays: 30 })
        expect(byDefault.removed).to.deep.equal([])
        expect(byDefault.kept.sort()).to.deep.equal(['broken', 'recent-broken'])

        const everything = await rotate({ olderThanDays: 30, includeUnfinished: true })
        expect(everything.removed).to.deep.equal(['broken'])
        expect(everything.kept).to.deep.equal(['recent-broken'])
        expect(await exists(folder)).to.equal(false)
        expect(await exists(recent)).to.equal(true)
      })

      it('rejects a negative or fractional olderThanDays and a bad cacheDir', async function () {
        const seeded = await seedSubmission('old', daysAgo(60), 'complete')
        for (const olderThanDays of [-1, 1.5, '30', undefined, NaN]) {
          const error = await rejectionOf(rotate({ olderThanDays }))
          expect(error, String(olderThanDays)).to.be.instanceOf(TypeError)
        }
        const badDir = await rejectionOf(maintain.permit.rotateSubmissions({ cacheDir: 'relative', olderThanDays: 1 }))
        expect(badDir).to.be.instanceOf(TypeError)
        expect(await exists(seeded)).to.equal(true)
      })

      it('accepts zero days', async function () {
        const seeded = await seedSubmission('today', new Date(Date.now() - 1000), 'complete')
        const outcome = await rotate({ olderThanDays: 0 })
        expect(outcome.removed).to.deep.equal(['today'])
        expect(await exists(seeded)).to.equal(false)
      })
    })
  })
})

/**
 * Opt-in live test against a sandbox tenant. It creates one made-up case, checks
 * the uploaded document by downloading it, then deletes the case.
 * MAINTAIN_SUBMIT_CASE_LIVE=true is required so the ordinary suite never writes. The inputs fit
 * the TUTBLDGRES test template (see README); a template with other required
 * details needs different values. Runs only when every variable below is set.
 */
describe('Maintain: permit.submitCase (live)', function () {
  const REQUIRED_VARIABLES = [
    'MAINTAIN_HOST',
    'MAINTAIN_LOGIN',
    'MAINTAIN_PASSWORD',
    'MAINTAIN_TEMPLATE_BUS_CASE_ID'
  ]
  const liveEnabled = REQUIRED_VARIABLES.every(name => Boolean(process.env[name]))
    && process.env.MAINTAIN_ALLOW_WRITES === 'true'
    && process.env.MAINTAIN_SUBMIT_CASE_LIVE === 'true'
  const siteSuffix = new Date().toISOString().replace(/[-:.TZ]/g, '')
  const siteContent = Buffer.from('synthetic site plan\n')
  let liveCacheDir
  let createdCaObjectId = null

  this.timeout(180000)

  // Reads the case id from the status.json this run cached, if it got that far.
  async function cachedCaObjectId(cacheDir) {
    for (const month of await fs.readdir(cacheDir)) {
      for (const day of await fs.readdir(path.join(cacheDir, month))) {
        for (const submissionId of await fs.readdir(path.join(cacheDir, month, day))) {
          try {
            const status = JSON.parse(await fs.readFile(path.join(cacheDir, month, day, submissionId, 'status.json'), 'utf8'))
            if (typeof status.caObjectId === 'number') {
              return status.caObjectId
            }
          } catch (_) {}
        }
      }
    }
    return null
  }

  before(async function () {
    if (!liveEnabled) {
      this.skip()
    }
    maintain.configure(process.env.MAINTAIN_HOST, {
      gatewayEnabled: process.env.MAINTAIN_GATEWAY_ENABLED === 'true'
    })
    await maintain.authenticate(process.env.MAINTAIN_LOGIN, process.env.MAINTAIN_PASSWORD)
    liveCacheDir = await fs.mkdtemp(path.join(os.tmpdir(), 'tu-live-submit-'))
  })

  after(async function () {
    // Delete only the case this run created, even when an assertion failed.
    try {
      if (createdCaObjectId === null && liveCacheDir) {
        // submitCase may have rejected after Permit created the case.
        createdCaObjectId = await cachedCaObjectId(liveCacheDir)
      }
      if (createdCaObjectId !== null) {
        await maintain.runRequest('Pll/CaseObject/DeleteCase', { CaObjectId: createdCaObjectId })
      }
    } finally {
      if (liveCacheDir) {
        await fs.rm(liveCacheDir, { recursive: true, force: true })
      }
    }
  })

  it('creates a complete case and the downloaded text matches the uploaded text', async function () {
    const result = await maintain.permit.submitCase({
      busCaseId: Number(process.env.MAINTAIN_TEMPLATE_BUS_CASE_ID),
      caseName: `TU-SPIKE ${siteSuffix}`,
      location: '100 TEST ST',
      addresses: [{
        streetNumber: '100', streetName: 'TEST', streetType: 'ST', city: 'ST LOUIS', state: 'MO', zip: '63103'
      }],
      people: [{ role: 'TUTAPPL', name: 'TU Test Applicant', address: '100 TEST ST' }],
      dataDetails: {
        TUTDESC: 'Synthetic probe', TUTSQFT: 120, TUTSTART: '2026-12-18', TUTWORK: 'Alteration', TUTVAL: 1500
      },
      documents: [{ label: 'TU Site Plan', fileName: 'tu-probe.txt', content: siteContent }]
    }, { cacheDir: liveCacheDir })

    createdCaObjectId = result.caObjectId
    expect(result.issues, JSON.stringify(result.issues.map(issue => issue.code))).to.deep.equal([])
    expect(result.status).to.equal('complete')
    expect(result.caObjectId).to.be.a('number')
    expect(result.sections.documents).to.have.length(1)

    for (const document of result.sections.documents) {
      expect(document.upload.ok).to.equal(true)
      const downloaded = await maintain.runDownloadRequest('Pll/CaseRelDocs/Download', {
        CaRelDocsId: document.upload.caRelDocId
      })
      expect(String(downloaded), 'downloaded text should equal the uploaded text').to.equal(siteContent.toString())
    }
  })
})
