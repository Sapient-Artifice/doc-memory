import { createHash } from 'crypto';
import { readFile } from 'fs/promises';
import { chunkTextWithMetadata } from '../core/chunking.js';
import type { StorageBackend } from '../storage/interface.js';
import type { EmbeddingProvider } from '../embeddings/interface.js';
import type { EventBus } from '../events/bus.js';
import type { ChunkOptions } from '../types.js';

export interface IndexOptions {
  source: 'directory' | 'chat';
  chunkOptions?: ChunkOptions;
  projectId?: string;
}

export class IndexPipeline {
  constructor(
    private storage: StorageBackend,
    private embeddings: EmbeddingProvider,
    private events?: EventBus,
    // The instance's class, owner principal and origin device (P2/§7):
    // written onto every document, never a per-call choice — the class is
    // the INSTANCE's, and a row written without owner and origin loses
    // them for good.
    private provenance?: Record<string, string>,
    // Non-null when the deployment is integrated (P5): the declaration
    // that makes chat-source indexing refused here, named so the refusal
    // can say why. The startup watch check covers the documented
    // transcript-store pattern; this covers every API path.
    private integrationReason?: string,
  ) {}

  private refuseChatSourceIfIntegrated(source: string): void {
    if (source === 'chat' && this.integrationReason) {
      throw new Error(
        `chat-source indexing is off for integrated deployments (this ` +
          `instance declares ${this.integrationReason}): a transcript is a ` +
          `second copy of everything the chat read, at whatever class. It ` +
          `returns when transcripts can be indexed at the strictest class ` +
          `they touched.`,
      );
    }
  }

  async indexFile(
    filepath: string,
    options: IndexOptions,
  ): Promise<string | null> {
    this.refuseChatSourceIfIntegrated(options.source);
    const content = await readFile(filepath, 'utf-8');
    const hash = createHash('sha256').update(content).digest('hex');

    // Dedup is scoped to THE PATH (P4). The old cross-path hash dedup
    // merged identical files into one row, so deleting one either kept
    // its content findable forever or made the survivor unfindable — and
    // under P2 the two paths may belong to different owners. Identical
    // content at two paths is two documents, each deletable on its own.
    const existing = await this.storage.getDocumentByFilepath(filepath);
    if (existing) {
      if (existing.contentHash === hash) {
        // Same path, same bytes: already indexed — unless a crash left the
        // row chunkless, in which case re-index it whole.
        const chunks = await this.storage.getChunks(existing.id);
        if (chunks.length > 0) return null;
      }
      // Edited (new hash) or chunkless: drop the stale row and re-index.
      await this.storage.deleteDocument(existing.id);
    }

    const filename = filepath.split('/').pop() || filepath;
    return this.persist(content, options, { filename, filepath, hash });
  }

  /**
   * A deleted or retracted file leaves the index (P4): the row, its
   * chunks and both search indexes go, and `document:deleted` is emitted
   * for anything projecting this index. An unindexed path is a silent
   * no-op; under a declared class (P2) a row outside the class is
   * unreachable here too, so one instance's watcher cannot delete
   * another's rows. On the substrate side retraction keeps its tombstone
   * and audit — those live with the blob custodian, not in this index.
   */
  async removeFile(filepath: string): Promise<void> {
    const doc = await this.storage.getDocumentByFilepath(filepath);
    if (!doc) return;
    await this.storage.deleteDocument(doc.id);
    if (this.events) {
      await this.events.emit({
        type: 'document:deleted',
        docId: doc.id,
        filename: doc.filename,
      });
    }
  }

  /**
   * Remove index rows whose files vanished while nothing watched: the
   * unlink handler only hears deletions while the seat is up. Scoped to
   * the given root and source label — rows indexed another way or from
   * another root are not this watcher's business.
   */
  async reconcileRoot(
    root: string,
    present: Set<string>,
    source: string,
  ): Promise<void> {
    const prefix = root.endsWith('/') ? root : root + '/';
    for (const doc of await this.storage.listDocuments(source)) {
      if (!doc.filepath || !doc.filepath.startsWith(prefix)) continue;
      if (!present.has(doc.filepath)) {
        await this.removeFile(doc.filepath);
      }
    }
  }

  async indexText(
    text: string,
    filename: string,
    options: IndexOptions,
  ): Promise<string | null> {
    this.refuseChatSourceIfIntegrated(options.source);
    const hash = createHash('sha256').update(text).digest('hex');

    // Same scoping as indexFile, keyed on the filename a pathless text has.
    const existing = await this.storage.getDocumentByFilename(filename);
    if (existing && existing.contentHash === hash) {
      const chunks = await this.storage.getChunks(existing.id);
      if (chunks.length > 0) return null;
      await this.storage.deleteDocument(existing.id);
    }

    return this.persist(text, options, { filename, hash });
  }

  private async persist(
    content: string,
    options: IndexOptions,
    meta: { filename: string; filepath?: string; hash: string },
  ): Promise<string> {
    const doc = await this.storage.saveDocument({
      source: options.source,
      filename: meta.filename,
      filepath: meta.filepath,
      contentHash: meta.hash,
      indexedAt: new Date(),
      metadata:
        this.provenance && Object.keys(this.provenance).length
          ? { ...this.provenance }
          : undefined,
    });

    const chunks = chunkTextWithMetadata(content, options.chunkOptions);
    const embeddings = await this.embeddings.generateBatch(
      chunks.map((c) => c.content),
    );

    await this.storage.saveChunks(
      doc.id,
      chunks.map((c, i) => ({
        chunkIndex: c.index,
        content: c.content,
        embedding: embeddings[i],
        pageNumber: c.pageNumber,
        sectionHeader: c.sectionHeader,
        windowBefore: c.windowBefore,
        windowAfter: c.windowAfter,
        projectId: options.projectId,
      })),
    );

    if (this.events) {
      await this.events.emit({
        type: 'document:indexed',
        docId: doc.id,
        filename: meta.filename,
        contentHash: meta.hash,
        chunkCount: chunks.length,
      });
    }

    return doc.id;
  }
}
