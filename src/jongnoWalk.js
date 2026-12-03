import {Box3,Vector3} from 'three';
import {WalkTriangles,hasProjectedWalkHeight,triangleHeight,triangleBlocks,reachableHeight} from './jongnoWalkGeometry.js';

const groups={
    terrain:'terrain',district_terrain:'terrain',reference_surface:'terrain',
    road:'road',roads:'road',water:'water',
    building:'solid',buildings:'solid',building_textured:'solid',textured_building:'solid',building_vector:'solid',covered_buildings_fallback:'solid',
};
const within=(bounds,x,z,r=0)=>!bounds||(x>=bounds.min[0]-r&&x<=bounds.max[0]+r&&z>=bounds.min[2]-r&&z<=bounds.max[2]+r);
const distanceSquared=(bounds,x,z)=>bounds?
    Math.max(bounds.min[0]-x,x-bounds.max[0],0)**2+Math.max(bounds.min[2]-z,z-bounds.max[2],0)**2:0;

function visibleMeshes(root) {
    root.updateWorldMatrix(true,true);
    const meshes=[];
    root.traverseVisible(o=>{if(o.isMesh&&o.geometry?.attributes?.position)meshes.push(o);});
    return meshes;
}

function decodedBounds(meshes) {
    const bounds=new Box3(),world=new Box3();
    for(const mesh of meshes){
        // GLTFLoader provides a cached box from the position accessor. Don't
        // scan a large vertex buffer synchronously for meshes without one.
        const local=mesh.geometry.boundingBox;
        if(!local)return null;
        world.copy(local).applyMatrix4(mesh.matrixWorld);
        if(![world.min.x,world.min.z,world.max.x,world.max.z].every(Number.isFinite))return null;
        bounds.union(world);
    }
    return {min:bounds.min.toArray(),max:bounds.max.toArray()};
}

function* worldTriangles(root,meshes) {
    meshes??=visibleMeshes(root);
    const point=new Vector3();
    for(const mesh of meshes){
        const position=mesh.geometry.attributes.position,index=mesh.geometry.index;
        const get=i=>point.fromBufferAttribute(position,index?index.getX(i):i).applyMatrix4(mesh.matrixWorld).toArray();
        for(let i=0,n=index?.count??position.count;i+2<n;i+=3)yield [get(i),get(i+1),get(i+2)];
    }
}

export function createJongnoWalk(getGroup,getBoundaries=()=>null) {
    const patches=new Map();
    let active=[];
    function update(x,z,budget=4000,maxMs=4){
        const deadline=performance.now()+maxMs;
        const roots=getGroup()?.children||[];
        for(const root of patches.keys())if(root.parent!==getGroup()||!root.visible||!within(root.userData.jongnoBounds,x,z,100))patches.delete(root);
        active=[];
        const pending=[];
        for(const root of roots){
            const kind=groups[root.userData.jongnoKind],bounds=root.userData.jongnoBounds;
            if(!kind||!root.visible||!within(bounds,x,z,30))continue;
            if(!patches.has(root)){
                const meshes=kind==='solid'||kind==='water'?visibleMeshes(root):null;
                const collisionBounds=meshes?decodedBounds(meshes):null;
                patches.set(root,{kind,index:new WalkTriangles(),task:worldTriangles(root,meshes),root,collisionBounds});
            }
            const patch=patches.get(root);
            active.push(patch);
            if(patch.task)pending.push({patch,layer:kind==='terrain'?0:1,distance:distanceSquared(patch.collisionBounds??bounds,x,z)});
        }
        // Terrain provides the floor; afterward finish geometry around the
        // pedestrian before an older but distant arrival uses the frame budget.
        pending.sort((a,b)=>a.layer-b.layer||a.distance-b.distance);
        for(const {patch:p} of pending){
            while(p.task&&budget>0){
                const next=p.task.next();
                if(next.done){p.task=null;break;}
                // Ground and water can only contribute a projected height.
                // Vertical building walls still feed the body-cut collision.
                if(p.kind==='solid'||hasProjectedWalkHeight(next.value))p.index.add(...next.value);
                budget--;
                if((budget&63)===0&&performance.now()>deadline)return false;
            }
        }
        return active.every(p=>!p.task);
    }
    function sample(kind,x,z){
        let h=null;
        // Manifest bounds select nearby patches in update(). Their decoded
        // vertices can extend a little farther, so let the existing XZ index
        // and exact triangle test decide whether an active surface supports us.
        for(const p of active)if(p.kind===kind&&p.root.visible){
            for(const t of p.index.near(x,z)){
                const y=triangleHeight(t,x,z);
                if(y!==null&&(h===null||y>h))h=y;
            }
        }
        return h;
    }
    function height(x,z){
        const edge=getBoundaries();
        if(edge&&!nearBoundaryInterior(edge,x,z))return null;
        const terrain=sample('terrain',x,z),road=sample('road',x,z),water=sample('water',x,z);
        const ground=road!==null&&(terrain===null||Math.abs(road-terrain)<.7)?road:terrain;
        if(ground===null||(water!==null&&water>ground-.12&&(road===null||road<water+.20)))return null;
        return ground;
    }
    function blocked(x,z,h,spawn=false){
        // Manifest boxes only select active patches. A loaded wall may protrude
        // outside that box. Unknown decoded bounds keep pending patches closed;
        // once indexed, only the actual solid triangles can block movement.
        for(const p of active)if((p.kind==='solid'||p.kind==='water')&&p.root.visible&&within(p.collisionBounds,x,z,.4)&&p.task)return true;
        for(const p of active)if(p.kind==='solid'&&p.root.visible&&within(p.collisionBounds,x,z,.4)){
            for(const t of p.index.near(x,z,.34)){
                if(triangleBlocks(t,x,z,h))return true;
                const roof=spawn?triangleHeight(t,x,z):null;
                if(roof!==null&&roof>h+.35)return true;
            }
        }
        return false;
    }
    function step(x,z,from){
        const y=height(x,z);
        return reachableHeight(from,y)&&!blocked(x,z,y)?y:null;
    }
    function spawn(x,z){
        if(!Number.isFinite(x)||!Number.isFinite(z))return null;
        for(const radius of [0,2,5,10,18,26])for(let i=0,n=radius===0?1:12;i<n;i++){
            const sx=x+radius*Math.cos(i/n*2*Math.PI),sz=z+radius*Math.sin(i/n*2*Math.PI);
            const y=height(sx,sz);
            if(y!==null&&!blocked(sx,sz,y,true))return {x:sx,y,z:sz};
        }
        return null;
    }
    return {update,height,step,spawn};
}

function nearBoundaryInterior(rings,x,z){
    if(!rings?.length)return true;
    let inside=false;
    for(const ring of rings){
        for(let i=0,j=ring.length-1;i<ring.length;j=i++){
            const [ax,az]=ring[i],[bx,bz]=ring[j];
            if((az>z)!==(bz>z)&&x<(bx-ax)*(z-az)/(bz-az)+ax)inside=!inside;
        }
    }
    return inside;
}
