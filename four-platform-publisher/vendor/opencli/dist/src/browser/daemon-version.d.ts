import type { DaemonStatus } from './daemon-transport.js';
/** Semver precedence: negative when a < b, 0 when equal, null when either is unparseable. */
export declare function compareVersions(a: string, b: string): number | null;
/**
 * Whether the running daemon should be replaced by this CLI's daemon.
 *
 * Only a daemon OLDER than the CLI (or too old to report a version) is stale.
 * A newer daemon is kept: its HTTP surface has only ever been extended (1.8.6
 * to 2.0.x is purely additive), so it still serves an older CLI. With exact
 * matching, two CLIs sharing the fixed port (e.g. OpenCLIApp's bundled CLI and
 * a global install, #2761) killed each other's daemon on every request; with
 * this rule they converge on the newest one. Unparseable versions fall back
 * to exact matching.
 */
export declare function isDaemonStale(status: Pick<DaemonStatus, 'daemonVersion'> | null | undefined, cliVersion?: string): boolean;
export declare function formatDaemonVersion(status: Pick<DaemonStatus, 'daemonVersion'> | null | undefined): string;
export declare function staleDaemonIssue(status: Pick<DaemonStatus, 'daemonVersion'> | null | undefined, cliVersion: string): string;
