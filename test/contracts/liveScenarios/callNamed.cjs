'use strict'

/**
 * Call a generated Maintain API method with named inputs instead of positional
 * arguments: callNamed(api.General.Holidays.Add, { Description, Holiday }).
 *
 * Generated methods take many optional positional parameters, so naming them
 * keeps live scenarios readable and stops them silently shifting when a
 * parameter is added.
 *
 * @param {function} method - a method from maintain.API
 * @param {object} [inputs] - values keyed by parameter name
 * @return {Promise} the method's result
 */
function callNamed (method, inputs = {}) {
  // Read names from the generated parameter table ({name: "X", ...}), in
  // positional order. The function's own parameter identifiers are unreliable:
  // the bundler renames some of them (e.g. Service -> Service2) to avoid clashes.
  const parameterNames = [...method.toString().matchAll(/\bname: "([^"]+)"/g)].map(match => match[1])
  const unknown = Object.keys(inputs).filter(name => !parameterNames.includes(name))
  if (unknown.length > 0) {
    throw new Error(`Unknown input(s) ${unknown.join(', ')}; expected one of ${parameterNames.join(', ')}`)
  }
  return method(...parameterNames.map(name => inputs[name]))
}

module.exports = { callNamed }
