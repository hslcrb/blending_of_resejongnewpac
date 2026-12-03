import assert from 'node:assert/strict';
import test from 'node:test';
import {BufferGeometry,Float32BufferAttribute,Group,Mesh} from 'three';
import {WalkTriangles,hasProjectedWalkHeight,triangleBlocks,triangleHeight,reachableHeight} from '../src/jongnoWalkGeometry.js';
import {createJongnoWalk} from '../src/jongnoWalk.js';

const square=(y,a=-10,b=10)=>[
    [a,y,a],[a,y,b],[b,y,a],
    [b,y,a],[a,y,b],[b,y,b],
];
const wall=[[0,-1,-5],[0,3,-5],[0,3,5],[0,-1,-5],[0,3,5],[0,-1,5]];
function mesh(group,kind,vertices){
    const patch=new Group(),geometry=new BufferGeometry();
    geometry.setAttribute('position',new Float32BufferAttribute(vertices.flat(),3));
    patch.userData.jongnoKind=kind;
    patch.add(new Mesh(geometry));group.add(patch);
    return patch;
}

test('indexed terrain samples interpolated metre heights, including negative grid positions',()=>{
    const triangle=[[-6,-3,-6],[2,1,-6],[-6,1,2]];
    const index=new WalkTriangles();
    index.add(...triangle);
    assert.equal(triangleHeight([...index.near(-4,-4)][0],-4,-4),-1);
    assert.equal(triangleHeight(triangle,3,3),null);
    assert.equal(reachableHeight(1,1.34),true);
    assert.equal(reachableHeight(1,1.5),false);
    assert.equal(reachableHeight(1,.4),false);
});

test('wall triangle blocks player radius but allows space behind or under a raised surface',()=>{
    assert.equal(triangleBlocks(wall.slice(0,3),.17,-2,0),true);
    assert.equal(triangleBlocks(wall.slice(0,3),.38,-2,0),false);
    assert.equal(triangleBlocks(square(2).slice(0,3),-4,-4,0),false);
});

test('district walk uses transformed visible meshes, obeys borders and refuses water',()=>{
    const group=new Group(),terrain=mesh(group,'district_terrain',square(-.25));
    terrain.position.x=120;
    terrain.position.z=-20;
    const road=mesh(group,'roads',square(.04,-5,5));
    road.position.copy(terrain.position);
    const barrier=mesh(group,'textured_building',wall);
    barrier.position.copy(terrain.position);
    const walk=createJongnoWalk(()=>group,()=>[[[112,-28],[128,-28],[128,-12],[112,-12]]]);
    walk.update(120,-20,2);
    assert.equal(walk.step(120.15,-20,0),null,'solid patch not indexed yet');
    walk.update(120,-20);
    assert.ok(Math.abs(walk.height(123,-20)-.04)<1e-5);
    assert.equal(walk.height(129,-20),null);
    assert.equal(walk.step(120.15,-20,0),null);
    assert.ok(Number.isFinite(walk.step(122,-20,0)));
    barrier.visible=false;
    walk.update(120,-20);
    assert.ok(Number.isFinite(walk.step(120.15,-20,0)));
    const water=mesh(group,'water',square(.3,-4,4));
    water.position.copy(terrain.position);
    walk.update(120,-20);
    assert.equal(walk.height(122,-20),null);
    assert.equal(walk.step(122,-20,0),null);
    const spawn=walk.spawn(122,-20);
    assert.ok(spawn&&Math.hypot(spawn.x-122,spawn.z+20)>=2);
});

test('a photo tile unloading releases old collision instead of leaving an invisible wall',()=>{
    const group=new Group();mesh(group,'terrain',square(0));const building=mesh(group,'textured_building',wall);
    const walk=createJongnoWalk(()=>group);walk.update(0,0);
    assert.equal(walk.step(.1,0,0),null);
    building.removeFromParent();walk.update(0,0);
    assert.equal(walk.step(.1,0,0),0);
});

test('staged vector buildings still block walking after the coarse substitute is hidden',()=>{
    const group=new Group();
    mesh(group,'terrain',square(0));
    const fallback=mesh(group,'covered_buildings_fallback',wall);
    const walk=createJongnoWalk(()=>group);
    walk.update(0,0);
    assert.equal(walk.step(.1,0,0),null,'coarse wall blocks before detail loads');

    const baked=mesh(group,'building_vector',wall);
    fallback.visible=false;
    walk.update(0,0);
    assert.equal(walk.height(.1,0),0,'terrain stays available alongside the wall');
    assert.equal(walk.step(.1,0,0),null,'baked detail must inherit solid collision');
    assert.equal(walk.step(2,0,0),0,'adjacent open ground remains walkable');

    baked.removeFromParent();walk.update(0,0);
    assert.equal(walk.step(.1,0,0),0,'removed detail does not leave an invisible collider');
});

test('spawn does not use the inside of a staged vector building roof footprint',()=>{
    const group=new Group();mesh(group,'terrain',square(0));
    mesh(group,'building_vector',square(2,-3,3));
    const walk=createJongnoWalk(()=>group);walk.update(0,0);
    const ready=walk.spawn(0,0);
    assert.ok(ready&&Math.hypot(ready.x,ready.z)>=3,'must spawn outside the solid roof');
});

test('collision-index readiness remains false while a visible building is only partially indexed',()=>{
    const group=new Group();mesh(group,'terrain',square(0));mesh(group,'building_vector',wall);
    const walk=createJongnoWalk(()=>group);
    assert.equal(walk.update(0,0,1,10),false);
    assert.equal(walk.update(0,0,1,10),false);
    assert.equal(walk.update(0,0,200,100),true);
});

const legacyDistance=(a,b,x,z)=>{
    const dx=b[0]-a[0],dz=b[2]-a[2];
    const t=Math.max(0,Math.min(1,((x-a[0])*dx+(z-a[2])*dz)/(dx*dx+dz*dz||1)));
    return (a[0]+t*dx-x)**2+(a[2]+t*dz-z)**2;
};
function legacyBlocks(t,x,z,ground,radius=.34){
    for(const y of [ground+.32,ground+.85,ground+1.4,ground+1.67]){
        const cut=[];
        for(let i=0;i<3;i++){
            const a=t[i],b=t[(i+1)%3];
            if((a[1]<y)===(b[1]<y))continue;
            const k=(y-a[1])/(b[1]-a[1]);
            cut.push([a[0]+k*(b[0]-a[0]),y,a[2]+k*(b[2]-a[2])]);
        }
        if(cut.length===2&&legacyDistance(cut[0],cut[1],x,z)<radius*radius)return true;
    }
    const h=triangleHeight(t,x,z);
    return h!==null&&h>ground+.32&&h<ground+1.75;
}

test('body broad-phase preserves mirrored walls, corner equality and deterministic triangle slices',()=>{
    let state=0x20c098;
    const random=()=>((state=Math.imul(1664525,state)+1013904223>>>0)/2**32)*6-3;
    for(const t of [wall.slice(0,3),wall.slice(0,3).reverse(),[[0,.32,0],[1,.32,0],[0,-2,1]],[[0,1,0],[0,1,0],[0,1,0]]]){
        for(const x of [-.34001,-.34,-.33999,0,.33999,.34,.34001])for(const z of [-2,0,2,5]){
            assert.equal(triangleBlocks(t,x,z,0),legacyBlocks(t,x,z,0));
        }
    }
    for(let i=0;i<12000;i++){
        const t=Array.from({length:3},()=>[random(),random(),random()]);
        const x=random(),z=random(),y=random(),r=.05+Math.abs(random())/6;
        assert.equal(triangleBlocks(t,x,z,y,r),legacyBlocks(t,x,z,y,r));
    }
});

test('near-degenerate extrapolated triangle edges keep both body-height thresholds',()=>{
    const fixtures=[[[0,.31999998,0],[1,0,0],[0,0,1]],[[0,1.75000002,0],[1,2,0],[0,2,1]]];
    for(const t of fixtures){
        const x=-6e-8,z=-6e-8;
        assert.equal(legacyBlocks(t,x,z,0),true);
        assert.equal(triangleBlocks(t,x,z,0),true);
    }
});

test('ground index excludes triangles that cannot yield a height without removing sloped support',()=>{
    const vertical=[[0,0,0],[1,2,0],[1,4,0]];
    const sloped=[[0,0,0],[3,1,0],[0,2,3]];
    const tiny=[[0,0,0],[1,1,0],[1,0,5e-9]];
    for(const t of [vertical,tiny]){
        assert.equal(hasProjectedWalkHeight(t),false);
        assert.equal(triangleHeight(t,.2,0),null);
    }
    assert.equal(hasProjectedWalkHeight(sloped),true);
    const group=new Group();
    mesh(group,'district_terrain',[...vertical,...sloped]);
    mesh(group,'roads',vertical);
    const walk=createJongnoWalk(()=>group);
    assert.equal(walk.update(.4,.4,40,100),true);
    assert.ok(Number.isFinite(walk.height(.4,.4)));
});

test('degenerate projected wall remains solid and is not filtered from collision',()=>{
    const group=new Group();
    mesh(group,'district_terrain',square(0));
    mesh(group,'building_vector',wall);
    assert.equal(hasProjectedWalkHeight(wall.slice(0,3)),false);
    const walk=createJongnoWalk(()=>group);walk.update(0,0,50,100);
    assert.equal(walk.step(.1,0,0),null);
});

test('decoded road and terrain can support a point just outside their published box',()=>{
    const group=new Group();
    const terrain=mesh(group,'district_terrain',square(0,0,4));
    const road=mesh(group,'roads',square(.5,0,4));
    terrain.userData.jongnoBounds=road.userData.jongnoBounds={min:[0,0,0],max:[3,1,3]};
    const walk=createJongnoWalk(()=>group,()=>[[[-1,-1],[4,-1],[4,5],[-1,5]]]);
    assert.equal(walk.update(3.5,2,100,100),true);
    assert.equal(walk.height(3.5,2),.5,'a qualifying decoded road wins over terrain');
    assert.equal(walk.height(3.5,4.5),null,'the spatial bin is not a phantom floor');
    assert.equal(walk.height(4,2),null,'the district ring still wins over decoded geometry');
    road.position.y=1;
    road.visible=false;walk.update(3.5,2);
    road.visible=true;walk.update(3.5,2);
    assert.equal(walk.height(3.5,2),0,'the road/terrain height difference limit still applies');
    walk.update(34,2);
    assert.equal(walk.height(3.5,2),null,'far patches still leave the 30m active set');
});

test('decoded water outside its published box still prevents walking on the terrain beneath it',()=>{
    const group=new Group();
    mesh(group,'district_terrain',square(0));
    const water=mesh(group,'water',square(.5,0,4));
    water.userData.jongnoBounds={min:[0,.5,0],max:[3,.5,3]};
    const walk=createJongnoWalk(()=>group);
    walk.update(3.5,2);
    assert.equal(walk.step(3.5,2,0),null,'decoded water surface rejects this position');
    assert.equal(walk.step(4.5,2,0),0,'no water is inferred outside the decoded triangles');
});

test('a decoded wall beyond stale manifest bounds still blocks walking and releases on unload',()=>{
    const group=new Group();
    mesh(group,'terrain',square(0));
    const building=mesh(group,'building_vector',wall);
    building.position.set(4,0,0);
    building.children[0].geometry.computeBoundingBox();
    building.userData.jongnoBounds={min:[0,-1,-5],max:[3,3,5]};
    const walk=createJongnoWalk(()=>group);

    assert.equal(walk.update(4,0,2,100),false,'only terrain triangles have been indexed');
    assert.equal(walk.step(3.9,0,0),null,'close to pending decoded wall, despite stale box');
    assert.equal(walk.step(5,0,0),0,'pending geometry does not stop walking outside its decoded extent');
    assert.equal(walk.update(4,0,200,100),true);
    assert.equal(walk.step(4.15,0,0),null);
    assert.equal(walk.step(4.5,0,0),0);

    building.removeFromParent();
    walk.update(4,0);
    assert.equal(walk.step(4.15,0,0),0);
});

test('a decoded roof beyond stale manifest bounds cannot contain a pedestrian spawn',()=>{
    const group=new Group();
    mesh(group,'terrain',square(0));
    const building=mesh(group,'building_vector',square(2,4,7));
    building.userData.jongnoBounds={min:[1,2,1],max:[3,2,3]};
    const walk=createJongnoWalk(()=>group);
    walk.update(5,5,200,100);

    const spawn=walk.spawn(5,5);
    assert.ok(spawn);
    assert.ok(spawn.x<4||spawn.x>7||spawn.z<4||spawn.z>7);
});

test('pending decoded water fails closed until the support at that point is known',()=>{
    const group=new Group();
    mesh(group,'terrain',square(0));
    const water=mesh(group,'water',square(.5,4,7));
    water.children[0].geometry.computeBoundingBox();
    water.userData.jongnoBounds={min:[1,.5,1],max:[3,.5,3]};
    const walk=createJongnoWalk(()=>group);

    assert.equal(walk.update(5,5,2,100),false);
    assert.equal(walk.step(5,5,0),null);
    assert.equal(walk.step(3,5,0),0);
    assert.equal(walk.update(5,5,200,100),true);
    assert.equal(walk.step(5,5,0),null);
});

test('the nearby collider becomes usable before an older distant tile consumes the frame budget',()=>{
    const group=new Group();
    mesh(group,'terrain',square(0,-28,28));
    const farWall=Array.from({length:16},()=>wall.map(([x,y,z])=>[x+22,y,z])).flat();
    const far=mesh(group,'building_vector',farWall);
    far.children[0].geometry.computeBoundingBox();
    far.userData.jongnoBounds={min:[22,-1,-5],max:[22,3,5]};

    const nearWalls=[...wall.map(([x,y,z])=>[x-2,y,z]),...wall.map(([x,y,z])=>[x+2,y,z])];
    const near=mesh(group,'building_vector',nearWalls);
    near.children[0].geometry.computeBoundingBox();
    near.userData.jongnoBounds={min:[-2,-1,-5],max:[2,3,5]};
    const walk=createJongnoWalk(()=>group);

    assert.equal(walk.update(0,0,12,100),false,'the distant collider is still building');
    assert.equal(walk.step(0,0,0),0,'the near tile is ready and its doorway remains open');
    assert.equal(walk.step(1.9,0,0),null,'the near wall still blocks');
    assert.equal(walk.step(22.1,0,0),null,'a distant pending wall still blocks even over valid terrain');
});
