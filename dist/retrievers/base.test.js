import { describe, it, expect, vi } from 'vitest';
import { BaseRetriever } from './base.js';
const embeddings = { dimension: 3, generate: vi.fn(async () => [0.1, 0.2, 0.3]), generateBatch: vi.fn() };
const storage = {
    hybridSearch: vi.fn(async () => [
        { documentId: 'd', filename: 'f', content: 'c', chunkIndex: 0, score: 1, sources: { fts: 1 } },
    ]),
};
describe('BaseRetriever', () => {
    it('generates an embedding then delegates to storage.hybridSearch with mapped options', async () => {
        const r = new BaseRetriever(embeddings, storage);
        const out = await r.search({ query: 'q', limit: 7, recencyWeight: 0.5, recencyHalfLifeDays: 30 });
        expect(embeddings.generate).toHaveBeenCalledWith('q');
        expect(storage.hybridSearch).toHaveBeenCalledWith('q', [0.1, 0.2, 0.3], {
            limit: 7,
            source: undefined,
            scope: undefined,
            recencyWeight: 0.5,
            recencyHalfLife: 30,
        });
        expect(out[0].chunkIndex).toBe(0);
    });
});
function mockEmbeddings() {
    return {
        dimension: 4,
        generate: async () => [0.1, 0.1, 0.1, 0.1],
        generateBatch: async (texts) => texts.map(() => [0.1, 0.1, 0.1, 0.1]),
    };
}
describe('BaseRetriever and the scope contract (P3)', () => {
    it('forwards the scope to storage instead of dropping it', async () => {
        // The P3 defect in one assertion: an enforcing storage layer is useless
        // if the default retriever silently strips the scope on the way there —
        // library callers would be covered and every MCP client missed.
        let seen;
        const storage = {
            hybridSearch: async (_q, _e, options) => {
                seen = options;
                return [];
            },
        };
        const retriever = new BaseRetriever(mockEmbeddings(), storage);
        await retriever.search({
            query: 'q',
            limit: 5,
            source: 'directory',
            scope: { class: 'lab_shared', principal: 'kmertens', projectId: 'x' },
        });
        expect(seen?.scope).toEqual({
            class: 'lab_shared',
            principal: 'kmertens',
            projectId: 'x', // extra keys stay opaque, and they still ARRIVE
        });
        expect(seen?.source).toBe('directory');
        expect(seen?.limit).toBe(5);
    });
});
