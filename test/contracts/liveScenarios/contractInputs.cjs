'use strict'

const { resolveRef } = require('../openapiValidator.cjs')

// An ID no tenant record uses; still a valid int32.
const MISSING_ID = 2147483000
const FUTURE_DATE = '2099-01-01T00:00:00'
const ID_FIELD = /(Id|Sid)s?$/i

function resolve (schema, root) {
  if (!schema) {
    return {}
  }
  if (schema.$ref) {
    return resolve(resolveRef(schema.$ref, root), root)
  }
  if (schema.allOf) {
    return Object.assign({}, ...schema.allOf.map(part => resolve(part, root)))
  }
  return schema
}

/**
 * A value for one request property that is valid for the contract but cannot
 * match real tenant data: IDs point at MISSING_ID and text carries the run tag.
 */
function inputValue (name, schema, root, context) {
  const resolved = resolve(schema, root)
  if (resolved.enum) {
    return resolved.enum[0]
  }

  switch (resolved.type) {
    case 'integer':
    case 'number':
      return ID_FIELD.test(name) ? MISSING_ID : 1
    case 'boolean':
      return false
    case 'array':
      return [inputValue(name.replace(/s$/, ''), resolved.items, root, context)]
    case 'string':
      if (resolved.format === 'date-time' || resolved.format === 'date') {
        return FUTURE_DATE
      }
      return ID_FIELD.test(name) ? String(MISSING_ID) : context.tag
    default:
      return {}
  }
}

/**
 * Build named inputs for an operation from its contract.
 *
 * Required properties are always filled. When `scopeIds` is true, optional ID
 * properties are filled too, so an update or delete can only ever target a
 * record that does not exist, never existing tenant data.
 *
 * @param {object} operation - an entry from loadMaintainOperations()
 * @param {object} context - the live scenario context (uses context.tag)
 * @param {object} [options]
 * @param {boolean} [options.scopeIds] - also fill optional ID properties
 * @param {boolean} [options.tagText] - also fill optional text properties with the
 *   run tag, so any record an add creates can be identified afterwards
 * @return {object} inputs keyed by property name
 */
function contractInputs (operation, context, { scopeIds = false, tagText = false } = {}) {
  const properties = operation.dataSchema?.properties ?? {}
  const required = operation.dataSchema?.required ?? []
  const inputs = {}

  for (const [name, schema] of Object.entries(properties)) {
    const resolved = resolve(schema, operation.document)
    const isText = resolved.type === 'string' && !resolved.format && !resolved.enum && !ID_FIELD.test(name)
    if (required.includes(name) || (scopeIds && ID_FIELD.test(name)) || (tagText && isText)) {
      inputs[name] = inputValue(name, schema, operation.document, context)
    }
  }

  return inputs
}

module.exports = { contractInputs, MISSING_ID }
