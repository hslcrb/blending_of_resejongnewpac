// Decode original support GLBs locally and inventory triangles with usable XZ projection.
import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {dirname,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {Box3,Vector3} from 'three';
import {GLTFLoader} from 'three/addons/loaders/GLTFLoader.js';
import {MeshoptDecoder} from 'three/addons/libs/meshopt_decoder.module.js';
import {hasProjectedWalkHeight} from '../src/jongnoWalkGeometry.js';

const publicDir=resolve(dirname(fileURLToPath(import.meta.url)),'../public');
const model=JSON.parse(await readFile(resolve(publicDir,'model/jongno-vworld/manifest.json')));
const supported=new Set(['road','roads','district_terrain','terrain','water']);
const catalog=model.chunks.filter(c=>!c.hidden&&supported.has(c.kind));
if(!catalog.length)throw Error('No published support assets');
const loader=new GLTFLoader().setMeshoptDecoder(MeshoptDecoder), records=[];
for(const c of catalog){
    if(!/^\/model\/jongno-vworld\/[A-Za-z0-9_-]+\.glb$/.test(c.url))throw Error('Unexpected local asset path');
    const buffer=await readFile(resolve(publicDir,c.url.slice(1))), sha256=createHash('sha256').update(buffer).digest('hex');
    if(sha256!==c.sha256||buffer.length!==c.bytes)throw Error('Local support SHA mismatch: '+c.id);
    const {scene}=await loader.parseAsync(buffer.buffer.slice(buffer.byteOffset,buffer.byteOffset+buffer.byteLength),'file:///');
    const box=new Box3().setFromObject(scene,true), bounds={min:box.min.toArray(),max:box.max.toArray()};
    if(![...bounds.min,...bounds.max].every(Number.isFinite))throw Error('Non-finite decoded bounds');
    const outside=[0,1,2].map(i=>Math.max(0,c.bounds.min[i]-bounds.min[i],bounds.max[i]-c.bounds.max[i]));
    let triangles=0,usable=0;
    scene.updateWorldMatrix(true,true);
    const point=new Vector3();
    scene.traverse(node=>{
        if(!node.isMesh)return;
        const positions=node.geometry.getAttribute('position'), index=node.geometry.index;
        const n=index?.count??positions.count;
        if(n%3)throw Error('Malformed indices: '+c.id);
        for(let k=0;k<n;k+=3){
            const t=[k,k+1,k+2].map(i=>{
                const v=index?.getX(i)??i;
                if(v<0||v>=positions.count)throw Error('Index beyond vertices: '+c.id);
                return point.fromBufferAttribute(positions,v).applyMatrix4(node.matrixWorld).toArray();
            });
            if(t.some(p=>p.some(v=>!Number.isFinite(v))))throw Error('Non-finite decoded triangle');
            triangles++;
            if(hasProjectedWalkHeight(t))usable++;
        }
    });
    if(!triangles||!usable)throw Error('Empty usable support: '+c.id);
    records.push({id:c.id,kind:c.kind,sha256,triangles,usable,excludedFromHeight:triangles-usable,maxOutsideManifestM:outside});
}
const summary={};
for(const x of records){
    const row=summary[x.kind]??={tiles:0,triangles:0,usable:0,excludedFromHeight:0,largestOutsideManifestM:[0,0,0]};
    row.tiles++;
    for(const k of ['triangles','usable','excludedFromHeight'])row[k]+=x[k];
    x.maxOutsideManifestM.forEach((v,i)=>row.largestOutsideManifestM[i]=Math.max(row.largestOutsideManifestM[i],v));
}
console.log(JSON.stringify({summary,records},null,2));
