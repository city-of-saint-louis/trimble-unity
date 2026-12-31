import _ from 'lodash'

export interface TUErrorMsgs {
  MessageType: number
  Code: number
  Service: string
  Name: string
  DebugDetails: string
  DisplayText: string
  InnerMessage: string | null
}

/**
 * TUErrorInt interface definition for implementation by TUError
 *
 * `{name: string, code: number, message: string, info?: string}`
 *
 */
export interface TUErrorInt {
  Name: string
  Code: number
  Message: string
  Error_messages?: Array<TUErrorMsgs>
  Info?: string
}

/** 'WorkOrder' becomes 'Work Order'; anything that is not text is returned as it is. */
const splitWords = (value: any) =>
  typeof value === 'string' ? value.replace(/([a-z])([A-Z])/g, '$1 $2') : value

/**
 * Copies an error message with readable Service and Name. The service may leave either out, or send
 * null, so nothing here may assume they are text: an exception would hide the error being reported.
 */
function readableMessage(message: any) {
  if (typeof message !== 'object' || message === null) {
    return message
  }
  const readable = { ...message }
  for (const field of ['Service', 'Name']) {
    if (field in readable) {
      readable[field] = splitWords(readable[field])
    }
  }
  return readable
}

/**
 * TUError implements a custom error class for this codebase with additional information
 *
 */
export class TUError implements TUErrorInt {
  /**
   * Just statically set to "Trimble Unity Exception" for now
   */
  Name: string
  /**
   * Number for the thrown error (Efforts were made to make these unique when thrown throughout the codebase)
   */
  Code: number
  /**
   * The error message
   */
  Message: string
  /**
   * The error messages array
   */
  Error_messages: Array<TUErrorMsgs>
  /**
   * Object stuffed with any other information one wishes to include in the thrown error
   */
  Info?: string
  /**
   * Maintain's own response body, set when the service answered with a non-zero Status. Its other fields,
   * such as Status, ErrorMessages and WarningMessages, are also copied onto the error.
   */
  Response?: any
  /**
   * Maintain's Status, set when the service answered with a non-zero one
   */
  Status?: number
  /**
   * Maintain's error messages as sent, set when the service answered with a non-zero Status
   */
  ErrorMessages?: any[]
  /**
   * Maintain's warning messages as sent, set when the service answered with a non-zero Status
   */
  WarningMessages?: any[]

  /**
   * TUError implements a custom error class for this codebase with additional information
   *
   * @param {number} code - Number for the thrown error
   * @param {string} message - The error message
   * @param {Object} info - Object stuffed with any other information one wishes to include in the thrown error
   * @return {Object} Returns instance of TUError object
   */
  constructor(code: number, message: string, info?: any) {
    this.Name = "Trimble Unity Exception"
    this.Code = code
    this.Message = message
    this.Error_messages = []
    if (typeof (info) !== 'undefined') {
      const errorMessages = _.get(info, 'ErrorMessages')
      if (Array.isArray(errorMessages)) {
        this.Error_messages = errorMessages.map(readableMessage)
      }
      const infoMessage = _.get(info, 'Message')
      if (typeof infoMessage === 'string' && infoMessage.trim() !== '') {
        this.Message = infoMessage
      }
      this.Info = JSON.stringify(info)
    }
  }
}
