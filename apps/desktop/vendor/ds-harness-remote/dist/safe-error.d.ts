export declare class RpcError extends Error {
    readonly code: string;
    readonly details?: unknown | undefined;
    readonly retryable: boolean;
    constructor(code: string, message: string, details?: unknown | undefined, retryable?: boolean);
}
export declare function safeErrorCode(error: unknown): string;
/**
 * Stable, non-sensitive reasons for workspace file denials. They are safe to
 * expose on the wire and to log: they describe the rule, never a path, file
 * name, file body or raw filesystem error.
 */
export declare const WORKSPACE_FILE_FAILURE_REASONS: readonly ["scope-missing", "authority-unavailable", "root-invalid", "outside-root", "symlink", "not-regular-file", "not-found", "too-large", "io"];
export type WorkspaceFileFailureReason = typeof WORKSPACE_FILE_FAILURE_REASONS[number];
/**
 * Identifies which containment check produced a `WORKSPACE_PATH_DENIED`, so a
 * denial is diagnosable without putting a path on the wire. One value per
 * rejection site; `reason` groups them for clients.
 */
export declare const WORKSPACE_PATH_DENIAL_RULES: readonly ["base-file-type", "base-file-absolute", "base-file-dot-dot", "path-dot-dot", "volume-mismatch", "lexical-escape", "root-symlink-or-file", "ancestor-escape", "ancestor-symlink", "ancestor-not-directory", "target-symlink", "canonical-escape", "target-not-file", "dispatch-escape", "not-found", "stat-failed"];
export type WorkspacePathDenialRule = typeof WORKSPACE_PATH_DENIAL_RULES[number];
export declare function workspaceFileFailureReason(error: unknown): WorkspaceFileFailureReason | undefined;
export declare function workspaceFileFailure(code: 'WORKSPACE_UNAVAILABLE' | 'WORKSPACE_PATH_DENIED' | 'WORKSPACE_TOO_LARGE', message: string, reason: WorkspaceFileFailureReason, rule?: WorkspacePathDenialRule): RpcError;
export declare function safeStartupError(error: unknown): {
    code: string;
    message: string;
};
//# sourceMappingURL=safe-error.d.ts.map