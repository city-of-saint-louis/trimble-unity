'use strict'

const fs = require('node:fs/promises')
const http = require('node:http')
const os = require('node:os')
const path = require('node:path')
const { expect } = require('chai')
const tu = require('../dist/index.js')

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

  /** The response for a path: an envelope, or `{ httpStatus }` for a raw HTTP error. */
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
      req.on('end', () => {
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
})
