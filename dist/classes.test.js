import { describe, it, expect } from 'vitest';
import { declaredClass, provenanceFromEnv, assertClassEnforceable, } from './classes.js';
describe('declaredClass', () => {
    it('is undefined when unset — no class, no promise, no filter', () => {
        expect(declaredClass({})).toBeUndefined();
        expect(declaredClass({ DOC_MEMORY_CLASS: '' })).toBeUndefined();
    });
    it('accepts the memory class-id shape', () => {
        expect(declaredClass({ DOC_MEMORY_CLASS: 'lab_shared' })).toBe('lab_shared');
        expect(declaredClass({ DOC_MEMORY_CLASS: 'private' })).toBe('private');
    });
    it('refuses anything outside the shared class-id charset', () => {
        // The same constraint as mage-memory's visibility_classes CHECK: these
        // ids travel between the two systems, so they obey one grammar.
        for (const bad of ['Lab', 'lab-shared', '1lab', 'a'.repeat(65), 'a b']) {
            expect(() => declaredClass({ DOC_MEMORY_CLASS: bad })).toThrow(/class/);
        }
    });
});
describe('provenanceFromEnv', () => {
    it('records class, owner principal and device when given', () => {
        expect(provenanceFromEnv({
            DOC_MEMORY_CLASS: 'lab_shared',
            DOC_MEMORY_PRINCIPAL_ID: 'kmertens',
            DOC_MEMORY_DEVICE: 'kelvin',
        })).toEqual({
            class: 'lab_shared',
            ownerPrincipalId: 'kmertens',
            device: 'kelvin',
        });
    });
    it('omits absent fields rather than inventing them', () => {
        expect(provenanceFromEnv({ DOC_MEMORY_CLASS: 'private' })).toEqual({
            class: 'private',
        });
        expect(provenanceFromEnv({})).toEqual({});
    });
});
describe('assertClassEnforceable', () => {
    it('passes sqlite with or without a class, and postgres without one', () => {
        expect(() => assertClassEnforceable('sqlite', 'lab_shared')).not.toThrow();
        expect(() => assertClassEnforceable('sqlite', undefined)).not.toThrow();
        expect(() => assertClassEnforceable('postgres', undefined)).not.toThrow();
    });
    it('refuses a declared class on a backend that cannot enforce it', () => {
        // Serving UNFILTERED while a class is declared would be the worst
        // combination: the declaration reads as a promise the backend is not
        // keeping. Refuse until the postgres path grows the same wall.
        expect(() => assertClassEnforceable('postgres', 'lab_shared')).toThrow(/postgres/i);
        expect(() => assertClassEnforceable('supabase', 'lab_shared')).toThrow();
    });
});
