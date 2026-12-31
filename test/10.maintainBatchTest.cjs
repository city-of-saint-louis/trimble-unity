'use strict'

const { expect } = require('chai')
const tu = require('../dist/index.js')

const BATCH_FAILED_CODE = 210

/**
 * Builds a Maintain client whose batch calls are answered by `respond`, which gets the list of
 * sub-requests and returns the list of sub-responses.
 */
function clientWithBatch(respond) {
  const client = new tu.maintain.TrimbleUnityMaintain()
  const requests = []
  client.runRequest = async (path, data, options) => {
    requests.push({ path, data, options })
    return { Status: 0, Value: respond(data.Requests) }
  }
  return { client, requests }
}

const answer = (subRequest, value) => ({
  Id: subRequest.Id,
  Method: subRequest.Method,
  Response: { Status: 0, Value: value }
})

async function captureRejection(promise) {
  try {
    await promise
  } catch (error) {
    return error
  }
  throw new Error('Expected the promise to reject.')
}

describe('Maintain runBatch', function () {
  it('is available on the default client', function () {
    expect(tu.maintain.runBatch).to.be.a('function')
  })

  it('sends the calls as one parallel batch', async function () {
    const { client, requests } = clientWithBatch(calls => calls.map(call => answer(call, null)))

    await client.runBatch([{ method: 'A/B/C', data: { X: 1 } }, { method: 'A/B/D' }])

    expect(requests).to.have.length(1)
    expect(requests[0].path).to.equal('General/Batch/Execute')
    expect(requests[0].data).to.deep.equal({
      Requests: [
        { Id: 1, Method: 'A/B/C', Request: { X: 1 } },
        { Id: 2, Method: 'A/B/D', Request: {} }
      ],
      RunInParallel: true,
      MaxDegreeOfParallelism: 4
    })
    expect(requests[0].options).to.deep.equal({ timeoutMs: 60000 })
  })

  it('returns values in the order of the calls when the responses arrive in another order', async function () {
    const { client } = clientWithBatch(calls => [answer(calls[1], 'second'), answer(calls[0], 'first')])

    const values = await client.runBatch([{ method: 'A/B/C' }, { method: 'A/B/D' }])

    expect(values).to.deep.equal(['first', 'second'])
  })

  it('sends nothing when there are no calls', async function () {
    const { client, requests } = clientWithBatch(() => [])

    expect(await client.runBatch([])).to.deep.equal([])
    expect(requests).to.deep.equal([])
  })

  it('splits more than 20 calls into several batches and keeps the order', async function () {
    const { client, requests } = clientWithBatch(calls => calls.map(call => answer(call, call.Request.Number)))
    const numbers = Array.from({ length: 21 }, (_, index) => index)

    const values = await client.runBatch(numbers.map(number => ({ method: 'A/B/C', data: { Number: number } })))

    expect(requests.map(request => request.data.Requests.length)).to.deep.equal([20, 1])
    expect(values).to.deep.equal(numbers)
  })

  it('rejects with the method and message when one call fails', async function () {
    const { client } = clientWithBatch(calls => [
      answer(calls[0], 'first'),
      { Id: calls[1].Id, Method: calls[1].Method, Response: { Status: 1, Message: 'Not allowed.', ErrorMessages: [] } }
    ])

    const error = await captureRejection(client.runBatch([{ method: 'A/B/C' }, { method: 'A/B/D' }]))

    expect(error.Code).to.equal(BATCH_FAILED_CODE)
    expect(error.Message).to.include('A/B/D').and.include('Not allowed.')
  })

  it('uses the error messages when a failed call has a blank message', async function () {
    const { client } = clientWithBatch(calls => [{
      Id: calls[0].Id,
      Method: calls[0].Method,
      Response: {
        Status: 1,
        Message: '',
        ErrorMessages: [
          { Name: 'ErrorServiceNotFound', DisplayText: '' },
          { Name: 'ErrorUnknownEntityType', DisplayText: 'Unknown entity type: ZZZ.' }
        ]
      }
    }])

    const error = await captureRejection(client.runBatch([{ method: 'A/B/C' }]))

    expect(error.Message).to.include('ErrorServiceNotFound').and.include('Unknown entity type: ZZZ.')
  })

  it('rejects when a call has no response', async function () {
    const { client } = clientWithBatch(calls => [answer(calls[0], 'first')])

    const error = await captureRejection(client.runBatch([{ method: 'A/B/C' }, { method: 'A/B/D' }]))

    expect(error.Code).to.equal(BATCH_FAILED_CODE)
    expect(error.Message).to.include('A/B/D').and.include('no response')
  })
})
