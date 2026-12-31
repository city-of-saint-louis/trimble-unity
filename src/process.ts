import { pathSegment } from './path_segment'
import { assertIdGiven } from './required_id'

/**
 * Process module for Trimble Unity Construct
 *
 * Provides methods to interact with the Processes API endpoint
 * (approval workflows and project workflows).
 */
export class Process {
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
   * Get all processes accessible to the authenticated user
   *
   * @param {Object} [params] - Optional query parameters (e.g., { pageSize, pageNumber, projectId })
   * @return {Object} Returns Promise that represents a collection of Process objects
   */
  async getAll(params?: Object): Promise<unknown> {
    return this.tu.runRequest('Processes', 'GET', undefined, params)
  }

  /**
   * Get a single process by its ID
   *
   * @param {string} processId - The unique identifier of the process
   * @return {Object} Returns Promise that represents a Process object
   */
  async getById(processId: string): Promise<unknown> {
    assertIdGiven(1, 'processId', processId)
    return this.tu.runRequest(`Processes/${pathSegment(processId)}`, 'GET')
  }

  /**
   * Query processes using filter criteria
   *
   * @param {Object} queryData - Query filter object (see API documentation for available fields)
   * @return {Object} Returns Promise that represents a collection of matching Process objects
   */
  async query(queryData: Object): Promise<unknown> {
    return this.tu.runRequest('Processes/Query', 'POST', queryData)
  }

  /**
   * Get processes by project ID
   *
   * @param {string} projectId - The unique identifier of the project
   * @param {Object} [params] - Optional additional query parameters
   * @return {Object} Returns Promise that represents a collection of Process objects for the project
   */
  async getByProject(projectId: string, params?: Object): Promise<unknown> {
    assertIdGiven(2, 'projectId', projectId)
    return this.tu.runRequest('Processes', 'GET', undefined, { projectId, ...params })
  }

  /**
   * Get custom fields for a process
   *
   * @param {string} processId - The unique identifier of the process
   * @return {Object} Returns Promise that represents a collection of custom field objects
   */
  async getCustomFields(processId: string): Promise<unknown> {
    assertIdGiven(3, 'processId', processId)
    return this.tu.runRequest(`Processes/${pathSegment(processId)}/customfields`, 'GET')
  }

  /**
   * Get steps for a process
   *
   * @param {string} processId - The unique identifier of the process
   * @return {Object} Returns Promise that represents a collection of process step objects
   */
  async getSteps(processId: string): Promise<unknown> {
    assertIdGiven(4, 'processId', processId)
    return this.tu.runRequest(`Processes/${pathSegment(processId)}/steps`, 'GET')
  }
}
