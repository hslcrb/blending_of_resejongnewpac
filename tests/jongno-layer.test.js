import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import * as THREE from 'three';
import {createJongnoLayer,validateJongnoManifest} from '../src/jongnoLayer.js';

const chunk=(id,kind='buildings',x=0)=>({id,kind,url:`/model/jongno-vworld/${id}.glb`,bounds:{min:[x,0,0],max:[x+10,10,10]},bytes:100});
const manifest=chunks=>({version:1,coordinateSystem:'gltf-y-up',chunks});
const tick=()=>new Promise(resolve=>setImmediate(resolve));
async function waitUntil(predicate){
    const end=performance.now()+1000;
    while(!predicate()&&performance.now()<end)await new Promise(resolve=>setTimeout(resolve,2));
    assert.ok(predicate(),'stream did not settle before its test deadline');
}
const tileMesh=()=>{
    const root=new THREE.Group();
    const geometry=new THREE.BufferGeometry();
    geometry.setAttribute('position',new THREE.Float32BufferAttribute([0,0,0,1,0,0,0,1,0],3));
    root.add(new THREE.Mesh(geometry,new THREE.MeshStandardMaterial()));
    return root;
};

test('published Blender export meets browser coordinate and bounds contract',async()=>{
    const data=JSON.parse(await readFile(new URL('../public/model/jongno-vworld/manifest.json',import.meta.url)));
    assert.equal(validateJongnoManifest(data),data);
    assert.ok(data.chunks.some(c=>c.kind==='district_terrain'));
});

test('reject invalid bounds, duplicate IDs and outside model paths',()=>{
    for(const chunks of [[chunk('a'),chunk('a')],[{...chunk('a'),url:'https://example.test/a.glb'}],[{...chunk('a'),bounds:{min:[0,0,NaN],max:[1,1,1]}}]])
        assert.throws(()=>validateJongnoManifest(manifest(chunks)));
});

test('stream terrain first, cap concurrency at six, and dispose all resources',async()=>{
    const originalFetch=globalThis.fetch;
    const scene=new THREE.Scene(),camera=new THREE.PerspectiveCamera();
    const started=[],resolvers=[];
    globalThis.fetch=async()=>({ok:true,json:async()=>manifest([chunk('far','buildings',1000),chunk('near'),chunk('road','roads',20),chunk('terrain','district_terrain',3000),chunk('east','buildings',200),chunk('west','buildings',400),chunk('north','buildings',600)])});
    const stream=createJongnoLayer({scene,camera,loadGltf:url=>{started.push(url);return new Promise(resolve=>resolvers.push(resolve));}});
    try{
        stream.update(0);await tick();
        assert.equal(started.length,6);
        assert.match(started[0],/terrain\.glb$/);
        resolvers.shift()({scene:new THREE.Group()});await tick();
        assert.equal(started.length,7);
        while(resolvers.length)resolvers.shift()({scene:new THREE.Group()});
        await tick();
        assert.equal(stream.group.userData.loadedChunks,7);
        stream.dispose();
        assert.equal(scene.children.length,0);
    }finally{stream.dispose();globalThis.fetch=originalFetch;}
});

test('coarse coverage stays until every real tile loads and returns when a tile unloads',async()=>{
    const originalFetch=globalThis.fetch,scene=new THREE.Scene(),camera=new THREE.PerspectiveCamera();
    const a=chunk('real-a','textured_building'),b=chunk('real-b','textured_building',100);
    const fallback={...chunk('fallback','covered_buildings_fallback'),fallbackFor:['real-a','real-b']};
    globalThis.fetch=async()=>({ok:true,json:async()=>manifest([fallback,a,b])});
    const actualResolvers=new Map(),objects=new Map();
    const stream=createJongnoLayer({scene,camera,loadGltf:async url=>{
        const root=url.includes('real-')?tileMesh():new THREE.Group();objects.set(url,root);
        if(url.includes('real-'))await new Promise(resolve=>actualResolvers.set(url,resolve));
        return {scene:root};
    }});
    try{
        stream.update(0);await tick();
        const coarse=objects.get(fallback.url);
        assert.equal(coarse.visible,true);
        actualResolvers.get(a.url)();await waitUntil(()=>stream.group.userData.loadedVectorTiles===1);
        assert.equal(coarse.visible,true,'one tile must not hide multi-tile fallback');
        actualResolvers.get(b.url)();await waitUntil(()=>stream.group.userData.loadedVectorTiles===2);
        assert.equal(coarse.visible,false);
        assert.equal(stream.group.userData.loadedVectorTiles,2);
        assert.equal(stream.group.userData.vectorOutputFaces,2);
        assert.equal(objects.get(a.url).children[0].material.vertexColors,true);
        camera.position.set(3000,2000,3000);stream.update(1000);await tick();
        assert.equal(coarse.visible,true);
        assert.equal(stream.group.userData.loadedActualTiles,0);
    }finally{stream.dispose();globalThis.fetch=originalFetch;}
});

test('actual tile residency is capped and far tiles never fetch',async()=>{
    const originalFetch=globalThis.fetch,scene=new THREE.Scene(),camera=new THREE.PerspectiveCamera(),requests=[];
    const chunks=[chunk('terrain','district_terrain'),...Array.from({length:8},(_,i)=>chunk(`real-${i}`,'textured_building',i*100)),chunk('real-far','textured_building',5000)];
    globalThis.fetch=async()=>({ok:true,json:async()=>manifest(chunks)});
    const stream=createJongnoLayer({scene,camera,maxActualTiles:2,loadGltf:async url=>{requests.push(url);return {scene:url.includes('real-')?tileMesh():new THREE.Group()};}});
    try{
        stream.update(0);await tick();await tick();
        assert.equal(stream.group.userData.loadedActualTiles,2);
        assert.equal(requests.some(url=>url.includes('real-far')),false);
        camera.position.x=700;stream.update(1000);await tick();await tick();
        assert.equal(stream.group.userData.loadedActualTiles,2);
        assert.ok(requests.some(url=>url.endsWith('/real-7.glb')));
        assert.equal(requests.some(url=>url.includes('real-far')),false);
    }finally{stream.dispose();globalThis.fetch=originalFetch;}
});

test('hysteresis keeps a recently needed real tile briefly outside load distance',async()=>{
    const originalFetch=globalThis.fetch,scene=new THREE.Scene(),camera=new THREE.PerspectiveCamera();
    globalThis.fetch=async()=>({ok:true,json:async()=>manifest([chunk('terrain','district_terrain'),chunk('real','textured_building')])});
    const stream=createJongnoLayer({scene,camera,loadGltf:async url=>({scene:url.includes('/real.')?tileMesh():new THREE.Group()})});
    try{
        stream.update(0);await tick();await tick();
        camera.position.x=1000;stream.update(1000);await tick();
        assert.equal(stream.group.userData.loadedActualTiles,1);
        stream.update(17000);await tick();
        assert.equal(stream.group.userData.loadedActualTiles,0);
    }finally{stream.dispose();globalThis.fetch=originalFetch;}
});

test('a failed vector conversion keeps coarse coverage and never mounts the photo tile',async()=>{
    const originalFetch=globalThis.fetch,scene=new THREE.Scene(),camera=new THREE.PerspectiveCamera();
    const photo=chunk('real-vector-fail','textured_building');
    const fallback={...chunk('fallback','covered_buildings_fallback'),fallbackFor:[photo.id]};
    globalThis.fetch=async()=>({ok:true,json:async()=>manifest([fallback,photo])});
    const roots=new Map();
    const stream=createJongnoLayer({scene,camera,loadGltf:async url=>{
        const root=new THREE.Group();roots.set(url,root);return {scene:root};
    }});
    try{
        stream.update(0);await tick();await tick();
        assert.equal(stream.group.userData.vectorFailedTiles,1);
        assert.equal(stream.group.userData.loadedVectorTiles,0);
        assert.equal(roots.get(fallback.url).visible,true);
        assert.equal(roots.get(photo.url).parent,null);
    }finally{stream.dispose();globalThis.fetch=originalFetch;}
});

test('pre-baked vector GLBs stream as actual detail without a second photo conversion',async()=>{
    const originalFetch=globalThis.fetch,scene=new THREE.Scene(),camera=new THREE.PerspectiveCamera();
    const hash='a'.repeat(64);
    const baked={...chunk('real-vector','building_vector'),sha256:hash,url:'/model/jongno-vector/real-vector--'+hash+'.glb'};
    const fallback={...chunk('fallback','covered_buildings_fallback'),fallbackFor:[baked.id]};
    globalThis.fetch=async()=>({ok:true,json:async()=>manifest([fallback,baked])});
    const nodes=new Map();
    const stream=createJongnoLayer({scene,camera,loadGltf:async url=>{
        const root=tileMesh();nodes.set(url,root);
        const mesh=root.children[0];
        mesh.material.vertexColors=true;
        mesh.geometry.setAttribute('color',new THREE.Float32BufferAttribute([1,1,1,1,1,1,1,1,1],3));
        root.userData.existingGeometry=mesh.geometry;
        return {scene:root};
    }});
    try{
        stream.update(0);await tick();await tick();
        assert.equal(stream.group.userData.loadedVectorTiles,1);
        assert.equal(stream.group.userData.vectorOutputFaces,1);
        assert.equal(nodes.get(fallback.url).visible,false);
        const root=nodes.get(baked.url);
        assert.equal(root.children[0].geometry,root.userData.existingGeometry);
    }finally{stream.dispose();globalThis.fetch=originalFetch;}
});

test('a city-size pending queue scores each chunk once per camera selection',async()=>{
    const originalFetch=globalThis.fetch,scene=new THREE.Scene(),camera=new THREE.PerspectiveCamera();
    let distanceReads=0;
    Object.defineProperty(camera.position,'x',{configurable:true,get(){distanceReads++;return 0;}});
    const chunks=Array.from({length:160},(_,i)=>chunk('fallback-'+i,'covered_buildings_fallback',i*7));
    globalThis.fetch=async()=>({ok:true,json:async()=>manifest(chunks)});
    const stream=createJongnoLayer({scene,camera,loadGltf:async()=>({scene:new THREE.Group()})});
    try{
        stream.update(0);
        await tick();await tick();
        assert.equal(stream.group.userData.loadedChunks,chunks.length);
        assert.ok(distanceReads<=chunks.length*2, 'excess camera distance calculations: '+distanceReads);
    }finally{stream.dispose();globalThis.fetch=originalFetch;}
});

test('near geometry is requested before the remote coarse backlog without dropping that backlog',async()=>{
    const originalFetch=globalThis.fetch, scene=new THREE.Scene(), camera=new THREE.PerspectiveCamera();
    const terrain=chunk('terrain','district_terrain',5000),near=chunk('near-real','textured_building',30);
    const closerCoarse={...chunk('near-coarse','covered_buildings_fallback',22),fallbackFor:[near.id]};
    const farCoarse=Array.from({length:12},(_,i)=>chunk('far-'+i,'covered_buildings_fallback',340+i*11));
    globalThis.fetch=async()=>({ok:true,json:async()=>manifest([terrain,near,closerCoarse,...farCoarse])});
    const order=[];
    const stream=createJongnoLayer({scene,camera,loadGltf:async url=>{
        order.push(url);
        return {scene:url===near.url?tileMesh():new THREE.Group()};
    }});
    try{
        stream.update(0);await waitUntil(()=>stream.group.userData.loadedChunks===15);
        assert.equal(order[0],terrain.url);
        assert.ok(order.indexOf(closerCoarse.url)<order.indexOf(near.url));
        assert.ok(order.indexOf(near.url)<order.indexOf(farCoarse[0].url));
        assert.ok(farCoarse.every(c=>order.includes(c.url)));
    }finally{stream.dispose();globalThis.fetch=originalFetch;}
});

test('a revised building vector cannot resolve behind its older browser cache URL',()=>{
    const a='a'.repeat(64), b='b'.repeat(64);
    const tile={...chunk('real-cache','building_vector'),sha256:a,url:'/model/jongno-vector/real-cache--'+a+'.glb'};
    assert.equal(validateJongnoManifest(manifest([tile])).chunks[0].url,tile.url);
    assert.throws(()=>validateJongnoManifest(manifest([{...tile,sha256:b}])),/vector/i);
    const updated={...tile,sha256:b,url:'/model/jongno-vector/real-cache--'+b+'.glb'};
    assert.notEqual(validateJongnoManifest(manifest([updated])).chunks[0].url,tile.url);
});

test('changed bytes cannot mount a baked tile or hide its coarse substitute',async()=>{
    const originalFetch=globalThis.fetch,scene=new THREE.Scene(),camera=new THREE.PerspectiveCamera();
    const hash='b'.repeat(64);
    const baked={...chunk('real-corrupt','building_vector'),sha256:hash,url:'/model/jongno-vector/real-corrupt--'+hash+'.glb'};
    const fallback={...chunk('fallback','covered_buildings_fallback'),fallbackFor:[baked.id]};
    globalThis.fetch=async()=>({ok:true,json:async()=>manifest([fallback,baked])});
    const coarse=new THREE.Group();
    const stream=createJongnoLayer({scene,camera,loadGltf:async(url,options)=>{
        if(url===baked.url){
            assert.deepEqual(options.expectedVector,{bytes:baked.bytes,sha256:hash});
            throw Error('Jongno vector SHA-256 mismatch');
        }
        return {scene:coarse};
    }});
    try{
        stream.update(0);await tick();await tick();
        assert.equal(stream.group.userData.vectorFailedTiles,1);
        assert.equal(stream.group.userData.loadedVectorTiles,0);
        assert.equal(coarse.visible,true);
    }finally{stream.dispose();globalThis.fetch=originalFetch;}
});

test('refresh handles same-ID stale meshes honestly with or without coarse coverage',async()=>{
    const originalFetch=globalThis.fetch;
    try{
        for(const withFallback of [true,false]){
            const scene=new THREE.Scene(),camera=new THREE.PerspectiveCamera();
            const id='real-updating', getTile=x=>({...chunk(id,'building_vector'),sha256:x.repeat(64),url:`/model/jongno-vector/${id}--${x.repeat(64)}.glb`});
            const old=getTile('a'),updated=getTile('b');
            const fallback={...chunk('fallback','covered_buildings_fallback'),fallbackFor:[id]};
            const coarse=new THREE.Group(), makeVector=()=>{
                const node=tileMesh(), m=node.children[0];
                m.material.vertexColors=true;
                m.geometry.setAttribute('color',new THREE.Float32BufferAttribute([1,1,1,1,1,1,1,1,1],3));
                return node;
            };
            const resident=makeVector(),good=makeVector();
            let serving=old, outcome='pending', release;
            globalThis.fetch=async()=>({ok:true,json:async()=>manifest([...(withFallback?[fallback]:[]),serving])});
            const stream=createJongnoLayer({scene,camera,loadGltf:async url=>{
                if(url===fallback.url)return {scene:coarse};
                if(url===old.url)return {scene:resident};
                if(outcome==='pending')await new Promise(resolve=>{release=resolve;});
                if(outcome==='fail')throw Error('Wrong payload');
                return {scene:good};
            }});
            try{
                stream.update(0);await waitUntil(()=>stream.group.userData.loadedVectorTiles===1);
                if(withFallback)assert.equal(coarse.visible,false);
                serving=updated;stream.update(61000);await waitUntil(()=>typeof release==='function');
                assert.equal(stream.group.userData.loadedVectorTiles,0);
                assert.equal(resident.visible,!withFallback);
                assert.equal(stream.group.userData.displayedStaleVectorTiles,withFallback?0:1);
                if(withFallback)assert.equal(coarse.visible,true);
                outcome='fail';release();
                await waitUntil(()=>stream.group.userData.vectorFailedTiles===1);
                assert.equal(stream.group.userData.loadedVectorTiles,0);
                assert.equal(resident.visible,!withFallback);
                outcome='good';stream.update(122000);
                await waitUntil(()=>stream.group.userData.loadedVectorTiles===1);
                assert.equal(resident.parent,null);
                assert.equal(good.visible,true);
                assert.equal(stream.group.userData.displayedStaleVectorTiles,0);
                if(withFallback)assert.equal(coarse.visible,false);
            }finally{stream.dispose();}
        }
    }finally{globalThis.fetch=originalFetch;}
});

test('successful streamed tiles publish committed progress once and coarse readiness only on transition',async()=>{
    const originalFetch=globalThis.fetch,scene=new THREE.Scene(),camera=new THREE.PerspectiveCamera();
    const chunks=[chunk('terrain','district_terrain'),...Array.from({length:23},(_,i)=>chunk(`coarse-${i}`,'covered_buildings_fallback',i*10))];
    let current=chunks, progress=0, ready=0;
    globalThis.fetch=async()=>({ok:true,json:async()=>manifest(current)});
    const removed=chunks.at(-1);
    const stream=createJongnoLayer({scene,camera,
        loadGltf:async()=>({scene:new THREE.Group()}),onProgress:()=>progress++,onReady:()=>ready++});
    try{
        stream.update(0);await waitUntil(()=>stream.group.userData.loadedChunks===24&&ready>0);
        assert.ok(progress<=chunks.length+2,'a successful result should not announce twice: '+progress);
        assert.equal(ready,1);
        stream.update(1000);stream.update(2000);
        assert.equal(ready,1,'idle selection must not reannounce readiness');
        current=chunks.filter(ch=>ch!==removed);
        stream.update(62000);
        await waitUntil(()=>stream.group.userData.loadedChunks===23);
        assert.equal(stream.group.children.length,23,'obsolete coarse tile is removed even if the remaining layer was already ready');
        assert.equal(ready,1);
    }finally{stream.dispose();globalThis.fetch=originalFetch;}
});
