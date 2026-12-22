import { Command } from 'commander';
export declare function selectFreshByTimestamp<T extends {
    timestamp?: unknown;
}>(items: T[], lastSeenTs: number): {
    fresh: T[];
    lastSeenTs: number;
};
export declare function registerBrowserCommands(program: Command): Command;
