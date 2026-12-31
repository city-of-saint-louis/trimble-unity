'use strict'

const { expect } = require('chai')
const axios = require('axios')
const tu = require('../dist/index.js')
const { validate } = require('./contracts/openapiValidator.cjs')
const { loadMaintainOperations } = require('./contracts/maintainContracts.cjs')
const { sampleFromSchema } = require('./contracts/sampleFromSchema.cjs')

/**
 * Offline contract suites for every Unity Maintain & Permit operation that has an
 * OpenAPI snapshot in test/contracts/maintain/.
 *
 * For each operation the suites check that:
 *
 *   1. the wrapper exposes it at API.{Service}.{Group}.{Name},
 *   2. its positional parameters are exactly the contract's request properties,
 *      with required inputs first,
 *   3. it posts to the contract path on the right scope (download or protected),
 *   4. the request body it builds conforms to the contract's request schema,
 *   5. required inputs are enforced, omitted optional inputs are left out, and
 *      optional inputs passed as null are sent as null,
 *   6. a contract-conformant Status 0 response resolves and a non-zero Status rejects.
 *
 * Nothing here touches the network: axios.post is replaced for each test.
 */

const maintain = tu.maintain
const operations = loadMaintainOperations()
const BASE_URL = 'https://contract.test/api/protected'
const ERROR_RESPONSE = {
  Status: 1,
  Message: 'Contract test error',
  ErrorMessages: [],
  WarningMessages: [],
  SuccessMessages: [],
  Value: null
}

// Extra positional arguments passed during signature discovery, so a wrapper with
// more parameters than the contract still reveals all of them.
const EXTRA_SIGNATURE_ARGS = 3

let originalAxiosPost

/**
 * Replace axios.post and record each request the wrapper makes.
 *
 * @param {function} respond - returns the response body for a recorded call
 * @return {object[]} recorded calls ({ url, scopePath, servicePath, postData })
 */
function captureRequests (respond) {
  const calls = []
  originalAxiosPost = axios.post
  axios.post = async function (url, body) {
    const { pathname } = new URL(url)
    const scopeMatch = pathname.match(/^\/(api(?:-download)?\/(?:protected|public))\/(.*)$/)
    const form = new URLSearchParams(body)
    const call = {
      url,
      scopePath: scopeMatch[1],
      servicePath: '/' + scopeMatch[2],
      postData: form.has('data') ? JSON.parse(form.get('data')) : undefined
    }
    calls.push(call)
    return { data: respond(call) }
  }
  return calls
}

function restoreRequests () {
  axios.post = originalAxiosPost
}

function wrapperMethod (operation) {
  return maintain.API?.[operation.service]?.[operation.group]?.[operation.name]
}

/**
 * Find the wrapper's positional parameter names by calling it with numbered
 * markers and reading which request property each marker lands in.
 */
async function discoverSignature (operation) {
  const contractProperties = Object.keys(operation.dataSchema?.properties ?? {})
  const markers = Array.from(
    { length: contractProperties.length + EXTRA_SIGNATURE_ARGS },
    (_, index) => `__arg${index}__`
  )
  const calls = captureRequests(() => ({ Status: 0, Value: null }))
  try {
    await wrapperMethod(operation)(...markers)
  } finally {
    restoreRequests()
  }

  const postData = calls[0].postData ?? {}
  return Object.keys(postData).sort((left, right) => {
    const leftIndex = markers.indexOf(postData[left])
    const rightIndex = markers.indexOf(postData[right])
    return leftIndex - rightIndex
  })
}

function expectedScope (operation) {
  if (operation.name.startsWith('Download')) {
    return 'api-download/protected'
  }
  return 'api/protected'
}

function successResponseFor (operation) {
  return sampleFromSchema(operation.responseSchema, operation.document)
}

describe('Maintain & Permit: OpenAPI contracts (offline)', function () {
  before(function () {
    maintain.configure(BASE_URL)
  })

  afterEach(function () {
    if (originalAxiosPost && axios.post !== originalAxiosPost) {
      restoreRequests()
    }
  })

  it('has at least one contract snapshot', function () {
    expect(operations).to.not.be.empty
  })

  describe('coverage', function () {
    const groups = [...new Set(operations.map(operation => `${operation.service}/${operation.group}`))]

    for (const group of groups) {
      it(`${group}: wrapper and contract list the same operations`, function () {
        const [service, groupName] = group.split('/')
        const contractNames = operations
          .filter(operation => operation.service === service && operation.group === groupName)
          .map(operation => operation.name)
          .sort()
        const wrapperNames = Object.keys(maintain.API?.[service]?.[groupName] ?? {}).sort()
        expect(wrapperNames).to.deep.equal(contractNames)
      })
    }
  })

  for (const operation of operations) {
    describe(operation.path, function () {
      const required = operation.dataSchema?.required ?? []
      const properties = Object.keys(operation.dataSchema?.properties ?? {})
      const optional = properties.filter(property => !required.includes(property))
      let signature

      before(async function () {
        if (typeof wrapperMethod(operation) !== 'function') {
          return
        }
        signature = await discoverSignature(operation)
      })

      /** Positional arguments for a { property: value } map, in wrapper order. */
      const argumentsFor = values => signature.map(name => values[name])

      it(`is exposed on API.${operation.service}.${operation.group}`, function () {
        expect(wrapperMethod(operation)).to.be.a('function')
      })

      it('takes exactly the contract request properties as parameters', function () {
        expect([...signature].sort()).to.deep.equal([...properties].sort())
      })

      it('lists required inputs before optional inputs', function () {
        expect(signature.slice(0, required.length).sort()).to.deep.equal([...required].sort())
      })

      it(`posts to ${operation.path} on the ${expectedScope(operation)} scope`, async function () {
        const calls = captureRequests(() => ({ Status: 0, Value: null }))
        await wrapperMethod(operation)(...argumentsFor(sampleFromSchema(operation.dataSchema, operation.document)))
        expect(calls).to.have.length(1)
        expect(calls[0].servicePath).to.equal(operation.path)
        expect(calls[0].scopePath).to.equal(expectedScope(operation))
      })

      if (operation.dataSchema) {
        it('builds a request body that conforms to the contract', async function () {
          const sample = sampleFromSchema(operation.dataSchema, operation.document)
          const calls = captureRequests(() => ({ Status: 0, Value: null }))
          await wrapperMethod(operation)(...argumentsFor(sample))
          expect(calls[0].postData).to.deep.equal(sample)
          expect(validate(operation.dataSchema, calls[0].postData, operation.document)).to.deep.equal([])
        })
      }

      for (const field of required) {
        it(`refuses to send without required ${field}`, async function () {
          const sample = sampleFromSchema(operation.dataSchema, operation.document)
          const calls = captureRequests(() => ({ Status: 0, Value: null }))
          const error = await wrapperMethod(operation)(...argumentsFor({ ...sample, [field]: undefined }))
            .then(() => undefined, rejection => rejection)
          expect(error?.Message).to.match(new RegExp(`^Required input is missing .* needs ${field}\\.$`))
          expect(calls).to.have.length(0)
        })
      }

      if (optional.length > 0) {
        it('leaves omitted optional inputs out of the request', async function () {
          const sample = sampleFromSchema(operation.dataSchema, operation.document)
          for (const field of optional) {
            delete sample[field]
          }
          const calls = captureRequests(() => ({ Status: 0, Value: null }))
          await wrapperMethod(operation)(...argumentsFor(sample))
          expect(calls[0].postData).to.deep.equal(sample)
          expect(validate(operation.dataSchema, calls[0].postData, operation.document)).to.deep.equal([])
        })

        it('sends optional inputs passed as null as null', async function () {
          const sample = sampleFromSchema(operation.dataSchema, operation.document)
          for (const field of optional) {
            sample[field] = null
          }
          const calls = captureRequests(() => ({ Status: 0, Value: null }))
          await wrapperMethod(operation)(...argumentsFor(sample))
          expect(calls[0].postData).to.deep.equal(sample)
        })
      }

      it('resolves a contract-conformant Status 0 response', async function () {
        const response = { ...successResponseFor(operation), Status: 0 }
        expect(validate(operation.responseSchema, response, operation.document), 'fixture').to.deep.equal([])
        captureRequests(() => response)
        const sample = sampleFromSchema(operation.dataSchema, operation.document)
        expect(await wrapperMethod(operation)(...argumentsFor(sample))).to.deep.equal(response)
      })

      it('rejects with the service response when Status is non-zero', async function () {
        captureRequests(() => ERROR_RESPONSE)
        const sample = sampleFromSchema(operation.dataSchema, operation.document)
        const outcome = await wrapperMethod(operation)(...argumentsFor(sample)).then(
          value => ({ resolved: value }),
          error => ({ rejected: error.Response })
        )
        expect(outcome).to.deep.equal({ rejected: ERROR_RESPONSE })
      })
    })
  }
})
