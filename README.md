# doc-memory

Semantic search MCP server for documents and chat history. Indexes files, chunks text with semantic boundary detection, generates embeddings, and exposes hybrid search (FTS + vector) via the Model Context Protocol.

## Overview

doc-memory watches directories for document changes, indexes content into SQLite (local) or PostgreSQL/Supabase (production), and serves results through an MCP server that Claude can query directly. It combines full-text search with vector similarity using Reciprocal Rank Fusion for high-quality results.

## Why?

LLMs forget everything between sessions. Every conversation starts from zero — no memory of past decisions, no recall of what failed, no awareness of your documentation unless you paste it in.

**Context efficiency.** Context windows are finite and expensive. Dumping entire files into a prompt wastes tokens on irrelevant content. doc-memory chunks documents at semantic boundaries and retrieves only the passages that match, so agents get precise context without noise.

**Hybrid search.** Keyword search finds exact terms but misses meaning — "capital of France" won't match a passage that mentions only "Paris". Vector search bridges that gap: it converts text into embeddings that encode meaning, surfacing related content even without shared words. But vector search alone can miss specific identifiers like `ERR_AUTH_TIMEOUT`. doc-memory runs both and fuses results with Reciprocal Rank Fusion — conceptual matches and exact hits in one ranked list.

**Scalability.** A few markdown files are easy to manage by hand. Hundreds of documents and months of conversation history are not. doc-memory indexes everything automatically and scales from SQLite to Postgres as your corpus grows.

**Folder watching.** Save a file and doc-memory chunks, embeds, and indexes it within seconds. Add a file and the watcher picks it up. Delete one and it leaves the index.

**Local-first.** doc-memory generates embeddings on your machine. Documents never leave your system unless you opt into Postgres/Supabase.

**Easy setup.** The defaults — SQLite storage, local Transformers.js embeddings — need no API keys, no external services, no Python. `npm install`, point it at a directory, done. Upgrade to a Python embedding server or Postgres when you outgrow them.

**Recency weighting.** Recent documents rank higher. Last week's architecture decision surfaces above a stale note from six months ago. Tunable via `recency_weight` and `recency_half_life`.

**Convenience.** Any MCP-compatible agent searches your indexed documents directly. One config block — point it at your directories and it handles the rest.

**Composable.** The chunker, search fusion, storage backends, and embedding providers are all importable as a library. Use the MCP server or build your own pipeline.

## Use Cases

### Search Claude Code conversation history

Index your Claude Code conversation JSONL files so Claude can recall past decisions, solutions, and context across sessions:

```json
{
  "env": {
    "DOC_MEMORY_WATCH": "~/.claude/projects:*.jsonl"
  }
}
```

### Watch local project documentation

Keep a docs folder indexed so Claude always has current context about your project's architecture, decisions, and plans:

```json
{
  "env": {
    "DOC_MEMORY_WATCH": "~/myproject/docs:**/*.md,~/myproject/CLAUDE.md"
  }
}
```

### Index research and reference material

Point doc-memory at folders of notes and articles. New files are indexed automatically as you add them:

```json
{
  "env": {
    "DOC_MEMORY_WATCH": "~/research:**/*.md,~/notes:**/*.txt"
  }
}
```

> **Note:** Only text-based files are supported (`.md`, `.txt`, `.jsonl`, etc.). PDF and DOCX extraction is not yet implemented.

### Shared team knowledge base (Supabase)

Connect to a Supabase project so multiple team members search the same indexed documents:

```json
{
  "env": {
    "DOC_MEMORY_STORAGE": "postgres",
    "SUPABASE_URL": "https://your-project.supabase.co",
    "SUPABASE_SERVICE_ROLE_KEY": "your-key"
  }
}
```

### Multiple sources at once

Watch several directories with different glob patterns in a single config. Each path:glob pair is comma-separated:

```json
{
  "env": {
    "DOC_MEMORY_WATCH": "~/.claude/projects:*.jsonl,~/notes:**/*.md,~/work/docs:**/*.{md,txt}"
  }
}
```

## Components

| Name | Type | Description |
|------|------|-------------|
| `search` | MCP Tool | Hybrid FTS + vector search across indexed documents |
| `read` | MCP Tool | Read full document content by ID or filename |
| `expand` | MCP Tool | Expand context around a search result chunk |
| `list` | MCP Tool | List all indexed documents |
| `navigate` | MCP Tool | Move through a document chunk by chunk |
| `doc-search` | Agent | Search and explore documents using semantic search |

## Tools

- **search** - Hybrid search (FTS + vector) across indexed documents
  - `query` (string, required): Search query
  - `limit` (number, optional): Max results (default: 10)
  - `source` (string, optional): Filter by source
  - `recency_weight` (number, optional): Weight for recency boost (0-1)
  - `recency_half_life` (number, optional): Days until recency boost halves

- **read** - Read full document by ID or filename
  - `id` (string, optional): Document ID
  - `filename` (string, optional): Document filename

- **expand** - Expand context around a chunk
  - `chunk_id` (string, required): Chunk ID to expand
  - `level` (string, optional): Expansion level — `adjacent`, `section`, or `full` (default: `adjacent`)

- **list** - List indexed documents
  - `source` (string, optional): Filter by source

- **navigate** - Get next/previous chunks from current position
  - `chunk_id` (string, required): Current chunk ID
  - `direction` (string, required): `next` or `prev`
  - `count` (number, optional): Number of chunks (default: 1)

## Installation

All hosts share one first step (the `prepare` script builds `dist/`):

```bash
git clone https://github.com/mcarlson/doc-memory.git
cd doc-memory && npm install
```

### Claude Code

Add the checkout as a local plugin; the bundled `.mcp.json` is auto-loaded:

```bash
claude --plugin-dir /path/to/doc-memory
```

(Marketplace install is not yet supported — it would not run `npm install`. See the publish-tier follow-up.)

### Codex

Codex does not read `.claude-plugin/plugin.json`. After `npm install`, add to `~/.codex/config.toml`:

```toml
[mcp_servers.doc-memory]
command = "node"
args = ["/abs/path/to/doc-memory/dist/mcp-server.js"]
  [mcp_servers.doc-memory.env]
  DOC_MEMORY_DB = "~/.doc-memory/index.db"
  DOC_MEMORY_WATCH = "~/notes:**/*.md"   # required — the watcher no-ops without it
```

### magelab

Clone into `~/Mage/Skills/doc-memory` and run `npm install` (magelab does not auto-install plugin deps); it is discovered via `.mcp.json`.

### As an npm dependency

```json
{
  "dependencies": {
    "doc-memory": "file:../../doc-memory"
  }
}
```

### Manual MCP configuration

Add to your Claude Code MCP settings or `claude_desktop_config.json`:

**Minimal (SQLite + local embeddings, zero-config):**

```json
{
  "mcpServers": {
    "doc-memory": {
      "command": "node",
      "args": ["/path/to/doc-memory/dist/mcp-server.js"]
    }
  }
}
```

**SQLite + Python embeddings (higher quality):**

```json
{
  "mcpServers": {
    "doc-memory": {
      "command": "node",
      "args": ["/path/to/doc-memory/dist/mcp-server.js"],
      "env": {
        "PYTHON_SERVICE_URL": "http://localhost:8000"
      }
    }
  }
}
```

**PostgreSQL / Supabase:**

```json
{
  "mcpServers": {
    "doc-memory": {
      "command": "node",
      "args": ["/path/to/doc-memory/dist/mcp-server.js"],
      "env": {
        "DOC_MEMORY_STORAGE": "postgres",
        "SUPABASE_URL": "https://your-project.supabase.co",
        "SUPABASE_SERVICE_ROLE_KEY": "your-service-role-key"
      }
    }
  }
}
```

> **Note:** Postgres mode requires `@supabase/supabase-js` to be installed (`npm install @supabase/supabase-js`). It expects the fairgo `chunks` and `documents` tables and `match_chunks` RPC function in your Supabase project.

## Embeddings

doc-memory generates embeddings locally using [Transformers.js](https://huggingface.co/docs/transformers.js) — no external server required. On first run, the model is downloaded and cached automatically.

### Embedding providers

| Provider | Model | Dimensions | Speed | Quality | Setup |
|----------|-------|-----------|-------|---------|-------|
| **Local** (default) | `Xenova/all-MiniLM-L6-v2` | 384 | Fast | Good | Zero-config |
| **Python service** | `nomic-ai/nomic-embed-text-v1.5` | 768 | Fast | Better | Requires server |

### Provider selection logic

1. If `DOC_MEMORY_EMBEDDINGS=local` — use local Transformers.js only
2. If `DOC_MEMORY_EMBEDDINGS=python` — use Python service only (errors if unavailable)
3. If neither is set (default):
   - If `PYTHON_SERVICE_URL` is set — try Python first, fall back to local on failure
   - If `PYTHON_SERVICE_URL` is not set — use local only

### Changing models

Set `DOC_MEMORY_MODEL` to use a different Hugging Face model:

```bash
# Higher quality, larger model (768-dim)
DOC_MEMORY_MODEL=Xenova/nomic-embed-text-v1.5

# Small and fast (384-dim, default)
DOC_MEMORY_MODEL=Xenova/all-MiniLM-L6-v2
```

> **Important:** All documents in a database must use the same embedding dimension. If you change models, start with a fresh database or re-index all documents.

### Python embedding server (optional)

For higher-quality 768-dim embeddings, run a Python embedding server. doc-memory will prefer it when `PYTHON_SERVICE_URL` is set.

The server must expose `POST /embed` accepting `{ "texts": [...] }` and returning `{ "embeddings": [[...], ...] }`.

**Minimal server** (`embed-server.py`):

```python
from fastapi import FastAPI
from pydantic import BaseModel
from sentence_transformers import SentenceTransformer

app = FastAPI()
model = SentenceTransformer("nomic-ai/nomic-embed-text-v1.5", trust_remote_code=True)

class EmbedRequest(BaseModel):
    texts: list[str]

@app.post("/embed")
async def embed(data: EmbedRequest):
    embeddings = model.encode(data.texts, convert_to_numpy=True)
    return {"embeddings": [e.tolist() for e in embeddings], "dimensions": 768}
```

```bash
pip install fastapi uvicorn sentence-transformers
uvicorn embed-server:app --port 8000
```

## Configuration

| Variable | Default | Description |
|----------|---------|-------------|
| `DOC_MEMORY_STORAGE` | `sqlite` | Storage backend: `sqlite` or `postgres` |
| `DOC_MEMORY_DB` | `~/.doc-memory/index.db` | SQLite database path (sqlite mode only) |
| `DOC_MEMORY_WATCH` | — | Directories to watch and index (see [Use Cases](#use-cases)) |
| `DOC_MEMORY_EMBEDDINGS` | *(auto)* | Embedding provider: `local`, `python`, or unset for auto |
| `DOC_MEMORY_MODEL` | `Xenova/all-MiniLM-L6-v2` | Hugging Face model for local embeddings |
| `PYTHON_SERVICE_URL` | — | Python embedding service URL (enables python/fallback mode) |
| `SUPABASE_URL` | — | Supabase project URL (postgres mode) |
| `SUPABASE_SERVICE_ROLE_KEY` | — | Supabase service role key (postgres mode) |
| `DOC_MEMORY_PROJECT_ID` | — | Scope searches to a project (postgres mode, optional) |
| `DOC_MEMORY_LOCALITY` | `remote` | Egress declaration: `device`, `lan`, or `remote` (see below) |
| `DOC_MEMORY_CLASS` | — | The one visibility class this instance serves (see below) |
| `DOC_MEMORY_PRINCIPAL_ID` | — | Owner principal recorded on every indexed document |
| `DOC_MEMORY_DEVICE` | — | Origin device recorded on every indexed document |

### Locality: declaring how far content may travel

`DOC_MEMORY_LOCALITY` declares the instance's egress posture — `device`
(this machine only) < `lan` (this machine and its local network) <
`remote` (anywhere). Unset means `remote`: an undeclared instance makes no
locality promise, and nothing is restricted.

Declaring `device` or `lan` makes the promise **enforced at startup**: the
server refuses to start if any configured destination is farther than the
declaration — a non-loopback (`device`) or non-LAN (`lan`)
`PYTHON_SERVICE_URL`, or a `postgres`/`supabase` backend whose URL points
outside the declared boundary (a self-hosted backend on the LAN is fine for
a `lan` instance; the URL's address class decides, not the vendor name).
Every violation is listed in one refusal. A constrained instance also pins
the embedding model to the local cache (`allowRemoteModels = false`) and
verifies it at startup — a runtime model download is remote egress by
another name. Pre-fetch the model once while unconstrained, or ship the
cache with the deployment.

This is a launcher assertion, not endpoint attestation: the instance cannot
prove the process consuming its responses is local. Hosts that gate servers
by locality (e.g. MageLab's per-server gate) should register the instance
with the same value.

### Class: one per instance, carried on every row

`DOC_MEMORY_CLASS` names the single visibility class this instance serves
(same id grammar as mage-memory's `visibility_classes`: lowercase letter,
then lowercase/digits/underscores, max 64). Unset means no class: nothing
written, nothing filtered — exactly the previous behaviour.

Declared, it is written into `documents.metadata` on every indexed document
(with `DOC_MEMORY_PRINCIPAL_ID` and `DOC_MEMORY_DEVICE` when set — owner and
origin cannot be backfilled later), and **every read applies the positive
rule**: a row is returned only if its class IS the instance's. Out-of-class
and unclassified rows are not found — indistinguishable from absent — in
search, read, expand, navigate and list alike; deletes cannot reach across
the class; dedup-by-hash is scoped within the class, so identical content
under two classes is two documents with two owners. At startup the instance
reports how many rows it is refusing to serve (a count, never names): that
is the re-index signal when a class is declared over an existing database.

Class enforcement is implemented for sqlite storage. Declaring a class with
the `postgres`/`supabase` backend refuses at startup rather than serving
unfiltered under a declaration that reads as a promise.

Locality and class are orthogonal: locality says where bytes may go, class
says who a row is for. A typical constrained seat sets both.

The MCP tools route through the injected `Retriever` (P3): the server's
search carries the instance's `{class, principal}` scope on every request,
the default retriever forwards the scope instead of dropping it, and
storage enforces `scope.class` with the same positive rule — so an
enforcing retriever covers MCP clients and library callers alike. A
request scope and a declared instance class both apply; disagreement
intersects to nothing, never the wider of the two. Extra scope keys remain
opaque to core, as the plugin contract always promised.

### The integration contract (consumed, keep stable)

Two surfaces of this package are consumed by external gateways (the
mage-memory document gateway is the first) and are treated as STABLE:

- **The declaration env vars** — `DOC_MEMORY_LOCALITY`, `DOC_MEMORY_CLASS`,
  `DOC_MEMORY_PRINCIPAL_ID`, `DOC_MEMORY_DEVICE`, plus the pre-existing
  `DOC_MEMORY_DB` / `DOC_MEMORY_STORAGE` / `DOC_MEMORY_EMBEDDINGS` /
  `DOC_MEMORY_WATCH` a launcher composes. Renaming or re-interpreting any
  of these is a breaking change to every registration in the field.
- **`documents.metadata` carries `class` (plus `ownerPrincipalId`,
  `device`) as written by P2** — consumers filter on `$.class`. The shape
  may gain keys; the existing keys' meaning may not move.
- **Search results name their `chunk_id`**, which `expand` and `navigate`
  accept — the supported way to go from a hit to its context. Consumers
  should use it rather than reading the index file directly; the index's
  internal schema is NOT part of this contract.

### Chat history and integrated deployments

Indexing chat transcripts is for the **undeclared** standalone tool only.
An instance that declares a class or a constrained locality refuses it,
both ways in: a `DOC_MEMORY_WATCH` entry pointing into the transcript
store (`.claude/projects`) refuses at startup, and `source: 'chat'`
indexing refuses at the call. A transcript is a second copy of everything
the chat read, at whatever class — indexing it under a declaration
flattens the very boundary the declaration makes. The use case returns
when transcripts can be indexed at the strictest class they touched,
which needs the host to say which classes a chat touched.

### Deletions reach the index

A watched file that is deleted leaves the index: the watcher handles
`unlink` (any pending re-index for the path is cancelled), the document,
its chunks and both search indexes go, and `document:deleted` is emitted.
The startup scan also reconciles each watch root — rows under the root
whose file vanished while nothing was watching are removed; rows from
other roots or sources are untouched.

Deduplication is scoped to the path: identical content at two paths is two
documents, each indexed, found and deleted on its own. (Previously one row
served both paths, so deleting one file either kept its content searchable
forever or made the surviving file unfindable — and under a declared class
the two paths may belong to different owners.) The cost is embedding
duplicate content once per path; correctness of deletion owns that trade.

### Watch path format

`DOC_MEMORY_WATCH` accepts comma-separated entries. Each entry is `path:glob` or just `path` (defaults to `**/*`):

```
DOC_MEMORY_WATCH="~/docs:*.md,~/notes"
```

Files matching the glob are indexed on startup and re-indexed when modified. Changes are detected via filesystem events (chokidar) with 500ms debounce.

## Usage

### As a library

```typescript
import { DocMemory } from 'doc-memory';

const memory = new DocMemory({
  storage: { type: 'sqlite', path: '~/.doc-memory/index.db' },
  sources: [{ type: 'directory', path: './docs', glob: '**/*.md' }],
  embeddings: { pythonServiceUrl: 'http://localhost:8000' },
});

await memory.initialize();

// Index a file
await memory.index('./docs/guide.md');

// Search
const results = await memory.search('authentication flow');

// Read full document
const doc = await memory.read('guide.md');

// Watch directories for changes
memory.startWatching(['./docs'], '**/*.{md,txt,pdf}');

// Clean up
await memory.close();
```

### Individual components

```typescript
import {
  chunkTextWithMetadata,
  fuseWithRRF,
  SQLiteBackend,
  PythonServiceEmbeddings,
  MemoryEventBus,
  IndexPipeline,
  FileWatcher,
} from 'doc-memory';

// Chunking with semantic boundary detection
const chunks = chunkTextWithMetadata(text, {
  maxSize: 1000,   // chars per chunk
  overlap: 200,    // overlap between chunks
  windowSize: 50,  // context window size
});

// Custom hybrid search fusion
const fused = fuseWithRRF(ftsResults, vectorResults, (item) => item.id, 60);
```

### Storage backends

**SQLite** (local, zero-config):

```typescript
import { SQLiteBackend } from 'doc-memory';

const storage = new SQLiteBackend({ path: '~/.doc-memory/index.db' });
await storage.initialize();
```

**PostgreSQL** (production, via Supabase):

```typescript
import { PostgresBackend } from 'doc-memory';
import { createClient } from '@supabase/supabase-js';

const supabase = createClient(url, key);
const storage = new PostgresBackend({ supabase });
await storage.initialize();
```

### Event bus

Subscribe to document lifecycle events for plugin integration:

```typescript
import { MemoryEventBus } from 'doc-memory';

const events = new MemoryEventBus();

events.on('document:indexed', (event) => {
  console.log(`Indexed ${event.filename} (${event.chunkCount} chunks)`);
});

events.on('document:deleted', (event) => {
  console.log(`Deleted ${event.docId}`);
});
```

## Architecture

```
┌─────────────────────────────────────────┐
│              MCP Server                 │
│  search · read · expand · list · nav    │
└──────────────────┬──────────────────────┘
                   │
┌──────────────────┴──────────────────────┐
│              DocMemory                  │
│  index · search · read · expand · list  │
├─────────┬───────────┬───────────────────┤
│ Storage │ Embeddings│    Event Bus      │
│ SQLite  │ Local  ←──┤─── Fallback ───→  │
│ Postgres│ Python    │  Memory / Redis   │
└─────────┴───────────┴───────────────────┘
        │     │          │
┌───────┴──┐ ┌┴─────────┐ ┌──────────────┐
│ sqlite-  │ │ Transformers.js  │ Python   │
│ vec      │ │ (local, 384d)    │ service  │
└──────────┘ └────────────────┘ │ (768d)   │
                                └──────────┘
```

## Plugin structure

```
doc-memory/
├── .claude-plugin/
│   └── plugin.json       # Claude Code plugin manifest
├── agents/
│   └── doc-search.md     # Document search agent
├── cli/
│   └── mcp-server-wrapper.js  # MCP server entry point
├── src/
│   ├── index.ts          # Public API exports
│   ├── doc-memory.ts     # Main DocMemory class
│   ├── mcp-server.ts     # MCP server implementation
│   ├── types.ts          # TypeScript interfaces
│   ├── core/
│   │   ├── chunking.ts   # Text chunking with semantic boundaries
│   │   └── search.ts     # Reciprocal Rank Fusion
│   ├── embeddings/
│   │   ├── interface.ts  # EmbeddingProvider interface
│   │   ├── index.ts      # Provider exports
│   │   ├── transformers.ts    # Local Transformers.js provider
│   │   ├── python-service.ts  # Python HTTP service provider
│   │   └── fallback.ts   # Primary→fallback provider chain
│   ├── events/
│   │   ├── bus.ts        # EventBus interface
│   │   ├── memory.ts     # In-memory event bus
│   │   └── types.ts      # Event type definitions
│   ├── indexer/
│   │   ├── pipeline.ts   # File indexing pipeline
│   │   └── watcher.ts    # Directory file watcher
│   └── storage/
│       ├── interface.ts  # StorageBackend interface
│       ├── index.ts      # Backend factory
│       ├── sqlite.ts     # SQLite + sqlite-vec backend
│       └── postgres.ts   # PostgreSQL/Supabase backend
└── package.json
```

## Development

```bash
# Install dependencies
npm install

# Build
npm run build

# Run tests
npm test

# Watch mode
npm run test:watch
```

## Development

Validate the plugin manifest before distribution:

```bash
claude plugin validate --strict .
```

(CI integration is a deliberate follow-up: there is no `.github/` yet and provisioning the `claude` CLI in CI is non-trivial.)

## License

MIT — see [LICENSE](./LICENSE).
