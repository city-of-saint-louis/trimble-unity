import { TUError } from './error'
import { Project } from './project'
import { Budget } from './budget'
import { Commitment } from './commitment'
import { Invoice } from './invoice'
import { Company } from './company'
import { Contact } from './contact'
import { Document } from './document'
import { FundingSource } from './funding_source'
import { Process } from './process'
import * as maintain from './maintain/index'

import _ from 'lodash'
import axios from 'axios'
import { AuthenticateResponse } from './maintain/apiDefinitions/responseDefinitions'
import { textSpanContainsPosition } from 'typescript'

interface TrimbleUnitySettings {
  path: string
  secure: boolean
  version: number
}

interface TrimbleUnityConfig {
  path?: string
  secure?: boolean
  version?: number
}

/**
 * Core class TrimbleUnity with authentication and API capabilities
 *
 * Follows the same pattern as the Cityworks npm API wrapper.
 * API documentation: https://developer.trimble.com/docs/unity-construct
 */
class TrimbleUnity {
  /**
   * The domain of the Trimble Unity install. Defaults to api2.e-builder.net
   */
  private base_url: string
  /**
   * Stores the currently in use authentication token
   */
  private Token?: string
  /**
   * Whether a server has been chosen, rather than the default being in place
   */
  private configured = false
  /**
   * Stores settings including path, secure (defaults to true), version (defaults to 2)
   */
  private settings: TrimbleUnitySettings

  /**
   * Constructor for a new TrimbleUnity instance, allows one to optionally configure
   * the domain and other settings right from the get-go
   *
   * @param {string} [base_url] - The base URL of your Trimble Unity instance (e.g., 'api2.e-builder.net')
   * @param {object} [settings] - The settings for your Trimble Unity site.
   *   Full list: { path: defaults to '', secure: defaults to true, version: defaults to 2 }
   */
  constructor(base_url?: string, settings?: TrimbleUnityConfig) {
    this.base_url = 'api2.e-builder.net'
    this.settings = {
      path: '',
      secure: true,
      version: 2
    }
    if (typeof (base_url) !== 'undefined') {
      this.configure(base_url, settings)
    }
  }

  /**
   * Configure a TrimbleUnity instance's domain and other settings
   *
   * Changing the server, path or protocol of a configured instance drops its token, so a token is never
   * sent to a server that did not issue it. Authenticate again, or restore a token, afterwards.
   *
   * @param {string} [base_url] - The base URL of your Trimble Unity instance
   * @param {object} [settings] - The settings for your Trimble Unity site.
   *   Full list: { path: defaults to '', secure: defaults to true, version: defaults to 2 }.
   *   `secure: false` sends passwords and tokens over plain HTTP: use it only for local testing.
   * @return {boolean} Returns true if successful
   */
  configure(base_url?: string, settings?: TrimbleUnityConfig) {
    const previousRoot = this.buildRoot()
    if (typeof base_url !== 'undefined') {
      this.base_url = base_url
    } else {
      this.base_url = 'api2.e-builder.net'
    }
    this.settings = {
      path: '',
      secure: true,
      version: 2
    }
    if (typeof (settings) !== 'undefined') {
      _.forEach(settings, (v, k) => {
        if (typeof (this.settings[k]) !== 'undefined') {
          this.settings[k] = v
        }
      })
    }
    // A token set before the first configure() is a restored one, meant for the server being configured.
    if (this.configured && this.buildRoot() !== previousRoot) {
      this.Token = undefined
    }
    this.configured = true
    return true
  }

  /**
   * The server address and path that a token belongs to.
   */
  private buildRoot(): string {
    const protocol = this.settings.secure ? 'https' : 'http'
    const pathPrefix = this.settings.path ? `/${this.settings.path}` : ''
    return `${protocol}://${this.base_url}${pathPrefix}`
  }

  /**
   * Build the full API URL for a given endpoint path
   *
   * @param {string} endpoint - The API endpoint path (e.g., 'Projects', 'Budgets/Query')
   * @return {string} The full URL
   */
  private buildUrl(endpoint: string): string {
    return `${this.buildRoot()}/api/v${this.settings.version}/${endpoint}`
  }

  /**
   * Send a request to the Trimble Unity Construct API
   *
   * If one ever needs to access or call an unimplemented API endpoint, one can call
   * this method directly with the endpoint path, method, and data payload:
   *
   * `tu.runRequest(endpoint_path, method, post_data, query_params)`
   *
   * @param {string} endpoint - The path to the particular endpoint (e.g., 'Projects', 'Budgets/{id}')
   * @param {string} [method] - HTTP method, such as 'GET', 'POST', 'PUT', 'PATCH' or 'DELETE' (defaults to 'GET')
   * @param {any} [post_data] - The JSON data object to be sent in the request body. A GET request with one is refused.
   * @param {Object} [query_params] - Query string parameters, for any method
   * @return {Object} Returns Promise object that represents the JSON object returned from the API
   */
  runRequest(endpoint: string, method: string = 'GET', post_data?: any, query_params?: Object) {
    return new Promise((resolve, reject) => {
      const isGet = method.toUpperCase() === 'GET'
      // Callers may pass null or {} to reach query_params, and neither holds anything to send.
      const isPlaceholder = isGet && (post_data === null || _.isEqual(post_data, {}))
      const hasBody = typeof (post_data) !== 'undefined' && !isPlaceholder
      if (hasBody && isGet) {
        reject(new TUError(9, 'A GET request cannot have a body. Use query_params instead.'))
        return
      }

      const url = this.buildUrl(endpoint)
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        'Accept': 'application/json'
      }

      if (typeof (this.Token) !== 'undefined' && this.Token !== '') {
        headers['Authorization'] = 'Bearer ' + this.Token
      }

      const config: any = {
        method: method.toLowerCase(),
        url,
        headers,
        timeout: 30000
      }

      if (query_params && !_.isEmpty(query_params)) {
        config.params = query_params
      }

      if (hasBody) {
        config.data = post_data
      }

      axios(config).then((response) => {
        resolve(response.data)
      }).catch((error) => {
        if (error.response) {
          const status = error.response.status
          const data = error.response.data

          if (status === 401) {
            reject(new TUError(2, 'Unauthorized. Please authenticate first.', data))
          } else if (status === 403) {
            reject(new TUError(3, 'Forbidden. Insufficient permissions.', data))
          } else if (status === 404) {
            reject(new TUError(4, 'Resource not found.', data))
          } else if (status === 400) {
            reject(new TUError(5, 'Bad request.', data))
          } else {
            reject(new TUError(6, `API error: ${status}`, data))
          }
        } else if (error.request) {
          reject(new TUError(7, 'No response received from Trimble Unity API.', { url, error: error.message }))
        } else {
          reject(new TUError(8, 'Request setup error.', { error: error.message }))
        }
      })
    })
  }

  /**
   * Authenticate with the Trimble Unity Construct API and store an access token for use.
   * Stores the token internally for use in subsequent requests.
   *
   * @param {string} login - User's login name (email address)
   * @param {string} password - User's password
   * @return {Object} Returns Promise object that represents a boolean (true on success)
   */
  authenticate(login: string, password: string) {
    return new Promise((resolve, reject) => {
      const issuingRoot = this.buildRoot()
      const url = this.buildUrl('Authenticate')
      const data = {
        userName: login,
        password: password
      }

      axios.post(url, data, {
        headers: {
          'Content-Type': 'application/json',
          'Accept': 'application/json'
        },
        // A redirect would send the password on to an address the caller didn't choose.
        maxRedirects: 0,
        timeout: 30000
      }).then((response) => {
        const responseData = response.data
        const token = responseData?.access_token ?? responseData?.token
        if (token && this.buildRoot() !== issuingRoot) {
          reject(new TUError(104, 'The server was changed while authenticating. Authenticate again.'))
        } else if (token) {
          this.storeIssuedToken(token)
          resolve(true)
        } else {
          reject(new TUError(100, 'Authentication failed. No token received in response.', responseData))
        }
      }).catch((error) => {
        if (error.response) {
          const status = error.response.status
          const data = error.response.data
          if (status === 401 || status === 400) {
            reject(new TUError(101, 'Invalid Credentials', data))
          } else {
            reject(new TUError(102, `Authentication error: ${status}`, data))
          }
        } else {
          reject(new TUError(103, 'Unable to connect to Trimble Unity API.', { error: error.message }))
        }
      })
    })
  }

  /**
   * Stores a token the current server issued, so that configuring another server drops it.
   */
  private storeIssuedToken(token: string) {
    this.Token = token
    this.configured = true
  }

  /**
   * Get the currently stored authentication token
   *
   * @return {string|undefined} Returns the current token or undefined if not set
   */
  getToken(): string | undefined {
    return this.Token
  }

  /**
   * Set the authentication token directly (e.g., from a stored session)
   *
   * @param {string} token - The authentication token to set
   * @return {boolean} Returns true
   */
  setToken(token: string): boolean {
    this.Token = token
    return true
  }

  /**
   * Get the currently configured API version
   *
   * @return {number} Returns the configured API version number
   */
  v(): number {
    return this.settings.version
  }

  /**
   * Get the currently configured base URL
   *
   * @return {string} Returns the configured base URL
   */
  getBaseUrl(): string {
    return this.base_url
  }
}

const tu = new TrimbleUnity()

const project = new Project(tu)
const budget = new Budget(tu)
const commitment = new Commitment(tu)
const invoice = new Invoice(tu)
const company = new Company(tu)
const contact = new Contact(tu)
const document = new Document(tu)
const funding_source = new FundingSource(tu)
const process = new Process(tu)

export {
  TUError,
  tu as TrimbleUnity,
  project,
  budget,
  commitment,
  invoice,
  company,
  contact,
  document,
  funding_source,
  process,
  maintain
}