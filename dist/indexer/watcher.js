import { watch } from 'chokidar';
import { glob } from 'glob';
import { minimatch } from 'minimatch';
export class FileWatcher {
    pipeline;
    config;
    indexOptions;
    watcher = null;
    debounceTimers = new Map();
    constructor(pipeline, config, indexOptions) {
        this.pipeline = pipeline;
        this.config = config;
        this.indexOptions = indexOptions;
    }
    async start() {
        await this.scan();
        this.watcher = watch(this.config.paths, {
            ignored: /(^|[\/\\])\../,
            persistent: true,
            ignoreInitial: true,
        });
        this.watcher.on('add', (path) => this.handleChange(path));
        this.watcher.on('change', (path) => this.handleChange(path));
        // P4: a deleted file leaves the index. Not debounced — an editor's
        // atomic save (unlink + add) removes then re-indexes, which is the
        // correct net result in either interleaving — but any pending change
        // timer for the path is cancelled so it cannot re-index a ghost.
        this.watcher.on('unlink', (path) => this.handleUnlink(path));
        // Resolve only when the backend is actually delivering events: between
        // watch() and 'ready' the OS watcher is still warming up and a change
        // or unlink can be silently missed — the scan above covers the past,
        // this covers the gap between the scan and the first delivered event.
        await new Promise((resolve) => this.watcher.once('ready', resolve));
    }
    async scan() {
        for (const basePath of this.config.paths) {
            const pattern = this.config.glob || '**/*';
            const files = await glob(`${basePath}/${pattern}`);
            // Intentionally sequential: indexFile dedups per path, and the same
            // path indexed concurrently would race its own existence check. The
            // slow part (embeddings) is already batched per file.
            for (const file of files) {
                try {
                    await this.pipeline.indexFile(file, this.indexOptions);
                }
                catch (err) {
                    console.error(`Failed to index ${file}:`, err);
                }
            }
            // P4: files deleted while nothing watched would otherwise stay
            // searchable indefinitely — the unlink handler only hears live
            // deletions. Scoped to this root and this watcher's source label.
            try {
                await this.pipeline.reconcileRoot(basePath, new Set(files), this.indexOptions.source);
            }
            catch (err) {
                console.error(`Failed to reconcile ${basePath}:`, err);
            }
        }
    }
    shouldIndex(path) {
        const pattern = this.config.glob;
        if (!pattern || pattern === '**/*')
            return true;
        // Use matchBase so patterns like *.md match regardless of directory depth
        return minimatch(path, pattern, { matchBase: true });
    }
    handleChange(path) {
        if (!this.shouldIndex(path))
            return;
        const existing = this.debounceTimers.get(path);
        if (existing)
            clearTimeout(existing);
        const timer = setTimeout(async () => {
            this.debounceTimers.delete(path);
            try {
                await this.pipeline.indexFile(path, this.indexOptions);
            }
            catch (err) {
                console.error(`Failed to index ${path}:`, err);
            }
        }, this.config.debounceMs || 500);
        this.debounceTimers.set(path, timer);
    }
    handleUnlink(path) {
        if (!this.shouldIndex(path))
            return;
        const pending = this.debounceTimers.get(path);
        if (pending) {
            clearTimeout(pending);
            this.debounceTimers.delete(path);
        }
        this.pipeline.removeFile(path).catch((err) => {
            console.error(`Failed to remove ${path} from the index:`, err);
        });
    }
    stop() {
        this.watcher?.close();
        for (const timer of this.debounceTimers.values()) {
            clearTimeout(timer);
        }
        this.debounceTimers.clear();
    }
}
