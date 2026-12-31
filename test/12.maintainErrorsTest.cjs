'use strict'

const http = require('node:http')
const { expect } = require('chai')
const tu = require('../dist/index.js')

const REFUSAL = {
  Status: 1,
  Message: 'Not authorized',
  ErrorMessages: [{ Service: 'WorkOrder', Name: 'ItemNotFound', DisplayText: 'Work order not found' }],
  WarningMessages: [],
  SuccessMessages: [],
  Value: null
}

async function captureRejection(promise) {
  let resolved
  try {
    resolved = await promise
  } catch (error) {
    return error
  }
  throw new Error(`Expected the promise to reject, but it resolved with ${JSON.stringify(resolved)}.`)
}

describe('Maintain errors', function () {
  const client = new tu.maintain.TrimbleUnityMaintain()
  let server
  let reply
  let requestCount

  before(function (done) {
    server = http.createServer((request, response) => {
      request.resume()
      requestCount += 1
      response.setHeader('Content-Type', reply.contentType ?? 'application/json')
      response.end(reply.body)
    })
    server.listen(0, '127.0.0.1', () => {
      client.configure(`http://127.0.0.1:${server.address().port}`)
      done()
    })
  })

  beforeEach(function () {
    requestCount = 0
  })

  after(function (done) {
    server.close(done)
  })

  it('rejects a refusal with a TUError that keeps the reply\'s own fields', async function () {
    reply = { body: JSON.stringify(REFUSAL) }

    const error = await captureRejection(client.runRequest('Ams/WorkOrder/ById', {}))

    expect(error).to.be.instanceOf(tu.TUError)
    expect(error.Name).to.equal('Trimble Unity Exception')
    expect(error.Code).to.equal(11)
    expect(error.Message).to.equal('Not authorized')
    expect(error.Status).to.equal(1)
    expect(error.ErrorMessages).to.deep.equal(REFUSAL.ErrorMessages)
    expect(error.WarningMessages).to.deep.equal([])
    expect(error.Response).to.deep.equal(REFUSAL)
    expect(JSON.parse(error.Info)).to.deep.equal(REFUSAL)
  })

  it('describes a refusal that has no message', async function () {
    reply = { body: JSON.stringify({ ...REFUSAL, Status: 2, Message: '' }) }

    const error = await captureRejection(client.runRequest('Ams/WorkOrder/ById', {}))

    expect(error.Message).to.equal('Maintain refused the request (status 2).')
  })

  it('rejects refused credentials with a TUError', async function () {
    reply = { body: JSON.stringify({ ...REFUSAL, Status: 3, Message: 'Invalid credentials' }) }

    const error = await captureRejection(client.authenticate('user', 'synthetic-password'))

    expect(error).to.be.instanceOf(tu.TUError)
    expect(error.Status).to.equal(3)
    expect(error.Message).to.equal('Invalid credentials')
    expect(JSON.stringify(error)).to.not.include('synthetic-password')
  })

  const unexpectedReplies = [
    { title: 'a web page', body: '<html>Sign in</html>', contentType: 'text/html' },
    { title: 'an empty reply', body: '' },
    { title: 'a null reply', body: 'null' }
  ]
  for (const { title, body, contentType } of unexpectedReplies) {
    it(`rejects ${title} instead of treating it as success`, async function () {
      reply = { body, contentType }

      const error = await captureRejection(client.runRequest('Ams/WorkOrder/ById', {}))

      expect(error).to.be.instanceOf(tu.TUError)
      expect(error.Code).to.equal(12)
      expect(error.Status).to.equal(undefined)
      expect(JSON.parse(error.Info).reply).to.equal(body)
    })
  }

  it('keeps only the start of a long unexpected reply', async function () {
    reply = { body: 'x'.repeat(5000), contentType: 'text/html' }

    const error = await captureRejection(client.runRequest('Ams/WorkOrder/ById', {}))

    expect(JSON.parse(error.Info).reply).to.have.length(200)
  })

  it('still resolves a download that isn\'t JSON', async function () {
    reply = { body: 'column one,column two', contentType: 'text/csv' }

    expect(await client.runDownloadRequest('Ams/Attachments/Download', {})).to.equal('column one,column two')
  })

  it('names every missing input and sends nothing', async function () {
    reply = { body: JSON.stringify(REFUSAL) }

    const error = await captureRejection(tu.maintain.API.Pll.Zip.Update('St. Louis', undefined, null, '63103'))

    expect(error).to.be.instanceOf(tu.TUError)
    expect(error.Code).to.equal(13)
    expect(error.Message).to.equal('Required input is missing for API call: Pll/Zip/Update needs CountryCode, StateCode.')
    expect(requestCount).to.equal(0)
  })
})
