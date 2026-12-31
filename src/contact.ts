import { pathSegment } from './path_segment'
import { assertIdGiven } from './required_id'

/**
 * Contact module for Trimble Unity Construct
 *
 * Provides methods to interact with the Contacts API endpoint.
 */
export class Contact {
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
   * Get all contacts accessible to the authenticated user
   *
   * @param {Object} [params] - Optional query parameters (e.g., { pageSize, pageNumber })
   * @return {Object} Returns Promise that represents a collection of Contact objects
   */
  async getAll(params?: Object): Promise<unknown> {
    return this.tu.runRequest('Contacts', 'GET', undefined, params)
  }

  /**
   * Get a single contact by their ID
   *
   * @param {string} contactId - The unique identifier of the contact
   * @return {Object} Returns Promise that represents a Contact object
   */
  async getById(contactId: string): Promise<unknown> {
    assertIdGiven(1, 'contactId', contactId)
    return this.tu.runRequest(`Contacts/${pathSegment(contactId)}`, 'GET')
  }

  /**
   * Query contacts using filter criteria
   *
   * @param {Object} queryData - Query filter object (see API documentation for available fields)
   * @return {Object} Returns Promise that represents a collection of matching Contact objects
   */
  async query(queryData: Object): Promise<unknown> {
    return this.tu.runRequest('Contacts/Query', 'POST', queryData)
  }

  /**
   * Get custom fields for a contact
   *
   * @param {string} contactId - The unique identifier of the contact
   * @return {Object} Returns Promise that represents a collection of custom field objects
   */
  async getCustomFields(contactId: string): Promise<unknown> {
    assertIdGiven(2, 'contactId', contactId)
    return this.tu.runRequest(`Contacts/${pathSegment(contactId)}/customfields`, 'GET')
  }

  /**
   * Get projects associated with a contact
   *
   * @param {string} contactId - The unique identifier of the contact
   * @return {Object} Returns Promise that represents a collection of Project objects
   */
  async getProjects(contactId: string): Promise<unknown> {
    assertIdGiven(3, 'contactId', contactId)
    return this.tu.runRequest(`Contacts/${pathSegment(contactId)}/projects`, 'GET')
  }
}
