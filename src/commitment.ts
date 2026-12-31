import { pathSegment } from './path_segment'
import { assertIdGiven } from './required_id'

/**
 * Commitments module for Trimble Unity Construct
 *
 * Provides methods to interact with the Commitments API endpoint
 * (contracts/purchase orders with vendors).
 */
export class Commitment {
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
   * Get all commitments accessible to the authenticated user
   *
   * @param {Object} [params] - Optional query parameters (e.g., { pageSize, pageNumber })
   * @return {Object} Returns Promise that represents a collection of Commitment objects
   */
  async getAll(params?: Object): Promise<unknown> {
    return this.tu.runRequest('Commitments', 'GET', undefined, params)
  }

  /**
   * Get a single commitment by its ID
   *
   * @param {string} commitmentId - The unique identifier of the commitment
   * @return {Object} Returns Promise that represents a Commitment object
   */
  async getById(commitmentId: string): Promise<unknown> {
    assertIdGiven(1, 'commitmentId', commitmentId)
    return this.tu.runRequest(`Commitments/${pathSegment(commitmentId)}`, 'GET')
  }

  /**
   * Query commitments using filter criteria
   *
   * @param {Object} queryData - Query filter object (see API documentation for available fields)
   * @return {Object} Returns Promise that represents a collection of matching Commitment objects
   */
  async query(queryData: Object): Promise<unknown> {
    return this.tu.runRequest('Commitments/Query', 'POST', queryData)
  }

  /**
   * Get line items for a commitment
   *
   * @param {string} commitmentId - The unique identifier of the commitment
   * @return {Object} Returns Promise that represents a collection of commitment line items
   */
  async getItems(commitmentId: string): Promise<unknown> {
    assertIdGiven(2, 'commitmentId', commitmentId)
    return this.tu.runRequest(`Commitments/${pathSegment(commitmentId)}/items`, 'GET')
  }

  /**
   * Get changes (amendments) for a commitment
   *
   * @param {string} commitmentId - The unique identifier of the commitment
   * @return {Object} Returns Promise that represents a collection of change objects
   */
  async getChanges(commitmentId: string): Promise<unknown> {
    assertIdGiven(3, 'commitmentId', commitmentId)
    return this.tu.runRequest(`Commitments/${pathSegment(commitmentId)}/changes`, 'GET')
  }

  /**
   * Get custom fields for a commitment
   *
   * @param {string} commitmentId - The unique identifier of the commitment
   * @return {Object} Returns Promise that represents a collection of custom field objects
   */
  async getCustomFields(commitmentId: string): Promise<unknown> {
    assertIdGiven(4, 'commitmentId', commitmentId)
    return this.tu.runRequest(`Commitments/${pathSegment(commitmentId)}/customfields`, 'GET')
  }

  /**
   * Get invoices for a commitment
   *
   * @param {string} commitmentId - The unique identifier of the commitment
   * @return {Object} Returns Promise that represents a collection of Invoice objects
   */
  async getInvoices(commitmentId: string): Promise<unknown> {
    assertIdGiven(5, 'commitmentId', commitmentId)
    return this.tu.runRequest(`Commitments/${pathSegment(commitmentId)}/invoices`, 'GET')
  }
}
