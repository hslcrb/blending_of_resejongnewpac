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

test('reconstructed wall vertices preserve the VWorld feature ID for individual selection',()=>{
    const w=fixture([0,0,0, 3,0,0, 0,3,0]);
    w.geo.setAttribute('_batchid',new THREE.Uint16BufferAttribute([27,27,27],1));
    const result=bakeJongnoFacade(w.root,{readMap:w.readMap});
    const ids=w.mesh.geometry.getAttribute('batchid');
    assert.equal(result.featureCount,1);
    assert.ok(result.outputTriangles>1);
    assert.equal(ids.count,w.mesh.geometry.getAttribute('position').count);
    assert.deepEqual([...new Set(ids.array)],[27]);
});
test('a source face with mixed feature IDs keeps its original vertices and IDs',()=>{
    const w=fixture([0,0,0, 3,0,0, 0,3,0]);
    w.geo.setAttribute('_batchid',new THREE.Uint16BufferAttribute([2,3,2],1));
    const result=bakeJongnoFacade(w.root,{readMap:w.readMap});
    assert.equal(result.outputTriangles,1);
    assert.equal(result.mixedFeatureTriangles,1);
    assert.deepEqual([...w.mesh.geometry.getAttribute('batchid').array],[2,3,2]);
});

test('different feature IDs receive detail before any one source primitive exhausts the budget',()=>{
 const input=[0,0,0, 3,0,0, 0,3,0];
 for(const reversed of [false,true]){
  const a=fixture(input), b=fixture(input);
  a.geo.setAttribute('_batchid',new THREE.Uint16BufferAttribute([11,11,11],1));
  b.geo.setAttribute('_batchid',new THREE.Uint16BufferAttribute([24,24,24],1));
  const root=new THREE.Group();
  root.add(...(reversed?[b.mesh,a.mesh]:[a.mesh,b.mesh]));
  const stats=bakeJongnoFacade(root,{readMap:a.readMap,maxExtraTriangles:48});
  assert.equal(a.mesh.geometry.index.count/3,25);
  assert.equal(b.mesh.geometry.index.count/3,25);
  assert.equal(stats.reliefFeatureCount,2);
  assert.ok(stats.outputTriangles<=stats.sourceTriangles+48);
 }
});

test('an identified flat roof can retain photo colour in mesh faces without inventing depth or breaking seams',()=>{
    const r=fixture([0,2,0,3,2,0,0,2,3]);
    r.geo.setAttribute('_batchid',new THREE.Uint16BufferAttribute([5,5,5],1));
    const result=bakeJongnoFacade(r.root,{readMap:r.readMap,maxExtraTriangles:2});
    assert.equal(result.planarFeatureCount,1);
    assert.equal(result.planarTriangles,1);
    assert.equal(result.reliefFeatureCount,0);
    assert.equal(result.displacedVertices,0);
    assert.equal(result.outputTriangles,3);
    const p=r.mesh.geometry.getAttribute('position');
    assert.deepEqual([...p.array],[0,2,0,3,2,0,0,2,3,1,2,1]);
    const colors=r.mesh.geometry.getAttribute('color');
    assert.ok(colors.getX(3)<colors.getX(0));
    assert.deepEqual([...r.mesh.geometry.getAttribute('batchid').array],[5,5,5,5]);
    assert.equal(r.mesh.geometry.getAttribute('uv'),undefined);
    assert.equal(r.mesh.material.map,null);
});

test('uniform photos and budgets below two triangles do not add planar detail',()=>{
    for(const [sample,maxExtraTriangles] of [[()=>[.6,.6,.6],2],[undefined,1]]){
        const f=fixture([0,2,0,3,2,0,0,2,3],sample);
        f.geo.setAttribute('_batchid',new THREE.Uint16BufferAttribute([7,7,7],1));
        const result=bakeJongnoFacade(f.root,{readMap:f.readMap,maxExtraTriangles});
        assert.equal(result.outputTriangles,1);
        assert.equal(result.planarFeatureCount,0);
    }
});

test('real relief uses the tile budget before optional colour sampling',()=>{
    const roof=fixture([0,2,0,3,2,0,0,2,3]);
    const wall=fixture([0,0,0,3,0,0,0,3,0]);
    roof.geo.setAttribute('_batchid',new THREE.Uint16BufferAttribute([7,7,7],1));
    wall.geo.setAttribute('_batchid',new THREE.Uint16BufferAttribute([8,8,8],1));
    roof.root.add(wall.mesh);
    const result=bakeJongnoFacade(roof.root,{readMap:roof.readMap,maxExtraTriangles:24});
    assert.equal(result.outputTriangles,26);
    assert.equal(result.reliefFeatureCount,1);
    assert.equal(result.planarFeatureCount,0);
});

test('one redundant wall refinement can trade its budget for an untouched building, but cannot remove its only relief',()=>{
    const wall=[0,0,0,3,0,0,0,3,0];
    const a=fixture(wall), b=fixture(wall), roof=fixture([0,2,0,3,2,0,0,2,3]);
    for(const f of [a,b])f.geo.setAttribute('_batchid',new THREE.Uint16BufferAttribute([8,8,8],1));
    roof.geo.setAttribute('_batchid',new THREE.Uint16BufferAttribute([7,7,7],1));
    a.root.add(b.mesh,roof.mesh);
    const result=bakeJongnoFacade(a.root,{readMap:a.readMap,maxExtraTriangles:48});
    assert.equal(result.reliefFeatureCount,1);
    assert.equal(result.facadeTriangles,1);
    assert.equal(result.planarFeatureCount,1);
    assert.equal(result.outputTriangles,29);
});

test('an off-centre photo mark can be retained when the exact centroid is uniform',()=>{
    const roof=fixture([0,2,0,3,2,0,0,2,3],(u,v)=>u>.46&&u<.54&&v>.22&&v<.28?[.7,.2,.1]:[.3,.3,.3]);
    roof.geo.setAttribute('_batchid',new THREE.Uint16BufferAttribute([3,3,3],1));
    const x=bakeJongnoFacade(roof.root,{readMap:roof.readMap,maxExtraTriangles:2});
    assert.equal(x.planarFeatureCount,1);
    assert.equal(x.displacedVertices,0);
    assert.deepEqual([...roof.mesh.geometry.getAttribute('position').array].slice(-3),[1.5,2,.75]);
});

test('planar detection compares the displayed interpolation, not raw sRGB numbers',()=>{
    const input=[0,2,0,3,2,0,0,2,3];
    const srgb=x=>x<=.0031308?12.92*x:1.055*x**(1/2.4)-.055;
    const linearRamp=fixture(input,u=>[srgb(u),srgb(u),srgb(u)]);
    const encodedRamp=fixture(input,u=>[u,u,u]);
    for(const x of [linearRamp,encodedRamp])x.geo.setAttribute('_batchid',new THREE.Uint16BufferAttribute([19,19,19],1));
    assert.equal(bakeJongnoFacade(linearRamp.root,{readMap:linearRamp.readMap,maxExtraTriangles:2}).planarFeatureCount,0);
    assert.equal(bakeJongnoFacade(encodedRamp.root,{readMap:encodedRamp.readMap,maxExtraTriangles:2}).planarFeatureCount,1);
});
