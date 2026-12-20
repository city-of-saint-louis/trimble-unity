'use strict'

const { expect } = require('chai')
const fs = require('fs')
const path = require('path')

const REPO_ROOT = path.join(__dirname, '..')
const SUPPLEMENTS_PATH = path.join(REPO_ROOT, 'src/maintain/apiDefinitionBuilder/endpointDocSupplements.json')
const DEFINITIONS_PATH = path.join(REPO_ROOT, 'src/maintain/apiDefinitions/endpointDefinitions.ts')
const CONTRACTS_DIR = path.join(REPO_ROOT, 'test/contracts/maintain')

const supplements = JSON.parse(fs.readFileSync(SUPPLEMENTS_PATH, 'utf8'))
const definitions = fs.readFileSync(DEFINITIONS_PATH, 'utf8')

function findContractOperation(endpointPath) {
  for (const fileName of fs.readdirSync(CONTRACTS_DIR)) {
    const contract = JSON.parse(fs.readFileSync(path.join(CONTRACTS_DIR, fileName), 'utf8'))
    if (contract.paths?.[endpointPath]) {
      return contract.paths[endpointPath].post
    }
  }
  return undefined
}

// Returns the generated JSDoc for an endpoint, with the generator's indentation and comment markers removed.
function getGeneratedDoc(endpointPath) {
  const [, service, group, name] = endpointPath.split('/')
  const serviceIndex = definitions.indexOf(`\n\t"${service}": {`)
  const groupIndex = definitions.indexOf(`\n\t\t"${group}": {`, serviceIndex)
  const functionIndex = definitions.indexOf(`\t"${name}": function(`, groupIndex)
  if (serviceIndex === -1 || groupIndex === -1 || functionIndex === -1) {
    return undefined
  }

  const docStart = definitions.lastIndexOf('/**', functionIndex)
  return definitions
    .slice(docStart, functionIndex)
    .split('\n')
    .map(line => line.replace(/^\t*\s?\*\s?/, ''))
    .join('\n')
}

describe('Maintain endpoint doc supplements', function () {
  for (const [endpointPath, supplement] of Object.entries(supplements)) {
    describe(endpointPath, function () {
      const operation = findContractOperation(endpointPath)
      const generatedDoc = getGeneratedDoc(endpointPath)

      it('documents an endpoint that exists in the Maintain contracts', function () {
        expect(operation, `${endpointPath} is not in test/contracts/maintain`).to.not.equal(undefined)
      })

      it('only documents parameters the endpoint accepts', function () {
        // An endpoint that takes no inputs has no request body.
        const contractParams = operation.requestBody?.content['application/x-www-form-urlencoded']
          .schema.properties.data.properties ?? {}
        for (const paramName of Object.keys(supplement.params ?? {})) {
          expect(contractParams, `${paramName} is not a parameter of ${endpointPath}`).to.have.property(paramName)
        }
      })

      it('has been applied to the generated endpointDefinitions.ts', function () {
        expect(generatedDoc, `${endpointPath} is missing from endpointDefinitions.ts`).to.be.a('string')

        const expectedText = [
          ...(supplement.description ?? []),
          ...(supplement.remarks ?? []),
          ...(supplement.examples ?? []).flatMap(example => [`@example ${example.title}`, ...example.code])
        ].filter(line => line !== '')
        if (supplement.returns) {
          expectedText.push(`@returns ${supplement.returns}`)
        }
        for (const [paramName, paramDoc] of Object.entries(supplement.params ?? {})) {
          expectedText.push(paramName)
          expectedText.push(paramDoc)
        }

        for (const text of expectedText) {
          expect(generatedDoc, 'Re-run builder.js or reapply the supplement').to.include(text)
        }
      })
    })
  }
})
