/** Validate definitions and optionally run the repository public API smoke suite. */
import { type ValidationReport } from './validate.js';
export interface VerifyOptions {
    builtinClis: string;
    userClis: string;
    target?: string;
    smoke?: boolean;
}
export interface VerifyReport {
    ok: boolean;
    validation: ValidationReport;
    smoke: null | {
        requested: boolean;
        executed: boolean;
        ok: boolean;
        summary: string;
    };
}
export declare function verifyClis(opts: VerifyOptions): Promise<VerifyReport>;
export declare function renderVerifyReport(report: VerifyReport): string;
