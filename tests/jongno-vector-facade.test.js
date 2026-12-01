import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import {bakeJongnoFacade,bakeJongnoFacadeAsync} from '../src/jongnoVectorFacade.js';

function fixture(vertices, rgba = (u,v)=>u>.25&&u<.59&&v>.22&&v<.59 ? [.08,.09,.11] : [.8,.75,.69]) {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position',new THREE.Float32BufferAttribute(vertices,3));
    geo.setAttribute('uv',new THREE.Float32BufferAttribute([0,0,1,0,0,1],2));
    geo.setIndex([0,1,2]);
    const map = new THREE.Texture({width:32,height:32});
    const material=new THREE.MeshStandardMaterial({map});
    const root=new THREE.Group();
    const mesh=new THREE.Mesh(geo,material);root.add(mesh);
    return {root,mesh,geo,map,material,readMap:()=>rgba};
}
test('a dark facade sample creates real displaced vertices with intact boundary and removes photo texture',()=>{
    const w=fixture([0,0,0, 3,0,0, 0,3,0]);
    let disposed=0;w.map.addEventListener('dispose',()=>disposed++);
    const result=bakeJongnoFacade(w.root,{readMap:w.readMap});
    assert.equal(result.sourceTriangles,1);
    assert.equal(result.facadeTriangles,1);
    assert.ok(result.displacedVertices>0);
    assert.ok(result.outputTriangles>1);
    assert.equal(w.mesh.material.map,null);
    assert.equal(w.mesh.material.vertexColors,true);
    assert.equal(disposed,1);
    const p=w.mesh.geometry.getAttribute('position'), idx=w.mesh.geometry.index;
    for(let i=0;i<p.count;i++) {
        const x=p.getX(i),y=p.getY(i),z=p.getZ(i);
        if(x<1e-5||y<1e-5||Math.abs(x+y-3)<1e-5) assert.equal(z,0);
        assert.ok(z<=0&&z>=-.121);
    }
    assert.ok([...idx.array].every(i=>i<p.count));
    assert.ok(w.mesh.geometry.getAttribute('color').array.every(v=>v>=0&&v<=1));
});
test('roof and low-contrast wall keep original silhouettes with no additional faces',()=>{
    for(const f of [fixture([0,2,0,3,2,0,0,2,3]),fixture([0,0,0,3,0,0,0,3,0],()=>[.6,.6,.6])]){
        const m=bakeJongnoFacade(f.root,{readMap:f.readMap});
        assert.equal(m.outputTriangles,1);
        assert.equal(m.displacedVertices,0);
        assert.equal(f.mesh.material.map,null);
    }
});
test('triangle budget and world depth are enforced across a scaled root',()=>{
    const w=fixture([0,0,0, 3,0,0, 0,3,0]);
    w.root.scale.set(2,2,3);
    const other=fixture([0,0,0, 3,0,0, 0,3,0]);
    w.root.add(other.mesh);
    const result=bakeJongnoFacade(w.root,{readMap:w.readMap,maxExtraTriangles:24,depth:.12});
    assert.ok(result.outputTriangles<=result.sourceTriangles+24);
    const p=w.mesh.geometry.getAttribute('position');
    assert.ok([...Array(p.count).keys()].every(i=>p.getZ(i)*3>=-.121));
});
test('unreadable photo leaves originals untouched rather than installing a partial scene',()=>{
    const z=fixture([0,0,0,3,0,0,0,3,0]);
    assert.throws(()=>bakeJongnoFacade(z.root,{readMap:()=>null}),/sample/i);
    assert.equal(z.mesh.geometry,z.geo);
    assert.equal(z.mesh.material,z.material);
});

test('cooperative baking stays atomic when a tile is no longer needed',async()=>{
    const w=fixture([0,0,0, 3,0,0, 0,3,0]);
    let keep=true,yields=0;
    await assert.rejects(bakeJongnoFacadeAsync(w.root,{
        readMap:w.readMap,sliceMs:0,stillNeeded:()=>keep,
        yieldControl:async()=>{yields++;keep=false;},
    }),{name:'AbortError'});
    assert.equal(yields,1);
    assert.equal(w.mesh.geometry,w.geo);
    assert.equal(w.mesh.material,w.material);
});
test('cooperative and synchronous baking produce the same edit',async()=>{
    const a=fixture([0,0,0, 3,0,0, 0,3,0]),b=fixture([0,0,0, 3,0,0, 0,3,0]);
    const one=bakeJongnoFacade(a.root,{readMap:a.readMap});
    let yields=0;
    const two=await bakeJongnoFacadeAsync(b.root,{readMap:b.readMap,sliceMs:0,yieldControl:async()=>{yields++;}});
    assert.ok(yields>0);
    assert.deepEqual(two,one);
    assert.deepEqual(b.mesh.geometry.getAttribute('position').array,a.mesh.geometry.getAttribute('position').array);
});
