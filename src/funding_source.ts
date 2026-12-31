import { pathSegment } from './path_segment'
import { assertIdGiven } from './required_id'

/**
 * FundingSource module for Trimble Unity Construct
 *
 * Provides methods to interact with the AccountFundingSources API endpoint.
 */
export class FundingSource {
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
   * Get all funding sources accessible to the authenticated user
   *
   * @param {Object} [params] - Optional query parameters (e.g., { pageSize, pageNumber })
   * @return {Object} Returns Promise that represents a collection of AccountFundingSource objects
   */
  async getAll(params?: Object): Promise<unknown> {
    return this.tu.runRequest('AccountFundingSources', 'GET', undefined, params)
  }

  /**
   * Get a single funding source by its ID
   *
   * @param {string} fundingSourceId - The unique identifier of the funding source
   * @return {Object} Returns Promise that represents an AccountFundingSource object
   */
  async getById(fundingSourceId: string): Promise<unknown> {
    assertIdGiven(1, 'fundingSourceId', fundingSourceId)
    return this.tu.runRequest(`AccountFundingSources/${pathSegment(fundingSourceId)}`, 'GET')
  }

  /**
   * Get custom fields for a funding source
   *
   * @param {string} fundingSourceId - The unique identifier of the funding source
   * @return {Object} Returns Promise that represents a collection of custom field objects
   */
  async getCustomFields(fundingSourceId: string): Promise<unknown> {
    assertIdGiven(2, 'fundingSourceId', fundingSourceId)
    return this.tu.runRequest(`AccountFundingSources/${pathSegment(fundingSourceId)}/customfields`, 'GET')
  }

  /**
   * Get adjustments for a funding source
   *
   * @param {string} fundingSourceId - The unique identifier of the funding source
   * @return {Object} Returns Promise that represents a collection of adjustment objects
   */
  async getAdjustments(fundingSourceId: string): Promise<unknown> {
    assertIdGiven(3, 'fundingSourceId', fundingSourceId)
    return this.tu.runRequest(`AccountFundingSources/${pathSegment(fundingSourceId)}/adjustments`, 'GET')
  }

  /**
   * Get transactions for a funding source
   *
   * @param {string} fundingSourceId - The unique identifier of the funding source
   * @return {Object} Returns Promise that represents a collection of transaction objects
   */
  async getTransactions(fundingSourceId: string): Promise<unknown> {
    assertIdGiven(4, 'fundingSourceId', fundingSourceId)
    return this.tu.runRequest(`AccountFundingSources/${pathSegment(fundingSourceId)}/transactions`, 'GET')
  }

  /**
   * Get distributions for a funding source
   *
   * @param {string} fundingSourceId - The unique identifier of the funding source
   * @return {Object} Returns Promise that represents a collection of distribution objects
   */
  async getDistributions(fundingSourceId: string): Promise<unknown> {
    assertIdGiven(5, 'fundingSourceId', fundingSourceId)
    return this.tu.runRequest(`AccountFundingSources/${pathSegment(fundingSourceId)}/distributions`, 'GET')
  }
}
