import { describe, it, expect } from 'vitest';
import { CANONICAL, declaredLocality, urlClass, egressViolations, } from './locality.js';
describe('declaredLocality', () => {
    it('defaults to remote — the narrowest view — when unset', () => {
        expect(declaredLocality({})).toBe('remote');
        expect(declaredLocality({ DOC_MEMORY_LOCALITY: '' })).toBe('remote');
    });
    it.each(CANONICAL)('accepts %s verbatim', (value) => {
        expect(declaredLocality({ DOC_MEMORY_LOCALITY: value })).toBe(value);
    });
    it('refuses an unknown spelling, naming all three', () => {
        expect(() => declaredLocality({ DOC_MEMORY_LOCALITY: 'wan' })).toThrow(/device.*lan.*remote/s);
    });
});
describe('urlClass', () => {
    it.each([
        ['http://127.0.0.1:8001', 'loopback'],
        ['http://localhost:8001/embed', 'loopback'],
        ['http://[::1]:9000', 'loopback'],
        ['http://10.1.0.218:5051', 'lan'],
        ['http://192.168.1.40:8001', 'lan'],
        ['http://172.16.0.9', 'lan'],
        ['http://172.31.255.1', 'lan'],
        ['http://kelvin.local:8001', 'lan'],
        ['http://[fd00::1]:8001', 'lan'],
        ['https://abc.supabase.co', 'remote'],
        ['https://api.example.com/embed', 'remote'],
        // 172.32.x is NOT RFC1918 — the /12 boundary matters.
        ['http://172.32.0.1', 'remote'],
    ])('%s is %s', (url, cls) => {
        expect(urlClass(url)).toBe(cls);
    });
    it('classifies the unparseable as remote — the farthest egress, so a', () => {
        // garbage URL is REFUSED for a constrained instance, never waved past.
        expect(urlClass('not a url')).toBe('remote');
        expect(urlClass('')).toBe('remote');
    });
    it('is not fooled by tailnet CGNAT addresses', () => {
        // 100.64.0.0/10 is shared address space, not RFC1918: a tailnet peer is
        // NOT this machine's LAN in the locality sense (the mage routing spec's
        // live evidence: ts.net reads remote to an RFC1918 detector).
        expect(urlClass('http://100.68.2.91:8787')).toBe('remote');
    });
});
describe('egressViolations', () => {
    const PYTHON_CLOUD = { PYTHON_SERVICE_URL: 'https://embed.example.com' };
    const PYTHON_LAN = { PYTHON_SERVICE_URL: 'http://192.168.1.40:8001' };
    const PYTHON_LOOP = { PYTHON_SERVICE_URL: 'http://127.0.0.1:8001' };
    const SUPA_CLOUD = {
        DOC_MEMORY_STORAGE: 'supabase',
        SUPABASE_URL: 'https://abc.supabase.co',
        SUPABASE_SERVICE_ROLE_KEY: 'k',
    };
    const SUPA_LAN = {
        DOC_MEMORY_STORAGE: 'postgres',
        SUPABASE_URL: 'http://10.0.0.5:54321',
        SUPABASE_SERVICE_ROLE_KEY: 'k',
    };
    it('a remote instance refuses nothing', () => {
        expect(egressViolations('remote', { ...PYTHON_CLOUD, ...SUPA_CLOUD })).toEqual([]);
    });
    it('a device instance refuses every non-loopback destination', () => {
        const violations = egressViolations('device', { ...PYTHON_LAN, ...SUPA_LAN });
        expect(violations).toHaveLength(2);
        expect(violations.join('\n')).toMatch(/PYTHON_SERVICE_URL/);
        expect(violations.join('\n')).toMatch(/SUPABASE_URL/);
        expect(egressViolations('device', PYTHON_LOOP)).toEqual([]);
    });
    it('a lan instance accepts loopback and lan, refuses remote', () => {
        expect(egressViolations('lan', { ...PYTHON_LAN, ...SUPA_LAN })).toEqual([]);
        expect(egressViolations('lan', PYTHON_LOOP)).toEqual([]);
        const violations = egressViolations('lan', { ...PYTHON_CLOUD, ...SUPA_CLOUD });
        expect(violations).toHaveLength(2);
    });
    it('a self-hosted backend on the lan is a lan destination, not a vendor name', () => {
        // The integration doc's P1 bullet said "refuse a Supabase backend";
        // classifying the URL is stricter where it matters (a cloud project is
        // remote egress) and keeps the self-hosted path open — the direction
        // ADR-008 chose for the room. The backend NAME proves nothing about
        // where bytes go; the URL is what does.
        expect(egressViolations('lan', SUPA_LAN)).toEqual([]);
        expect(egressViolations('device', SUPA_LAN)).toHaveLength(1);
    });
    it('each violation names the variable, its class, and the declared locality', () => {
        const [v] = egressViolations('device', PYTHON_LAN);
        expect(v).toMatch(/PYTHON_SERVICE_URL/);
        expect(v).toMatch(/lan/);
        expect(v).toMatch(/device/);
    });
    it('ignores an unset python url and sqlite storage', () => {
        expect(egressViolations('device', {})).toEqual([]);
        expect(egressViolations('device', { DOC_MEMORY_STORAGE: 'sqlite' })).toEqual([]);
    });
});
