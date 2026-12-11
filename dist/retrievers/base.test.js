import { describe, it, expect } from 'vitest';
import { BaseRetriever } from './base.js';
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
