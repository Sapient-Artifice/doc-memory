import type Database from 'better-sqlite3'; // type-only — erased at build, loads no native code
import { randomUUID } from 'crypto';
import { mkdirSync } from 'fs';
import { dirname } from 'path';
import type { StorageBackend } from './interface.js';
import type { Document, Chunk, SearchResult, HybridSearchOptions, ExpandedChunk, ExpansionLevel, RetrievalScope } from '../types.js';
import { combineHybridResults, chunkKey } from '../core/search.js';
import { sanitizeFtsQuery } from '../core/fts-query.js';
import { expansionWindowSize, assembleExpandedChunk } from '../core/expand.js';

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

export class SQLiteBackend implements StorageBackend {
  // Assigned in initialize() (dynamic-imported), not the constructor, so that
  // merely importing this module — or constructing the backend — loads no
  // native code. Callers already must call initialize() before any DB use.
  private db!: Database.Database;
  private dimension: number;
  private path: string;
  private instanceClass?: string;

  constructor(config: SQLiteConfig) {
    this.dimension = config.dimension || 384;
    this.path = config.path;
    this.instanceClass = config.instanceClass;
  }

  /**
   * The class wall, as a SQL conjunct over a documents alias. Appended to
   * EVERY read (chunk reads join documents to get it), so the positive
   * rule has one spelling. Empty when no class is declared.
   */
  private classWall(alias: string, scope?: RetrievalScope): { sql: string; params: string[] } {
    // Two independent conjuncts, same positive rule: the INSTANCE's class
    // (P2, global) and the REQUEST's (P3, per call). Both present and
    // disagreeing intersect to nothing — never the wider of the two.
    const classes = [this.instanceClass, scope?.class].filter(
      (c): c is string => typeof c === 'string' && c.length > 0,
    );
    if (classes.length === 0) return { sql: '', params: [] };
    return {
      sql: ` AND json_extract(${alias}.metadata, '$.class') = ?`.repeat(classes.length),
      params: classes,
    };
  }

  async initialize(): Promise<void> {
    // Idempotent: main() initializes early (the startup class report and
    // any watcher indexing need a live handle) and run() initializes again
    // on the common path; a second call must not leak a connection.
    if (this.db) return;
    const { default: BetterSqlite3 } = await import('better-sqlite3');
    const sqliteVec = await import('sqlite-vec');
    mkdirSync(dirname(this.path), { recursive: true });
    this.db = new BetterSqlite3(this.path);
    sqliteVec.load(this.db);
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS documents (
        id TEXT PRIMARY KEY,
        source TEXT NOT NULL,
        filename TEXT NOT NULL,
        filepath TEXT,
        content_hash TEXT NOT NULL,
        indexed_at TEXT NOT NULL,
        metadata TEXT
      );

      CREATE INDEX IF NOT EXISTS idx_documents_hash ON documents(content_hash);
      CREATE INDEX IF NOT EXISTS idx_documents_filename ON documents(filename);
      CREATE INDEX IF NOT EXISTS idx_documents_filepath ON documents(filepath);

      CREATE VIRTUAL TABLE IF NOT EXISTS chunks_fts USING fts5(
        content,
        document_id UNINDEXED,
        chunk_index UNINDEXED
      );

      CREATE TABLE IF NOT EXISTS chunks (
        id TEXT PRIMARY KEY,
        document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
        project_id TEXT,
        chunk_index INTEGER NOT NULL,
        content TEXT NOT NULL,
        page_number INTEGER,
        section_header TEXT,
        window_before TEXT,
        window_after TEXT,
        UNIQUE(document_id, chunk_index)
      );

      CREATE VIRTUAL TABLE IF NOT EXISTS chunks_vec USING vec0(
        id TEXT PRIMARY KEY,
        embedding float[${this.dimension}]
      );
    `);
  }

  async saveDocument(doc: Omit<Document, 'id'>): Promise<Document> {
    const id = randomUUID();
    const now = new Date().toISOString();

    this.db.prepare(`
      INSERT INTO documents (id, source, filename, filepath, content_hash, indexed_at, metadata)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(id, doc.source, doc.filename, doc.filepath || null, doc.contentHash, now, JSON.stringify(doc.metadata || {}));

    return { ...doc, id, indexedAt: new Date(now) };
  }

  async getDocument(id: string): Promise<Document | null> {
    const wall = this.classWall('documents');
    const row = this.db
      .prepare('SELECT * FROM documents WHERE id = ?' + wall.sql)
      .get(id, ...wall.params) as any;
    if (!row) return null;
    return this.rowToDocument(row);
  }

  async getDocumentByFilename(filename: string): Promise<Document | null> {
    const wall = this.classWall('documents');
    const row = this.db
      .prepare('SELECT * FROM documents WHERE filename = ?' + wall.sql)
      .get(filename, ...wall.params) as any;
    if (!row) return null;
    return this.rowToDocument(row);
  }

  async getDocumentByFilepath(filepath: string): Promise<Document | null> {
    const wall = this.classWall('documents');
    const row = this.db
      .prepare('SELECT * FROM documents WHERE filepath = ?' + wall.sql)
      .get(filepath, ...wall.params) as any;
    if (!row) return null;
    return this.rowToDocument(row);
  }

  async getDocumentByHash(hash: string): Promise<Document | null> {
    const wall = this.classWall('documents');
    const row = this.db
      .prepare('SELECT * FROM documents WHERE content_hash = ?' + wall.sql)
      .get(hash, ...wall.params) as any;
    if (!row) return null;
    return this.rowToDocument(row);
  }

  async listDocuments(source?: string): Promise<Document[]> {
    const wall = this.classWall('documents');
    const rows = source
      ? this.db
          .prepare('SELECT * FROM documents WHERE source = ?' + wall.sql)
          .all(source, ...wall.params)
      : this.db
          .prepare('SELECT * FROM documents WHERE 1=1' + wall.sql)
          .all(...wall.params);
    return (rows as any[]).map(this.rowToDocument);
  }

  async deleteDocument(id: string): Promise<void> {
    if (this.instanceClass && !(await this.getDocument(id))) {
      // getDocument already applies the wall: outside the class (or
      // absent — indistinguishable on purpose) there is nothing this
      // instance may destroy.
      return;
    }
    this.db.transaction(() => {
      this.db.prepare('DELETE FROM chunks_fts WHERE document_id = ?').run(id);
      const chunks = this.db.prepare('SELECT id FROM chunks WHERE document_id = ?').all(id) as { id: string }[];
      for (const chunk of chunks) {
        this.db.prepare('DELETE FROM chunks_vec WHERE id = ?').run(chunk.id);
      }
      this.db.prepare('DELETE FROM chunks WHERE document_id = ?').run(id);
      this.db.prepare('DELETE FROM documents WHERE id = ?').run(id);
    })();
  }

  async saveChunks(documentId: string, chunks: Omit<Chunk, 'id' | 'documentId'>[]): Promise<void> {
    const insertChunk = this.db.prepare(`
      INSERT INTO chunks (id, document_id, project_id, chunk_index, content, page_number, section_header, window_before, window_after)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const insertFts = this.db.prepare(`
      INSERT INTO chunks_fts (content, document_id, chunk_index)
      VALUES (?, ?, ?)
    `);
    const insertVec = this.db.prepare(`
      INSERT INTO chunks_vec (id, embedding)
      VALUES (?, ?)
    `);

    const transaction = this.db.transaction(() => {
      for (const chunk of chunks) {
        const id = randomUUID();
        insertChunk.run(
          id, documentId, chunk.projectId || null, chunk.chunkIndex, chunk.content,
          chunk.pageNumber || null, chunk.sectionHeader || null,
          chunk.windowBefore || null, chunk.windowAfter || null
        );
        insertFts.run(chunk.content, documentId, chunk.chunkIndex);
        if (chunk.embedding) {
          insertVec.run(id, new Float32Array(chunk.embedding));
        }
      }
    });
    transaction();
  }

  async getChunks(documentId: string): Promise<Chunk[]> {
    const wall = this.classWall('d');
    const rows = this.db.prepare(`
      SELECT chunks.* FROM chunks
      JOIN documents d ON d.id = chunks.document_id
      WHERE document_id = ?${wall.sql} ORDER BY chunk_index
    `).all(documentId, ...wall.params) as any[];
    return rows.map(this.rowToChunk);
  }

  async getChunk(chunkId: string): Promise<Chunk | null> {
    const wall = this.classWall('d');
    const row = this.db.prepare(
      'SELECT chunks.* FROM chunks JOIN documents d ON d.id = chunks.document_id WHERE chunks.id = ?' + wall.sql,
    ).get(chunkId, ...wall.params) as any;
    if (!row) return null;
    return this.rowToChunk(row);
  }

  async getChunkByIndex(documentId: string, index: number): Promise<Chunk | null> {
    const wall = this.classWall('d');
    const row = this.db.prepare(`
      SELECT chunks.* FROM chunks
      JOIN documents d ON d.id = chunks.document_id
      WHERE document_id = ? AND chunk_index = ?${wall.sql}
    `).get(documentId, index, ...wall.params) as any;
    if (!row) return null;
    return this.rowToChunk(row);
  }

  async getAdjacentChunks(documentId: string, index: number, window: number): Promise<Chunk[]> {
    const wall = this.classWall('d');
    const rows = this.db.prepare(`
      SELECT chunks.* FROM chunks
      JOIN documents d ON d.id = chunks.document_id
      WHERE document_id = ?
      AND chunk_index >= ? AND chunk_index <= ?${wall.sql}
      ORDER BY chunk_index
    `).all(documentId, index - window, index + window, ...wall.params) as any[];
    return rows.map(this.rowToChunk);
  }

  async searchFTS(query: string, limit: number, source?: string, scope?: RetrievalScope): Promise<SearchResult[]> {
    const wall = this.classWall('d', scope);
    const sql = `
      SELECT f.document_id, f.chunk_index, f.content, d.filename,
             c.id as chunk_id, bm25(chunks_fts) as score
      FROM chunks_fts f
      JOIN documents d ON f.document_id = d.id
      JOIN chunks c ON f.document_id = c.document_id AND f.chunk_index = c.chunk_index
      WHERE chunks_fts MATCH ?${source ? ' AND d.source = ?' : ''}${wall.sql}
      ORDER BY score
      LIMIT ?
    `;
    const sanitized = sanitizeFtsQuery(query);
    if (!sanitized) return []; // no usable tokens
    const params = source
      ? [sanitized, source, ...wall.params, limit]
      : [sanitized, ...wall.params, limit];
    const rows = this.db.prepare(sql).all(...params) as any[];

    return rows.map((r, idx) => ({
      documentId: r.document_id,
      chunkId: r.chunk_id,
      filename: r.filename,
      content: r.content,
      chunkIndex: r.chunk_index,
      score: 1 / (60 + idx + 1),
      sources: { fts: idx + 1 },
    }));
  }

  async searchVector(embedding: number[], limit: number, threshold = 0.7, source?: string, scope?: RetrievalScope): Promise<SearchResult[]> {
    // Fetch extra results when filtering by source or class, since the
    // kNN runs before either conjunct discards rows.
    const wall = this.classWall('d', scope);
    const fetchLimit = source || this.instanceClass || scope?.class ? limit * 3 : limit;
    const rows = this.db.prepare(`
      SELECT v.id, v.distance, c.document_id, c.chunk_index, c.content, d.filename, d.source
      FROM chunks_vec v
      JOIN chunks c ON v.id = c.id
      JOIN documents d ON c.document_id = d.id
      WHERE v.embedding MATCH ? AND k = ?${wall.sql}
      ORDER BY v.distance
    `).all(new Float32Array(embedding), fetchLimit, ...wall.params) as any[];

    return rows
      .filter(r => (1 - r.distance) >= threshold)
      .filter(r => !source || r.source === source)
      .map((r, idx) => ({
        documentId: r.document_id,
        chunkId: r.id,
        filename: r.filename,
        content: r.content,
        chunkIndex: r.chunk_index,
        score: 1 - r.distance,
        sources: { vector: idx + 1 },
      }));
  }

  async hybridSearch(query: string, embedding: number[], options: HybridSearchOptions = {}): Promise<SearchResult[]> {
    const limit = options.limit || 10;
    const [ftsResults, vectorResults] = await Promise.all([
      this.searchFTS(query, limit * 2, options.source, options.scope),
      this.searchVector(embedding, limit * 2, options.vectorThreshold, options.source, options.scope),
    ]);

    // Thread indexedAt onto results so the pure combiner can apply recency decay
    const enriched = (results: SearchResult[]) => {
      if (!options.recencyWeight) return results;
      const docIds = [...new Set(results.map(r => r.documentId))];
      const indexedAtMap = new Map<string, Date>();
      for (const docId of docIds) {
        const row = this.db.prepare('SELECT indexed_at FROM documents WHERE id = ?').get(docId) as any;
        if (row) indexedAtMap.set(docId, new Date(row.indexed_at));
      }
      return results.map(r => ({ ...r, indexedAt: indexedAtMap.get(r.documentId) }));
    };

    return combineHybridResults(enriched(ftsResults), enriched(vectorResults), {
      limit,
      recencyWeight: options.recencyWeight,
      recencyHalfLifeDays: options.recencyHalfLife,
    });
  }

  async expandContext(chunkId: string, level: ExpansionLevel): Promise<ExpandedChunk> {
    const chunk = await this.getChunk(chunkId);
    if (!chunk) {
      return { expanded: '', original: '', expansionLevel: level };
    }

    const neighbors = await this.getAdjacentChunks(
      chunk.documentId, chunk.chunkIndex, expansionWindowSize(level),
    );
    return assembleExpandedChunk(chunk, neighbors, level);
  }

  /**
   * How many rows this instance is refusing to serve — the audit answer
   * ("is anything here outside my class?") and the operator's re-index
   * signal. A count, never a census: names would disclose what the wall
   * exists to hide. Zero when no class is declared.
   */
  async outOfClassCount(): Promise<number> {
    if (!this.instanceClass) return 0;
    const row = this.db
      .prepare(
        `SELECT (SELECT COUNT(*) FROM documents) - (SELECT COUNT(*) FROM
         documents WHERE json_extract(metadata, '$.class') = ?) AS n`,
      )
      .get(this.instanceClass) as any;
    return row.n as number;
  }

  async close(): Promise<void> {
    this.db.close();
  }

  private rowToDocument(row: any): Document {
    return {
      id: row.id,
      source: row.source,
      filename: row.filename,
      filepath: row.filepath,
      contentHash: row.content_hash,
      indexedAt: new Date(row.indexed_at),
      metadata: row.metadata ? JSON.parse(row.metadata) : undefined,
    };
  }

  private rowToChunk(row: any): Chunk {
    return {
      id: row.id,
      documentId: row.document_id,
      projectId: row.project_id,
      chunkIndex: row.chunk_index,
      content: row.content,
      pageNumber: row.page_number,
      sectionHeader: row.section_header,
      windowBefore: row.window_before,
      windowAfter: row.window_after,
    };
  }
}
