'use strict'

const { expect } = require('chai')
const tu = require('../dist/index.js')

const COMMENTER_EMAIL = 'commenter@example.test'

/**
 * Builds a Maintain client whose API calls are answered by `handlers`, keyed by service path.
 * A handler returns the response body, or throws to simulate a rejected request.
 */
function clientWithResponses(handlers) {
  const client = new tu.maintain.TrimbleUnityMaintain()
  const requests = []
  client.runRequest = async (path, data) => {
    requests.push({ path, data })
    const handler = handlers[path]
    if (!handler) {
      throw new Error(`Unexpected request to ${path}`)
    }
    return handler(data)
  }
  return { client, requests }
}

async function captureRejection(promise) {
  try {
    await promise
  } catch (error) {
    return error
  }
  throw new Error('Expected the promise to reject.')
}

const ok = value => () => ({ Status: 0, Value: value })

const workOrderHandlers = {
  'Ams/WorkOrder/ById': ok({ WorkOrderId: 'WO-100', WorkOrderSid: 100, SubmitToSid: 7 }),
  'Ams/WorkOrder/BySids': ok([{ WorkOrderId: 'WO-100', WorkOrderSid: 100, SubmitToSid: 7 }]),
  'Ams/Employee/ByIds': ok([{ EmployeeSid: 7, LoginName: 'crewlead' }]),
  'Ams/Comment/Add': ok({ CommentId: 1 })
}

describe('Maintain comment.add', function () {
  it('is available on the default client and new clients', function () {
    expect(tu.maintain.comment.add).to.be.a('function')
    expect(new tu.maintain.TrimbleUnityMaintain().comment.add).to.be.a('function')
  })

  describe('work orders', function () {
    it('mentions the SubmitTo user, credits the commenter, and saves a public comment by WorkOrderId', async function () {
      const { client, requests } = clientWithResponses(workOrderHandlers)

      const result = await client.comment.add({
        recordType: 'WorkOrder',
        recordId: 'WO-100',
        comment: 'The streetlight is still out.',
        email: COMMENTER_EMAIL
      })

      expect(result).to.equal(true)
      expect(requests).to.deep.equal([
        { path: 'Ams/WorkOrder/ById', data: { WorkOrderId: 'WO-100' } },
        { path: 'Ams/Employee/ByIds', data: { EmployeeSids: [7] } },
        {
          path: 'Ams/Comment/Add',
          data: {
            ActivityType: 2,
            ActivityId: 'WO-100',
            Comments: `@crewlead\n@${COMMENTER_EMAIL} :\n\nThe streetlight is still out.`,
            IsPublic: true
          }
        }
      ])
    })

    it('looks the work order up by SID when recordId is a number', async function () {
      const { client, requests } = clientWithResponses(workOrderHandlers)

      await client.comment.add({ recordType: 'WorkOrder', recordId: 100, comment: 'Done.', email: COMMENTER_EMAIL })

      expect(requests[0]).to.deep.equal({ path: 'Ams/WorkOrder/BySids', data: { WorkOrderSids: [100] } })
      expect(requests[2].data).to.include({ ActivitySid: 100 })
      expect(requests[2].data).to.not.have.property('ActivityId')
    })

    it('saves a private comment when isPublic is false even with an email', async function () {
      const { client, requests } = clientWithResponses(workOrderHandlers)

      await client.comment.add({
        recordType: 'WorkOrder',
        recordId: 'WO-100',
        comment: 'Internal note.',
        email: COMMENTER_EMAIL,
        isPublic: false
      })

      expect(requests[2].data.IsPublic).to.equal(false)
    })

    it('saves a private comment without the commenter line when no email is given', async function () {
      const { client, requests } = clientWithResponses(workOrderHandlers)

      await client.comment.add({ recordType: 'WorkOrder', recordId: 'WO-100', comment: 'Parts ordered.' })

      expect(requests[2].data).to.include({ Comments: '@crewlead\n\nParts ordered.', IsPublic: false })
    })

    it('skips the mention when the work order has no SubmitTo user', async function () {
      const { client, requests } = clientWithResponses({
        ...workOrderHandlers,
        'Ams/WorkOrder/ById': ok({ WorkOrderId: 'WO-100', WorkOrderSid: 100, SubmitToSid: 0 })
      })

      await client.comment.add({ recordType: 'WorkOrder', recordId: 'WO-100', comment: 'Unassigned.', email: COMMENTER_EMAIL })

      expect(requests.map(request => request.path)).to.deep.equal(['Ams/WorkOrder/ById', 'Ams/Comment/Add'])
      expect(requests[1].data.Comments).to.equal(`@${COMMENTER_EMAIL} :\n\nUnassigned.`)
    })
  })

  describe('service requests', function () {
    it('mentions the DispatchTo user and saves a request comment', async function () {
      const { client, requests } = clientWithResponses({
        'Ams/ServiceRequest/ById': ok({ RequestId: 5001, DispatchToSid: 9, SubmitToSid: 7 }),
        'Ams/Employee/ByIds': ok([{ EmployeeSid: 9, LoginName: 'dispatcher' }]),
        'Ams/Comment/Add': ok({ CommentId: 2 })
      })

      const result = await client.comment.add({
        recordType: 'ServiceRequest',
        recordId: 5001,
        comment: 'Still flooding.',
        email: COMMENTER_EMAIL
      })

      expect(result).to.equal(true)
      expect(requests).to.deep.equal([
        { path: 'Ams/ServiceRequest/ById', data: { RequestId: 5001 } },
        { path: 'Ams/Employee/ByIds', data: { EmployeeSids: [9] } },
        {
          path: 'Ams/Comment/Add',
          data: {
            ActivityType: 1,
            ActivitySid: 5001,
            Comments: `@dispatcher\n@${COMMENTER_EMAIL} :\n\nStill flooding.`,
            IsPublic: true
          }
        }
      ])
    })
  })

  describe('cases', function () {
    const caseHandlers = {
      'Pll/CaseObject/Search': ok([42]),
      'Pll/CaseObject/ByIds': ok([{ CaObjectId: 42, CaseNumber: 'BLD-2026-0001', AssignedToLoginId: 'inspector' }]),
      'Pll/CaseObjectComments/Add': ok({ CaObjectCommentId: 3 })
    }

    it('mentions the AssignedTo user and saves a public case comment by CaObjectId', async function () {
      const { client, requests } = clientWithResponses(caseHandlers)

      const result = await client.comment.add({
        recordType: 'Case',
        recordId: 42,
        comment: 'Plans attached.',
        email: COMMENTER_EMAIL
      })

      expect(result).to.equal(true)
      expect(requests).to.deep.equal([
        { path: 'Pll/CaseObject/ByIds', data: { CaObjectIds: [42] } },
        {
          path: 'Pll/CaseObjectComments/Add',
          data: {
            CaObjectId: 42,
            CommentText: `@inspector\n@${COMMENTER_EMAIL} :\n\nPlans attached.`,
            PAVisibleFlag: 'Y'
          }
        }
      ])
    })

    it('finds the case by CaseNumber and saves a private comment without an email', async function () {
      const { client, requests } = clientWithResponses(caseHandlers)

      await client.comment.add({ recordType: 'Case', recordId: 'BLD-2026-0001', comment: 'Fee waived.' })

      expect(requests).to.deep.equal([
        { path: 'Pll/CaseObject/Search', data: { CaseNumber: 'BLD-2026-0001' } },
        { path: 'Pll/CaseObject/ByIds', data: { CaObjectIds: [42] } },
        {
          path: 'Pll/CaseObjectComments/Add',
          data: { CaObjectId: 42, CommentText: '@inspector\n\nFee waived.', PAVisibleFlag: 'N' }
        }
      ])
    })

    it('rejects as not found without saving when the CaseNumber matches no case', async function () {
      const { client, requests } = clientWithResponses({ ...caseHandlers, 'Pll/CaseObject/Search': ok([]) })

      const error = await captureRejection(
        client.comment.add({ recordType: 'Case', recordId: 'BLD-0000', comment: 'Hello.' })
      )

      expect(error).to.be.an('error')
      expect(error.message).to.equal('Case BLD-0000 was not found.')
      expect(requests.map(request => request.path)).to.deep.equal(['Pll/CaseObject/Search'])
    })

    // Pll/CaseObject/Search matches CaseNumber as a substring, so it can return cases whose number only
    // contains the one asked for. These handlers answer ByIds with the cases named in `casesById`.
    function caseSearchHandlers(searchIds, casesById) {
      return {
        ...caseHandlers,
        'Pll/CaseObject/Search': ok(searchIds),
        'Pll/CaseObject/ByIds': data => ({ Status: 0, Value: data.CaObjectIds.map(id => casesById[id]) })
      }
    }

    it('saves on the case whose CaseNumber matches exactly when the search also finds longer numbers', async function () {
      const { client, requests } = clientWithResponses(caseSearchHandlers([41, 42], {
        41: { CaObjectId: 41, CaseNumber: 'BLD-2026-00010', AssignedToLoginId: 'other' },
        42: { CaObjectId: 42, CaseNumber: 'BLD-2026-0001', AssignedToLoginId: 'inspector' }
      }))

      await client.comment.add({ recordType: 'Case', recordId: 'BLD-2026-0001', comment: 'Fee waived.' })

      expect(requests).to.deep.equal([
        { path: 'Pll/CaseObject/Search', data: { CaseNumber: 'BLD-2026-0001' } },
        { path: 'Pll/CaseObject/ByIds', data: { CaObjectIds: [41, 42] } },
        {
          path: 'Pll/CaseObjectComments/Add',
          data: { CaObjectId: 42, CommentText: '@inspector\n\nFee waived.', PAVisibleFlag: 'N' }
        }
      ])
    })

    it('matches the CaseNumber ignoring letter case and surrounding spaces', async function () {
      const { client, requests } = clientWithResponses(caseSearchHandlers([42], {
        42: { CaObjectId: 42, CaseNumber: 'BLD-2026-0001', AssignedToLoginId: 'inspector' }
      }))

      await client.comment.add({ recordType: 'Case', recordId: ' bld-2026-0001 ', comment: 'Fee waived.' })

      expect(requests.map(request => request.path)).to.include('Pll/CaseObjectComments/Add')
    })

    it('rejects as not found without saving when the search only finds cases whose number contains the CaseNumber', async function () {
      const { client, requests } = clientWithResponses(caseSearchHandlers([42], {
        42: { CaObjectId: 42, CaseNumber: 'BLD-2026-0001', AssignedToLoginId: 'inspector' }
      }))

      const error = await captureRejection(
        client.comment.add({ recordType: 'Case', recordId: '0001', comment: 'Hello.' })
      )

      expect(error).to.be.an('error')
      expect(error.message).to.equal('Case 0001 was not found.')
      expect(requests.map(request => request.path)).to.deep.equal(['Pll/CaseObject/Search', 'Pll/CaseObject/ByIds'])
    })

    it('rejects without saving when the CaseNumber matches more than one case', async function () {
      const { client, requests } = clientWithResponses(caseSearchHandlers([42, 43], {
        42: { CaObjectId: 42, CaseNumber: 'BLD-2026-0001', AssignedToLoginId: 'inspector' },
        43: { CaObjectId: 43, CaseNumber: 'BLD-2026-0001', AssignedToLoginId: 'inspector' }
      }))

      const error = await captureRejection(
        client.comment.add({ recordType: 'Case', recordId: 'BLD-2026-0001', comment: 'Hello.' })
      )

      expect(error).to.be.an('error')
      expect(error.message).to.equal('Case BLD-2026-0001 was not found: the case number matches 2 cases.')
      expect(requests.map(request => request.path)).to.deep.equal(['Pll/CaseObject/Search', 'Pll/CaseObject/ByIds'])
    })
  })

  describe('failures', function () {
    it('rejects with the Maintain error when saving the comment fails', async function () {
      const maintainError = { Status: 1, Message: 'Not authorized' }
      const { client } = clientWithResponses({
        ...workOrderHandlers,
        'Ams/Comment/Add': () => { throw maintainError }
      })

      const error = await captureRejection(
        client.comment.add({ recordType: 'WorkOrder', recordId: 'WO-100', comment: 'Hi.' })
      )

      expect(error).to.equal(maintainError)
    })

    it('rejects with the Maintain error without saving when the record lookup fails', async function () {
      const maintainError = { Status: 1, Message: 'Not found' }
      const { client, requests } = clientWithResponses({
        ...workOrderHandlers,
        'Ams/WorkOrder/ById': () => { throw maintainError }
      })

      const error = await captureRejection(
        client.comment.add({ recordType: 'WorkOrder', recordId: 'WO-404', comment: 'Hi.' })
      )

      expect(error).to.equal(maintainError)
      expect(requests.map(request => request.path)).to.deep.equal(['Ams/WorkOrder/ById'])
    })

    it('rejects with the Maintain error when the assignee lookup fails', async function () {
      const maintainError = { Status: 1, Message: 'Employee service unavailable' }
      const { client, requests } = clientWithResponses({
        ...workOrderHandlers,
        'Ams/Employee/ByIds': () => { throw maintainError }
      })

      const error = await captureRejection(
        client.comment.add({ recordType: 'WorkOrder', recordId: 'WO-100', comment: 'Hi.' })
      )

      expect(error).to.equal(maintainError)
      expect(requests.map(request => request.path)).to.not.include('Ams/Comment/Add')
    })

    const notFoundCases = [
      {
        title: 'a work order by WorkOrderId',
        handlers: { ...workOrderHandlers, 'Ams/WorkOrder/ById': ok(null) },
        input: { recordType: 'WorkOrder', recordId: 'WO-404' },
        message: 'WorkOrder WO-404 was not found.'
      },
      {
        title: 'a work order by WorkOrderSid',
        handlers: { ...workOrderHandlers, 'Ams/WorkOrder/BySids': ok([]) },
        input: { recordType: 'WorkOrder', recordId: 404 },
        message: 'WorkOrder 404 was not found.'
      },
      {
        title: 'a service request',
        handlers: { 'Ams/ServiceRequest/ById': ok(null) },
        input: { recordType: 'ServiceRequest', recordId: 404 },
        message: 'ServiceRequest 404 was not found.'
      },
      {
        title: 'a case by CaObjectId',
        handlers: { 'Pll/CaseObject/ByIds': ok([]) },
        input: { recordType: 'Case', recordId: 404 },
        message: 'Case 404 was not found.'
      }
    ]

    for (const { title, handlers, input, message } of notFoundCases) {
      it(`rejects as not found without saving when ${title} does not exist`, async function () {
        const { client, requests } = clientWithResponses(handlers)

        const error = await captureRejection(client.comment.add({ ...input, comment: 'Hi.' }))

        expect(error).to.be.an('error')
        expect(error.message).to.equal(message)
        expect(requests.some(request => request.path.endsWith('/Add'))).to.equal(false)
      })
    }
  })

  describe('invalid input', function () {
    const invalidInputs = [
      {
        title: 'a public comment without an email',
        input: { recordType: 'WorkOrder', recordId: 'WO-100', comment: 'Hi.', isPublic: true },
        message: 'A comment can only be public when the commenter email is provided.'
      },
      {
        title: 'an empty comment',
        input: { recordType: 'WorkOrder', recordId: 'WO-100', comment: '   ' },
        message: 'comment must be a non-empty string.'
      },
      {
        title: 'a malformed email',
        input: { recordType: 'WorkOrder', recordId: 'WO-100', comment: 'Hi.', email: 'not-an-email' },
        message: 'email must be a valid email address.'
      },
      {
        title: 'an unknown record type',
        input: { recordType: 'Inspection', recordId: 1, comment: 'Hi.' },
        message: 'recordType must be WorkOrder, ServiceRequest, or Case.'
      },
      {
        title: 'a service request identified by a string',
        input: { recordType: 'ServiceRequest', recordId: '5001', comment: 'Hi.' },
        message: 'A ServiceRequest recordId must be its numeric RequestId.'
      }
    ]

    for (const { title, input, message } of invalidInputs) {
      it(`rejects ${title} without calling the API`, async function () {
        const { client, requests } = clientWithResponses(workOrderHandlers)

        const error = await captureRejection(client.comment.add(input))

        expect(error).to.be.instanceOf(Error)
        expect(error.message).to.equal(message)
        expect(requests).to.have.length(0)
      })
    }
  })
})

describe('Maintain workorder.getComments', function () {
  const savedComments = {
    100: [
      { CommentId: 1, Comments: `@crewlead\n@${COMMENTER_EMAIL} :\n\nThe streetlight is still out.`, IsPublic: true },
      { CommentId: 2, Comments: '@crewlead\n\nCrew dispatched.', IsPublic: true },
      { CommentId: 3, Comments: `@${COMMENTER_EMAIL} :\n\nThanks for the update.`, IsPublic: true },
      { CommentId: 4, Comments: '@crewlead thanks, on it.', IsPublic: true },
      { CommentId: 5, Comments: 'Plain comment.\n\nSecond paragraph.', IsPublic: true },
      { CommentId: 6, Comments: '@crewlead\n', IsPublic: true }
    ]
  }

  it('returns every comment unchanged by default', async function () {
    const { client, requests } = clientWithResponses({ 'Ams/Comment/ByActivitySids': ok(savedComments) })

    const response = await client.workorder.getComments(100)

    expect(requests).to.deep.equal([
      { path: 'Ams/Comment/ByActivitySids', data: { ActivitySids: [100], ActivityType: 2 } }
    ])
    expect(response.Value).to.deep.equal(savedComments)
  })

  it('requests only public comments and strips the mention and commenter lines when publicOnly is set', async function () {
    const { client, requests } = clientWithResponses({ 'Ams/Comment/ByActivitySids': ok(savedComments) })

    const response = await client.workorder.getComments(100, { publicOnly: true })

    expect(requests).to.deep.equal([
      { path: 'Ams/Comment/ByActivitySids', data: { ActivitySids: [100], ActivityType: 2, IsPublic: true } }
    ])
    expect(response.Value[100].map(comment => comment.Comments)).to.deep.equal([
      'The streetlight is still out.',
      'Crew dispatched.',
      'Thanks for the update.',
      '@crewlead thanks, on it.',
      'Plain comment.\n\nSecond paragraph.',
      '@crewlead\n'
    ])
  })

  it('strips public comments requested by WorkOrderId', async function () {
    const { client, requests } = clientWithResponses({
      'Ams/Comment/ByActivityIds': ok({ 'WO-100': [{ CommentId: 1, Comments: '@crewlead\r\n\r\nCrew dispatched.', IsPublic: true }] })
    })

    const response = await client.workorder.getComments('WO-100', { publicOnly: true })

    expect(requests[0].data).to.deep.equal({ ActivityIds: ['WO-100'], ActivityType: 2, IsPublic: true })
    expect(response.Value['WO-100'][0].Comments).to.equal('Crew dispatched.')
  })

  it('drops comments not marked public, even when Maintain ignores the filter', async function () {
    const { client } = clientWithResponses({
      'Ams/Comment/ByActivitySids': ok({
        100: [
          { CommentId: 1, Comments: 'Public.', IsPublic: true },
          { CommentId: 2, Comments: 'Private note.', IsPublic: false },
          { CommentId: 3, Comments: 'No visibility given.' }
        ],
        101: [{ CommentId: 4, Comments: 'Private note.', IsPublic: false }]
      })
    })

    const response = await client.workorder.getComments(100, { publicOnly: true })

    expect(response.Value).to.deep.equal({ 100: [{ CommentId: 1, Comments: 'Public.', IsPublic: true }], 101: [] })
  })

  for (const login of ['crew lead', 'DOMAIN\\crew lead', 'crew.lead@example.test']) {
    it(`removes the commenter's email when the assignee login is "${login}"`, async function () {
      const { client } = clientWithResponses({
        'Ams/Comment/ByActivitySids': ok({
          100: [
            { Comments: `@${login}\n@${COMMENTER_EMAIL} :\n\nStill out.`, IsPublic: true },
            { Comments: `@${login}\r\n@${COMMENTER_EMAIL} :\r\n\r\nStill out.`, IsPublic: true }
          ]
        })
      })

      const response = await client.workorder.getComments(100, { publicOnly: true })

      expect(response.Value[100].map(comment => comment.Comments)).to.deep.equal(['Still out.', 'Still out.'])
    })
  }

  it('keeps an @mention that starts the comment itself', async function () {
    const comments = ['@crew lead please look\n\nThanks.', '@crew lead\nsecond line']
    const { client } = clientWithResponses({
      'Ams/Comment/ByActivitySids': ok({ 100: comments.map(text => ({ Comments: text, IsPublic: true })) })
    })

    const response = await client.workorder.getComments(100, { publicOnly: true })

    expect(response.Value[100].map(comment => comment.Comments)).to.deep.equal(comments)
  })

  it('returns the response unchanged when Maintain sends no comments', async function () {
    const { client } = clientWithResponses({ 'Ams/Comment/ByActivitySids': () => ({ Status: 1, Value: null }) })

    const response = await client.workorder.getComments(100, { publicOnly: true })

    expect(response).to.deep.equal({ Status: 1, Value: null })
  })
})

describe('Maintain service_request.getComments', function () {
  const savedComments = {
    5001: [
      { CommentId: 1, Comments: `@dispatcher\n@${COMMENTER_EMAIL} :\n\nWater is still pooling at the corner.`, IsPublic: true },
      { CommentId: 2, Comments: 'Plain comment.', IsPublic: true }
    ]
  }

  it('is available on the default client and new clients', function () {
    expect(tu.maintain.service_request.getComments).to.be.a('function')
    expect(new tu.maintain.TrimbleUnityMaintain().service_request.getComments).to.be.a('function')
  })

  it('returns every comment unchanged by default', async function () {
    const { client, requests } = clientWithResponses({ 'Ams/Comment/ByActivitySids': ok(savedComments) })

    const response = await client.service_request.getComments(5001)

    expect(requests).to.deep.equal([
      { path: 'Ams/Comment/ByActivitySids', data: { ActivitySids: [5001], ActivityType: 1 } }
    ])
    expect(response.Value).to.deep.equal(savedComments)
  })

  it('requests only public comments and strips the mention and commenter lines when publicOnly is set', async function () {
    const { client, requests } = clientWithResponses({ 'Ams/Comment/ByActivitySids': ok(savedComments) })

    const response = await client.service_request.getComments(5001, { publicOnly: true })

    expect(requests).to.deep.equal([
      { path: 'Ams/Comment/ByActivitySids', data: { ActivitySids: [5001], ActivityType: 1, IsPublic: true } }
    ])
    expect(response.Value[5001].map(comment => comment.Comments)).to.deep.equal([
      'Water is still pooling at the corner.',
      'Plain comment.'
    ])
  })
})

describe('Maintain case.getComments', function () {
  const savedCaseComments = [
    { CommentId: 11, Comments: `@inspector\n@${COMMENTER_EMAIL} :\n\nRevised plans received.`, IsPublic: true, PAVisibleFlag: 'Y' },
    { CommentId: 12, Comments: '@inspector\n\nInternal review note.', IsPublic: false, PAVisibleFlag: 'N' },
    { CommentId: 13, Comments: 'Permit issued.', IsPublic: true, PAVisibleFlag: 'Y' }
  ]
  const caseReadHandlers = {
    'Pll/CaseObject/Search': ok([42, 420]),
    'Pll/CaseObject/ByIds': ok([
      { CaObjectId: 42, CaseNumber: 'BLD-2026-0001' },
      { CaObjectId: 420, CaseNumber: 'BLD-2026-00010' }
    ]),
    'Pll/CaseObjectComments/ByCaObjectId': ok(savedCaseComments)
  }

  it('is available on the default client and new clients', function () {
    expect(tu.maintain.case.getComments).to.be.a('function')
    expect(new tu.maintain.TrimbleUnityMaintain().case.getComments).to.be.a('function')
  })

  it('returns every comment, public and private, unchanged by default', async function () {
    const { client, requests } = clientWithResponses(caseReadHandlers)

    const response = await client.case.getComments(42)

    expect(requests).to.deep.equal([
      { path: 'Pll/CaseObjectComments/ByCaObjectId', data: { CaObjectId: 42 } }
    ])
    expect(response.Value).to.deep.equal(savedCaseComments)
  })

  it('drops private activity comments that arrive as a flat list', async function () {
    const { client } = clientWithResponses({
      'Ams/Comment/ByActivityIds': ok([{ CommentId: 1, Comments: 'Private', IsPublic: false }, { CommentId: 2, Comments: 'Public', IsPublic: true }])
    })
    const response = await client.workorder.getComments('WO-100', { publicOnly: true })
    expect(response.Value).to.deep.equal([{ CommentId: 2, Comments: 'Public', IsPublic: true }])
  })

  it('returns only public comments, with the mention and commenter lines removed, when publicOnly is set', async function () {
    const { client } = clientWithResponses(caseReadHandlers)

    const response = await client.case.getComments(42, { publicOnly: true })

    expect(response.Value.map(comment => comment.CommentId)).to.deep.equal([11, 13])
    expect(response.Value.map(comment => comment.Comments)).to.deep.equal([
      'Revised plans received.',
      'Permit issued.'
    ])
  })

  it('reads comments by an exact CaseNumber match', async function () {
    const { client, requests } = clientWithResponses(caseReadHandlers)

    const response = await client.case.getComments('BLD-2026-0001', { publicOnly: true })

    expect(requests.map(request => request.path)).to.deep.equal([
      'Pll/CaseObject/Search',
      'Pll/CaseObject/ByIds',
      'Pll/CaseObjectComments/ByCaObjectId'
    ])
    expect(requests[2].data).to.deep.equal({ CaObjectId: 42 })
    expect(response.Value).to.have.length(2)
  })

  it('rejects as not found when no case has the CaseNumber', async function () {
    const { client, requests } = clientWithResponses({ ...caseReadHandlers, 'Pll/CaseObject/Search': ok([]) })

    const error = await captureRejection(client.case.getComments('BLD-0000'))

    expect(error).to.be.an('error')
    expect(error.message).to.equal('Case BLD-0000 was not found.')
    expect(requests.map(request => request.path)).to.deep.equal(['Pll/CaseObject/Search'])
  })

  it('returns the response unchanged when Maintain sends no comments', async function () {
    const { client } = clientWithResponses({ 'Pll/CaseObjectComments/ByCaObjectId': () => ({ Status: 1, Value: null }) })

    const response = await client.case.getComments(42, { publicOnly: true })

    expect(response).to.deep.equal({ Status: 1, Value: null })
  })
})
