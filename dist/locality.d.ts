/**
 * One ordering for the locality axis, the same vocabulary as mage-memory
 * (ADR-005): device < lan < remote — how far a row may travel.
 *
 * `DOC_MEMORY_LOCALITY` is the instance's declaration. An unset value means
 * `remote`, the narrowest view — this process cannot prove the model (or
 * operator) consuming it is local, so the safe undeclared default is the
 * cloud-eligible class with nothing local in reach. Declaring `lan` or
 * `device` is an operator's assertion, and the point of this module is that
 * the assertion REFUSES a configuration that contradicts it at startup:
 * today egress is decided by configuration alone and nothing checks it
 * against anything.
 *
 * Destinations are judged by where their bytes go (the URL's address
 * class), never by a vendor name: a self-hosted backend on the LAN is lan
 * egress whoever wrote it, and a cloud project is remote egress whatever
 * it is called. Anything unparseable classifies as remote — the farthest
 * egress — so a constrained instance refuses it rather than waving it past.
 */
export declare const CANONICAL: readonly ["device", "lan", "remote"];
export type Locality = (typeof CANONICAL)[number];
export type UrlClass = 'loopback' | 'lan' | 'remote';
type EnvLike = Record<string, string | undefined>;
export declare function declaredLocality(env?: EnvLike): Locality;
export declare function urlClass(url: string): UrlClass;
/**
 * Every way this configuration's egress is looser than the declared
 * locality, as operator-actionable sentences. Empty means consistent.
 * All violations are reported at once, so a misconfigured launcher is
 * fixed in one pass rather than one refusal at a time.
 */
export declare function egressViolations(locality: Locality, env?: EnvLike): string[];
/**
 * The startup gate: resolve the declaration, refuse inconsistent egress.
 * Returns the locality so callers thread it into provider construction
 * (a constrained instance also pins the embedding model to its cache —
 * a runtime download is remote egress by another name).
 */
export declare function enforceLocality(env?: EnvLike): Locality;
export {};
//# sourceMappingURL=locality.d.ts.map