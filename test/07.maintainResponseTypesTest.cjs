'use strict'

const { expect } = require('chai')
const path = require('path')
const ts = require('typescript')

const REPO_ROOT = path.join(__dirname, '..')

// Kept in memory rather than on disk: tsconfig.json has no include list, so a .ts file
// under test/ would be swept into `tsc -p .` and break its rootDir check.
const USAGE_FILE_PATH = path.join(__dirname, 'maintainResponseTypesUsage.ts')
const USAGE_SOURCE = `
import { API } from '../src/maintain/index'
import type { ProblemName, RequestBase } from '../src/maintain/apiDefinitions/typeDefinitions'

export async function readsStatusAndValueTogether() {
  const problems = await API.Ams.ServiceRequest.ProblemsByKeywords(['pothole'])
  const status: number = problems.Status
  const firstProblem: ProblemName | undefined = problems.Value?.[0]
  return { status, firstProblem }
}

export async function readsValueFromAResponseSharedAcrossServices() {
  // CreateResponse is shared by every Create endpoint, so Value is a union that includes RequestBase.
  const created = await API.Ams.ServiceRequest.Create(77)
  const value = created.Value
  const request: RequestBase | undefined = value && 'RequestId' in value ? value : undefined
  return { message: created.Message, request }
}
`

function compileUsageWithProjectSettings() {
  const configPath = path.join(REPO_ROOT, 'tsconfig.json')
  const { config } = ts.readConfigFile(configPath, ts.sys.readFile)
  const { options } = ts.parseJsonConfigFileContent(config, ts.sys, REPO_ROOT)
  const compilerOptions = { ...options, noEmit: true, rootDir: REPO_ROOT }

  // TypeScript passes Windows paths back with forward slashes (C:/...), while path.join
  // uses backslashes, so compare resolved paths rather than the raw strings.
  const isUsageFile = fileName => path.resolve(fileName) === USAGE_FILE_PATH

  const host = ts.createCompilerHost(compilerOptions)
  const { getSourceFile, fileExists, readFile } = host
  host.fileExists = fileName => isUsageFile(fileName) || fileExists(fileName)
  host.readFile = fileName => (isUsageFile(fileName) ? USAGE_SOURCE : readFile(fileName))
  host.getSourceFile = (fileName, languageVersion, ...rest) => {
    if (isUsageFile(fileName)) {
      return ts.createSourceFile(fileName, USAGE_SOURCE, languageVersion)
    }
    return getSourceFile(fileName, languageVersion, ...rest)
  }

  const program = ts.createProgram([USAGE_FILE_PATH], compilerOptions, host)
  return ts.getPreEmitDiagnostics(program).map(diagnostic => {
    const message = ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n')
    if (!diagnostic.file) {
      return message
    }
    const { line } = diagnostic.file.getLineAndCharacterOfPosition(diagnostic.start)
    return `${path.relative(REPO_ROOT, diagnostic.file.fileName)}:${line + 1} ${message}`
  })
}

describe('Maintain generated response types', function () {
  // Type-checking pulls in the full generated API definitions.
  this.timeout(120000)

  it('let callers read Value alongside the status fields', function () {
    expect(compileUsageWithProjectSettings()).to.deep.equal([])
  })
})
