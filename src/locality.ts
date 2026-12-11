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

export const CANONICAL = ['device', 'lan', 'remote'] as const;
export type Locality = (typeof CANONICAL)[number];

export type UrlClass = 'loopback' | 'lan' | 'remote';

type EnvLike = Record<string, string | undefined>;

export function declaredLocality(env: EnvLike = process.env): Locality {
  const raw = env.DOC_MEMORY_LOCALITY;
  if (raw === undefined || raw === '') return 'remote';
  if ((CANONICAL as readonly string[]).includes(raw)) return raw as Locality;
  throw new Error(
    `DOC_MEMORY_LOCALITY must be 'device', 'lan' or 'remote' (unset means ` +
      `'remote', the narrowest view); got '${raw}'`,
  );
}

function isLoopbackHost(host: string): boolean {
  if (host === 'localhost' || host === '::1') return true;
  // 127.0.0.0/8
  const m = host.match(/^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/);
  return m !== null;
}

function isLanHost(host: string): boolean {
  // RFC1918: 10/8, 172.16/12, 192.168/16.
  if (/^10\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host)) return true;
  if (/^192\.168\.\d{1,3}\.\d{1,3}$/.test(host)) return true;
  const m = host.match(/^172\.(\d{1,3})\.\d{1,3}\.\d{1,3}$/);
  if (m) {
    const second = Number(m[1]);
    if (second >= 16 && second <= 31) return true;
  }
  // mDNS names resolve on the local link only.
  if (host.endsWith('.local')) return true;
  // IPv6 unique-local (fc00::/7, in practice fd00::/8).
  if (/^f[cd][0-9a-f]{2}:/i.test(host)) return true;
  return false;
  // Deliberately NOT lan: 100.64.0.0/10 (shared address space). A tailnet
  // peer is reachable like a neighbour but is not this machine's LAN in
  // the egress sense — address shape alone cannot promise where the far
  // end actually is (the mage routing spec's live evidence).
}

export function urlClass(url: string): UrlClass {
  let host: string;
  try {
    host = new URL(url).hostname.replace(/^\[|\]$/g, '').toLowerCase();
  } catch {
    return 'remote';
  }
  if (isLoopbackHost(host)) return 'loopback';
  if (isLanHost(host)) return 'lan';
  return 'remote';
}

/** May an instance declared at `locality` send bytes to a `cls` destination? */
function permits(locality: Locality, cls: UrlClass): boolean {
  if (locality === 'remote') return true;
  if (locality === 'lan') return cls !== 'remote';
  return cls === 'loopback'; // device
}

/**
 * Every way this configuration's egress is looser than the declared
 * locality, as operator-actionable sentences. Empty means consistent.
 * All violations are reported at once, so a misconfigured launcher is
 * fixed in one pass rather than one refusal at a time.
 */
export function egressViolations(
  locality: Locality,
  env: EnvLike = process.env,
): string[] {
  const violations: string[] = [];

  const check = (name: string, url: string | undefined) => {
    if (!url) return;
    const cls = urlClass(url);
    if (!permits(locality, cls)) {
      violations.push(
        `${name}=${url} is a ${cls} destination, but this instance declares ` +
          `DOC_MEMORY_LOCALITY=${locality}; a ${locality} instance may not ` +
          `send content there. Point it at a ${
            locality === 'device' ? 'loopback' : 'loopback or LAN'
          } address, or raise the declaration deliberately.`,
      );
    }
  };

  check('PYTHON_SERVICE_URL', env.PYTHON_SERVICE_URL);

  const storage = env.DOC_MEMORY_STORAGE;
  if (storage === 'postgres' || storage === 'supabase') {
    const url = env.SUPABASE_URL || env.NEXT_PUBLIC_SUPABASE_URL;
    // A missing URL is the existing startup error's job; the locality
    // question only exists once there is a destination to classify.
    check('SUPABASE_URL', url);
  }

  return violations;
}

/**
 * The startup gate: resolve the declaration, refuse inconsistent egress.
 * Returns the locality so callers thread it into provider construction
 * (a constrained instance also pins the embedding model to its cache —
 * a runtime download is remote egress by another name).
 */
export function enforceLocality(env: EnvLike = process.env): Locality {
  const locality = declaredLocality(env);
  const violations = egressViolations(locality, env);
  if (violations.length > 0) {
    throw new Error(
      `doc-memory refuses to start: the configuration's egress is looser ` +
        `than its declared locality.\n  - ${violations.join('\n  - ')}`,
    );
  }
  return locality;
}
