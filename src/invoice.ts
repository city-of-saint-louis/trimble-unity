import { pathSegment } from './path_segment'
import { assertIdGiven } from './required_id'

/**
 * Invoice module for Trimble Unity Construct
 *
 * Provides methods to interact with the CommitmentInvoices and GeneralInvoices API endpoints.
 */
export class Invoice {
  /**
   * @hidden
   */
  tu: any

  /**
   * @hidden
   */
  constructor(tu) {
    this.tu = tu
  }

  /**
   * Get all commitment invoices accessible to the authenticated user
   *
   * @param {Object} [params] - Optional query parameters (e.g., { pageSize, pageNumber })
   * @return {Object} Returns Promise that represents a collection of CommitmentInvoice objects
   */
  async getAll(params?: Object): Promise<unknown> {
    return this.tu.runRequest('CommitmentInvoices', 'GET', undefined, params)
  }

  /**
   * Get a single commitment invoice by its ID
   *
   * @param {string} invoiceId - The unique identifier of the invoice
   * @return {Object} Returns Promise that represents a CommitmentInvoice object
   */
  async getById(invoiceId: string): Promise<unknown> {
    assertIdGiven(1, 'invoiceId', invoiceId)
    return this.tu.runRequest(`CommitmentInvoices/${pathSegment(invoiceId)}`, 'GET')
  }

  /**
   * Query commitment invoices using filter criteria
   *
   * @param {Object} queryData - Query filter object (see API documentation for available fields)
   * @return {Object} Returns Promise that represents a collection of matching CommitmentInvoice objects
   */
  async query(queryData: Object): Promise<unknown> {
    return this.tu.runRequest('CommitmentInvoices/Query', 'POST', queryData)
  }

  /**
   * Get line items for a commitment invoice
   *
   * @param {string} invoiceId - The unique identifier of the invoice
   * @return {Object} Returns Promise that represents a collection of invoice line items
   */
  async getLineItems(invoiceId: string): Promise<unknown> {
    assertIdGiven(2, 'invoiceId', invoiceId)
    return this.tu.runRequest(`CommitmentInvoices/${pathSegment(invoiceId)}/lineItems`, 'GET')
  }

  /**
   * Get custom fields for a commitment invoice
   *
   * @param {string} invoiceId - The unique identifier of the invoice
   * @return {Object} Returns Promise that represents a collection of custom field objects
   */
  async getCustomFields(invoiceId: string): Promise<unknown> {
    assertIdGiven(3, 'invoiceId', invoiceId)
    return this.tu.runRequest(`CommitmentInvoices/${pathSegment(invoiceId)}/customfields`, 'GET')
  }

  /**
   * Get all general invoices accessible to the authenticated user
   *
   * @param {Object} [params] - Optional query parameters (e.g., { pageSize, pageNumber })
   * @return {Object} Returns Promise that represents a collection of GeneralInvoice objects
   */
  async getAllGeneral(params?: Object): Promise<unknown> {
    return this.tu.runRequest('GeneralInvoices', 'GET', undefined, params)
  }

  /**
   * Get a single general invoice by its ID
   *
   * @param {string} invoiceId - The unique identifier of the general invoice
   * @return {Object} Returns Promise that represents a GeneralInvoice object
   */
  async getGeneralById(invoiceId: string): Promise<unknown> {
    assertIdGiven(4, 'invoiceId', invoiceId)
    return this.tu.runRequest(`GeneralInvoices/${pathSegment(invoiceId)}`, 'GET')
  }

  /**
   * Query general invoices using filter criteria
   *
   * @param {Object} queryData - Query filter object (see API documentation for available fields)
   * @return {Object} Returns Promise that represents a collection of matching GeneralInvoice objects
   */
  async queryGeneral(queryData: Object): Promise<unknown> {
    return this.tu.runRequest('GeneralInvoices/Query', 'POST', queryData)
  }
}
