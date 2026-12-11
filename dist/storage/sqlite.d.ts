import type { StorageBackend } from './interface.js';
import type { Document, Chunk, SearchResult, HybridSearchOptions, ExpandedChunk, ExpansionLevel, RetrievalScope } from '../types.js';
export interface SQLiteConfig {
    path: string;
    dimension?: number;
    /**
     * The ONE class this instance serves (P2). When set, every read returns
     * a row only if `json_extract(metadata, '$.class')` equals it — the
     * positive rule, so an unclassified or re-homed row is hidden, never
     * waved past — and deletes cannot reach outside it. Unset = no promise,
     * no filter: the pre-P2 behaviour, byte for byte.
     */
    instanceClass?: string;
}
export declare class SQLiteBackend implements StorageBackend {
    private db;
    private dimension;
    private path;
    private instanceClass?;
    constructor(config: SQLiteConfig);
    /**
     * The class wall, as a SQL conjunct over a documents alias. Appended to
     * EVERY read (chunk reads join documents to get it), so the positive
     * rule has one spelling. Empty when no class is declared.
     */
    private classWall;
    initialize(): Promise<void>;
    saveDocument(doc: Omit<Document, 'id'>): Promise<Document>;
    getDocument(id: string): Promise<Document | null>;
    getDocumentByFilename(filename: string): Promise<Document | null>;
    getDocumentByFilepath(filepath: string): Promise<Document | null>;
    getDocumentByHash(hash: string): Promise<Document | null>;
    listDocuments(source?: string): Promise<Document[]>;
    deleteDocument(id: string): Promise<void>;
    saveChunks(documentId: string, chunks: Omit<Chunk, 'id' | 'documentId'>[]): Promise<void>;
    getChunks(documentId: string): Promise<Chunk[]>;
    getChunk(chunkId: string): Promise<Chunk | null>;
    getChunkByIndex(documentId: string, index: number): Promise<Chunk | null>;
    getAdjacentChunks(documentId: string, index: number, window: number): Promise<Chunk[]>;
    searchFTS(query: string, limit: number, source?: string, scope?: RetrievalScope): Promise<SearchResult[]>;
    searchVector(embedding: number[], limit: number, threshold?: number, source?: string, scope?: RetrievalScope): Promise<SearchResult[]>;
    hybridSearch(query: string, embedding: number[], options?: HybridSearchOptions): Promise<SearchResult[]>;
    expandContext(chunkId: string, level: ExpansionLevel): Promise<ExpandedChunk>;
    /**
     * How many rows this instance is refusing to serve — the audit answer
     * ("is anything here outside my class?") and the operator's re-index
     * signal. A count, never a census: names would disclose what the wall
     * exists to hide. Zero when no class is declared.
     */
    outOfClassCount(): Promise<number>;
    close(): Promise<void>;
    private rowToDocument;
    private rowToChunk;
}
//# sourceMappingURL=sqlite.d.ts.map