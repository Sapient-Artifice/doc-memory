import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import { SQLiteBackend } from './storage/sqlite.js';
import { PostgresBackend } from './storage/postgres.js';
import { PythonServiceEmbeddings } from './embeddings/python-service.js';
import { TransformersJsEmbeddings } from './embeddings/transformers.js';
import { FallbackEmbeddings } from './embeddings/fallback.js';
import type { StorageBackend } from './storage/interface.js';
import type { EmbeddingProvider } from './embeddings/interface.js';
import { IndexPipeline } from './indexer/pipeline.js';
import { BaseRetriever } from './retrievers/base.js';
import type { Retriever } from './retriever.js';
import type { RetrievalScope } from './types.js';
import { FileWatcher } from './indexer/watcher.js';
import type { ExpansionLevel } from './types.js';
import type { EventBus } from './events/bus.js';
import { enforceLocality, type Locality } from './locality.js';
import { provenanceFromEnv, assertClassEnforceable, integrationReason, transcriptWatchViolations, type Provenance } from './classes.js';
import { MemoryEventBus } from './events/memory.js';
import { formatSearchResults, formatPageRange, formatDocumentList, formatErrorMessage } from './core/format.js';
import { expandHome } from './core/util.js';

export const SearchSchema = z.object({
  query: z.string().describe('Search query'),
  limit: z.number().int().min(1).max(100).optional().default(10).describe('Max results'),
  source: z.string().optional().describe('Filter by source'),
  recency_weight: z.number().min(0).max(1).optional().describe('Weight for recency (0-1)'),
  recency_half_life: z.number().positive().optional().describe('Days until recency boost halves'),
});

export const ReadSchema = z.union([
  z.object({ id: z.string().describe('Document ID'), filename: z.string().optional() }),
  z.object({ id: z.string().optional(), filename: z.string().describe('Document filename') }),
]);

export const ExpandSchema = z.object({
  chunk_id: z.string().describe('Chunk ID to expand'),
  level: z.enum(['adjacent', 'section', 'full']).default('adjacent').describe('Expansion level'),
});

const ListSchema = z.object({
  source: z.string().optional().describe('Filter by source'),
});

const NavigateSchema = z.object({
  chunk_id: z.string().describe('Current chunk ID'),
  direction: z.enum(['next', 'prev']).describe('Navigation direction'),
  count: z.number().optional().default(1).describe('Number of chunks'),
});

export class DocMemoryServer {
  private server: Server;
  private storage: StorageBackend;
  private embeddings: EmbeddingProvider;
  private retriever: Retriever;
  private instanceScope?: RetrievalScope;

  constructor(
    storage: StorageBackend,
    embeddings: EmbeddingProvider,
    // P3: the tools go through a Retriever, so an injected enforcing one
    // covers MCP clients and library callers alike — before this, the
    // search tool called storage directly and a plugin never saw it.
    retriever?: Retriever,
    instanceScope?: RetrievalScope,
  ) {
    this.storage = storage;
    this.embeddings = embeddings;
    this.retriever = retriever ?? new BaseRetriever(embeddings, storage);
    this.instanceScope = instanceScope;
    this.server = new Server(
      { name: 'doc-memory', version: '0.1.0' },
      { capabilities: { tools: {} } }
    );

    this.setupHandlers();
  }

  private setupHandlers() {
    this.server.setRequestHandler(ListToolsRequestSchema, async () => ({
      tools: [
        {
          name: 'search',
          description: 'Hybrid search (FTS + vector) across indexed documents',
          inputSchema: {
            type: 'object' as const,
            properties: {
              query: { type: 'string', description: 'Search query' },
              limit: { type: 'number', description: 'Max results (default: 10)' },
              source: { type: 'string', description: 'Filter by source' },
              recency_weight: { type: 'number', description: 'Weight for recency boost (0-1)' },
              recency_half_life: { type: 'number', description: 'Days until recency boost halves' },
            },
            required: ['query'],
          },
        },
        {
          name: 'read',
          description: 'Read full document by ID or filename',
          inputSchema: {
            type: 'object' as const,
            properties: {
              id: { type: 'string', description: 'Document ID' },
              filename: { type: 'string', description: 'Document filename' },
            },
          },
        },
        {
          name: 'expand',
          description: 'Expand context around a chunk',
          inputSchema: {
            type: 'object' as const,
            properties: {
              chunk_id: { type: 'string', description: 'Chunk ID to expand' },
              level: { type: 'string', enum: ['adjacent', 'section', 'full'], description: 'Expansion level' },
            },
            required: ['chunk_id'],
          },
        },
        {
          name: 'list',
          description: 'List indexed documents',
          inputSchema: {
            type: 'object' as const,
            properties: {
              source: { type: 'string', description: 'Filter by source' },
            },
          },
        },
        {
          name: 'navigate',
          description: 'Get next/previous chunks from current position',
          inputSchema: {
            type: 'object' as const,
            properties: {
              chunk_id: { type: 'string', description: 'Current chunk ID' },
              direction: { type: 'string', enum: ['next', 'prev'], description: 'Navigation direction' },
              count: { type: 'number', description: 'Number of chunks (default: 1)' },
            },
            required: ['chunk_id', 'direction'],
          },
        },
      ],
    }));

    this.server.setRequestHandler(CallToolRequestSchema, async (request) => {
      const { name, arguments: args } = request.params;

      try {
        switch (name) {
          case 'search':
            return await this.handleSearch(SearchSchema.parse(args));
          case 'read':
            return await this.handleRead(ReadSchema.parse(args));
          case 'expand':
            return await this.handleExpand(ExpandSchema.parse(args));
          case 'list':
            return await this.handleList(ListSchema.parse(args));
          case 'navigate':
            return await this.handleNavigate(NavigateSchema.parse(args));
          default:
            return { content: [{ type: 'text' as const, text: `Unknown tool: ${name}` }], isError: true };
        }
      } catch (err) {
        return { content: [{ type: 'text' as const, text: formatErrorMessage(err) }], isError: true };
      }
    });
  }

  private async handleSearch(args: z.infer<typeof SearchSchema>) {
    const results = await this.retriever.search({
      query: args.query,
      limit: args.limit,
      source: args.source,
      // The instance's own scope rides every tool request; a caller cannot
      // substitute another (the tool schema has no scope input — the class
      // is the instance's, as everywhere since P2).
      scope: this.instanceScope,
      recencyWeight: args.recency_weight,
      recencyHalfLifeDays: args.recency_half_life,
    });

    return {
      content: [{ type: 'text' as const, text: formatSearchResults(results) }],
    };
  }

  private async handleRead(args: z.infer<typeof ReadSchema>) {
    const doc = args.id
      ? await this.storage.getDocument(args.id)
      : args.filename
      ? await this.storage.getDocumentByFilename(args.filename)
      : null;

    if (!doc) {
      return { content: [{ type: 'text' as const, text: 'Document not found.' }] };
    }

    const chunks = await this.storage.getChunks(doc.id);
    const content = chunks.map(c => c.content).join('\n\n');

    return {
      content: [{
        type: 'text' as const,
        text: `# ${doc.filename}\n\nSource: ${doc.source}\nIndexed: ${doc.indexedAt.toISOString()}\nChunks: ${chunks.length}\n\n---\n\n${content}`,
      }],
    };
  }

  private async handleExpand(args: z.infer<typeof ExpandSchema>) {
    const expanded = await this.storage.expandContext(args.chunk_id, args.level as ExpansionLevel);

    if (!expanded.expanded) {
      return { content: [{ type: 'text' as const, text: 'Chunk not found.' }] };
    }

    const pageInfo = formatPageRange(expanded.pageRange);

    return {
      content: [{
        type: 'text' as const,
        text: `# Expanded Context (${args.level})\n${pageInfo}\n\n---\n\n${expanded.expanded}`,
      }],
    };
  }

  private async handleList(args: z.infer<typeof ListSchema>) {
    const docs = await this.storage.listDocuments(args.source);
    return {
      content: [{ type: 'text' as const, text: formatDocumentList(docs) }],
    };
  }

  private async handleNavigate(args: z.infer<typeof NavigateSchema>) {
    const chunk = await this.storage.getChunk(args.chunk_id);
    if (!chunk) {
      return { content: [{ type: 'text' as const, text: 'Chunk not found.' }] };
    }

    const startIndex = args.direction === 'next'
      ? chunk.chunkIndex + 1
      : chunk.chunkIndex - args.count;
    const endIndex = args.direction === 'next'
      ? chunk.chunkIndex + args.count
      : chunk.chunkIndex - 1;

    const chunks = await this.storage.getAdjacentChunks(
      chunk.documentId,
      Math.floor((startIndex + endIndex) / 2),
      Math.ceil(args.count / 2)
    );

    // Filter to only the range we actually want (adjacent may return extra)
    const filtered = chunks.filter(c =>
      c.chunkIndex >= startIndex && c.chunkIndex <= endIndex
    );

    if (filtered.length === 0) {
      return { content: [{ type: 'text' as const, text: `No ${args.direction} chunk available.` }] };
    }

    const parts = filtered.map(c =>
      `# Chunk ${c.chunkIndex} [chunk:${c.id}]${c.sectionHeader ? ` (${c.sectionHeader})` : ''}\n\n${c.content}`
    );

    return {
      content: [{ type: 'text' as const, text: parts.join('\n\n---\n\n') }],
    };
  }

  async run() {
    await this.storage.initialize();
    const transport = new StdioServerTransport();
    await this.server.connect(transport);
  }
}

async function createStorage(
  dimension?: number,
  instanceClass?: string,
): Promise<StorageBackend> {
  const storageType = process.env.DOC_MEMORY_STORAGE || 'sqlite';

  if (storageType === 'postgres' || storageType === 'supabase') {
    const supabaseUrl = process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL;
    const supabaseKey = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_ANON_KEY;

    if (!supabaseUrl || !supabaseKey) {
      throw new Error(
        'Postgres storage requires SUPABASE_URL (or NEXT_PUBLIC_SUPABASE_URL) and SUPABASE_SERVICE_ROLE_KEY (or SUPABASE_ANON_KEY)'
      );
    }

    const { createClient } = await import('@supabase/supabase-js');
    const supabase = createClient(supabaseUrl, supabaseKey);

    return new PostgresBackend({
      supabase,
      projectId: process.env.DOC_MEMORY_PROJECT_ID,
    });
  }

  const dbPath = process.env.DOC_MEMORY_DB || '~/.doc-memory/index.db';
  return new SQLiteBackend({ path: expandHome(dbPath), dimension, instanceClass });
}

function createEmbeddings(locality: Locality = 'remote'): EmbeddingProvider {
  const pythonUrl = process.env.PYTHON_SERVICE_URL;
  const model = process.env.DOC_MEMORY_MODEL || 'Xenova/all-MiniLM-L6-v2';
  const embeddingProvider = process.env.DOC_MEMORY_EMBEDDINGS; // 'local', 'python', or unset

  // A constrained instance must not fetch a model from the Hub at runtime
  // (remote egress by another name); it runs on the cache or not at all.
  const local = new TransformersJsEmbeddings({
    model,
    allowRemoteModels: locality === 'remote' ? undefined : false,
  });

  // Explicit choice
  if (embeddingProvider === 'local') {
    return local;
  }
  if (embeddingProvider === 'python') {
    if (!pythonUrl) {
      throw new Error('DOC_MEMORY_EMBEDDINGS=python requires PYTHON_SERVICE_URL');
    }
    return new PythonServiceEmbeddings({ url: pythonUrl });
  }

  // Auto: prefer Python if configured, fall back to local
  if (pythonUrl) {
    const python = new PythonServiceEmbeddings({ url: pythonUrl });
    return new FallbackEmbeddings(python, local);
  }

  return local;
}

async function startWatchers(storage: StorageBackend, embeddings: EmbeddingProvider, events?: EventBus, provenance?: Provenance, integrated?: string | null): Promise<FileWatcher[]> {
  const watchPaths = process.env.DOC_MEMORY_WATCH;
  if (!watchPaths) return [];

  const pipeline = new IndexPipeline(
    storage, embeddings, events, provenance as Record<string, string>,
    integrated ?? undefined,
  );
  const watchers: FileWatcher[] = [];

  // Format: "path1:glob1,path2:glob2" or just "path1,path2"
  for (const entry of watchPaths.split(',').map(s => s.trim()).filter(Boolean)) {
    const [watchPath, glob] = entry.includes(':') ? entry.split(':', 2) : [entry, '**/*'];

    const resolvedPath = expandHome(watchPath);

    const watcher = new FileWatcher(
      pipeline,
      { paths: [resolvedPath], glob },
      { source: 'directory' }
    );

    try {
      await watcher.start();
      watchers.push(watcher);
      console.error(`[doc-memory] Watching ${resolvedPath} (${glob})`);
    } catch (err) {
      console.error(`[doc-memory] Failed to start watcher for ${resolvedPath}:`, err);
    }
  }

  return watchers;
}

async function main() {
  // The locality gate runs before anything is constructed: a declaration
  // whose configuration contradicts it refuses startup, listing every
  // violation at once (DOC_MEMORY_LOCALITY; unset means 'remote').
  const locality = enforceLocality();
  // P2: one class per instance. Declaring it on a backend that cannot
  // enforce it refuses here — unfiltered service under a declaration that
  // reads as a promise is worse than either alone.
  const provenance = provenanceFromEnv();
  assertClassEnforceable(process.env.DOC_MEMORY_STORAGE || 'sqlite', provenance.class);
  const integrated = integrationReason();
  const chatViolations = transcriptWatchViolations();
  if (chatViolations.length > 0) {
    throw new Error(
      `doc-memory refuses to start:\n  - ${chatViolations.join('\n  - ')}`,
    );
  }
  if (provenance.class && !provenance.ownerPrincipalId) {
    console.error(
      '[doc-memory] DOC_MEMORY_CLASS is set without DOC_MEMORY_PRINCIPAL_ID: ' +
        'rows indexed now will carry no owner, and an owner cannot be ' +
        'backfilled later. Set the principal the launcher asserts.',
    );
  }
  const embeddings = createEmbeddings(locality);
  const storage = await createStorage(embeddings.dimension, provenance.class);
  if (locality !== 'remote') {
    // Prove the cached model NOW: with downloads pinned off, a cold cache
    // must refuse at startup, not at the first indexing request hours in.
    await embeddings.generate('doc-memory locality preflight');
    console.error(`[doc-memory] locality=${locality}: egress checked, model cache verified`);
  }
  const events = new MemoryEventBus();

  // Initialize BEFORE the class report and the watchers: both touch the
  // database, and run()'s own initialize is now an idempotent re-entry.
  await storage.initialize();
  const watchers = await startWatchers(storage, embeddings, events, provenance, integrated);
  if (provenance.class && 'outOfClassCount' in storage) {
    const refused = await (storage as any).outOfClassCount();
    if (refused > 0) {
      // A count, never names: the number is the operator's re-index
      // signal, and names would disclose what the wall hides.
      console.error(
        `[doc-memory] class=${provenance.class}: ${refused} document(s) in ` +
          `this database carry another or no class and will not be served; ` +
          `re-index them under this class, or run without a declaration.`,
      );
    }
    console.error(`[doc-memory] serving class '${provenance.class}' only`);
  }

  // Register cleanup before blocking on server.run()
  process.on('SIGTERM', () => { watchers.forEach(w => w.stop()); process.exit(0); });
  process.on('SIGINT', () => { watchers.forEach(w => w.stop()); process.exit(0); });

  const instanceScope: RetrievalScope | undefined = provenance.class
    ? { class: provenance.class, principal: provenance.ownerPrincipalId }
    : undefined;
  const server = new DocMemoryServer(storage, embeddings, undefined, instanceScope);
  await server.run();
}

// Only run when executed as entrypoint, not when imported as a library
const isEntrypoint = process.argv[1] && (
  import.meta.url.endsWith(process.argv[1]) ||
  import.meta.url === `file://${process.argv[1]}`
);
if (isEntrypoint) {
  main().catch((err) => {
    // A refused start must LOOK refused: swallowing the rejection exited 0,
    // so a supervisor (launchd, systemd) believed a seat was up that never
    // served — the locality gate's refusal would have been invisible.
    console.error(err);
    process.exit(1);
  });
}
