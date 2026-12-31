import { TUError } from '../error'
import * as Enums from './apiDefinitions/enumDefinitions'
import * as Types from "./apiDefinitions/typeDefinitions";
import { createApi } from './apiDefinitions/endpointDefinitions'
import { EndpointRegistry } from './endpoints'
import { createMaintainServiceModules } from './services'
import { MaintainComments } from './comments'
import { refusedError, unexpectedReplyError } from './responseError'
import { executeBatch, MaintainBatchCall } from './batch'
export type { MaintainBatchCall } from './batch'
export type { MaintainCommentInput, MaintainCommentRecordType } from './comments'
export type { MaintainGetCommentsOptions } from './services'
export type {
  GetRelatedOptions,
  RelatedActivity,
  RelatedActivityStart,
  RelatedAsset,
  RelatedAssetStart,
  RelatedCase,
  RelatedRecords,
  RelatedStart,
  SkippedAsset
} from './relatedRecords'
export type {
  PermitSubmission,
  SubmitOptions,
  SubmissionResult,
  SubmissionIssue,
  SubmissionStatus
} from './permitSubmission/types'

import axios from 'axios'

type MaintainRequestScope = 'protected' | 'public' | 'download'

interface MaintainRequestOptions {
  timeoutMs?: number
}

const DEFAULT_REQUEST_TIMEOUT_MS = 30000
const DEFAULT_UPLOAD_TIMEOUT_MS = 60000

interface TrimbleUnityMaintainConfig {
  gatewayEnabled?: boolean
  /**
   * Allows a plain `http:` base URL on another machine, which sends passwords and tokens unencrypted.
   * Defaults to false. This machine (localhost, 127.0.0.1, [::1]) never needs it.
   */
  allowInsecureHttp?: boolean
}

const LOOPBACK_HOSTS = ['localhost', '127.0.0.1', '[::1]']

/**
 * Core class TrimbleUnityMaintain — wraps the Trimble Unity Maintain (formerly Cityworks) API.
 *
 * Unity Maintain requests use the copied ProtectedServicesBaseUrl. Authentication
 * uses the public scope; other service calls use the protected scope and bearer token.
 *
 * Usage:
 * ```ts
 * import { maintain } from 'trimble-unity'
 * maintain.configure('https://host/v1/api/protected/tenant')
 * await maintain.authenticate('mylogin', 'mypassword')
 * const wos = await maintain.workorder.search({ Status: 'Open' })
 * ```
 */
class TrimbleUnityMaintain {
  /**
   * The ProtectedServicesBaseUrl copied from the Unity Maintain navbar.
   */
  private base_url?: string
  /**
   * Stores the currently in use authentication token
   */
  private Token?: string
  /**
   * Stores the login username
   */
  private login?: string
  /**
   * Contains all the api calls, sorted by service and group. They use this client's server and login.
   */
  public API: ReturnType<typeof createApi>
  public readonly workorder: ReturnType<typeof createMaintainServiceModules>['workorder']
  public readonly inspection: ReturnType<typeof createMaintainServiceModules>['inspection']
  public readonly service_request: ReturnType<typeof createMaintainServiceModules>['service_request']
  public readonly asset: ReturnType<typeof createMaintainServiceModules>['asset']
  public readonly employee: ReturnType<typeof createMaintainServiceModules>['employee']
  public readonly cost: ReturnType<typeof createMaintainServiceModules>['cost']
  public readonly permit: ReturnType<typeof createMaintainServiceModules>['permit']
  /**
   * Permit (PLL) case operations.
   */
  public readonly case: ReturnType<typeof createMaintainServiceModules>['case']
  /**
   * Add comments to work orders, service requests, and cases. See {@link MaintainComments.add}.
   */
  public readonly comment: MaintainComments

  /**
   * Constructor for a new TrimbleUnityMaintain instance
   *
   * @param {string} [base_url] - The ProtectedServicesBaseUrl copied from the navbar
   */
  constructor(base_url?: string, config?: TrimbleUnityMaintainConfig) {
    const serviceModules = createMaintainServiceModules(
      (servicePath, data, options) => this.runRequest(servicePath, data, options),
      () => this.login,
      (servicePath, form, options) => this.runUploadRequest(servicePath, form, options)
    )
    this.workorder = serviceModules.workorder
    this.inspection = serviceModules.inspection
    this.service_request = serviceModules.service_request
    this.asset = serviceModules.asset
    this.employee = serviceModules.employee
    this.cost = serviceModules.cost
    this.permit = serviceModules.permit
    this.case = serviceModules.case
    this.API = createApi(new EndpointRegistry({
      runRequest: (servicePath, data) => this.runRequest(servicePath, data),
      runDownloadRequest: (servicePath, data) => this.runDownloadRequest(servicePath, data)
    }))
    this.comment = new MaintainComments((servicePath, data) => this.runRequest(servicePath, data))

    if (typeof base_url !== 'undefined') {
      this.configure(base_url, config)
    }
  }

  /**
   * Configure the Unity Maintain instance connection settings
   *
   * Changing the base URL of a configured client drops its token and login, so a token is never sent to a
   * server or tenant that did not issue it. Authenticate again, or restore a token, afterwards.
   *
   * @param {string} [base_url] - A site/gateway root or ProtectedServicesBaseUrl
   * @param {object} [config] - Optional settings: `gatewayEnabled` for routing, and `allowInsecureHttp` to
   *   accept a plain HTTP URL on another machine
   * @return {boolean} Returns true if successful
   */
  public configure(base_url: string, config?: TrimbleUnityMaintainConfig) {
    let parsedBaseUrl: URL
    try {
      parsedBaseUrl = new URL(base_url)
    } catch {
      throw new Error('Provide a full HTTP(S) Unity Maintain site or gateway base URL.')
    }

    const basePath = parsedBaseUrl.pathname.replace(/\/+$/, '')
    if (!['http:', 'https:'].includes(parsedBaseUrl.protocol) || parsedBaseUrl.search || parsedBaseUrl.hash) {
      throw new Error('Maintain base URL must be an HTTP(S) URL without query or fragment.')
    }
    const isLoopback = LOOPBACK_HOSTS.includes(parsedBaseUrl.hostname)
    if (parsedBaseUrl.protocol === 'http:' && !isLoopback && config?.allowInsecureHttp !== true) {
      throw new Error('Maintain base URL must use HTTPS. Set allowInsecureHttp to send credentials over plain HTTP anyway.')
    }

    if (/(?:^|\/)api\/protected(?:\/[^/]+)?$/.test(basePath)) {
      parsedBaseUrl.pathname = basePath
    } else if (/\/api(?:-download)?\/(?:protected|public)(?:\/|$)/.test(basePath)) {
      throw new Error('Provide a site/gateway root or a ProtectedServicesBaseUrl, not a public or download scope URL.')
    } else {
      const versionedTenant = basePath.match(/^(.*\/v\d+)\/([^/]+)$/i)
      if (config?.gatewayEnabled === true) {
        if (!versionedTenant) {
          throw new Error('Gateway-enabled roots must end in /vN/{tenant}.')
        }
        parsedBaseUrl.pathname = `${versionedTenant[1]}/api/protected/${versionedTenant[2]}`
      } else if (config?.gatewayEnabled === false || !versionedTenant) {
        parsedBaseUrl.pathname = `${basePath}/api/protected`
      } else {
        parsedBaseUrl.pathname = `${versionedTenant[1]}/api/protected/${versionedTenant[2]}`
      }
    }

    const newBaseUrl = `${parsedBaseUrl.origin}${parsedBaseUrl.pathname}`
    // A token set before the first configure() is a restored one, meant for the server being configured.
    if (this.base_url !== undefined && this.base_url !== newBaseUrl) {
      this.Token = undefined
      this.login = undefined
    }
    this.base_url = newBaseUrl
    return true
  }

  /**
   * Build a full service URL from the configured protected-services base.
   *
   * @param {string} service_path - The service path (e.g., 'Ams/WorkOrder/ById')
   * @return {string} The full URL
   */
  private buildUrl(service_path: string, scope: MaintainRequestScope): string {
    if (!this.base_url) {
      throw new Error('Configure Maintain with a base URL before making API requests.')
    }

    const scopedPrefix = scope === 'public'
      ? '/api/public'
      : scope === 'download'
        ? '/api-download/protected'
        : '/api/protected'
    const scopedBaseUrl = this.base_url.replace(/\/api\/protected(?=\/|$)/, scopedPrefix)
    return `${scopedBaseUrl}/${service_path.replace(/^\/+/, '')}`
  }

  /**
   * Send a request to a protected Unity Maintain API endpoint.
   *
   * If one ever needs to access or call an unimplemented service endpoint, one can call
   * this method directly:
   *
   * `tu.runRequest(service_path, post_data)`
   *
   * @param {string} service_path - The service path (e.g., 'Ams/WorkOrder/ById')
   * @param {any} [post_data] - The data object to be sent to the API
   * @param {object} [options] - Optional `timeoutMs`; defaults to 30000
   * @return {Object} Returns Promise object that represents the JSON object returned from the API. Rejects
   *   with a `TUError`: `Code` 11 when Maintain answers with a non-zero `Status` (the error then also has
   *   the reply's `Status` and `ErrorMessages`), 12 when the reply isn't a service response.
   */
  public runRequest(service_path: string, post_data?: any, options?: MaintainRequestOptions) {
    return this.sendRequest(service_path, post_data, 'protected', options)
  }

  /**
   * Run several independent calls in one HTTP request, in parallel on the server.
   *
   * Rejects if any call fails, naming the first that did. Other calls in the same batch
   * may still have succeeded and are not undone, so check what was saved before retrying
   * writes. More than 20 calls are sent as several batches, one after another; batches
   * after a failed one are not sent.
   *
   * ```ts
   * const [requests, workOrderLinks] = await maintain.runBatch([
   *   { method: 'Ams/ServiceRequest/ByIds', data: { RequestIds: [reqId] } },
   *   { method: 'Ams/ServiceRequest/RequestWorkOrders', data: { RequestIds: [reqId] } }
   * ])
   * ```
   *
   * @param {MaintainBatchCall[]} calls - Each call's service path (`method`) and inputs (`data`)
   * @return {Promise<any[]>} Each call's `Value`, in the order the calls were given
   */
  public runBatch(calls: readonly MaintainBatchCall[]): Promise<any[]> {
    return executeBatch((servicePath, data, options) => this.runRequest(servicePath, data, options), calls)
  }

  /**
   * Send a request to an anonymous Unity Maintain endpoint.
   */
  public runPublicRequest(service_path: string, post_data?: any) {
    return this.sendRequest(service_path, post_data, 'public')
  }

  /**
   * Send a request to a file download endpoint.
   */
  public runDownloadRequest(service_path: string, post_data?: any) {
    return this.sendRequest(service_path, post_data, 'download')
  }

  /**
   * Post a multipart form to a protected Unity Maintain endpoint, such as a
   * document upload. Axios sets the multipart boundary itself.
   *
   * @param {string} service_path - The service path
   * @param {FormData} form - The form to send; append the file part before the data part
   * @param {object} [options] - Optional `timeoutMs`; defaults to 60000
   */
  public runUploadRequest(service_path: string, form: FormData, options?: MaintainRequestOptions): Promise<any> {
    return this.sendRequest(service_path, undefined, 'protected', options, form)
  }

  private sendRequest(
    service_path: string,
    post_data: any,
    scope: MaintainRequestScope,
    options?: MaintainRequestOptions,
    form?: FormData
  ): Promise<any> {
    return new Promise((resolve, reject) => {
      const url = this.buildUrl(service_path, scope)
      const headers: Record<string, string> = {}
      let body: string | FormData
      let timeout = options?.timeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS

      if (form) {
        body = form
        timeout = options?.timeoutMs ?? DEFAULT_UPLOAD_TIMEOUT_MS
      } else {
        headers['Content-Type'] = 'application/x-www-form-urlencoded'
        const payload: any = {}

        if (typeof (post_data) !== 'undefined') {
          payload.data = JSON.stringify(post_data)
        }

        body = Object.keys(payload)
          .map(k => encodeURIComponent(k) + '=' + encodeURIComponent(payload[k]))
          .join('&')
      }

      if (scope !== 'public' && this.Token) {
        headers['Authorization'] = 'bearer ' + this.Token
      }

      axios.post(url, body, {
        headers,
        timeout,
        // Public requests can hold a password, which a redirect would send on to an address the caller didn't choose.
        ...(scope === 'public' && { maxRedirects: 0 })
      }).then((response) => {
        const obj = response.data
        if (typeof (obj) === 'undefined') {
          reject(new TUError(10, 'No response received from Trimble Unity Maintain API.'))
        } else if (scope !== 'download' && (typeof (obj) !== 'object' || obj === null)) {
          // Service replies are always JSON objects; only a download may hold anything else.
          reject(unexpectedReplyError(url, obj))
        } else if (typeof (obj?.Status) !== 'undefined' && obj.Status !== 0) {
          // Status 0 is "Ok"; anything else (-1 ConnectionError, 1 Error,
          // 2 Unauthorized, 3 InvalidCredentials) is a failure.
          reject(refusedError(obj))
        } else {
          resolve(obj)
        }
      }).catch((error) => {
        if (error.response) {
          const status = error.response.status
          const data = error.response.data
          if (status === 401) {
            reject(new TUError(2, 'Unauthorized. Please authenticate first.', data))
          } else if (status === 403) {
            reject(new TUError(3, 'Forbidden. Insufficient permissions.', data))
          } else {
            reject(new TUError(6, `API error: ${status}`, data))
          }
        } else if (error.request) {
          reject(new TUError(7, 'No response received from Trimble Unity Maintain API.', { url, error: error.message }))
        } else {
          reject(new TUError(8, 'Request setup error.', { error: error.message }))
        }
      })
    })
  }

  /**
   * Authenticate with the Trimble Unity Maintain / Cityworks API.
   * Stores the token internally for use in subsequent requests.
   *
   * Uses the public API scope and stores the returned bearer token.
   *
   * @param {string} login - User's login name
   * @param {string} password - User's password
   * @return {Object} Returns Promise that resolves to true on success
   */
  public authenticate(login: string, password: string) {
    return new Promise((resolve, reject) => {
      const service_path = 'General/Authentication/Authenticate'

      const data = { LoginName: login, Password: password }
      const issuingBaseUrl = this.base_url

      this.runPublicRequest(service_path, data).then((response: any) => {
        if (response === true) {
          reject(new TUError(100, 'Authentication failed. No token in response.'))
        } else if (response.Value?.Token && this.base_url !== issuingBaseUrl) {
          reject(new TUError(104, 'The server was changed while authenticating. Authenticate again.'))
        } else if (response.Value?.Token) {
          this.Token = response.Value.Token
          this.login = login
          resolve(true)
        } else if (response.Status && response.Status > 0) {
          reject(new TUError(101, response.Message || 'Authentication failed.', response))
        } else {
          reject(new TUError(100, 'Authentication failed. Unexpected response.', response))
        }
      }).catch((err) => {
        reject(err)
      })
    })
  }

  /**
   * Get the currently stored authentication token
   *
   * @return {string|undefined} Returns the current token or undefined if not set
   */
  public getToken(): string | undefined {
    return this.Token
  }

  /**
   * Set the authentication token directly (e.g., from a stored session)
   *
   * @param {string} token - The authentication token to set
   * @return {boolean} Returns true
   */
  public setToken(token: string): boolean {
    this.Token = token
    return true
  }

  /**
   * Get the currently configured ProtectedServicesBaseUrl
   *
   * @return {string|undefined} Returns the configured base URL, if set
   */
  public getBaseUrl(): string | undefined {
    return this.base_url
  }
}

const maintainClient = new TrimbleUnityMaintain()
const configure = maintainClient.configure.bind(maintainClient)
const runRequest = maintainClient.runRequest.bind(maintainClient)
const runBatch = maintainClient.runBatch.bind(maintainClient)
const runPublicRequest = maintainClient.runPublicRequest.bind(maintainClient)
const runDownloadRequest = maintainClient.runDownloadRequest.bind(maintainClient)
const runUploadRequest = maintainClient.runUploadRequest.bind(maintainClient)
const authenticate = maintainClient.authenticate.bind(maintainClient)
const getToken = maintainClient.getToken.bind(maintainClient)
const setToken = maintainClient.setToken.bind(maintainClient)
const getBaseUrl = maintainClient.getBaseUrl.bind(maintainClient)
const API = maintainClient.API
const { workorder, inspection, service_request, asset, employee, cost, comment, permit } = maintainClient
// `case` is a reserved word, so it can't be destructured; it is exported under that name below.
const permitCase = maintainClient.case

export {
  TrimbleUnityMaintain,
  configure,
  runRequest,
  runBatch,
  runPublicRequest,
  runDownloadRequest,
  runUploadRequest,
  authenticate,
  getToken,
  setToken,
  getBaseUrl,
  API,
  workorder,
  inspection,
  service_request,
  asset,
  employee,
  cost,
  comment,
  permitCase as case,
  MaintainComments,
  permit,
  Types as tuTypes,
  Enums as tuEnums,
}