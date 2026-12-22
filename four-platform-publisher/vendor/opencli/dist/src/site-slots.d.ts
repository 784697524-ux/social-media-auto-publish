/**
 * Per-(contextId, site) slot pool with an admission queue.
 *
 * A pooled site owns N persistent sessions (`site:<site>#0..N-1`). The
 * extension already maps one session to exactly one tab, so a pool of sessions
 * is a pool of warm tabs with no extension change. A command run borrows one
 * slot exclusively for its whole duration (reads included), then returns it.
 *
 * Admission is where pacing lives: a grant happens only when a slot is free
 * AND the site's jittered interval since the previous grant has elapsed. The
 * unit is a command RUN, so commands that only evaluate against a warm tab are
 * paced too. Waiting happens in a registered queue (cancellable), never as a
 * bare sleep in the transport.
 *
 * `SiteSlotScheduler` is pure state (no timers, no I/O). `SlotAdmission` wraps
 * it with the request lifecycle — waiter replies, wait budgets, client-gone
 * cancellation, the post-wait route recheck, and one wake timer — behind
 * injected dependencies so the daemon stays a thin adapter.
 */
export interface SlotPolicy {
    poolSize: number;
    minIntervalMs: number;
    maxIntervalMs: number;
}
export interface SlotGrant {
    key: string;
    runId: string;
    slot: number;
}
export declare function slotSessionName(site: string, slot: number): string;
export declare function slotPoolKey(contextId: string, site: string): string;
/** Inverse of `slotSessionName`; null for any non-slot session. */
export declare function parseSlotSession(session: unknown): {
    site: string;
    slot: number;
} | null;
/** Queue wait budget when the caller does not send one. */
export declare const SLOT_WAIT_DEFAULT_MS = 60000;
export declare const MAX_SITE_SLOTS = 32;
export declare const MAX_SLOT_DELAY_MS = 2147483647;
export declare function validSlotWaitMs(value: unknown): value is number;
export declare class SiteSlotScheduler {
    private readonly pools;
    /** runId → pool key, for every run that is queued or holding a slot. */
    private readonly runKeys;
    /** Holders re-acquiring their own slot (transport retry) — answered on next pump. */
    private readonly reacquired;
    private readonly ttlMs;
    private readonly random;
    constructor(opts: {
        ttlMs: number;
        random?: () => number;
    });
    enqueue(key: string, input: {
        runId: string;
        policy: SlotPolicy;
        now: number;
    }, hasPendingWork?: (runId: string) => boolean): string | null;
    isWaiting(runId: string): boolean;
    hasWork(): boolean;
    cancel(runId: string): void;
    touch(runId: string, now: number): void;
    release(runId: string): void;
    pump(now: number, hasPendingWork: (runId: string) => boolean): SlotGrant[];
    /** Earliest time a waiting run could be granted without any other event. */
    nextWakeAt(now: number, hasPendingWork: (runId: string) => boolean): number | null;
    list(now: number, hasPendingWork: (runId: string) => boolean): Array<{
        key: string;
        slot: number;
        runId: string | null;
        waiting: number;
    }>;
    /** Live holder of one slot, if any. */
    holderAt(key: string, slot: number, now: number, hasPendingWork: (runId: string) => boolean): string | null;
    private holderOf;
    private isAlive;
}
/** What a granted slot-acquire returns to the CLI. */
export interface SlotGrantData {
    session: string;
    slot: number;
    waitedMs: number;
}
export type SlotReply = {
    status: 200;
    body: {
        ok: true;
        data: SlotGrantData;
    };
} | {
    status: 409 | 503;
    body: {
        ok: false;
        errorCode?: string;
        error?: string;
    };
};
export interface SlotAdmissionDeps {
    scheduler: SiteSlotScheduler;
    /** Re-resolve a profile route at grant time; null means it is still connected. */
    routeFailure: (contextId: string) => {
        errorCode?: string;
        error?: string;
    } | null;
    hasPendingWork: (runId: string) => boolean;
    now?: () => number;
    setTimer?: (fn: () => void, ms: number) => unknown;
    clearTimer?: (handle: unknown) => void;
    log?: (msg: string) => void;
}
export declare class SlotAdmission {
    private readonly deps;
    private readonly waiters;
    private wakeTimer;
    private readonly now;
    private readonly setTimer;
    private readonly clearTimer;
    constructor(deps: SlotAdmissionDeps);
    /**
     * Queue `runId` for a slot. `reply` is called exactly once — on grant,
     * route failure, wait timeout, or supersession by a retry of the same run.
     * Returns a cancel function for when the client goes away before a reply.
     */
    acquire(input: {
        contextId: string;
        site: string;
        runId: string;
        policy: SlotPolicy;
        waitMs: number;
        reply: (reply: SlotReply) => void;
    }): () => void;
    /**
     * Gate every browser command against slot ownership. A command on a slot
     * session from a run that no longer holds it (it went silent past the TTL
     * and the slot was granted to another run) is rejected, so it can never
     * drive the new holder's tab. A holder's command refreshes its slot.
     * Manual access without a run identity is allowed only while the slot is idle.
     */
    admitCommand(input: {
        contextId: string;
        session: unknown;
        runId: unknown;
    }): SlotReply | null;
    list(): ReturnType<SiteSlotScheduler['list']>;
    release(runId: string): void;
    /** A holder's in-flight command settled: its TTL-staleness may now count. */
    onWorkSettled(runId: string): void;
    pump(): void;
}
export declare function parseSlotPolicy(body: Record<string, unknown>): SlotPolicy | null;
