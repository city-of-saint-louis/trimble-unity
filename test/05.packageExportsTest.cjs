'use strict'

const { expect } = require('chai')
const { execSync } = require('child_process')
const fs = require('fs')
const path = require('path')

const PACKAGE_ROOT = path.join(__dirname, '..')
const packageJson = require('../package.json')

// These are the only paths a consumer should receive from `npm install trimble-unity`.
// Anything else (src, test, docs, scripts, dotenv templates) is a packaging mistake.
const ALLOWED_TARBALL_FILES = [
  'LICENSE',
  'README.md',
  'dist/index.d.mts',
  'dist/index.d.ts',
  'dist/index.js',
  'dist/index.mjs',
  'package.json',
]

function listExportTargets(exportsField) {
  if (typeof exportsField === 'string') {
    return [exportsField]
  }

  const targets = []
  for (const value of Object.values(exportsField)) {
    targets.push(...listExportTargets(value))
  }
  return targets
}

describe('published package shape', function () {
  it('points every entry field at a file the build produced', function () {
    const entryTargets = [
      packageJson.main,
      packageJson.module,
      packageJson.types,
      ...listExportTargets(packageJson.exports),
    ]

    for (const target of entryTargets) {
      expect(fs.existsSync(path.join(PACKAGE_ROOT, target)), target).to.equal(true)
    }
  })

  it('gives ESM consumers the .d.mts types and CJS consumers the .d.ts types', function () {
    const rootExport = packageJson.exports['.']

    expect(rootExport.import).to.deep.equal({
      types: './dist/index.d.mts',
      default: './dist/index.mjs',
    })
    expect(rootExport.require).to.deep.equal({
      types: './dist/index.d.ts',
      default: './dist/index.js',
    })
  })

  it('exposes the same named exports through require and import', async function () {
    const requiredModule = require('trimble-unity')
    const importedModule = await import('trimble-unity')

    const requiredNames = Object.keys(requiredModule).sort()
    const importedNames = Object.keys(importedModule)
      .filter((name) => name !== 'default')
      .sort()

    expect(requiredNames).to.include.members(['TrimbleUnity', 'maintain', 'project'])
    expect(importedNames).to.deep.equal(requiredNames)
  })

  it('packs only the build output, README, LICENSE and package.json', function () {
    this.timeout(60000)

    // `npm pack --dry-run --json` lists the tarball contents without writing a file.
    const packOutput = execSync('npm pack --dry-run --json --ignore-scripts', {
      cwd: PACKAGE_ROOT,
      encoding: 'utf8',
    })
    const [packResult] = JSON.parse(packOutput)
    const packedPaths = packResult.files.map((file) => file.path).sort()

    expect(packedPaths).to.deep.equal(ALLOWED_TARBALL_FILES)
  })
})
