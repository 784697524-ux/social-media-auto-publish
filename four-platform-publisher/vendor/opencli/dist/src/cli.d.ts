/**
 * CLI entry point: registers built-in commands and wires up Commander.
 *
 * Built-in namespaces are registered by commands/*.ts.
 * Dynamic adapter commands are registered via commanderAdapter.ts.
 */
import { Command } from 'commander';
export declare function createProgram(BUILTIN_CLIS: string, USER_CLIS: string): Command;
export declare function runCli(BUILTIN_CLIS: string, USER_CLIS: string): Promise<void>;
export { findPackageRoot, normalizeVerifyRows, resolveBrowserVerifyInvocation } from './commands/adapter.js';
export { selectFreshByTimestamp } from './commands/browser.js';
