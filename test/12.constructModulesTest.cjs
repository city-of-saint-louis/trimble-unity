'use strict'

const http = require('node:http')
const { expect } = require('chai')
const tu = require('../dist/index.js')

const NAMED_ID_METHODS = [
  ['project', 'getDocuments', 'projectId', 8],
  ['budget', 'getAdjustments', 'budgetId', 5],
  ['commitment', 'getInvoices', 'commitmentId', 5],
  ['company', 'getCustomFields', 'companyId', 4],
  ['contact', 'getProjects', 'contactId', 3],
  ['document', 'getByProject', 'projectId', 2],
  ['funding_source', 'getDistributions', 'fundingSourceId', 5],
  ['invoice', 'getGeneralById', 'invoiceId', 4],
  ['process', 'getSteps', 'processId', 4]
]

const LIST_PATHS = {
  project: 'Projects',
  budget: 'Budgets',
  commitment: 'Commitments',
  company: 'Companies',
  contact: 'Contacts',
  document: 'Documents',
  funding_source: 'AccountFundingSources',
  invoice: 'CommitmentInvoices',
  process: 'Processes'
}

describe('Construct modules', function () {
  let server
  let requests
  let statusCode

  before(function (done) {
    server = http.createServer((request, response) => {
      let body = ''
      request.on('data', chunk => { body += chunk })
      request.on('end', () => {
        requests.push({ method: request.method, url: request.url, body })
        response.writeHead(statusCode, { 'Content-Type': 'application/json' })
        response.end('{"items":[1]}')
      })
    })
    server.listen(0, '127.0.0.1', () => {
      tu.TrimbleUnity.configure(`127.0.0.1:${server.address().port}`, { secure: false })
      done()
    })
  })

  beforeEach(function () {
    requests = []
    statusCode = 200
  })

  after(function (done) {
    tu.TrimbleUnity.configure()
    server.close(done)
  })

  for (const [moduleName, methodName, idName, code] of NAMED_ID_METHODS) {
    it(`${moduleName}.${methodName} rejects without its ${idName} and sends nothing`, async function () {
      const error = await tu[moduleName][methodName]().then(() => undefined, rejection => rejection)

      expect(error?.Code).to.equal(code)
      expect(error.Message).to.equal(`${idName} must be provided.`)
      expect(requests).to.deep.equal([])
    })
  }

  for (const [moduleName, path] of Object.entries(LIST_PATHS)) {
    it(`${moduleName}.getAll sends its parameters and resolves with the reply`, async function () {
      expect(await tu[moduleName].getAll({ pageSize: 5 })).to.deep.equal({ items: [1] })
      expect(requests).to.deep.equal([{ method: 'GET', url: `/api/v2/${path}?pageSize=5`, body: '' }])
    })

    // funding_source has no query endpoint.
    if (moduleName !== 'funding_source') {
      it(`${moduleName}.query posts its filter`, async function () {
        await tu[moduleName].query({ name: 'Bridge' })
        expect(requests).to.deep.equal([{ method: 'POST', url: `/api/v2/${path}/Query`, body: '{"name":"Bridge"}' }])
      })
    }
  }

  for (const [moduleName, path] of [['document', 'Documents'], ['process', 'Processes']]) {
    it(`${moduleName}.getByProject sends the project with the other parameters`, async function () {
      await tu[moduleName].getByProject('7', { pageSize: 5 })
      expect(requests[0].url).to.equal(`/api/v2/${path}?projectId=7&pageSize=5`)
    })
  }

  it('invoice reads general invoices from their own endpoint', async function () {
    await tu.invoice.getAllGeneral()
    await tu.invoice.queryGeneral({ name: 'Bridge' })
    expect(requests.map(request => request.url)).to.deep.equal(['/api/v2/GeneralInvoices', '/api/v2/GeneralInvoices/Query'])
  })

  it('rejects with the request error when the server refuses', async function () {
    statusCode = 404
    const error = await tu.project.getById('7').then(() => undefined, rejection => rejection)
    expect(error?.Code).to.equal(4)
  })
})
