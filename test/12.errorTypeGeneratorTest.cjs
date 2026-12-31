'use strict'

const { execFile } = require('node:child_process')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { promisify } = require('node:util')
const { expect } = require('chai')

const DEFINITIONS_DIR = path.join(__dirname, '..', 'src', 'maintain', 'apiDefinitions')
const BUILDER_FILE = path.join(__dirname, '..', 'src', 'maintain', 'apiDefinitionBuilder', 'builder.js')

const parameter = (name, type) =>
  `<li class="parameter-item"><span class="parameter-name">${name}</span><span class="parameter-type">${type}</span></li>`
const message = (severity, name, parameters = '') =>
  `<div class="message-item"><span class="message-type ${severity}"></span><span class="message-code">1</span>` +
  `<span class="message-name">${name}</span>${parameters}</div>`

// Laid out like Trimble's page of error messages, which builder.js reads.
const ERROR_PAGE = [
  '<h2>Mixed</h2>',
  message('danger', 'OutOfRange', parameter('Lowest', 'Int32') + parameter('Highest', 'Decimal')),
  message('warning', 'FirstWarning'),
  message('warning', 'SecondWarning'),
  '<h2>WarningsOnly</h2>',
  message('warning', 'FirstWarning'),
  message('warning', 'SecondWarning')
].join('')

const messageList = { type: 'array', items: { description: 'Type: BaseMessageType', type: 'object', properties: { Code: { type: 'integer' } } } }

const operation = group => ({
  post: {
    summary: `Read ${group}`,
    responses: {
      200: {
        description: 'OK',
        content: {
          'application/json': {
            schema: {
              description: `Response type: ${group}Response`,
              allOf: [{ properties: { ErrorMessages: messageList, WarningMessages: messageList } }]
            }
          }
        }
      }
    }
  }
})

describe('Generated error types', function () {
  this.timeout(20000)

  let workDir
  let errorTypes
  let responseTypes

  before(async function () {
    workDir = await fs.mkdtemp(path.join(os.tmpdir(), 'tu-builder-'))
    const builderDir = path.join(workDir, 'apiDefinitionBuilder')
    for (const folder of ['openApiDocs', 'enumTypeFiles', 'errorMessageFiles']) {
      await fs.mkdir(path.join(builderDir, folder), { recursive: true })
    }
    await fs.mkdir(path.join(workDir, 'apiDefinitions'))
    // builder.js uses ES module syntax, and has no package.json beside it here to say so.
    await fs.writeFile(path.join(workDir, 'package.json'), '{"type":"module"}')
    await fs.copyFile(BUILDER_FILE, path.join(builderDir, 'builder.js'))
    await fs.writeFile(path.join(builderDir, 'endpointDocSupplements.json'), '{}')
    await fs.writeFile(path.join(builderDir, 'enumTypeFiles', 'EnumTypes.mhtml'), '')
    await fs.writeFile(path.join(builderDir, 'errorMessageFiles', 'errorMessages.mhtml'), ERROR_PAGE)
    await fs.writeFile(path.join(builderDir, 'openApiDocs', 'sample.json'), JSON.stringify({
      paths: { '/Ams/Mixed/Read': operation('Mixed'), '/Ams/WarningsOnly/Read': operation('WarningsOnly') }
    }))

    await promisify(execFile)(process.execPath, ['builder.js'], { cwd: builderDir })
    errorTypes = await fs.readFile(path.join(workDir, 'apiDefinitions', 'errorDefinitions.ts'), 'utf8')
    responseTypes = await fs.readFile(path.join(workDir, 'apiDefinitions', 'responseDefinitions.ts'), 'utf8')
  })

  after(async function () {
    await fs.rm(workDir, { recursive: true, force: true })
  })

  it('list each of a message\'s parameters with its own type', function () {
    expect(errorTypes).to.include('Mixed_OutOfRange = Types.BaseMessageType & {Lowest: number} & {Highest: number};')
  })

  it('list every warning of a group that also has errors', function () {
    expect(responseTypes).to.include('WarningMessages: [Errors.Mixed_FirstWarning | Errors.Mixed_SecondWarning]')
  })

  it('list every warning of a group that has no errors', function () {
    expect(responseTypes).to.include('WarningMessages: [Errors.WarningsOnly_FirstWarning | Errors.WarningsOnly_SecondWarning]')
  })

  it('have no undefined member in the published response types', async function () {
    const published = await fs.readFile(path.join(DEFINITIONS_DIR, 'responseDefinitions.ts'), 'utf8')
    expect(published).to.not.match(/\[undefined \|/)
  })
})
