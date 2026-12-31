import { pathSegment } from './path_segment'
import { assertIdGiven } from './required_id'

/**
 * Projects module for Trimble Unity Construct
 *
 * Provides methods to interact with the Projects API endpoint.
 */
export class Project {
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
   * Get all projects accessible to the authenticated user
   *
   * @param {Object} [params] - Optional query parameters (e.g., { pageSize, pageNumber })
   * @return {Object} Returns Promise that represents a collection of Project objects
   */
  async getAll(params?: Object): Promise<unknown> {
    return this.tu.runRequest('Projects', 'GET', undefined, params)
  }

  /**
   * Get a single project by its ID
   *
   * @param {string} projectId - The unique identifier of the project
   * @return {Object} Returns Promise that represents a Project object
   */
  async getById(projectId: string): Promise<unknown> {
    assertIdGiven(1, 'projectId', projectId)
    return this.tu.runRequest(`Projects/${pathSegment(projectId)}`, 'GET')
  }

  /**
   * Query projects using filter criteria
   *
   * @param {Object} queryData - Query filter object (see API documentation for available fields)
   * @return {Object} Returns Promise that represents a collection of matching Project objects
   */
  async query(queryData: Object): Promise<unknown> {
    return this.tu.runRequest('Projects/Query', 'POST', queryData)
  }

  /**
   * Get custom fields for a project
   *
   * @param {string} projectId - The unique identifier of the project
   * @return {Object} Returns Promise that represents a collection of custom field objects
   */
  async getCustomFields(projectId: string): Promise<unknown> {
    assertIdGiven(2, 'projectId', projectId)
    return this.tu.runRequest(`Projects/${pathSegment(projectId)}/customfields`, 'GET')
  }

  /**
   * Get budget line items for a project
   *
   * @param {string} projectId - The unique identifier of the project
   * @return {Object} Returns Promise that represents a collection of budget line items
   */
  async getBudgetLineItems(projectId: string): Promise<unknown> {
    assertIdGiven(3, 'projectId', projectId)
    return this.tu.runRequest(`Projects/${pathSegment(projectId)}/budgetlineitems`, 'GET')
  }

  /**
   * Get commitments for a project
   *
   * @param {string} projectId - The unique identifier of the project
   * @return {Object} Returns Promise that represents a collection of Commitment objects
   */
  async getCommitments(projectId: string): Promise<unknown> {
    assertIdGiven(4, 'projectId', projectId)
    return this.tu.runRequest(`Projects/${pathSegment(projectId)}/commitments`, 'GET')
  }

  /**
   * Get contacts for a project
   *
   * @param {string} projectId - The unique identifier of the project
   * @return {Object} Returns Promise that represents a collection of Contact objects
   */
  async getContacts(projectId: string): Promise<unknown> {
    assertIdGiven(5, 'projectId', projectId)
    return this.tu.runRequest(`Projects/${pathSegment(projectId)}/contacts`, 'GET')
  }

  /**
   * Get companies associated with a project
   *
   * @param {string} projectId - The unique identifier of the project
   * @return {Object} Returns Promise that represents a collection of Company objects
   */
  async getCompanies(projectId: string): Promise<unknown> {
    assertIdGiven(6, 'projectId', projectId)
    return this.tu.runRequest(`Projects/${pathSegment(projectId)}/companies`, 'GET')
  }

  /**
   * Get processes for a project
   *
   * @param {string} projectId - The unique identifier of the project
   * @return {Object} Returns Promise that represents a collection of Process objects
   */
  async getProcesses(projectId: string): Promise<unknown> {
    assertIdGiven(7, 'projectId', projectId)
    return this.tu.runRequest(`Projects/${pathSegment(projectId)}/processes`, 'GET')
  }

  /**
   * Get documents for a project
   *
   * @param {string} projectId - The unique identifier of the project
   * @return {Object} Returns Promise that represents a collection of Document objects
   */
  async getDocuments(projectId: string): Promise<unknown> {
    assertIdGiven(8, 'projectId', projectId)
    return this.tu.runRequest(`Projects/${pathSegment(projectId)}/documents`, 'GET')
  }
}
