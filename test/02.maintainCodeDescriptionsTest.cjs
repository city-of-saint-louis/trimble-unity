'use strict'

const http = require('node:http')
const { expect } = require('chai')
const axios = require('axios')
const tu = require('../dist/index.js')
const contract = require('./contracts/ams-designer-code-descriptions.openapi.json')
const { validate, requestDataSchema, responseSchema } = require('./contracts/openapiValidator.cjs')

try {
  require('dotenv').config()
} catch (_) {}

/**
 * Tests and contracts for the Unity Maintain Ams/Designer Code Description endpoints:
 *
 *   AddCodeDescription, CodeDescriptions, DeleteCodeDescriptions, UpdateCodeDescription
 *
 * The contract (test/contracts/ams-designer-code-descriptions.openapi.json) is a
 * snapshot of Trimble's published OpenAPI document. The suites check that:
 *
 *   1. the wrapper's public signatures stay stable (positional argument order),
 *   2. every request the wrapper builds conforms to the contract's request schema,
 *   3. the HTTP request on the wire is what the service expects
 *      (path, form encoding, JSON `data` field, auth header),
 *   4. contract-conformant responses resolve and error responses reject,
 *   5. (opt-in) a live tenant still honours the contract end to end.
 */

const maintain = tu.maintain
const designer = () => maintain.API.Ams.Designer

/**
 * Public signature contract — the positional order callers rely on.
 * Order matches the property order in Trimble's OpenAPI document, which is the
 * order the endpoint generator (apiDefinitionBuilder/builder.js) emits.
 */
const ENDPOINTS = {
  AddCodeDescription: {
    path: '/Ams/Designer/AddCodeDescription',
    args: ['Code', 'CodeType', 'Description', 'CategoryCode', 'IsActive', 'WorkflowOnly'],
    sample: { Code: 'OPEN', CodeType: 'WOSTATUS', Description: 'Open', CategoryCode: 'ACTIVE', IsActive: true, WorkflowOnly: false }
  },
  CodeDescriptions: {
    path: '/Ams/Designer/CodeDescriptions',
    args: ['CodeType', 'IncludeInactive'],
    sample: { CodeType: 'WOSTATUS', IncludeInactive: true }
  },
  DeleteCodeDescriptions: {
    path: '/Ams/Designer/DeleteCodeDescriptions',
    args: ['Codes', 'CodeType'],
    sample: { Codes: ['OPEN', 'HOLD'], CodeType: 'WOSTATUS' }
  },
  UpdateCodeDescription: {
    path: '/Ams/Designer/UpdateCodeDescription',
    args: ['Code', 'CodeType', 'Description', 'CategoryCode', 'IsActive', 'WorkflowOnly'],
    sample: { Code: 'OPEN', CodeType: 'WOSTATUS', Description: 'Open (updated)', CategoryCode: '', IsActive: false, WorkflowOnly: true }
  }
}

const OK = { Status: 0, Message: null, ErrorMessages: [], WarningMessages: [], SuccessMessages: [] }

/** Contract-conformant success responses for each endpoint. */
const SUCCESS_RESPONSES = {
  AddCodeDescription: { ...OK, Value: { Code: 'OPEN', CodeType: 'WOSTATUS', Description: 'Open', IsActive: true } },
  CodeDescriptions: {
    ...OK,
    Value: [
      { Code: 'OPEN', CodeType: 'WOSTATUS', Description: 'Open', IsActive: true },
      { Code: 'HOLD', CodeType: 'WOSTATUS', Description: 'On hold', IsActive: false }
    ]
  },
  DeleteCodeDescriptions: { ...OK, Value: { OPEN: true, HOLD: false } },
  UpdateCodeDescription: { ...OK, Value: { Code: 'OPEN', CodeType: 'WOSTATUS', Description: 'Open (updated)', IsActive: false } }
}

const ERROR_RESPONSE = {
  Status: 1,
  Message: 'Invalid code type',
  ErrorMessages: [{
    MessageType: 0,
    Code: 1,
    Service: 'Ams/Designer',
    Name: 'InvalidCodeType',
    DebugDetails: null,
    DisplayText: 'Invalid code type',
    InnerMessage: null
  }],
  WarningMessages: [],
  SuccessMessages: [],
  Value: null
}

const argsFor = (name, values) => ENDPOINTS[name].args.map(a => values[a])

/** Stub the HTTP transport and record requests made by the generated API methods. */
let originalAxiosPost
function captureRequests () {
  const calls = []
  originalAxiosPost = axios.post
  axios.post = async function (url, body) {
    const servicePath = new URL(url).pathname.replace(/^\/api\/protected\//, '')
    const form = new URLSearchParams(body)
    const postData = JSON.parse(form.get('data'))
    calls.push({ servicePath, postData })
    return { data: SUCCESS_RESPONSES[servicePath.split('/').pop()] || OK }
  }
  return calls
}

function restoreRunRequest () {
  axios.post = originalAxiosPost
}

describe('Maintain: Ams/Designer Code Descriptions', function () {
  // ─── The contract document itself ──────────────────────────────────────────

  describe('contract document', function () {
    it('covers exactly the four Code Description endpoints', function () {
      expect(Object.keys(contract.paths).sort()).to.deep.equal(Object.values(ENDPOINTS).map(e => e.path).sort())
    })

    it('contract success fixtures conform to the response schemas', function () {
      for (const [name, ep] of Object.entries(ENDPOINTS)) {
        const errors = validate(responseSchema(contract, ep.path), SUCCESS_RESPONSES[name], contract)
        expect(errors, name).to.deep.equal([])
      }
    })

    it('rejects a response whose Value has the wrong shape (validator self-check)', function () {
      const bad = { ...OK, Value: { Code: 1, CodeType: 'WOSTATUS', Description: 'x', IsActive: 'yes' } }
      const errors = validate(responseSchema(contract, ENDPOINTS.AddCodeDescription.path), bad, contract)
      expect(errors).to.have.length(2)
    })
  })

  // ─── Signature + request contract (no network) ─────────────────────────────

  describe('request contract', function () {
    let calls

    beforeEach(function () {
      maintain.configure('https://contract.test/api/protected')
      calls = captureRequests()
    })
    afterEach(restoreRunRequest)

    for (const [name, ep] of Object.entries(ENDPOINTS)) {
      describe(name, function () {
        const dataSchema = requestDataSchema(contract, ep.path)
        const required = dataSchema.required || []
        const optional = ep.args.filter(a => !required.includes(a))

        it('is exposed on API.Ams.Designer', function () {
          expect(designer()[name]).to.be.a('function')
        })

        it('signature table lists every contract property, and no others', function () {
          expect([...ep.args].sort()).to.deep.equal(Object.keys(dataSchema.properties).sort())
        })

        it('posts to the contract path', async function () {
          await designer()[name](...argsFor(name, ep.sample))
          expect(calls).to.have.length(1)
          expect('/' + calls[0].servicePath).to.equal(ep.path)
        })

        it('maps positional arguments to the contract property names', async function () {
          await designer()[name](...argsFor(name, ep.sample))
          expect(calls[0].postData).to.deep.equal(ep.sample)
        })

        it('builds a request body that conforms to the contract', async function () {
          await designer()[name](...argsFor(name, ep.sample))
          expect(validate(dataSchema, calls[0].postData, contract)).to.deep.equal([])
        })

        for (const field of required) {
          it(`refuses to send without required ${field}`, async function () {
            const values = { ...ep.sample, [field]: undefined }
            const error = await designer()[name](...argsFor(name, values)).then(() => undefined, rejection => rejection)
            expect(error).to.be.instanceOf(tu.TUError)
            expect(error.Message).to.equal(`Required input is missing for API call: ${ep.path.slice(1)} needs ${field}.`)
            expect(calls).to.have.length(0)
          })
        }

        if (optional.length > 0) {
          it(`leaves omitted optional inputs (${optional.join(', ')}) out of the request`, async function () {
            const values = { ...ep.sample }
            for (const f of optional) delete values[f]
            await designer()[name](...argsFor(name, values))
            for (const f of optional) expect(calls[0].postData, f).to.not.have.property(f)
            expect(validate(dataSchema, calls[0].postData, contract)).to.deep.equal([])
          })

          it(`sends optional inputs passed as null (${optional.join(', ')}) as null`, async function () {
            const values = { ...ep.sample }
            for (const f of optional) values[f] = null
            await designer()[name](...argsFor(name, values))
            for (const f of optional) expect(calls[0].postData[f], f).to.equal(null)
          })
        }
      })
    }

    it('UpdateCodeDescription passes an empty CategoryCode through (clears the category)', async function () {
      await designer().UpdateCodeDescription('OPEN', 'WOSTATUS', 'Open', '')
      expect(calls[0].postData.CategoryCode).to.equal('')
    })

    it('UpdateCodeDescription leaves CategoryCode out when omitted (keeps the existing category)', async function () {
      await designer().UpdateCodeDescription('OPEN', 'WOSTATUS', 'Open')
      expect(calls[0].postData).to.not.have.property('CategoryCode')
    })

    it('UpdateCodeDescription sends an explicit null CategoryCode as null', async function () {
      await designer().UpdateCodeDescription('OPEN', 'WOSTATUS', 'Open', null)
      expect(calls[0].postData.CategoryCode).to.equal(null)
    })
  })

  // ─── Wire contract against a local stub server ─────────────────────────────

  describe('wire contract (local stub server)', function () {
    let server
    let received
    let respondWith
    let savedHost
    const tenant = 'CLIENT_INSTANCENAME'
    const protectedPath = `/v1/api/protected/${tenant}`

    before(function (done) {
      savedHost = maintain.getBaseUrl()
      server = http.createServer((req, res) => {
        let body = ''
        req.on('data', chunk => { body += chunk })
        req.on('end', () => {
          const form = new URLSearchParams(body)
          received = {
            method: req.method,
            url: req.url,
            headers: req.headers,
            form,
            data: form.has('data') ? JSON.parse(form.get('data')) : undefined
          }
          const name = req.url.split('/').pop()
          const payload = respondWith ? respondWith(name) : SUCCESS_RESPONSES[name]
          res.writeHead(200, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify(payload))
        })
      })
      server.listen(0, '127.0.0.1', () => {
        maintain.configure(`http://127.0.0.1:${server.address().port}/v1/${tenant}`, { gatewayEnabled: true })
        maintain.setToken('contract-test-token')
        done()
      })
    })

    after(function (done) {
      maintain.setToken('')
      if (savedHost) maintain.configure(savedHost)
      server.close(done)
    })

    beforeEach(function () {
      received = undefined
      respondWith = undefined
      maintain.setToken('contract-test-token')
    })

    for (const [name, ep] of Object.entries(ENDPOINTS)) {
      describe(name, function () {
        it('POSTs form-encoded JSON `data` under the protected base URL', async function () {
          await designer()[name](...argsFor(name, ep.sample))
          expect(received.method).to.equal('POST')
          expect(received.url).to.equal(`${protectedPath}${ep.path}`)
          expect(received.headers['content-type']).to.include('application/x-www-form-urlencoded')
          expect(received.data).to.deep.equal(ep.sample)
          expect(validate(requestDataSchema(contract, ep.path), received.data, contract)).to.deep.equal([])
        })

        it('sends a bearer token in the Authorization header, not the body', async function () {
          await designer()[name](...argsFor(name, ep.sample))
          expect(received.headers.authorization).to.equal('bearer contract-test-token')
          expect(received.form.has('token')).to.equal(false)
        })

        it('resolves a Status 0 response that conforms to the contract', async function () {
          const result = await designer()[name](...argsFor(name, ep.sample))
          expect(result).to.deep.equal(SUCCESS_RESPONSES[name])
          expect(validate(responseSchema(contract, ep.path), result, contract)).to.deep.equal([])
        })

        it('rejects with the service response when Status is non-zero', async function () {
          respondWith = () => ERROR_RESPONSE
          let caught
          try {
            await designer()[name](...argsFor(name, ep.sample))
          } catch (err) {
            caught = err
          }
          expect(caught).to.be.instanceOf(tu.TUError)
          expect(caught.Response).to.deep.equal(ERROR_RESPONSE)
          expect(validate(responseSchema(contract, ep.path), caught.Response, contract)).to.deep.equal([])
        })
      })
    }

    it('authenticates on the public scope without sending an existing bearer token', async function () {
      respondWith = name => name === 'Authenticate' ? { ...OK, Value: { Token: 'new-token' } } : undefined
      await maintain.authenticate('user', 'password')
      expect(received.url).to.equal(`/v1/api/public/${tenant}/General/Authentication/Authenticate`)
      expect(received.headers.authorization).to.equal(undefined)
      expect(received.data).to.deep.equal({ LoginName: 'user', Password: 'password' })
      expect(maintain.getToken()).to.equal('new-token')
    })

    it('routes attachment downloads through api-download/protected', async function () {
      respondWith = () => OK
      await maintain.API.Ams.Attachments.DownloadWorkOrderAttachment(123)
      expect(received.url).to.equal(`/v1/api-download/protected/${tenant}/Ams/Attachments/DownloadWorkOrderAttachment`)
      expect(received.headers.authorization).to.equal('bearer contract-test-token')
      expect(received.data).to.deep.equal({ AttachmentId: 123 })
    })
  })

  // ─── Live contract (opt-in; writes to the tenant) ──────────────────────────

  describe('live contract (Unity Maintain tenant)', function () {
    const baseUrl = process.env.MAINTAIN_HOST
    const gatewayEnabled = process.env.MAINTAIN_GATEWAY_ENABLED === 'true'
    const login = process.env.MAINTAIN_LOGIN
    const password = process.env.MAINTAIN_PASSWORD
    const codeType = process.env.MAINTAIN_CODE_DESC_CODE_TYPE
    const allowWrites = process.env.MAINTAIN_ALLOW_WRITES === 'true'

    // Short, unique, upper-case code so a failed run is easy to spot and clean up
    const code = 'TU' + Date.now().toString(36).slice(-6).toUpperCase()
    let created = false

    this.timeout(60000)

    const conforms = (name, response) => {
      expect(validate(responseSchema(contract, ENDPOINTS[name].path), response, contract), name).to.deep.equal([])
    }

    before(async function () {
      if (!baseUrl || !login || !password || !codeType || !allowWrites) {
        this.skip()
      }
      maintain.configure(baseUrl, { gatewayEnabled })
      await maintain.authenticate(login, password)
    })

    after(async function () {
      if (created) {
        try { await designer().DeleteCodeDescriptions([code], codeType) } catch (_) {}
      }
    })

    it('CodeDescriptions lists the code type', async function () {
      const res = await designer().CodeDescriptions(codeType, true)
      conforms('CodeDescriptions', res)
      expect(res.Value).to.be.an('array')
    })

    it('AddCodeDescription creates a code', async function () {
      const res = await designer().AddCodeDescription(code, codeType, 'trimble-unity contract test', undefined, true)
      created = true
      conforms('AddCodeDescription', res)
      expect(res.Value.Code).to.equal(code)
      expect(res.Value.CodeType).to.equal(codeType)
    })

    it('UpdateCodeDescription changes the description', async function () {
      const res = await designer().UpdateCodeDescription(code, codeType, 'trimble-unity contract test (updated)', undefined, false)
      conforms('UpdateCodeDescription', res)
      expect(res.Value.Description).to.equal('trimble-unity contract test (updated)')
      expect(res.Value.IsActive).to.equal(false)

      const list = await designer().CodeDescriptions(codeType, true)
      const found = list.Value.find(c => c.Code === code)
      expect(found, 'updated code is listed').to.be.an('object')
      expect(found.Description).to.equal('trimble-unity contract test (updated)')
    })

    it('DeleteCodeDescriptions removes the code', async function () {
      const res = await designer().DeleteCodeDescriptions([code], codeType)
      conforms('DeleteCodeDescriptions', res)
      expect(res.Value[code]).to.equal(true)
      created = false

      const list = await designer().CodeDescriptions(codeType, true)
      expect(list.Value.map(c => c.Code)).to.not.include(code)
    })
  })
})
