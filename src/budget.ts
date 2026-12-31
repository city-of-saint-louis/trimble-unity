import { pathSegment } from './path_segment'
import { assertIdGiven } from './required_id'

/**
 * Budgets module for Trimble Unity Construct
 *
 * Provides methods to interact with the Budgets API endpoint.
 */
export class Budget {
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
   * Get all budgets accessible to the authenticated user
   *
   * @param {Object} [params] - Optional query parameters (e.g., { pageSize, pageNumber })
   * @return {Object} Returns Promise that represents a collection of Budget objects
   */
  async getAll(params?: Object): Promise<unknown> {
    return this.tu.runRequest('Budgets', 'GET', undefined, params)
  }

  /**
   * Get a single budget by its ID
   *
   * @param {string} budgetId - The unique identifier of the budget
   * @return {Object} Returns Promise that represents a Budget object
   */
  async getById(budgetId: string): Promise<unknown> {
    assertIdGiven(1, 'budgetId', budgetId)
    return this.tu.runRequest(`Budgets/${pathSegment(budgetId)}`, 'GET')
  }

  /**
   * Query budgets using filter criteria
   *
   * @param {Object} queryData - Query filter object (see API documentation for available fields)
   * @return {Object} Returns Promise that represents a collection of matching Budget objects
   */
  async query(queryData: Object): Promise<unknown> {
    return this.tu.runRequest('Budgets/Query', 'POST', queryData)
  }

  /**
   * Get line items for a budget
   *
   * @param {string} budgetId - The unique identifier of the budget
   * @return {Object} Returns Promise that represents a collection of budget line items
   */
  async getLineItems(budgetId: string): Promise<unknown> {
    assertIdGiven(2, 'budgetId', budgetId)
    return this.tu.runRequest(`Budgets/${pathSegment(budgetId)}/items`, 'GET')
  }

  /**
   * Get custom fields for a budget
   *
   * @param {string} budgetId - The unique identifier of the budget
   * @return {Object} Returns Promise that represents a collection of custom field objects
   */
  async getCustomFields(budgetId: string): Promise<unknown> {
    assertIdGiven(3, 'budgetId', budgetId)
    return this.tu.runRequest(`Budgets/${pathSegment(budgetId)}/customfields`, 'GET')
  }

  /**
   * Get transactions for a budget
   *
   * @param {string} budgetId - The unique identifier of the budget
   * @return {Object} Returns Promise that represents a collection of transaction objects
   */
  async getTransactions(budgetId: string): Promise<unknown> {
    assertIdGiven(4, 'budgetId', budgetId)
    return this.tu.runRequest(`Budgets/${pathSegment(budgetId)}/transactions`, 'GET')
  }

  /**
   * Get adjustments for a budget
   *
   * @param {string} budgetId - The unique identifier of the budget
   * @return {Object} Returns Promise that represents a collection of adjustment objects
   */
  async getAdjustments(budgetId: string): Promise<unknown> {
    assertIdGiven(5, 'budgetId', budgetId)
    return this.tu.runRequest(`Budgets/${pathSegment(budgetId)}/adjustments`, 'GET')
  }
}
