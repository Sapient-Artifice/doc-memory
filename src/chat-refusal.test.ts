import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { IndexPipeline } from './indexer/pipeline.js';
import { SQLiteBackend } from './storage/sqlite.js';
import { integrationReason, transcriptWatchViolations } from './classes.js';
import type { EmbeddingProvider } from './embeddings/interface.js';
import { rmSync, writeFileSync } from 'fs';

const TEST_DB = '/tmp/doc-memory-chat-refusal-test.db';
const TEST_FILE = '/tmp/doc-memory-chat-refusal.jsonl';

function mockEmbeddings(): EmbeddingProvider {
  return {
    dimension: 8,
    generate: async () => Array(8).fill(0.1),
    generateBatch: async (texts) => texts.map(() => Array(8).fill(0.1)),
  };
}

describe('integrationReason', () => {
  it('an undeclared instance is not integrated', () => {
    expect(integrationReason({})).toBeNull();
    expect(integrationReason({ DOC_MEMORY_LOCALITY: 'remote' })).toBeNull();
  });

  it('a class or a constrained locality makes it integrated, and says which', () => {
    expect(integrationReason({ DOC_MEMORY_CLASS: 'lab_shared' })).toMatch(
      /DOC_MEMORY_CLASS/,
    );
    expect(integrationReason({ DOC_MEMORY_LOCALITY: 'lan' })).toMatch(
      /DOC_MEMORY_LOCALITY/,
    );
    expect(integrationReason({ DOC_MEMORY_LOCALITY: 'device' })).toMatch(
      /DOC_MEMORY_LOCALITY/,
    );
  });
});

describe('the chat source is refused on an integrated instance (P5)', () => {
  let backend: SQLiteBackend;
  beforeEach(async () => {
    rmSync(TEST_DB, { force: true });
    backend = new SQLiteBackend({ path: TEST_DB, dimension: 8 });
    await backend.initialize();
    writeFileSync(TEST_FILE, '{"role":"user","content":"hello"}');
  });
  afterEach(async () => {
    await backend.close();
  });

  it('refuses chat-source indexing, naming the decision', async () => {
    const pipeline = new IndexPipeline(
      backend,
      mockEmbeddings(),
      undefined,
      { class: 'lab_shared' },
      'DOC_MEMORY_CLASS=lab_shared',
    );
    await expect(
      pipeline.indexText('a whole transcript', 't.jsonl', { source: 'chat' }),
    ).rejects.toThrow(/chat/);
    await expect(
      pipeline.indexFile(TEST_FILE, { source: 'chat' }),
    ).rejects.toThrow(/strictest class/);
    expect((await backend.listDocuments()).length).toBe(0);
  });

  it('directory-source indexing on the same instance is untouched', async () => {
    const pipeline = new IndexPipeline(
      backend,
      mockEmbeddings(),
      undefined,
      { class: 'lab_shared' },
      'DOC_MEMORY_CLASS=lab_shared',
    );
    const id = await pipeline.indexFile(TEST_FILE, { source: 'directory' });
    expect(id).toBeTruthy();
  });

  it('an unintegrated pipeline keeps the chat use case, exactly as before', async () => {
    const pipeline = new IndexPipeline(backend, mockEmbeddings());
    const id = await pipeline.indexText('a whole transcript', 't.jsonl', {
      source: 'chat',
    });
    expect(id).toBeTruthy();
  });
});

describe('the documented transcript watch refuses at startup when integrated', () => {
  const CHAT_WATCH = { DOC_MEMORY_WATCH: '~/.claude/projects:*.jsonl' };

  it('integrated + the transcript store is a startup violation', () => {
    const violations = transcriptWatchViolations({
      ...CHAT_WATCH,
      DOC_MEMORY_CLASS: 'lab_shared',
    });
    expect(violations).toHaveLength(1);
    expect(violations[0]).toMatch(/\.claude\/projects/);
    expect(violations[0]).toMatch(/DOC_MEMORY_CLASS/);
    expect(
      transcriptWatchViolations({ ...CHAT_WATCH, DOC_MEMORY_LOCALITY: 'lan' }),
    ).toHaveLength(1);
  });

  it('undeclared instances keep the documented use case', () => {
    expect(transcriptWatchViolations(CHAT_WATCH)).toEqual([]);
  });

  it('an integrated instance watching ordinary docs is fine', () => {
    expect(
      transcriptWatchViolations({
        DOC_MEMORY_WATCH: '~/project/docs:*.md,~/notes',
        DOC_MEMORY_CLASS: 'lab_shared',
      }),
    ).toEqual([]);
  });

  it('the transcript store is named by its path, wherever the entry points inside it', () => {
    expect(
      transcriptWatchViolations({
        DOC_MEMORY_WATCH: '/Users/x/.claude/projects/some-repo:**/*',
        DOC_MEMORY_LOCALITY: 'device',
      }),
    ).toHaveLength(1);
  });
});
