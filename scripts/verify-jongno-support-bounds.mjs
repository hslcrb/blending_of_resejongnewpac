// Read-only checks for real support triangles extending outside published bounds.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {dirname,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {Group} from 'three';
import {GLTFLoader} from 'three/addons/loaders/GLTFLoader.js';
import {MeshoptDecoder} from 'three/addons/libs/meshopt_decoder.module.js';
import {createJongnoWalk} from '../src/jongnoWalk.js';

const fixtures=[
    ['vw-roads-0022',152,3021.88,-18.054054054054056,-18],
    ['vw-roads-0026',-75.94,3133.88,-22.27611111111111,-22],
    ['vw-roads-0012',2345.88,-899.82,67.77416149068323,68],
    ['vw-roads-0012',2346,-899.82,67.76298136645963,68],
];
const directory=resolve(dirname(fileURLToPath(import.meta.url)),'../public');
const manifest=JSON.parse(await readFile(resolve(directory,'model/jongno-vworld/manifest.json')));
const support=new Set(['terrain','district_terrain','reference_surface','road','roads','water']);
const contains=(bounds,x,z)=>!bounds||(x>=bounds.min[0]&&x<=bounds.max[0]&&z>=bounds.min[2]&&z<=bounds.max[2]);
const group=new Group(), roots=new Map(), results=[];
const loader=new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
for(const row of manifest.chunks.filter(row=>!row.hidden&&support.has(row.kind))){
    assert.match(row.url,/^\/model\/jongno-vworld\/[a-z0-9_-]+\.glb$/);
    const bytes=await readFile(resolve(directory,row.url.slice(1)));
    assert.equal(bytes.length,row.bytes,row.id);
    assert.equal(createHash('sha256').update(bytes).digest('hex'),row.sha256,row.id);
    const {scene}=await loader.parseAsync(bytes.buffer.slice(bytes.byteOffset,bytes.byteOffset+bytes.byteLength),'file:///');
    scene.userData.jongnoKind=row.kind;
    scene.userData.jongnoBounds=row.bounds;
    group.add(scene);
    roots.set(row.id,scene);
}

function ready(walk,x,z){
    for(let i=0;i<512;i++)if(walk.update(x,z))return;
    throw Error('Support index did not settle');
}
function checkHeight(value,expected,description){
    assert.ok(Number.isFinite(value)&&Math.abs(value-expected)<1e-6,description+': '+value);
}

for(const [id,x,z,oldHeight,roadHeight] of fixtures){
    const road=roots.get(id);
    assert.ok(road&&!contains(road.userData.jongnoBounds,x,z),id+' must be beyond its published bounds');
    const walk=createJongnoWalk(()=>group,()=>manifest.boundaryRings);
    ready(walk,x,z);
    const fullSupport=walk.height(x,z);
    const clipped=group.children.filter(obj=>!contains(obj.userData.jongnoBounds,x,z));
    for(const obj of clipped)obj.visible=false;
    const fullMetadataClipped=walk.height(x,z);
    for(const obj of clipped)obj.visible=true;
    // Other real road tiles can independently cover the same point. Isolate
    // the named patch against the real ground/water for the fixture assertion.
    const otherRoads=group.children.filter(obj=>obj!==road&&['road','roads'].includes(obj.userData.jongnoKind));
    for(const obj of otherRoads)obj.visible=false;
    const corrected=walk.height(x,z);
    // Reproduce the old query's final clip by hiding out-of-box support just
    // for this sample, without changing tile selection or the built indices.
    for(const obj of clipped)obj.visible=false;
    const metadataClipped=walk.height(x,z);
    for(const obj of clipped)obj.visible=true;
    for(const obj of group.children)obj.visible=obj===road;
    const roadOnly=walk.height(x,z);
    for(const obj of group.children)obj.visible=true;
    checkHeight(metadataClipped,oldHeight,'metadata-clipped baseline');
    checkHeight(roadOnly,roadHeight,'decoded support from '+id);
    checkHeight(corrected,roadOnly,'full walk support uses decoded road');
    results.push({id,x,z,metadataClipped,corrected,roadOnly,fullMetadataClipped,fullSupport});
}
console.log(JSON.stringify({verifiedSourceGLBs:roots.size,results},null,2));
