// Read-only walk collision QA on actual staged GLBs and original terrain/roads.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {dirname,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {GLTFLoader} from 'three/addons/loaders/GLTFLoader.js';
import {MeshoptDecoder} from 'three/addons/libs/meshopt_decoder.module.js';
import {Group,Vector3} from 'three';
import {createJongnoWalk} from '../src/jongnoWalk.js';
import {triangleBlocks} from '../src/jongnoWalkGeometry.js';
import {vectorAssetURL} from '../src/jongnoVectorAssetPath.js';

const local=resolve(dirname(fileURLToPath(import.meta.url)),'../public');
const arg=process.argv[2];
if(!arg)throw Error('Usage: node scripts/verify-jongno-vector-walk.mjs STAGED_DIR');
const staged=resolve(arg);
const manifest=JSON.parse(await readFile(resolve(staged,'model/jongno-vworld/manifest.json')));
const id='real-B_4_149_283_7083c9a5ef';
const building=manifest.chunks.find(x=>x.id===id&&x.kind==='building_vector');
const ground=manifest.chunks.find(x=>x.kind==='district_terrain'&&!x.hidden);
assert.ok(building&&ground);
const x0=65,z0=31,inset=28;
const roads=manifest.chunks.filter(c=>c.kind==='roads'&&!c.hidden&&c.bounds.min[0]<=x0+inset&&c.bounds.max[0]>=x0-inset&&c.bounds.min[2]<=z0+inset&&c.bounds.max[2]>=z0-inset);
assert.ok(roads.length);
const loader=new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
const group=new Group();
let buildingRoot;
for(const c of [ground,...roads,building]){
    if(c===building)assert.equal(c.url,vectorAssetURL(id,c.sha256));
    else if(!/^\/model\/jongno-vworld\/[a-z0-9_-]+\.glb$/.test(c.url))throw Error('Unexpected original model path');
    const buf=await readFile(resolve(c===building?staged:local,c.url.slice(1)));
    assert.equal(createHash('sha256').update(buf).digest('hex'),c.sha256);
    const {scene}=await loader.parseAsync(buf.buffer.slice(buf.byteOffset,buf.byteOffset+buf.byteLength),'file:///');
    scene.userData.jongnoKind=c.kind;
    scene.userData.jongnoBounds=c.bounds;
    group.add(scene);
    if(c===building)buildingRoot=scene;
}
const bounds=()=>manifest.boundaryRings, get=()=>group;
function measure(withBuilding){
    buildingRoot.visible=withBuilding;
    const walk=createJongnoWalk(get,bounds);
    let frames=0,ready=false;
    const t=performance.now();
    do { ready=walk.update(x0,z0);frames++; } while(!ready&&frames<300);
    assert.ok(ready,'Collision index must settle before any coordinate check');
    return {walk,frames,cpuMs:Math.round((performance.now()-t)*10)/10};
}
const actual=[];
buildingRoot.updateWorldMatrix(true,true);
buildingRoot.traverse(o=>{
    const p=o.isMesh&&o.geometry.getAttribute('position'), indices=o.geometry?.index;
    if(!p)return;
    const v=new Vector3();
    for(let i=0,n=indices?.count??p.count;i+2<n;i+=3){
        actual.push([i,i+1,i+2].map(j=>v.fromBufferAttribute(p,indices?.getX(j)??j).applyMatrix4(o.matrixWorld).toArray()));
    }
});
const beforeIndex=measure(false), afterIndex=measure(true);
const prior=beforeIndex.walk, fixed=afterIndex.walk;
let blocked,open,evaluated=0,collisions=0;
for(let x=40.5;x<=89.5;x+=.8)for(let z=18.5;z<=43.75;z+=.8){
    const y=fixed.height(x,z);
    if(y===null)continue;
    // Sample the old state without indexing the vector root, then reshow it
    // before evaluating the corrected state. Index construction is identical.
    buildingRoot.visible=false;
    const a=prior.step(x,z,y);
    buildingRoot.visible=true;
    const b=fixed.step(x,z,y);
    evaluated++;
    if(a!==null&&b===null){
        collisions++;
        if(!blocked&&actual.some(t=>triangleBlocks(t,x,z,y)))blocked={x,z,y,prior:a,fixed:b,confirmedWorldTriangle:true};
    }
    else if(a!==null&&b!==null)open??={x,z,y,prior:a,fixed:b};
}
assert.ok(blocked&&open);
buildingRoot.removeFromParent();
fixed.update(x0,z0,250000,2000);
assert.equal(fixed.step(blocked.x,blocked.z,blocked.y),blocked.y);
const effort={beforeFrames:beforeIndex.frames,afterFrames:afterIndex.frames,beforeCpuMs:beforeIndex.cpuMs,afterCpuMs:afterIndex.cpuMs,
    includesDisplayTiming:false};
console.log(JSON.stringify({building:id,terrain:ground.id,roads:roads.map(x=>x.id),effort,evaluated,collisionChecksChanged:collisions,blocked,open,obstructionReleased:true},null,2));
