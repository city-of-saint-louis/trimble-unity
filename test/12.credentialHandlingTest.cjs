'use strict'

const http = require('node:http')
const { expect } = require('chai')
const tu = require('../dist/index.js')

const PASSWORD = 'synthetic-password'

const newMaintain = (...args) => new tu.maintain.TrimbleUnityMaintain(...args)
// The class itself isn't exported, only the default instance.
const newConstruct = (...args) => new tu.TrimbleUnity.constructor(...args)

describe('Credential handling', function () {
  let server
  let host
  let accept
  let emptyToken

  before(function (done) {
    server = http.createServer((request, response) => {
      request.resume()
      const isMaintain = request.url.includes('/General/Authentication/')
      let body = { token: 'new-token' }
      if (isMaintain) {
        body = accept ? { Status: 0, Value: { Token: 'new-token' } } : { Status: 3, Message: 'Invalid', Value: null }
      }
      if (emptyToken) {
        body = isMaintain ? { Status: 0, Value: null } : { token: null }
      }
      response.writeHead(accept || isMaintain ? 200 : 401, { 'Content-Type': 'application/json' })
      response.end(JSON.stringify(body))
    })
    server.listen(0, '127.0.0.1', () => {
      host = `127.0.0.1:${server.address().port}`
      done()
    })
  })

  beforeEach(function () {
    accept = true
    emptyToken = false
  })

  after(function (done) {
    server.close(done)
  })

  it('does not keep the Maintain password after authenticating', async function () {
    const client = newMaintain(`http://${host}`)
    await client.authenticate('user', PASSWORD)
    expect(client.getToken()).to.equal('new-token')
    expect(Object.values(client)).to.not.include(PASSWORD)
  })

  it('does not keep the Construct password after authenticating', async function () {
    const client = newConstruct(host, { secure: false })
    await client.authenticate('user', PASSWORD)
    expect(client.getToken()).to.equal('new-token')
    expect(Object.values(client)).to.not.include(PASSWORD)
  })

  const clients = [
    { name: 'Maintain', create: address => newMaintain(`http://${address}`), move: client => client.configure('https://two.example.test') },
    { name: 'Construct', create: address => newConstruct(address, { secure: false }), move: client => client.configure('two.example.test') }
  ]
  for (const { name, create, move } of clients) {
    it(`does not store a ${name} token that arrives after the server was changed`, async function () {
      const client = create(host)
      const pending = client.authenticate('user', PASSWORD)
      move(client)
      const error = await pending.then(() => undefined, rejection => rejection)
      expect(error?.Code).to.equal(104)
      expect(client.getToken()).to.equal(undefined)
    })

    it(`does not send ${name} credentials on to a redirect's target`, async function () {
      let forwarded = 0
      const target = http.createServer((request, response) => {
        forwarded += 1
        request.resume()
        response.end('{}')
      })
      await new Promise(resolve => target.listen(0, '127.0.0.1', resolve))
      const redirector = http.createServer((request, response) => {
        request.resume()
        response.writeHead(307, { Location: `http://127.0.0.1:${target.address().port}/` })
        response.end()
      })
      await new Promise(resolve => redirector.listen(0, '127.0.0.1', resolve))
      try {
        const error = await create(`127.0.0.1:${redirector.address().port}`).authenticate('user', PASSWORD)
          .then(() => undefined, rejection => rejection)
        expect(error?.Message).to.match(/307/)
        expect(forwarded).to.equal(0)
      } finally {
        await Promise.all([target, redirector].map(item => new Promise(resolve => item.close(resolve))))
      }
    })

    it(`rejects a ${name} login reply that has no token`, async function () {
      emptyToken = true
      const client = create(host)
      const error = await client.authenticate('user', PASSWORD).then(() => undefined, rejection => rejection)
      expect(error?.Code).to.equal(100)
      expect(client.getToken()).to.equal(undefined)
    })
  }

  it('does not record a Maintain login that was refused', async function () {
    const client = newMaintain(`http://${host}`)
    accept = false
    let refused = false
    try {
      await client.authenticate('user', PASSWORD)
    } catch {
      refused = true
    }
    expect(refused).to.equal(true)

    let rejection
    try {
      await client.employee.current()
    } catch (error) {
      rejection = error
    }
    expect(rejection?.message).to.equal('Authenticate with Maintain before requesting the current employee.')
  })

  describe('Maintain configure', function () {
    it('drops the token and login when the base URL changes', async function () {
      const client = newMaintain(`http://${host}/one`)
      await client.authenticate('user', PASSWORD)

      client.configure(`http://${host}/two`)

      expect(client.getToken()).to.equal(undefined)
      let rejection
      try {
        await client.employee.current()
      } catch (error) {
        rejection = error
      }
      expect(rejection?.message).to.equal('Authenticate with Maintain before requesting the current employee.')
    })

    it('keeps the token when the base URL stays the same', function () {
      const client = newMaintain('https://maintain.example.com/tenant')
      client.setToken('stored-token')
      client.configure('https://maintain.example.com/tenant/api/protected')
      expect(client.getToken()).to.equal('stored-token')
    })

    it('keeps a token restored before the first configure', function () {
      const client = newMaintain()
      client.setToken('stored-token')
      client.configure('https://maintain.example.com/tenant')
      expect(client.getToken()).to.equal('stored-token')
    })

    it('keeps the token and base URL when the new URL is refused', function () {
      const client = newMaintain('https://maintain.example.com/tenant')
      client.setToken('stored-token')
      expect(() => client.configure('not a url')).to.throw()
      expect(client.getToken()).to.equal('stored-token')
      expect(client.getBaseUrl()).to.equal('https://maintain.example.com/tenant/api/protected')
    })

    it('refuses plain HTTP to another machine', function () {
      expect(() => newMaintain('http://maintain.example.com/tenant')).to.throw('allowInsecureHttp')
      expect(() => newMaintain('http://localhost.example.com/tenant')).to.throw('allowInsecureHttp')
    })

    it('allows plain HTTP when allowInsecureHttp is true', function () {
      const client = newMaintain('http://maintain.example.com/tenant', { allowInsecureHttp: true })
      expect(client.getBaseUrl()).to.equal('http://maintain.example.com/tenant/api/protected')
    })

    for (const loopbackHost of ['localhost', '127.0.0.1', '[::1]']) {
      it(`allows plain HTTP to ${loopbackHost}`, function () {
        expect(newMaintain(`http://${loopbackHost}:8080`).getBaseUrl()).to.equal(`http://${loopbackHost}:8080/api/protected`)
      })
    }
  })

  describe('Construct configure', function () {
    it('drops the token when the server, path or protocol changes', function () {
      const changes = [['two.example.com', {}], ['one.example.com', { path: 'other' }], ['one.example.com', { secure: false }]]
      for (const [baseUrl, settings] of changes) {
        const client = newConstruct('one.example.com')
        client.setToken('stored-token')
        client.configure(baseUrl, settings)
        expect(client.getToken(), JSON.stringify([baseUrl, settings])).to.equal(undefined)
      }
    })

    it('drops a token issued by the default server when another is configured', async function () {
      const client = newConstruct()
      client.base_url = host
      client.settings.secure = false
      await client.authenticate('user', PASSWORD)
      expect(client.getToken()).to.equal('new-token')

      client.configure('two.example.com')

      expect(client.getToken()).to.equal(undefined)
    })

    it('keeps the token when only the API version changes', function () {
      const client = newConstruct('one.example.com')
      client.setToken('stored-token')
      client.configure('one.example.com', { version: 3 })
      expect(client.getToken()).to.equal('stored-token')
    })

    it('keeps a token restored before the first configure', function () {
      const client = newConstruct()
      client.setToken('stored-token')
      client.configure('one.example.com')
      expect(client.getToken()).to.equal('stored-token')
    })
  })
})
