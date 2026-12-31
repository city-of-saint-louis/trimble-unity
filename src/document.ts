import { pathSegment } from './path_segment'
import { assertIdGiven } from './required_id'

/**
 * Document module for Trimble Unity Construct
 *
 * Provides methods to interact with the Documents API endpoint.
 */
export class Document {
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
   * Get all documents accessible to the authenticated user
   *
   * @param {Object} [params] - Optional query parameters (e.g., { pageSize, pageNumber, projectId })
   * @return {Object} Returns Promise that represents a collection of Document objects
   */
  async getAll(params?: Object): Promise<unknown> {
    return this.tu.runRequest('Documents', 'GET', undefined, params)
  }

  /**
   * Get a single document by its ID
   *
   * @param {string} documentId - The unique identifier of the document
   * @return {Object} Returns Promise that represents a Document object
   */
  async getById(documentId: string): Promise<unknown> {
    assertIdGiven(1, 'documentId', documentId)
    return this.tu.runRequest(`Documents/${pathSegment(documentId)}`, 'GET')
  }

  /**
   * Query documents using filter criteria
   *
   * @param {Object} queryData - Query filter object (see API documentation for available fields)
   * @return {Object} Returns Promise that represents a collection of matching Document objects
   */
  async query(queryData: Object): Promise<unknown> {
    return this.tu.runRequest('Documents/Query', 'POST', queryData)
  }

  /**
   * Get documents by project ID
   *
   * @param {string} projectId - The unique identifier of the project
   * @param {Object} [params] - Optional additional query parameters
   * @return {Object} Returns Promise that represents a collection of Document objects for the project
   */
  async getByProject(projectId: string, params?: Object): Promise<unknown> {
    assertIdGiven(2, 'projectId', projectId)
    return this.tu.runRequest('Documents', 'GET', undefined, { projectId, ...params })
  }

  /**
   * Get versions of a document
   *
   * @param {string} documentId - The unique identifier of the document
   * @return {Object} Returns Promise that represents a collection of document version objects
   */
  async getVersions(documentId: string): Promise<unknown> {
    assertIdGiven(3, 'documentId', documentId)
    return this.tu.runRequest(`Documents/${pathSegment(documentId)}/versions`, 'GET')
  }
}
