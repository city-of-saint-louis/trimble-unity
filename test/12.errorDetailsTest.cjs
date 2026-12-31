'use strict'

const http = require('node:http')
const { expect } = require('chai')
const tu = require('../dist/index.js')

const SETTLE_TIMEOUT_MS = 1000

/** Resolves with the rejection, or fails when the promise resolves or never settles. */
async function captureRejection(promise) {
  let timer
  const neverSettled = new Promise((resolve, reject) => {
    timer = setTimeout(() => reject(new Error('The promise never settled.')), SETTLE_TIMEOUT_MS)
  })
  try {
    const outcome = await Promise.race([
      promise.then(() => ({ resolved: true }), error => ({ error })),
      neverSettled
    ])
    if (outcome.resolved) {
      throw new Error('Expected the promise to reject.')
    }
    return outcome.error
  } finally {
    clearTimeout(timer)
  }
}

describe('TUError built from a server error reply', function () {
  const client = new tu.maintain.TrimbleUnityMaintain()
  let server
  let replyBody

  before(function (done) {
    server = http.createServer((request, response) => {
      request.resume()
      response.writeHead(500, { 'Content-Type': 'application/json' })
      response.end(JSON.stringify(replyBody))
    })
    server.listen(0, '127.0.0.1', () => {
      client.configure(`http://127.0.0.1:${server.address().port}`)
      done()
    })
  })

  after(function (done) {
    server.close(done)
  })

  const incompleteMessages = [
    { title: 'a null Service', message: { Service: null, Name: 'ItemNotFound' }, expected: { Service: null, Name: 'Item Not Found' } },
    { title: 'a null Name', message: { Service: 'WorkOrder', Name: null }, expected: { Service: 'Work Order', Name: null } },
    { title: 'no Service or Name', message: { Code: 5 }, expected: { Code: 5 } },
    { title: 'a null entry', message: null, expected: null },
    { title: 'a text entry', message: 'Something failed', expected: 'Something failed' }
  ]

  for (const { title, message, expected } of incompleteMessages) {
    it(`still rejects when an error message has ${title}`, async function () {
      replyBody = { Status: 1, Message: 'Server error', ErrorMessages: [message] }

      const error = await captureRejection(client.runRequest('Ams/WorkOrder/ById', {}))

      expect(error.Code).to.equal(6)
      expect(error.Message).to.equal('Server error')
      expect(error.Error_messages).to.deep.equal([expected])
    })
  }

  it('still rejects when ErrorMessages is null', async function () {
    replyBody = { Status: 1, Message: 'Server error', ErrorMessages: null }

    const error = await captureRejection(client.runRequest('Ams/WorkOrder/ById', {}))

    expect(error.Error_messages).to.deep.equal([])
  })

  for (const blankMessage of [null, '', '  ']) {
    it(`keeps its own message when the reply's Message is ${JSON.stringify(blankMessage)}`, async function () {
      replyBody = { Status: 1, Message: blankMessage, ErrorMessages: [] }

      const error = await captureRejection(client.runRequest('Ams/WorkOrder/ById', {}))

      expect(error.Message).to.equal('API error: 500')
    })
  }

  it('keeps the reply as it was sent in Info', async function () {
    replyBody = { Status: 1, Message: 'Server error', ErrorMessages: [{ Service: 'WorkOrder', Name: 'ItemNotFound' }] }

    const error = await captureRejection(client.runRequest('Ams/WorkOrder/ById', {}))

    expect(JSON.parse(error.Info)).to.deep.equal(replyBody)
    expect(error.Error_messages).to.deep.equal([{ Service: 'Work Order', Name: 'Item Not Found' }])
  })
})
