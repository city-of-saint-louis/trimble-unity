'use strict'

const crypto = require('node:crypto')
const { expect } = require('chai')
const tu = require('../dist/index.js')

require('dotenv').config({ quiet: true })

/**
 * Live checks that holidays are really saved and deleted, against a real tenant.
 *
 * 04.maintainLiveContractTest.cjs checks that each Holiday response matches its contract. That alone does not
 * show a change was saved: General/Holidays/Delete answers Status 0 even when it deletes nothing. These tests
 * read each change back.
 *
 * They need MAINTAIN_HOST, MAINTAIN_LOGIN, MAINTAIN_PASSWORD and MAINTAIN_ALLOW_WRITES=true. Use a
 * non-production tenant only. Holidays are added in 2098, tagged, and deleted after each test.
 */

const LIVE_TIMEOUT = 60000
const TEST_YEAR = 2098
// Leaves room for the days after the first one to stay inside TEST_YEAR.
const LAST_FIRST_DAY = 360
const API_ERROR_CODE = 6

async function captureRejection(promise) {
  try {
    await promise
  } catch (error) {
    return error
  }
  throw new Error('Expected the promise to reject.')
}

/** Midnight on a day of TEST_YEAR, without an offset, so the service reads it in the tenant's time zone. */
function localMidnight(dayOfYear) {
  const date = new Date(Date.UTC(TEST_YEAR, 0, 1 + dayOfYear))
  return `${date.toISOString().slice(0, 10)}T00:00:00`
}

describe('Maintain holidays: add and delete (live)', function () {
  const baseUrl = process.env.MAINTAIN_HOST
  const login = process.env.MAINTAIN_LOGIN
  const password = process.env.MAINTAIN_PASSWORD
  const gatewayEnabled = process.env.MAINTAIN_GATEWAY_ENABLED === 'true'
  const allowWrites = process.env.MAINTAIN_ALLOW_WRITES === 'true'

  const tag = `TU-HOLIDAY-${crypto.randomBytes(3).toString('hex').toUpperCase()}`
  const firstDay = crypto.randomInt(1, LAST_FIRST_DAY)
  const dayBefore = localMidnight(firstDay - 1)
  const day = localMidnight(firstDay)
  const nextDay = localMidnight(firstDay + 1)
  const dayAfterNext = localMidnight(firstDay + 2)

  const client = new tu.maintain.TrimbleUnityMaintain()

  this.timeout(LIVE_TIMEOUT)

  before(async function () {
    if (!baseUrl || !login || !password || !allowWrites) {
      this.skip()
    }
    client.configure(baseUrl, { gatewayEnabled })
    await client.authenticate(login, password)
  })

  describe('General/Holidays', function () {
    const holidays = client.API.General.Holidays

    async function descriptionsBetween(startDate, endDate) {
      const response = await holidays.All(endDate, startDate)
      return response.Value.map(holiday => holiday.Description)
    }

    afterEach(async function () {
      const { Value: saved } = await holidays.All(dayAfterNext, dayBefore)
      const leftovers = saved.filter(holiday => holiday.Description.startsWith(tag))
      if (leftovers.length > 0) {
        await holidays.Delete(leftovers.map(holiday => holiday.Holiday))
      }
    })

    it('Add saves a holiday that ByDate and All return', async function () {
      const added = await holidays.Add(tag, day)
      expect(added.Value.Description).to.equal(tag)

      const found = await holidays.ByDate(day)
      expect(found.Value).to.deep.equal(added.Value)
      expect(await descriptionsBetween(day, nextDay)).to.deep.equal([tag])
    })

    it('Delete removes the holiday and returns it', async function () {
      const added = await holidays.Add(tag, day)

      const deleted = await holidays.Delete([day])

      expect(deleted.Value).to.deep.equal([added.Value])
      expect((await holidays.ByDate(day)).Value).to.equal(null)
      expect(await descriptionsBetween(day, nextDay)).to.deep.equal([])
    })

    it('Delete removes several holidays in one call', async function () {
      await holidays.Add(`${tag}-1`, day)
      await holidays.Add(`${tag}-2`, nextDay)

      const deleted = await holidays.Delete([day, nextDay])

      expect(deleted.Value.map(holiday => holiday.Description)).to.have.members([`${tag}-1`, `${tag}-2`])
      expect(await descriptionsBetween(day, dayAfterNext)).to.deep.equal([])
    })

    it('Delete answers Status 0 with an empty Value when the date has no holiday', async function () {
      const deleted = await holidays.Delete([day])

      expect(deleted.Status).to.equal(0)
      expect(deleted.Value).to.deep.equal([])
    })

    it('Delete refuses an empty list', async function () {
      const error = await captureRejection(holidays.Delete([]))

      expect(error.Response.ErrorMessages[0]).to.include({ Name: 'FieldIsRequired', FieldName: 'Holidays' })
    })

    it('Add refuses a second holiday on the same date and keeps the first', async function () {
      await holidays.Add(tag, day)

      const error = await captureRejection(holidays.Add(`${tag}-SECOND`, day))

      expect(error.Response.ErrorMessages[0].Name).to.equal('DuplicateHolidayDate')
      expect((await holidays.ByDate(day)).Value.Description).to.equal(tag)
    })

    it('All includes the start date, excludes the end date and refuses a reversed range', async function () {
      await holidays.Add(tag, day)

      expect(await descriptionsBetween(day, nextDay)).to.deep.equal([tag])
      expect(await descriptionsBetween(dayBefore, day)).to.deep.equal([])
      const error = await captureRejection(holidays.All(dayBefore, nextDay))
      expect(error.Response.ErrorMessages[0].Name).to.equal('InvalidDateRange')
    })

    // The service converts a Z date to the tenant's time zone before dropping the time. This holds for
    // tenants west of UTC, such as St. Louis, and is why callers should send dates without an offset.
    it('Add saves midnight UTC (Z) on the day before', async function () {
      await holidays.Add(tag, `${day}Z`)

      expect((await holidays.ByDate(day)).Value).to.equal(null)
      expect((await holidays.ByDate(dayBefore)).Value.Description).to.equal(tag)
    })
  })

  // Permit has no published read for holidays. Both areas share one list, so these read back through General.
  describe('Pll/Holiday', function () {
    const permitHolidays = client.API.Pll.Holiday
    const generalHolidays = client.API.General.Holidays
    let savedIds = []

    async function addPermitHoliday(description) {
      const added = await permitHolidays.Add('N', day, description)
      savedIds.push(added.Value.HolidayId)
      return added.Value
    }

    async function deletePermitHoliday(holidayId) {
      const deleted = await permitHolidays.Delete(holidayId)
      savedIds = savedIds.filter(savedId => savedId !== holidayId)
      return deleted.Value
    }

    afterEach(async function () {
      for (const holidayId of [...savedIds]) {
        await deletePermitHoliday(holidayId)
      }
    })

    it('Add saves a holiday that General/Holidays returns', async function () {
      const added = await addPermitHoliday(tag)

      expect(added).to.include({ HolidayDesc: tag, HalfDayFlag: 'N' })
      expect((await generalHolidays.ByDate(day)).Value.Description).to.equal(tag)
    })

    it('Add answers HTTP 500 for a date that already has a holiday', async function () {
      await addPermitHoliday(tag)

      const error = await captureRejection(addPermitHoliday(`${tag}-SECOND`))

      expect(error.Code).to.equal(API_ERROR_CODE)
      expect((await generalHolidays.ByDate(day)).Value.Description).to.equal(tag)
    })

    it('Delete removes the holiday and returns it', async function () {
      const added = await addPermitHoliday(tag)

      const deleted = await deletePermitHoliday(added.HolidayId)

      expect(deleted).to.include({ HolidayId: added.HolidayId, HolidayDesc: tag })
      expect((await generalHolidays.ByDate(day)).Value).to.equal(null)
    })

    it('Add saves midnight UTC (Z) on the day before', async function () {
      const added = await permitHolidays.Add('N', `${day}Z`, tag)
      expect(added.Value.HolidayDesc).to.equal(tag)

      const deleted = await generalHolidays.Delete([dayBefore])

      expect(deleted.Value.map(holiday => holiday.Description)).to.deep.equal([tag])
    })
  })
})
