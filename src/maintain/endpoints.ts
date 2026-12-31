import { TUError } from '../error'
import * as Types from './apiDefinitions/typeDefinitions'
import * as Enums from './apiDefinitions/enumDefinitions'

/**
 * The client functions that endpoints send their requests through
 */
export interface EndpointTransport
{
    runRequest: (servicePath: string, postData?: any) => Promise<any>;
    runDownloadRequest: (servicePath: string, postData?: any) => Promise<any>;
}

/**
 * Definition for inputs to endpoints
 */
interface parameter
{
    name: string,
    type: string;
    required: boolean;
    description: string;
    value?: Types.anyMaintainType;
}

class endpoint
{
    /**
     * Endpoint name
     */
    private name: string;
    /**
     * Endpoint service
     */
    private service: Enums.Service;
    /**
     * Endpoint group (the piece of the path in between the service and name of the endpoint)
     */
    private group: string;
    /**
     * Dictionary of endpoint's parameters
     * Parameters stored in the same order that they are input into the function used to run the endpoint
     */
    private parameters: {[id:string]: parameter};
    /**
     * The client that sends this endpoint's requests
     */
    private transport: EndpointTransport;
    /**
     * Dictionary of endpoint's possible responses
     */
    //private responses: {[id:string]: response} = {};
    
    /**
     * Creates an endpoint object
     * @param {string} name 
     * @param {string} group 
     * @param {Enums.Service} service 
     * @param {{[id:string]: parameter}} parameters 
     * @param {EndpointTransport} transport 
     */
    public constructor(name: string, group: string, service: Enums.Service, parameters: {[id:string]: parameter}, transport: EndpointTransport)//, outputs: [Output])
    {
        this.name = name;
        this.group = group;
        this.service = service;
        this.parameters = parameters;
        this.transport = transport;
    }

    /**
     * Gets the endpoint path
     * @returns {string} The path of the endpoint (service/group/name)
     */
    public getPath()
    {
        return this.service + '/' + this.group + '/' + this.name;
    }
    /**
     * Sends a request to Trimble Unity Maintain / Cityworks REST API.
     * After verifying that the required inputs for this endpoint are present
     * @param {[Types.anyMaintainType]} inputs
     * @return {Object} Returns Promise object that represents the JSON object returned from the API
     */
    public run(...inputs: [Types.anyMaintainType])
    {
        inputs = inputs[0];
        var post_data = {};

        //Run through the inputs
        //The inputs are always guaranteed to be in the same order as the parameters in this.parameters
        const paramKeys: string[] = Object.keys(this.parameters);
        const missingInputs: string[] = [];
        for(let i = 0; i < paramKeys.length; i++)
        {
            const currentParam: parameter = this.parameters[paramKeys[i]];
            const currentValue = inputs[i];

            //Check for the required inputs
            if(currentParam.required === true
            && (currentValue == undefined
            || currentValue == null))
            {
                missingInputs.push(currentParam.name);
                continue;
            }

            //Build the data object that will get fed into the api call.
            //Omitted inputs are left out: the service returns HTTP 500 when a
            //non-nullable field (e.g. a boolean) is sent as null. An explicit
            //null from the caller is still sent as null.
            if(currentValue === undefined)
            {
                continue;
            }
            post_data[currentParam.name] = currentValue;
        }

        if (missingInputs.length > 0)
        {
            return Promise.reject(new TUError(13, "Required input is missing for API call: " + this.getPath() + " needs " + missingInputs.join(", ") + "."));
        }

        //run the api request through our Trimble unity object
        if (this.name.startsWith("Download"))
        {
            return this.transport.runDownloadRequest(this.getPath(), post_data);
        }
        return this.transport.runRequest(this.getPath(), post_data);
    }
}

/**
 * One client's endpoint objects. Each client has its own, so its API calls use its own server and login.
 */
export class EndpointRegistry
{
    private transport: EndpointTransport;

    public constructor(transport: EndpointTransport)
    {
        this.transport = transport;
    }

    /**
     * A private collection of all the endpoint objects, which are made on demand
     */
    private endpointObjects: {[id: string]: {[id:string]: {[id:string]: endpoint}}} = {};

    /**
     * Retrieve the endpoint object, or create it if it doesn't exist
     * @param {string} name 
     * @param {string} group 
     * @param {Enums.Service} serv 
     * @param {{[id:string]: parameter}} parameters 
     * @returns The retrieved endpoint object, or a newly created one
     */
    public getEndpointObject(name: string, group: string, serv: Enums.Service, parameters: {[id:string]: parameter})
    {
        //Create the service if needed
        if(this.endpointObjects[serv] == null)
        {
            this.endpointObjects[serv] = {};
        }

        //Create the group if needed
        if(this.endpointObjects[serv][group] == null)
        {
            this.endpointObjects[serv][group] = {};
        }

        //Create the endpoint if needed
        if(this.endpointObjects[serv][group][name] == null)
        {
            this.endpointObjects[serv][group][name] = new endpoint(name, group, serv, parameters, this.transport);
        }

        //Retrieve the endpoint
        return this.endpointObjects[serv][group][name];
    }
}
