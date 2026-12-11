import type { StorageBackend } from '../storage/interface.js';
import type { EmbeddingProvider } from '../embeddings/interface.js';
import type { EventBus } from '../events/bus.js';
import type { ChunkOptions } from '../types.js';
export interface IndexOptions {
    source: 'directory' | 'chat';
    chunkOptions?: ChunkOptions;
    projectId?: string;
}
export declare class IndexPipeline {
    private storage;
    private embeddings;
    private events?;
    private provenance?;
    private integrationReason?;
    constructor(storage: StorageBackend, embeddings: EmbeddingProvider, events?: EventBus | undefined, provenance?: Record<string, string> | undefined, integrationReason?: string | undefined);
    private refuseChatSourceIfIntegrated;
    indexFile(filepath: string, options: IndexOptions): Promise<string | null>;
    /**
     * A deleted or retracted file leaves the index (P4): the row, its
     * chunks and both search indexes go, and `document:deleted` is emitted
     * for anything projecting this index. An unindexed path is a silent
     * no-op; under a declared class (P2) a row outside the class is
     * unreachable here too, so one instance's watcher cannot delete
     * another's rows. On the substrate side retraction keeps its tombstone
     * and audit — those live with the blob custodian, not in this index.
     */
    removeFile(filepath: string): Promise<void>;
    /**
     * Remove index rows whose files vanished while nothing watched: the
     * unlink handler only hears deletions while the seat is up. Scoped to
     * the given root and source label — rows indexed another way or from
     * another root are not this watcher's business.
     */
    reconcileRoot(root: string, present: Set<string>, source: string): Promise<void>;
    indexText(text: string, filename: string, options: IndexOptions): Promise<string | null>;
    private persist;
}
//# sourceMappingURL=pipeline.d.ts.map