export type MaintainRequestOptions = { timeoutMs?: number }

/**
 * Sends a request to a Maintain service path and resolves with the response body.
 */
export type MaintainRequest = (
  servicePath: string,
  data?: Record<string, unknown>,
  options?: MaintainRequestOptions
) => Promise<any>

/**
 * Posts a multipart form to a Maintain service path and resolves with the response body.
 */
export type MaintainUpload = (servicePath: string, form: FormData, options?: MaintainRequestOptions) => Promise<any>
