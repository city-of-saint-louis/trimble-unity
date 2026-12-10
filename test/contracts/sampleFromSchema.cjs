'use strict'

const { resolveRef } = require('./openapiValidator.cjs')

// Schemas can reference themselves (e.g. a node with child nodes); stop expanding
// objects past this depth so samples stay finite.
const MAX_DEPTH = 4

function sampleString (schema) {
  if (schema.format === 'date-time') {
    return '2026-01-01T00:00:00'
  }
  if (schema.format === 'date') {
    return '2026-01-01'
  }
  return 'sample'
}

/**
 * Build a value that conforms to an OpenAPI schema, for request and response fixtures.
 *
 * Every declared property is filled, so a sample exercises the whole contract.
 * Enums use their first value; numbers use 1; booleans use true.
 *
 * @param {object} schema - schema node (may contain $ref or allOf)
 * @param {object} root - full OpenAPI document, used to resolve $ref
 * @param {number} [depth] - current object nesting depth
 * @return {any} a conforming sample value
 */
function sampleFromSchema (schema, root, depth = 0) {
  if (schema == null) {
    return null
  }
  if (schema.$ref) {
    return sampleFromSchema(resolveRef(schema.$ref, root), root, depth)
  }
  if (schema.allOf) {
    const merged = {}
    for (const part of schema.allOf) {
      Object.assign(merged, sampleFromSchema(part, root, depth))
    }
    return merged
  }
  if (schema.enum) {
    return schema.enum[0]
  }

  switch (schema.type) {
    case 'integer':
    case 'number':
      return 1
    case 'boolean':
      return true
    case 'string':
      return sampleString(schema)
    case 'array':
      if (depth >= MAX_DEPTH) {
        return []
      }
      return [sampleFromSchema(schema.items, root, depth + 1)]
    default:
      return sampleObject(schema, root, depth)
  }
}

function sampleObject (schema, root, depth) {
  if (depth >= MAX_DEPTH || !schema.properties) {
    return {}
  }
  const sample = {}
  for (const [key, propertySchema] of Object.entries(schema.properties)) {
    sample[key] = sampleFromSchema(propertySchema, root, depth + 1)
  }
  return sample
}

module.exports = { sampleFromSchema }
