'use strict'

/**
 * Minimal OpenAPI 3.0 schema validator for contract tests.
 *
 * Supports the subset of keywords the Trimble Unity Maintain documents use:
 * $ref (local #/components/schemas/*), allOf, type, enum, properties,
 * required, items, additionalProperties and nullable. Keeping it in-repo avoids
 * a runtime dependency just for tests.
 *
 * `null` is accepted for a property that is not `required`, because the
 * Unity Maintain services return `null` for empty values and the wrapper sends
 * `null` for omitted optional inputs.
 */

function resolveRef (ref, root) {
  if (!ref.startsWith('#/')) throw new Error('Only local $ref values are supported: ' + ref)
  return ref.slice(2).split('/').reduce((node, key) => {
    if (node == null || !(key in node)) throw new Error('Unresolvable $ref: ' + ref)
    return node[key]
  }, root)
}

function typeOf (value) {
  if (value === null) return 'null'
  if (Array.isArray(value)) return 'array'
  if (typeof value === 'number') return Number.isInteger(value) ? 'integer' : 'number'
  return typeof value
}

function typeMatches (expected, value) {
  const actual = typeOf(value)
  if (expected === 'number') return actual === 'number' || actual === 'integer'
  return expected === actual
}

function check (schema, value, path, root, errors, nullable) {
  if (schema == null) return
  if (schema.$ref) return check(resolveRef(schema.$ref, root), value, path, root, errors, nullable)

  if (value === null) {
    if (nullable || schema.nullable) return
    errors.push(`${path}: is null but is not nullable`)
    return
  }

  if (schema.allOf) {
    for (const sub of schema.allOf) check(sub, value, path, root, errors, nullable)
  }

  if (schema.type && !typeMatches(schema.type, value)) {
    errors.push(`${path}: expected ${schema.type}, got ${typeOf(value)}`)
    return
  }

  if (schema.enum && !schema.enum.includes(value)) {
    errors.push(`${path}: ${JSON.stringify(value)} is not one of ${JSON.stringify(schema.enum)}`)
  }

  if (typeOf(value) === 'array' && schema.items) {
    value.forEach((item, i) => check(schema.items, item, `${path}[${i}]`, root, errors, false))
  }

  if (typeOf(value) === 'object') {
    const required = schema.required || []
    for (const key of required) {
      if (!(key in value) || value[key] === undefined) errors.push(`${path}.${key}: is required`)
    }
    const props = schema.properties || {}
    for (const [key, v] of Object.entries(value)) {
      if (props[key]) {
        check(props[key], v, `${path}.${key}`, root, errors, !required.includes(key))
      } else if (schema.additionalProperties === false) {
        errors.push(`${path}.${key}: is not allowed by the contract`)
      } else if (typeof schema.additionalProperties === 'object') {
        check(schema.additionalProperties, v, `${path}.${key}`, root, errors, false)
      }
    }
  }
}

/**
 * Validate a value against a schema.
 * @param {object} schema - schema node (may contain $ref)
 * @param {any} value - value to check
 * @param {object} root - full OpenAPI document, used to resolve $ref
 * @return {string[]} list of violations; empty when the value conforms
 */
function validate (schema, value, root) {
  const errors = []
  check(schema, value, '$', root, errors, false)
  return errors
}

/**
 * Helpers for pulling the pieces of an operation out of the contract.
 */
function operation (root, path) {
  const op = root.paths[path] && root.paths[path].post
  if (!op) throw new Error('No POST operation in contract for ' + path)
  return op
}

function requestDataSchema (root, path) {
  return operation(root, path).requestBody.content['application/x-www-form-urlencoded'].schema.properties.data
}

function responseSchema (root, path) {
  return operation(root, path).responses['200'].content['application/json'].schema
}

module.exports = { validate, resolveRef, operation, requestDataSchema, responseSchema }
