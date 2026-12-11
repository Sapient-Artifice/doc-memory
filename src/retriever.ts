// The read-side Retriever plugin contract. Defined here in the main package
// (not doc-memory-core) so a consumer can depend on `doc-memory` alone via a
// git tag — doc-memory-core lives in a subdir and isn't independently
// git-installable. Types-only; erased at runtime.

export interface RetrievedChunk {
  documentId: string;
  chunkId?: string;
  filename: string;
  content: string;
  chunkIndex: number;
  score: number;
  sources: { fts?: number; vector?: number };
  recencyBoost?: number;
  indexedAt?: Date;
  /** Plugin passthrough (opaque to doc-memory core). */
  metadata?: Record<string, unknown>;
}

import type { RetrievalScope } from './types.js';

export type { RetrievalScope } from './types.js';

export interface RetrievalRequest {
  query: string;
  limit?: number;
  /**
   * Typed since P3: `class` is enforced by storage, `principal` rides for
   * membership, extra keys stay opaque (the old contract, kept for every
   * key core does not name).
   */
  scope?: RetrievalScope;
  /** Advisory source filter — a retriever MAY ignore it, like recency. */
  source?: string;
  /** Advisory — a retriever MAY ignore recency hints. */
  recencyWeight?: number;
  recencyHalfLifeDays?: number;
}

export interface Retriever {
  search(req: RetrievalRequest): Promise<RetrievedChunk[]>;
}
