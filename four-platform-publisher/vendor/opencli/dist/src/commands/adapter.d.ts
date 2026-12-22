import { Command } from 'commander';
import { findPackageRoot } from '../package-paths.js';
/** Coerce adapter JSON output into a row array. Accepts `[{...}]`, single `{}`, or `{items:[...]}`-style envelopes. */
export declare function normalizeVerifyRows(data: unknown): Record<string, unknown>[];
export declare function registerAdapterCommands(program: Command, BUILTIN_CLIS: string, USER_CLIS: string): Command;
export interface BrowserVerifyInvocation {
    binary: string;
    args: string[];
    cwd: string;
    shell?: boolean;
}
export { findPackageRoot };
export declare function resolveBrowserVerifyInvocation(opts?: {
    projectRoot?: string;
    platform?: NodeJS.Platform;
    fileExists?: (path: string) => boolean;
    readFile?: (path: string) => string;
}): BrowserVerifyInvocation;
