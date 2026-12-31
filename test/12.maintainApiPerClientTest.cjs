'use strict'

const http = require('node:http')
const { expect } = require('chai')
const tu = require('../dist/index.js')

describe('Maintain API on several clients', function () {
  let server
  let origin
  let requests

  before(function (done) {
    server = http.createServer((request, response) => {
      request.resume()
      requests.push({ url: request.url, authorization: request.headers.authorization })
      response.setHeader('Content-Type', 'application/json')
      response.end(JSON.stringify({ Status: 0, Value: null }))
    })
    server.listen(0, '127.0.0.1', () => {
      origin = `http://127.0.0.1:${server.address().port}`
      done()
    })
  })

  beforeEach(function () {
    requests = []
    tu.maintain.configure(`${origin}/default`)
    tu.maintain.setToken('default-token')
  })

  after(function (done) {
    tu.maintain.setToken('')
    server.close(done)
  })

  function newClient(name) {
    const client = new tu.maintain.TrimbleUnityMaintain(`${origin}/${name}`)
    client.setToken(`${name}-token`)
    return client
  }

  it('sends each client\'s API calls to its own server with its own token', async function () {
    const first = newClient('first')
    const second = newClient('second')

    await first.API.Ams.Employee.All(false)
    await second.API.Ams.Employee.All(false)
    await tu.maintain.API.Ams.Employee.All(false)

    expect(requests).to.deep.equal(['first', 'second', 'default'].map(name => ({
      url: `/${name}/api/protected/Ams/Employee/All`,
      authorization: `bearer ${name}-token`
    })))
  })

  it('sends a client\'s API downloads to its own server', async function () {
    await newClient('first').API.Ams.Attachments.DownloadWorkOrderAttachment(1)

    expect(requests).to.deep.equal([{
      url: '/first/api-download/protected/Ams/Attachments/DownloadWorkOrderAttachment',
      authorization: 'bearer first-token'
    }])
  })

  it('follows a client that is configured after it is created', async function () {
    const client = new tu.maintain.TrimbleUnityMaintain()
    client.configure(`${origin}/later`)
    client.setToken('later-token')

    await client.API.Ams.Employee.All(false)

    expect(requests[0]).to.deep.equal({ url: '/later/api/protected/Ams/Employee/All', authorization: 'bearer later-token' })
  })

  it('exposes the same operations on every client', function () {
    const operationNames = api => Object.entries(api).flatMap(([service, groups]) =>
      Object.entries(groups).flatMap(([group, operations]) => Object.keys(operations).map(name => `${service}/${group}/${name}`)))

    expect(operationNames(newClient('first').API)).to.deep.equal(operationNames(tu.maintain.API))
  })
})
