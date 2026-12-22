import type { IPage } from '../types.js';
import { type SafeNetworkRequest } from './network-request.js';
export interface EndpointEvidence {
    url: string;
    method: string;
    queryParams: string[];
    bodyParams: string[];
    evidence: 'static' | 'network' | 'network+static';
    sources: Array<{
        script: string;
        line: number;
    }>;
    requests: Array<{
        key: string;
        status?: number;
        shape?: unknown;
    }>;
    unresolved: boolean;
    operationName?: string;
}
export interface DiscoveryRequest {
    url: string;
    method?: string;
    status?: number;
    body?: unknown;
    request?: SafeNetworkRequest;
    key?: string;
}
export declare function analyzeScript(source: string, script?: string): {
    endpoints: EndpointEvidence[];
    error?: string;
};
export declare function mergeEvidence(base: string, staticEvidence: EndpointEvidence[], network: DiscoveryRequest[]): EndpointEvidence[];
export declare function discoverEndpoints(page: IPage, network: DiscoveryRequest[], includeStatic?: boolean): Promise<{
    pageUrl: string;
    staticRequested: boolean;
    scripts: {
        script: string;
        analyzed: boolean;
        error?: string;
    }[];
    omittedScripts: number;
    analysisComplete: boolean;
    endpoints: EndpointEvidence[];
    scope: string;
}>;
