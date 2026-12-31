import { pathSegment } from './path_segment'
import { assertIdGiven } from './required_id'

/**
 * Company module for Trimble Unity Construct
 *
 * Provides methods to interact with the Companies API endpoint.
 */
export class Company {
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
   * Get all companies accessible to the authenticated user
   *
   * @param {Object} [params] - Optional query parameters (e.g., { pageSize, pageNumber })
   * @return {Object} Returns Promise that represents a collection of Company objects
   */
  async getAll(params?: Object): Promise<unknown> {
    return this.tu.runRequest('Companies', 'GET', undefined, params)
  }

  /**
   * Get a single company by its ID
   *
   * @param {string} companyId - The unique identifier of the company
   * @return {Object} Returns Promise that represents a Company object
   */
  async getById(companyId: string): Promise<unknown> {
    assertIdGiven(1, 'companyId', companyId)
    return this.tu.runRequest(`Companies/${pathSegment(companyId)}`, 'GET')
  }

  /**
   * Query companies using filter criteria
   *
   * @param {Object} queryData - Query filter object (see API documentation for available fields)
   * @return {Object} Returns Promise that represents a collection of matching Company objects
   */
  async query(queryData: Object): Promise<unknown> {
    return this.tu.runRequest('Companies/Query', 'POST', queryData)
  }

  /**
   * Get contacts for a company
   *
   * @param {string} companyId - The unique identifier of the company
   * @return {Object} Returns Promise that represents a collection of Contact objects
   */
  async getContacts(companyId: string): Promise<unknown> {
    assertIdGiven(2, 'companyId', companyId)
    return this.tu.runRequest(`Companies/${pathSegment(companyId)}/contacts`, 'GET')
  }

  /**
   * Get projects associated with a company
   *
   * @param {string} companyId - The unique identifier of the company
   * @return {Object} Returns Promise that represents a collection of Project objects
   */
  async getProjects(companyId: string): Promise<unknown> {
    assertIdGiven(3, 'companyId', companyId)
    return this.tu.runRequest(`Companies/${pathSegment(companyId)}/projects`, 'GET')
  }

  /**
   * Get custom fields for a company
   *
   * @param {string} companyId - The unique identifier of the company
   * @return {Object} Returns Promise that represents a collection of custom field objects
   */
  async getCustomFields(companyId: string): Promise<unknown> {
    assertIdGiven(4, 'companyId', companyId)
    return this.tu.runRequest(`Companies/${pathSegment(companyId)}/customfields`, 'GET')
  }
}
