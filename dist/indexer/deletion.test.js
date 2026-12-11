import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { IndexPipeline } from './pipeline.js';
import { FileWatcher } from './watcher.js';
import { SQLiteBackend } from '../storage/sqlite.js';
import { MemoryEventBus } from '../events/memory.js';
import { mkdtempSync, writeFileSync, unlinkSync, rmSync, realpathSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
const TEST_DB = '/tmp/doc-memory-deletion-test.db';
function mockEmbeddings() {
    return {
        dimension: 8,
        generate: async () => Array(8).fill(0.1),
        generateBatch: async (texts) => texts.map(() => Array(8).fill(0.1)),
    };
}
async function waitFor(cond, ms = 5000) {
    const start = Date.now();
    while (Date.now() - start < ms) {
        if (await cond())
            return;
        await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error('condition not met in time');
}
describe('deletes and retractions reach the index (P4)', () => {
    let backend;
    let dir;
    beforeEach(async () => {
        rmSync(TEST_DB, { force: true });
        // realpath: chokidar reports resolved paths (macOS /var -> /private/var),
        // the same assumption the pre-existing change handler makes.
        dir = realpathSync(mkdtempSync(join(tmpdir(), 'docmem-del-')));
        backend = new SQLiteBackend({ path: TEST_DB, dimension: 8 });
        await backend.initialize();
    });
    afterEach(async () => {
        await backend.close();
        rmSync(dir, { recursive: true, force: true });
    });
    it('removeFile deletes the document and emits document:deleted', async () => {
        const events = new MemoryEventBus();
        const deleted = [];
        // Untyped handler + explicit narrow: BaseEvent's index signature makes
        // on<T>'s constraint unsatisfiable by the concrete event interfaces —
        // an upstream papercut with no existing consumers, not this PR's fix.
        events.on('document:deleted', async (e) => {
            deleted.push(e);
        });
        const pipeline = new IndexPipeline(backend, mockEmbeddings(), events);
        const file = join(dir, 'gone.md');
        writeFileSync(file, 'short-lived content');
        const id = await pipeline.indexFile(file, { source: 'directory' });
        expect(id).toBeTruthy();
        await pipeline.removeFile(file);
        expect(await backend.getDocumentByFilepath(file)).toBeNull();
        expect((await backend.searchFTS('short-lived', 10)).length).toBe(0);
        expect(deleted).toHaveLength(1);
        expect(deleted[0].docId).toBe(id);
        expect(deleted[0].filename).toBe('gone.md');
    });
    it('removeFile of an unindexed path is a silent no-op', async () => {
        const pipeline = new IndexPipeline(backend, mockEmbeddings());
        await expect(pipeline.removeFile(join(dir, 'never-indexed.md'))).resolves.toBeUndefined();
    });
    it('identical content at two paths is two documents, so deleting one cannot orphan the other', async () => {
        // The old cross-path hash dedup merged them into ONE row: deleting
        // file A either left its content findable forever (row kept, file
        // gone) or made file B unfindable (row deleted, file still there) —
        // both wrong, and under P2 the two paths may be different owners.
        const pipeline = new IndexPipeline(backend, mockEmbeddings());
        const a = join(dir, 'a.md');
        const b = join(dir, 'b.md');
        writeFileSync(a, 'twin content, byte for byte');
        writeFileSync(b, 'twin content, byte for byte');
        const idA = await pipeline.indexFile(a, { source: 'directory' });
        const idB = await pipeline.indexFile(b, { source: 'directory' });
        expect(idA).toBeTruthy();
        expect(idB).toBeTruthy();
        expect(idA).not.toBe(idB);
        await pipeline.removeFile(a);
        expect(await backend.getDocumentByFilepath(a)).toBeNull();
        const survivors = await backend.searchFTS('twin', 10);
        expect(survivors.length).toBe(1);
        expect(survivors[0].documentId).toBe(idB);
    });
    it('an unchanged file at the same path still skips re-indexing', async () => {
        // Path-scoped dedup keeps the idempotence the watcher relies on: the
        // same path with the same bytes indexes once, however many events fire.
        const pipeline = new IndexPipeline(backend, mockEmbeddings());
        const file = join(dir, 'steady.md');
        writeFileSync(file, 'unchanging');
        const first = await pipeline.indexFile(file, { source: 'directory' });
        const second = await pipeline.indexFile(file, { source: 'directory' });
        expect(first).toBeTruthy();
        expect(second).toBeNull();
        expect((await backend.listDocuments()).length).toBe(1);
    });
    it('the startup scan reconciles files deleted while nothing watched', async () => {
        // The unlink handler only hears deletions while the seat is up; a file
        // removed during downtime stayed searchable indefinitely. The scan now
        // sweeps its OWN watch root: indexed rows under this root whose file is
        // gone are removed — rows outside the root are not its business.
        const pipeline = new IndexPipeline(backend, mockEmbeddings());
        const keep = join(dir, 'keep.md');
        const vanish = join(dir, 'vanish.md');
        writeFileSync(keep, 'stays on disk');
        writeFileSync(vanish, 'will be deleted offline');
        const elsewhere = await pipeline.indexText('indexed by hand', 'manual.md', {
            source: 'chat', // the other source label: not this watcher's business
        });
        let watcher = new FileWatcher(pipeline, { paths: [dir] }, { source: 'directory' });
        await watcher.start();
        watcher.stop();
        expect((await backend.listDocuments('directory')).length).toBe(2);
        unlinkSync(vanish); // while nothing watches
        watcher = new FileWatcher(pipeline, { paths: [dir] }, { source: 'directory' });
        await watcher.start();
        watcher.stop();
        const docs = await backend.listDocuments('directory');
        expect(docs.map((d) => d.filename)).toEqual(['keep.md']);
        // The hand-indexed row is outside the watch root and untouched.
        expect(await backend.getDocument(elsewhere)).not.toBeNull();
    });
    it('a live unlink removes the document', async () => {
        const pipeline = new IndexPipeline(backend, mockEmbeddings());
        const watcher = new FileWatcher(pipeline, { paths: [dir], debounceMs: 50 }, { source: 'directory' });
        const file = join(dir, 'live.md');
        writeFileSync(file, 'alive for a moment');
        await watcher.start();
        try {
            await waitFor(async () => (await backend.getDocumentByFilepath(file)) !== null);
            unlinkSync(file);
            await waitFor(async () => (await backend.getDocumentByFilepath(file)) === null);
        }
        finally {
            watcher.stop();
        }
    }, 20_000);
});
