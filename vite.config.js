import { copyFile, mkdir, readFile } from 'node:fs/promises';
import { dirname, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { defineConfig } from 'vite';
import { CAMPUS_MODELS } from './src/campusSceneAssets.js';
import { renderJournal } from './scripts/render-journal.mjs';

const root = fileURLToPath(new URL('.', import.meta.url));
const journal = resolve(root, 'docs/20261202-ribbon-journal.md');
const publicRoot = resolve(root, 'public');
const modelRoot = resolve(publicRoot, 'model');
const campusAsset = /^\/model\/[a-z0-9/-]+\.glb$/i;
const fixedAssets = [
    '_headers', 'fonts/wanted-sans.css', 'fonts/WantedSansVariable.woff2',
    'fonts/WantedSans-OFL.txt', 'journal/style.css',
];

function journalPlugin() {
    return {
        name: 'markdown-development-journal',
        buildStart() { this.addWatchFile(journal); },
        handleHotUpdate({ file, server }) {
            if (file !== journal) return;
            server.ws.send({ type: 'full-reload', path: '/journal/' });
            return [];
        },
        async transformIndexHtml(html, context) {
            if (context.filename !== resolve(root, 'journal/index.html')) return;
            return renderJournal(html, await readFile(journal, 'utf8'));
        },
    };
}

// Copy only files the active experience uses; the original public archive stays in Git.
function campusAssetsPlugin() {
    let outDir;
    return {
        name: 'campus-production-assets',
        apply: 'build',
        configResolved(config) { outDir = resolve(config.root, config.build.outDir); },
        async writeBundle() {
            const files = new Set(fixedAssets);
            for (const url of CAMPUS_MODELS) {
                if (!campusAsset.test(url)) throw new Error('Invalid campus model path: ' + url);
                const rel = url.slice(1);
                const path = resolve(publicRoot, rel);
                files.add(rel);
                const bytes = await readFile(path);
                if (bytes.toString('ascii', 0, 4) !== 'glTF') throw new Error('Invalid GLB: ' + rel);
                const data = JSON.parse(bytes.subarray(20, 20 + bytes.readUInt32LE(12)).toString('utf8'));
                for (const part of [...(data.buffers || []), ...(data.images || [])]) {
                    if (!part.uri || part.uri.startsWith('data:')) continue;
                    const target = fileURLToPath(new URL(part.uri, pathToFileURL(path)));
                    if (!target.startsWith(modelRoot + sep)) throw new Error('GLB references an asset outside public/model: ' + rel);
                    files.add(target.slice(publicRoot.length + 1));
                }
            }
            await Promise.all([...files].map(async (file) => {
                const dest = resolve(outDir, file);
                await mkdir(dirname(dest), { recursive: true });
                await copyFile(resolve(publicRoot, file), dest);
            }));
        },
    };
}

export default defineConfig({
    plugins: [journalPlugin(), campusAssetsPlugin()],
    build: { copyPublicDir: false, rollupOptions: { input: { scene: resolve(root, 'index.html'), journal: resolve(root, 'journal/index.html') } } },
});
