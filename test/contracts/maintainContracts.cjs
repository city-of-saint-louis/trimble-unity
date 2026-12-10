'use strict'

const fs = require('node:fs')
const path = require('node:path')
const { requestDataSchema, responseSchema } = require('./openapiValidator.cjs')

const CONTRACT_DIR = path.join(__dirname, 'maintain')

/**
 * Load every Unity Maintain & Permit OpenAPI snapshot in test/contracts/maintain/
 * and flatten them into one entry per operation.
 *
 * Snapshots are written by scripts/fetchMaintainContracts.cjs, one file per
 * Trimble controller. Adding a snapshot is enough to bring its operations under
 * the contract suites.
 *
 * @return {object[]} operations sorted by path
 */
function loadMaintainOperations () {
  const files = fs.readdirSync(CONTRACT_DIR).filter(file => file.endsWith('.openapi.json')).sort()
  const operations = []

  for (const file of files) {
    const document = JSON.parse(fs.readFileSync(path.join(CONTRACT_DIR, file), 'utf8'))
    for (const servicePath of Object.keys(document.paths)) {
      const [, service, group, name] = servicePath.split('/')
      const hasRequestBody = Boolean(document.paths[servicePath].post.requestBody)
      operations.push({
        file,
        document,
        path: servicePath,
        service,
        group,
        name,
        summary: document.paths[servicePath].post.summary,
        dataSchema: hasRequestBody ? requestDataSchema(document, servicePath) : null,
        responseSchema: responseSchema(document, servicePath)
      })
    }
  }

  return operations.sort((left, right) => left.path.localeCompare(right.path))
}

module.exports = { loadMaintainOperations, CONTRACT_DIR }
