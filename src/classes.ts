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

import { declaredLocality } from './locality.js';

type EnvLike = Record<string, string | undefined>;

// Anchored both ends; agrees with mage-memory's visibility_classes CHECK
// (lowercase start, [a-z0-9_]*, at most 64).
const CLASS_ID = /^[a-z][a-z0-9_]{0,63}$/;

export interface Provenance {
  class?: string;
  ownerPrincipalId?: string;
  device?: string;
}

export function declaredClass(env: EnvLike = process.env): string | undefined {
  const raw = env.DOC_MEMORY_CLASS;
  if (raw === undefined || raw === '') return undefined;
  if (!CLASS_ID.test(raw)) {
    throw new Error(
      `DOC_MEMORY_CLASS must be a visibility-class id — lowercase letter ` +
        `first, then lowercase letters, digits or underscores, at most 64 ` +
        `(the grammar class ids share with mage-memory); got '${raw}'`,
    );
  }
  return raw;
}

export function provenanceFromEnv(env: EnvLike = process.env): Provenance {
  const out: Provenance = {};
  const cls = declaredClass(env);
  if (cls) out.class = cls;
  if (env.DOC_MEMORY_PRINCIPAL_ID) out.ownerPrincipalId = env.DOC_MEMORY_PRINCIPAL_ID;
  if (env.DOC_MEMORY_DEVICE) out.device = env.DOC_MEMORY_DEVICE;
  return out;
}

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
export function integrationReason(env: EnvLike = process.env): string | null {
  const cls = declaredClass(env);
  if (cls) return `DOC_MEMORY_CLASS=${cls}`;
  const locality = declaredLocality(env);
  if (locality !== 'remote') return `DOC_MEMORY_LOCALITY=${locality}`;
  return null;
}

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
export function transcriptWatchViolations(
  env: EnvLike = process.env,
): string[] {
  const reason = integrationReason(env);
  if (!reason) return [];
  const watch = env.DOC_MEMORY_WATCH;
  if (!watch) return [];
  const violations: string[] = [];
  for (const entry of watch.split(',').map((s) => s.trim()).filter(Boolean)) {
    const path = entry.includes(':') ? entry.split(':', 1)[0] : entry;
    if (path.includes('.claude/projects')) {
      violations.push(
        `DOC_MEMORY_WATCH entry '${entry}' points into the chat-transcript ` +
          `store (.claude/projects), but this instance declares ${reason}: ` +
          `a transcript is a second copy of everything the chat read, at ` +
          `whatever class, and indexing it here would flatten that ` +
          `boundary. The chat use case returns when transcripts can be ` +
          `indexed at the strictest class they touched; until then run it ` +
          `on an undeclared instance or drop the entry.`,
      );
    }
  }
  return violations;
}

export function assertClassEnforceable(
  storageType: string,
  cls: string | undefined,
): void {
  if (!cls) return;
  if (storageType === 'sqlite') return;
  throw new Error(
    `DOC_MEMORY_CLASS=${cls} is declared, but class enforcement is ` +
      `implemented for sqlite storage only; the '${storageType}' backend ` +
      `would serve every row regardless of class. Unset the class or use ` +
      `sqlite storage.`,
  );
}
