'use strict'

const http = require('node:http')
const { expect } = require('chai')
const tu = require('../dist/index.js')

/** Every Construct method that puts an ID in its URL, with the path around the ID. */
const METHODS_WITH_ID = {
  project: {
    getById: 'Projects/{id}',
    getCustomFields: 'Projects/{id}/customfields',
    getBudgetLineItems: 'Projects/{id}/budgetlineitems',
    getCommitments: 'Projects/{id}/commitments',
    getContacts: 'Projects/{id}/contacts',
    getCompanies: 'Projects/{id}/companies',
    getProcesses: 'Projects/{id}/processes',
    getDocuments: 'Projects/{id}/documents'
  },
  budget: {
    getById: 'Budgets/{id}',
    getLineItems: 'Budgets/{id}/items',
    getCustomFields: 'Budgets/{id}/customfields',
    getTransactions: 'Budgets/{id}/transactions',
    getAdjustments: 'Budgets/{id}/adjustments'
  },
  commitment: {
    getById: 'Commitments/{id}',
    getItems: 'Commitments/{id}/items',
    getChanges: 'Commitments/{id}/changes',
    getCustomFields: 'Commitments/{id}/customfields',
    getInvoices: 'Commitments/{id}/invoices'
  },
  company: {
    getById: 'Companies/{id}',
    getContacts: 'Companies/{id}/contacts',
    getProjects: 'Companies/{id}/projects',
    getCustomFields: 'Companies/{id}/customfields'
  },
  contact: {
    getById: 'Contacts/{id}',
    getCustomFields: 'Contacts/{id}/customfields',
    getProjects: 'Contacts/{id}/projects'
  },
  document: {
    getById: 'Documents/{id}',
    getVersions: 'Documents/{id}/versions'
  },
  funding_source: {
    getById: 'AccountFundingSources/{id}',
    getCustomFields: 'AccountFundingSources/{id}/customfields',
    getAdjustments: 'AccountFundingSources/{id}/adjustments',
    getTransactions: 'AccountFundingSources/{id}/transactions',
    getDistributions: 'AccountFundingSources/{id}/distributions'
  },
  invoice: {
    getById: 'CommitmentInvoices/{id}',
    getLineItems: 'CommitmentInvoices/{id}/lineItems',
    getCustomFields: 'CommitmentInvoices/{id}/customfields',
    getGeneralById: 'GeneralInvoices/{id}'
  },
  process: {
    getById: 'Processes/{id}',
    getCustomFields: 'Processes/{id}/customfields',
    getSteps: 'Processes/{id}/steps'
  }
}

const HOSTILE_ID = '../Companies/9?admin=1#x'
const ORDINARY_ID = '3f2504e0-4f89-11d3-9a0c-0305e82c3301'

describe('Construct IDs in request URLs', function () {
  let server
  let requestedUrls

  before(function (done) {
    server = http.createServer((request, response) => {
      requestedUrls.push(request.url)
      response.setHeader('Content-Type', 'application/json')
      response.end('{}')
    })
    server.listen(0, '127.0.0.1', () => {
      tu.TrimbleUnity.configure(`127.0.0.1:${server.address().port}`, { secure: false })
      done()
    })
  })

  beforeEach(function () {
    requestedUrls = []
  })

  after(function (done) {
    tu.TrimbleUnity.configure()
    server.close(done)
  })

  for (const [moduleName, methods] of Object.entries(METHODS_WITH_ID)) {
    for (const [methodName, pathTemplate] of Object.entries(methods)) {
      it(`${moduleName}.${methodName} sends an ordinary ID unchanged`, async function () {
        await tu[moduleName][methodName](ORDINARY_ID)
        expect(requestedUrls).to.deep.equal([`/api/v2/${pathTemplate.replace('{id}', ORDINARY_ID)}`])
      })

      it(`${moduleName}.${methodName} keeps a hostile ID inside its own path segment`, async function () {
        await tu[moduleName][methodName](HOSTILE_ID)
        expect(requestedUrls).to.deep.equal([`/api/v2/${pathTemplate.replace('{id}', encodeURIComponent(HOSTILE_ID))}`])
      })

      it(`${moduleName}.${methodName} refuses the relative IDs "." and ".."`, async function () {
        for (const relativeId of ['.', '..']) {
          let rejection
          try {
            await tu[moduleName][methodName](relativeId)
          } catch (error) {
            rejection = error
          }
          expect(rejection?.Message, relativeId).to.equal('An ID must not be "." or "..".')
        }
        expect(requestedUrls).to.deep.equal([])
      })
    }
  }

  it('accepts a numeric ID', async function () {
    await tu.project.getById(12)
    expect(requestedUrls).to.deep.equal(['/api/v2/Projects/12'])
  })
})
