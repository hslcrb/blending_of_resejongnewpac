import { readFile } from 'node:fs/promises';
import { stat } from 'node:fs/promises';
import assert from 'node:assert/strict';
import test from 'node:test';
import { CAMPUS_MODELS, CAMPUS_FOCUS } from '../src/campusSceneAssets.js';

const root = new URL('../', import.meta.url);
test('the fixed campus includes every authored detail, without external URLs or duplicate assets', async () => {
    const manifest = JSON.parse(await readFile(new URL('public/model/streaming-manifest.json', root), 'utf8'));
    const files = [manifest.core, ...manifest.chunks];
    assert.deepEqual(CAMPUS_MODELS, files.map(file => file.url));
    assert.deepEqual(CAMPUS_FOCUS, manifest.focusBounds);
    assert.equal(new Set(CAMPUS_MODELS).size, CAMPUS_MODELS.length);
    for (const file of files) {
        assert.match(file.url, /^\/model\/[a-z0-9/-]+\.glb$/i);
        assert.equal((await stat(new URL('public' + file.url, root))).size, file.bytes);
        const glb = await readFile(new URL('public' + file.url, root));
        const metadata = JSON.parse(glb.subarray(20, 20 + glb.readUInt32LE(12)).toString('utf8'));
        for (const source of [...(metadata.buffers || []), ...(metadata.images || [])]) {
            if (!source.uri || source.uri.startsWith('data:')) continue;
            const target = new URL(source.uri, new URL('public' + file.url, root));
            assert.ok(target.href.startsWith(new URL('public/model/', root).href));
            assert.ok((await stat(target)).isFile(), source.uri);
        }
    }
});

test('the runtime does not initialize maps, switch distance chunks or load census and road layers', async () => {
    const source = await readFile(new URL('src/main.jsx', root), 'utf8');
    assert.doesNotMatch(source, /createBasemapLayer|createCityLayer|createGeographyLayer|createNationalMapRenderer|createNationalRoadSource|createSpatialModelStreamer|distanceToPoint|cameraNearPlane/);
    assert.match(source, /CAMPUS_MODELS\.slice\(index, index \+ 4\)/);
    assert.match(source, /model\.add\(asset\.root\)/);
    assert.match(source, /WASD/);
});
