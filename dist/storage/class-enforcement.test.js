import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { SQLiteBackend } from './sqlite.js';
import { existsSync, unlinkSync } from 'fs';
const TEST_DB = '/tmp/doc-memory-class-test.db';
const VEC = Array(8).fill(0.1);
/**
 * P2: one class per instance, carried on every row, filtered on every read.
 * The POSITIVE rule — a row returns only if its class IS the instance's —
 * not "unless it's in a deny-list". Under the one-class-per-instance model
 * this is defence in depth (the database boundary is the real wall), and it
 * is what lets a database file be audited for "nothing served here is
 * outside my class".
 */
describe('class enforcement (sqlite)', () => {
    let backend;
    async function seed(b) {
        const mk = async (name, cls, text) => {
            const doc = await b.saveDocument({
                source: 'directory',
                filename: name,
                contentHash: `hash-${name}`,
                indexedAt: new Date(),
                metadata: cls ? { class: cls } : undefined,
            });
            await b.saveChunks(doc.id, [
                { chunkIndex: 0, content: text, embedding: VEC },
            ]);
            return doc;
        };
        return {
            ours: await mk('ours.md', 'lab_shared', 'shared seeding notes'),
            theirs: await mk('theirs.md', 'private', 'private seeding notes'),
            legacy: await mk('legacy.md', undefined, 'unclassified seeding notes'),
        };
    }
    beforeEach(() => {
        if (existsSync(TEST_DB))
            unlinkSync(TEST_DB);
    });
    afterEach(async () => {
        await backend?.close();
    });
    it('an undeclared instance serves everything, exactly as before', async () => {
        backend = new SQLiteBackend({ path: TEST_DB, dimension: 8 });
        await backend.initialize();
        const rows = await seed(backend);
        expect((await backend.listDocuments()).length).toBe(3);
        expect(await backend.getDocument(rows.theirs.id)).not.toBeNull();
        expect((await backend.searchFTS('seeding', 10)).length).toBe(3);
    });
    it('a declared instance lists, fetches and searches only its own class', async () => {
        backend = new SQLiteBackend({
            path: TEST_DB,
            dimension: 8,
            instanceClass: 'lab_shared',
        });
        await backend.initialize();
        const rows = await seed(backend);
        const listed = await backend.listDocuments();
        expect(listed.map((d) => d.filename)).toEqual(['ours.md']);
        // Out-of-class and unclassified rows are NOT FOUND, indistinguishable
        // from absent — the same hidden-vs-nonexistent posture as memory.
        expect(await backend.getDocument(rows.theirs.id)).toBeNull();
        expect(await backend.getDocument(rows.legacy.id)).toBeNull();
        expect(await backend.getDocumentByFilename('theirs.md')).toBeNull();
        expect(await backend.getDocumentByFilepath('/nope')).toBeNull();
        const fts = await backend.searchFTS('seeding', 10);
        expect(fts.map((r) => r.documentId)).toEqual([rows.ours.id]);
        const vec = await backend.searchVector(VEC, 10, 0.0);
        expect(vec.map((r) => r.documentId)).toEqual([rows.ours.id]);
        const hybrid = await backend.hybridSearch('seeding', VEC, { limit: 10 });
        expect(hybrid.map((r) => r.documentId)).toEqual([rows.ours.id]);
    });
    it('chunk reads go through the same wall', async () => {
        backend = new SQLiteBackend({
            path: TEST_DB,
            dimension: 8,
            instanceClass: 'lab_shared',
        });
        await backend.initialize();
        const rows = await seed(backend);
        const theirChunks = await backend.getChunks(rows.theirs.id);
        expect(theirChunks).toEqual([]);
        const ourChunks = await backend.getChunks(rows.ours.id);
        expect(ourChunks.length).toBe(1);
        // A chunk id harvested out of band resolves only inside the class.
        expect(await backend.getChunk(ourChunks[0].id)).not.toBeNull();
        const expanded = await backend.expandContext(ourChunks[0].id, 'section');
        expect(expanded.original).toContain('shared');
    });
    it('a chunk id from another class expands to nothing', async () => {
        backend = new SQLiteBackend({ path: TEST_DB, dimension: 8 });
        await backend.initialize();
        const rows = await seed(backend);
        const theirChunk = (await backend.getChunks(rows.theirs.id))[0];
        await backend.close();
        backend = new SQLiteBackend({
            path: TEST_DB,
            dimension: 8,
            instanceClass: 'lab_shared',
        });
        await backend.initialize();
        expect(await backend.getChunk(theirChunk.id)).toBeNull();
        const expanded = await backend.expandContext(theirChunk.id, 'section');
        expect(expanded.expanded).toBe('');
        expect(expanded.original).toBe('');
    });
    it('dedup-by-hash is scoped within the class, never across it', async () => {
        // §7: identical content indexed by two classes is TWO rows — a
        // cross-class hash hit would both merge owners and leak "this file
        // already exists" across a boundary.
        backend = new SQLiteBackend({
            path: TEST_DB,
            dimension: 8,
            instanceClass: 'lab_shared',
        });
        await backend.initialize();
        const rows = await seed(backend);
        expect(await backend.getDocumentByHash('hash-theirs.md')).toBeNull();
        expect(await backend.getDocumentByHash('hash-ours.md')).not.toBeNull();
        void rows;
    });
    it('deletion cannot reach across the class either', async () => {
        backend = new SQLiteBackend({
            path: TEST_DB,
            dimension: 8,
            instanceClass: 'lab_shared',
        });
        await backend.initialize();
        const rows = await seed(backend);
        await backend.deleteDocument(rows.theirs.id); // silent no-op, as hidden
        await backend.close();
        backend = new SQLiteBackend({ path: TEST_DB, dimension: 8 });
        await backend.initialize();
        expect(await backend.getDocument(rows.theirs.id)).not.toBeNull();
    });
    it('reports how many rows it is refusing to serve', async () => {
        backend = new SQLiteBackend({
            path: TEST_DB,
            dimension: 8,
            instanceClass: 'lab_shared',
        });
        await backend.initialize();
        await seed(backend);
        // The count is the AUDIT answer ("is anything here outside my class?")
        // and the operator's re-index signal — never silent, never a census of
        // content (a number, not names).
        expect(await backend.outOfClassCount()).toBe(2);
    });
});
