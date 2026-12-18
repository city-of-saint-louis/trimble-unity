'use strict'

const crypto = require('node:crypto')
const { expect } = require('chai')
const tu = require('../dist/index.js')

try {
  require('dotenv').config({ quiet: true })
} catch (_) {}

/**
 * Live checks of maintain.comment.add for cases, against a real tenant.
 *
 * Read checks run when MAINTAIN_HOST, MAINTAIN_LOGIN and MAINTAIN_PASSWORD are set. They look up cases and
 * check the not-found and Maintain-error paths; none of them saves a comment.
 *
 * Checks that save comments also need MAINTAIN_ALLOW_WRITES=true and MAINTAIN_TEST_CASE_ID, the CaObjectId of
 * a disposable case on a non-production tenant. They add a public and a private comment, read them back,
 * and delete them. MAINTAIN_TEST_DUPLICATE_CASE_NUMBER, a CaseNumber shared by several cases, is optional.
 */

const LIVE_TIMEOUT = 60000
const TEST_EMAIL = 'trimble-unity-live-test@example.test'
// A CaObjectId and a CaseNumber that no tenant should have.
const MISSING_CASE_ID = 987654321
const MISSING_CASE_NUMBER = 'TU-LIVE-NO-SUCH-CASE'

async function captureRejection(promise) {
  try {
    await promise
  } catch (error) {
    return error
  }
  throw new Error('Expected the promise to reject.')
}

function parseCaseId(value) {
  if (value === undefined || value === '') {
    return undefined
  }
  const caseId = Number(value)
  if (!Number.isSafeInteger(caseId) || caseId <= 0) {
    throw new Error('MAINTAIN_TEST_CASE_ID must be a positive integer CaObjectId.')
  }
  return caseId
}

describe('Maintain comment.add: cases (live)', function () {
  const baseUrl = process.env.MAINTAIN_HOST
  const login = process.env.MAINTAIN_LOGIN
  const password = process.env.MAINTAIN_PASSWORD
  const gatewayEnabled = process.env.MAINTAIN_GATEWAY_ENABLED === 'true'
  const allowWrites = process.env.MAINTAIN_ALLOW_WRITES === 'true'
  const testCaseId = parseCaseId(process.env.MAINTAIN_TEST_CASE_ID)
  const duplicateCaseNumber = process.env.MAINTAIN_TEST_DUPLICATE_CASE_NUMBER
  const runTag = `[trimble-unity live test ${crypto.randomBytes(3).toString('hex')}]`

  const client = new tu.maintain.TrimbleUnityMaintain()

  this.timeout(LIVE_TIMEOUT)

  before(async function () {
    if (!baseUrl || !login || !password) {
      this.skip()
    }
    client.configure(baseUrl, { gatewayEnabled })
    await client.authenticate(login, password)
  })

  describe('case lookups', function () {
    it('Pll/CaseObject/Search answers an unknown CaseNumber with an empty Value array', async function () {
      const response = await client.runRequest('Pll/CaseObject/Search', { CaseNumber: MISSING_CASE_NUMBER })

      expect(response.Status).to.equal(0)
      expect(response.Value).to.deep.equal([])
    })

    it('Pll/CaseObject/ByIds answers an unknown CaObjectId with an empty Value array', async function () {
      const response = await client.runRequest('Pll/CaseObject/ByIds', { CaObjectIds: [MISSING_CASE_ID] })

      expect(response.Status).to.equal(0)
      expect(response.Value).to.deep.equal([])
    })

    it('Pll/CaseObject/ByIds returns the test case with its CaseNumber and AssignedToLoginId', async function () {
      if (testCaseId === undefined) {
        this.skip()
      }
      const response = await client.runRequest('Pll/CaseObject/ByIds', { CaObjectIds: [testCaseId] })

      expect(response.Value).to.be.an('array').with.lengthOf(1)
      const [caseObject] = response.Value
      expect(caseObject.CaObjectId).to.equal(testCaseId)
      expect(caseObject.CaseNumber).to.be.a('string').and.not.be.empty
      expect(caseObject).to.have.property('AssignedToLoginId')
      if (caseObject.AssignedToLoginId !== null) {
        expect(caseObject.AssignedToLoginId).to.be.a('string')
      }
    })

    it('Pll/CaseObject/Search finds the test case by CaseNumber as an array of CaObjectIds', async function () {
      if (testCaseId === undefined) {
        this.skip()
      }
      const byIds = await client.runRequest('Pll/CaseObject/ByIds', { CaObjectIds: [testCaseId] })
      const { CaseNumber: caseNumber } = byIds.Value[0]

      const response = await client.runRequest('Pll/CaseObject/Search', { CaseNumber: caseNumber })

      expect(response.Value).to.be.an('array').that.includes(testCaseId)
      for (const caObjectId of response.Value) {
        expect(Number.isSafeInteger(caObjectId), `${caObjectId} is a CaObjectId`).to.equal(true)
      }
    })

    it('Pll/CaseObject/Search also finds cases whose number only contains the CaseNumber', async function () {
      if (testCaseId === undefined) {
        this.skip()
      }
      const byIds = await client.runRequest('Pll/CaseObject/ByIds', { CaObjectIds: [testCaseId] })
      const partialNumber = byIds.Value[0].CaseNumber.slice(1)

      const response = await client.runRequest('Pll/CaseObject/Search', { CaseNumber: partialNumber })

      expect(response.Value).to.include(testCaseId)
    })

    it('does not comment on a case whose number only contains the CaseNumber', async function () {
      if (testCaseId === undefined) {
        this.skip()
      }
      const byIds = await client.runRequest('Pll/CaseObject/ByIds', { CaObjectIds: [testCaseId] })
      const partialNumber = byIds.Value[0].CaseNumber.slice(1)
      const search = await client.runRequest('Pll/CaseObject/Search', { CaseNumber: partialNumber })
      const candidates = await client.runRequest('Pll/CaseObject/ByIds', { CaObjectIds: search.Value })
      if (candidates.Value.some(caseObject => caseObject.CaseNumber.trim().toUpperCase() === partialNumber.toUpperCase())) {
        // Another case really has this number, so the lookup would rightly find it.
        this.skip()
      }

      const error = await captureRejection(
        client.comment.add({ recordType: 'Case', recordId: partialNumber, comment: `${runTag} not saved` })
      )

      expect(error).to.be.instanceOf(Error)
      expect(error.message).to.equal(`Case ${partialNumber} was not found.`)
    })
  })

  describe('not found and Maintain errors', function () {
    it('rejects an unknown CaObjectId as not found', async function () {
      const error = await captureRejection(
        client.comment.add({ recordType: 'Case', recordId: MISSING_CASE_ID, comment: `${runTag} not saved` })
      )

      expect(error).to.be.instanceOf(Error)
      expect(error.message).to.equal(`Case ${MISSING_CASE_ID} was not found.`)
    })

    it('rejects an unknown CaseNumber as not found', async function () {
      const error = await captureRejection(
        client.comment.add({ recordType: 'Case', recordId: MISSING_CASE_NUMBER, comment: `${runTag} not saved` })
      )

      expect(error).to.be.instanceOf(Error)
      expect(error.message).to.equal(`Case ${MISSING_CASE_NUMBER} was not found.`)
    })

    it('rejects a CaseNumber that matches several cases', async function () {
      if (!duplicateCaseNumber) {
        this.skip()
      }
      const error = await captureRejection(
        client.comment.add({ recordType: 'Case', recordId: duplicateCaseNumber, comment: `${runTag} not saved` })
      )

      expect(error).to.be.instanceOf(Error)
      expect(error.message).to.match(new RegExp(`^Case .+ was not found: the case number matches \\d+ cases\\.$`))
    })

    it('rejects with the Maintain error, unchanged, when Maintain refuses the lookup', async function () {
      const unauthenticatedClient = new tu.maintain.TrimbleUnityMaintain()
      unauthenticatedClient.configure(baseUrl, { gatewayEnabled })
      unauthenticatedClient.setToken('not-a-valid-token')

      const error = await captureRejection(
        unauthenticatedClient.comment.add({ recordType: 'Case', recordId: MISSING_CASE_NUMBER, comment: `${runTag} not saved` })
      )

      expect(error).to.not.be.instanceOf(Error)
      expect(error.Code).to.equal(2)
      expect(error.Message).to.equal('Unauthorized. Please authenticate first.')
    })

    it('Pll/CaseObjectComments/Add refuses an unknown CaObjectId with CaObjectIdIsInvalid', async function () {
      if (!allowWrites) {
        this.skip()
      }
      const error = await captureRejection(client.runRequest('Pll/CaseObjectComments/Add', {
        CaObjectId: MISSING_CASE_ID,
        CommentText: `${runTag} not saved`,
        PAVisibleFlag: 'N'
      }))

      expect(error.Status).to.equal(1)
      expect(error.ErrorMessages.map(message => message.Name)).to.include('CaObjectIdIsInvalid')
    })
  })

  describe('saving case comments', function () {
    const createdCommentIds = []
    let caseNumber
    let assigneeLogin

    before(async function () {
      if (!allowWrites || testCaseId === undefined) {
        this.skip()
      }
      const response = await client.runRequest('Pll/CaseObject/ByIds', { CaObjectIds: [testCaseId] })
      caseNumber = response.Value[0].CaseNumber
      assigneeLogin = response.Value[0].AssignedToLoginId || undefined
    })

    after(async function () {
      if (createdCommentIds.length === 0) {
        return
      }
      await client.runRequest('Pll/CaseObjectComments/Delete', { CaObjectCommentIds: createdCommentIds })
      const remaining = await readComments()
      const leftBehind = remaining.filter(record => createdCommentIds.includes(record.CommentId))
      expect(leftBehind, 'test comments left on the case').to.deep.equal([])
    })

    async function readComments() {
      const response = await client.runRequest('Pll/CaseObjectComments/ByCaObjectId', { CaObjectId: testCaseId })
      return response.Value
    }

    /** Finds the one saved comment whose text contains `marker` and records it for cleanup. */
    async function findSavedComment(marker) {
      const matches = (await readComments()).filter(record => record.Comments?.includes(marker))
      expect(matches, `comments containing ${marker}`).to.have.lengthOf(1)
      createdCommentIds.push(matches[0].CommentId)
      return matches[0]
    }

    function expectedText(commentText, email) {
      const headerLines = []
      if (assigneeLogin) {
        headerLines.push(`@${assigneeLogin}`)
      }
      if (email) {
        headerLines.push(`@${email} :`)
      }
      if (headerLines.length === 0) {
        return commentText
      }
      return `${headerLines.join('\n')}\n\n${commentText}`
    }

    it('saves a public comment by CaObjectId with the header lines and PAVisibleFlag Y', async function () {
      const commentText = `${runTag} public comment by CaObjectId`

      const result = await client.comment.add({ recordType: 'Case', recordId: testCaseId, comment: commentText, email: TEST_EMAIL })

      expect(result).to.equal(true)
      const saved = await findSavedComment(commentText)
      expect(saved.Comments).to.equal(expectedText(commentText, TEST_EMAIL))
      expect(saved.PAVisibleFlag).to.equal('Y')
      expect(saved.IsPublic).to.equal(true)
    })

    it('saves a private comment by CaseNumber without an email, with PAVisibleFlag N', async function () {
      const commentText = `${runTag} private comment by CaseNumber`

      const result = await client.comment.add({ recordType: 'Case', recordId: caseNumber, comment: commentText })

      expect(result).to.equal(true)
      const saved = await findSavedComment(commentText)
      expect(saved.Comments).to.equal(expectedText(commentText))
      expect(saved.PAVisibleFlag).to.equal('N')
      expect(saved.IsPublic).to.equal(false)
    })

    it('saves a private comment with an email when isPublic is false', async function () {
      const commentText = `${runTag} private comment with email`

      await client.comment.add({ recordType: 'Case', recordId: testCaseId, comment: commentText, email: TEST_EMAIL, isPublic: false })

      const saved = await findSavedComment(commentText)
      expect(saved.Comments).to.equal(expectedText(commentText, TEST_EMAIL))
      expect(saved.PAVisibleFlag).to.equal('N')
      expect(saved.IsPublic).to.equal(false)
    })
  })
})
