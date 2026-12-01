import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {assertJongnoVectorProvenance} from '../scripts/jongno-vector-provenance.mjs';

const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
function example(){
 const tile={id:'real-b',kind:'textured_building',sha256:hash('texture source')};
 const manifest={version:1,coordinateSystem:'gltf-y-up',chunks:[tile]};
 const source=Buffer.from(JSON.stringify(manifest));
 const probe={id:tile.id,sourceSha256:tile.sha256};
 const normalized={sourceManifestSha256:hash(source),tiles:[probe]};
 const exported={sourceManifestSha256:hash(source),files:[{...probe,sha256:hash('baked mesh')}]};
 return {tile,manifest,source,normalized,exported};
}
test('accepts an export intrinsically tied to each exact original and its manifest bytes',()=>{
 const {source,manifest,normalized,exported}=example();
 assert.doesNotThrow(()=>assertJongnoVectorProvenance(source,manifest,normalized,exported));
});
test('rejects a stale export after a replacement image preserves the tile ID',()=>{
 const {tile,manifest,normalized,exported}=example();
 tile.sha256=hash('new source with the same ID');
 const changed=Buffer.from(JSON.stringify(manifest));
 assert.throws(()=>assertJongnoVectorProvenance(changed,manifest,normalized,exported),/source manifest/i);
});
test('rejects stale per-tile source data even if the aggregate manifest stamp matches',()=>{
 const {source,manifest,normalized,exported}=example();
 exported.files[0].sourceSha256=hash('unrelated old source');
 assert.throws(()=>assertJongnoVectorProvenance(source,manifest,normalized,exported),/tile provenance/i);
});
