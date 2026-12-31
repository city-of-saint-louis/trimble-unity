'use strict'

const http = require('node:http')
const { expect } = require('chai')
const tu = require('../dist/index.js')

describe('Construct runRequest', function () {
  let server
  let received

  before(function (done) {
    server = http.createServer((request, response) => {
      let body = ''
      request.on('data', chunk => { body += chunk })
      request.on('end', () => {
        received = { method: request.method, url: request.url, body }
        response.setHeader('Content-Type', 'application/json')
        response.end('{"saved":true}')
      })
    })
    server.listen(0, '127.0.0.1', () => {
      tu.TrimbleUnity.configure(`127.0.0.1:${server.address().port}`, { secure: false })
      done()
    })
  })

  beforeEach(function () {
    received = undefined
  })

  after(function (done) {
    tu.TrimbleUnity.configure()
    server.close(done)
  })

  for (const method of ['POST', 'PUT', 'PATCH', 'DELETE', 'put']) {
    it(`sends the body with ${method}`, async function () {
      const result = await tu.TrimbleUnity.runRequest('Projects/1', method, { name: 'Bridge' })

      expect(result).to.deep.equal({ saved: true })
      expect(received.method).to.equal(method.toUpperCase())
      expect(JSON.parse(received.body)).to.deep.equal({ name: 'Bridge' })
    })
  }

  it('sends no body when none is given', async function () {
    await tu.TrimbleUnity.runRequest('Projects/1', 'DELETE')
    expect(received.body).to.equal('')
  })

  it('sends query parameters with any method', async function () {
    await tu.TrimbleUnity.runRequest('Projects', 'GET', undefined, { pageSize: 5 })
    expect(received.url).to.equal('/api/v2/Projects?pageSize=5')

    await tu.TrimbleUnity.runRequest('Projects/1', 'PUT', { name: 'Bridge' }, { notify: true })
    expect(received.url).to.equal('/api/v2/Projects/1?notify=true')
  })

  for (const placeholder of [null, {}]) {
    it(`accepts ${JSON.stringify(placeholder)} in place of a body on a GET request`, async function () {
      await tu.TrimbleUnity.runRequest('Projects', 'GET', placeholder, { pageSize: 5 })
      expect(received).to.deep.equal({ method: 'GET', url: '/api/v2/Projects?pageSize=5', body: '' })
    })
  }

  it('refuses a body on a GET request instead of dropping it', async function () {
    let rejection
    try {
      await tu.TrimbleUnity.runRequest('Projects', 'GET', { name: 'Bridge' })
    } catch (error) {
      rejection = error
    }
    expect(rejection?.Code).to.equal(9)
    expect(rejection.Message).to.equal('A GET request cannot have a body. Use query_params instead.')
    expect(received).to.equal(undefined)
  })
})
