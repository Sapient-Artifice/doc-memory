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
export declare function assertClassEnforceable(storageType: string, cls: string | undefined): void;
export {};
//# sourceMappingURL=classes.d.ts.map