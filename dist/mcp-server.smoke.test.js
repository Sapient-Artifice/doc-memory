import { describe, it, expect, afterEach } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import { mkdtempSync, readFileSync, statSync } from "node:fs";
const here = dirname(fileURLToPath(import.meta.url));
const serverPath = join(here, "..", "dist", "mcp-server.js"); // <root>/dist/mcp-server.js
describe("dist/mcp-server.js stdio entry", () => {
    let client;
    afterEach(async () => {
        await client?.close();
        client = undefined;
    });
    it("lists its five tools when launched from an unrelated cwd", async () => {
        const db = join(mkdtempSync(join(tmpdir(), "docmem-")), "index.db");
        const transport = new StdioClientTransport({
            command: process.execPath,
            args: [serverPath],
            cwd: tmpdir(), // NOT the package dir — proves the server self-resolves its deps
            env: { ...process.env, DOC_MEMORY_DB: db, DOC_MEMORY_WATCH: "" },
        });
        client = new Client({ name: "smoke", version: "0" }, { capabilities: {} });
        await client.connect(transport); // performs the MCP initialize handshake
        const { tools } = await client.listTools();
        expect(tools.map((t) => t.name).sort()).toEqual([
            "expand",
            "list",
            "navigate",
            "read",
            "search",
        ]);
    }, 30_000);
    it("the search TOOL serves only the declared class, end to end (P3)", async () => {
        // The whole P3 point, proven over stdio: the tool path goes through
        // the retriever with the instance's scope, so what an MCP client can
        // retrieve is exactly what the class wall serves — not one row more.
        const { SQLiteBackend } = await import("./storage/sqlite.js");
        const db = join(mkdtempSync(join(tmpdir(), "docmem-")), "index.db");
        const backend = new SQLiteBackend({ path: db, dimension: 384 });
        await backend.initialize();
        const seed = async (cls, text) => {
            const doc = await backend.saveDocument({
                source: "directory",
                filename: `${cls}.md`,
                contentHash: `hash-${cls}`,
                indexedAt: new Date(),
                metadata: { class: cls },
            });
            await backend.saveChunks(doc.id, [
                { chunkIndex: 0, content: text, embedding: Array(384).fill(0.1) },
            ]);
        };
        await seed("lab_shared", "calibration notes for the lab rig");
        await seed("private", "calibration notes kept private");
        await backend.close();
        const transport = new StdioClientTransport({
            command: process.execPath,
            args: [serverPath],
            cwd: tmpdir(),
            env: {
                ...process.env,
                DOC_MEMORY_DB: db,
                DOC_MEMORY_WATCH: "",
                DOC_MEMORY_CLASS: "lab_shared",
                DOC_MEMORY_PRINCIPAL_ID: "smoke",
            },
        });
        client = new Client({ name: "smoke", version: "0" }, { capabilities: {} });
        await client.connect(transport);
        const result = await client.callTool({
            name: "search",
            arguments: { query: "calibration notes" },
        });
        const text = result.content
            .map((c) => c.text)
            .join("\n");
        expect(text).toContain("lab_shared.md");
        expect(text).not.toContain("private.md");
        expect(text).not.toContain("kept private");
    }, 30_000);
    it("is shebang'd and executable", () => {
        expect(readFileSync(serverPath, "utf8").startsWith("#!/usr/bin/env node")).toBe(true);
        expect(statSync(serverPath).mode & 0o111).toBeTruthy();
    });
});
