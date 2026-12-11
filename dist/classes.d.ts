/**
 * One visibility class per instance (P2 of the doc-memory integration).
 *
 * `DOC_MEMORY_CLASS` names the single class this instance serves — the same
 * ids mage-memory's `visibility_classes` carries, under the same grammar,
 * because these names travel between the two systems. Unset means no class:
 * no promise, nothing written, nothing filtered — exactly the pre-P2
 * behaviour.
 *
 * Owner and origin ride along (`DOC_MEMORY_PRINCIPAL_ID`,
 * `DOC_MEMORY_DEVICE`): a row written without them loses them for good,
 * the same reasoning as row timestamps, and even one user's rig has
 * several devices. Absent fields are omitted, never invented.
 */
type EnvLike = Record<string, string | undefined>;
export interface Provenance {
    class?: string;
    ownerPrincipalId?: string;
    device?: string;
}
export declare function declaredClass(env?: EnvLike): string | undefined;
export declare function provenanceFromEnv(env?: EnvLike): Provenance;
/**
 * A declared class on a backend that does not enforce it would serve
 * UNFILTERED under a declaration that reads as a promise — the worst
 * combination, worse than either alone. Refuse until that backend grows
 * the same wall.
 */
/**
 * Why this deployment counts as INTEGRATED (P5): it declared a class or a
 * constrained locality, i.e. it made a promise about who content is for or
 * how far it travels. Null for the undeclared standalone tool, which keeps
 * every documented use case exactly as it was.
 */
export declare function integrationReason(env?: EnvLike): string | null;
/**
 * P5, decided as option (a) (mage-memory PR #31 §9 Q4): the chat use case
 * is OFF for integrated deployments. A transcript is a second copy of
 * everything the chat read, at whatever class — indexing it flattens every
 * boundary this instance declares. Option (c), indexing a transcript at
 * the strictest class it touched, is the end state once the host can say
 * which classes a chat touched; until then the honest move is refusal.
 *
 * The documented use case watches the transcript STORE (`.claude/projects`),
 * so the startup check names that store — not a glob guessing game. The
 * `source: 'chat'` API door is gated separately in the pipeline.
 */
export declare function transcriptWatchViolations(env?: EnvLike): string[];
export declare function assertClassEnforceable(storageType: string, cls: string | undefined): void;
export {};
//# sourceMappingURL=classes.d.ts.map