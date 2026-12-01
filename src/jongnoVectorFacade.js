import * as THREE from 'three';

// Photo shadows are only evidence for approximate relief, never measured depth.
// Budgets count actual output faces above the original tile geometry.
const MAX_EXTRA = 1800;
const MAX_DEPTH = .12;
const clamp = x => Math.max(0,Math.min(1,x));
const luminance = rgb => rgb[0]*.2126+rgb[1]*.7152+rgb[2]*.0722;
const interpolate = (a,b,c,s,t) => a.map((value,k)=>value+(b[k]-value)*s+(c[k]-value)*t);

export function readFacadeImage(texture) {
    const image=texture.image;
    if(!image?.width||!image?.height) return null;
    const ratio=Math.min(1,512/Math.max(image.width,image.height));
    const width=Math.max(1,Math.round(image.width*ratio)),height=Math.max(1,Math.round(image.height*ratio));
    const canvas=typeof OffscreenCanvas==='function'?new OffscreenCanvas(width,height):document.createElement('canvas');
    canvas.width=width;canvas.height=height;
    const ctx=canvas.getContext('2d',{willReadFrequently:true});
    if(!ctx) return null;
    ctx.drawImage(image,0,0,width,height);
    const pixels=ctx.getImageData(0,0,width,height).data;
    // GLTFLoader sets flipY=false. transformUv also handles texture transforms
    // and wrapping, so the DOM top-left sample matches actual rendered UVs.
    if(texture.matrixAutoUpdate)texture.updateMatrix();
    const uv=new THREE.Vector2();
    return (u,v)=>{
        uv.set(u,v); texture.transformUv(uv);
        const x=Math.min(width-1,Math.round(clamp(uv.x)*(width-1)));
        const y=Math.min(height-1,Math.round(clamp(uv.y)*(height-1)));
        const index=(y*width+x)*4;
        return [pixels[index]/255,pixels[index+1]/255,pixels[index+2]/255];
    };
}

function mapDescriptor(object,readMap,samplers) {
    const g=object.geometry,p=g.getAttribute('position'),uv=g.getAttribute('uv');
    const count=g.index?.count??p?.count;
    if(!p||p.itemSize<3||!Number.isSafeInteger(count)||count<3||count%3||object.isSkinnedMesh||object.isInstancedMesh||
        Object.keys(g.morphAttributes).length)throw Error('Unsupported Jongno facade geometry');
    const mats=Array.isArray(object.material)?object.material:[object.material];
    const binds=mats.map(material=>{
        const map=material?.map;
        const base=material?.color??new THREE.Color(.64,.68,.72);
        if(!map)return {base,sample:null};
        if(!uv)throw Error('Missing UVs for facade sampling');
        if(!samplers.has(map))samplers.set(map,readMap(map));
        const sample=samplers.get(map);
        if(typeof sample!=='function')throw Error('Cannot sample facade photo');
        return {base,map,sample};
    });
    return {object,g,p,uv,count,binds,
        geometryGroups:g.groups.length?g.groups:[{start:0,count,materialIndex:0}],
        normalMatrix:new THREE.Matrix3().getNormalMatrix(object.matrixWorld),
        linear:new THREE.Matrix3().setFromMatrix4(object.matrixWorld)};
}

function* writeDescriptor(d,budget,depth) {
    const {p,uv,g,count,geometryGroups,binds,normalMatrix,linear}=d;
    const faces=[],positions=[],colors=[],indices=[];
    const vv=[new THREE.Vector3(),new THREE.Vector3(),new THREE.Vector3()];
    const ab=new THREE.Vector3(),ac=new THREE.Vector3(),normal=new THREE.Vector3(),world=new THREE.Vector3(),worldAC=new THREE.Vector3(),normalScale=new THREE.Vector3();
    const color=new THREE.Color();
    let lastGroup=0,facadeTriangles=0,displacedVertices=0;
    for(let i=0;i<count;i+=3) {
        if(i%96===0)yield;
        while(lastGroup+1<geometryGroups.length&&i>=geometryGroups[lastGroup].start+geometryGroups[lastGroup].count)lastGroup++;
        const binding=binds[geometryGroups[lastGroup].materialIndex];
        if(!binding)throw Error('Missing facade material binding');
        const slots=[0,1,2].map(j=>g.index?g.index.getX(i+j):i+j);
        if(slots.some(j=>j<0||j>=p.count))throw Error('Invalid facade index');
        vv.forEach((point,j)=>point.fromBufferAttribute(p,slots[j]));
        const xyz=vv.map(v=>v.toArray());
        if(!xyz.every(a=>a.every(Number.isFinite)))throw Error('Non-finite facade vertex');
        const tex=uv?slots.map(j=>[uv.getX(j),uv.getY(j)]):null;
        if(tex&&!tex.every(a=>a.every(Number.isFinite)))throw Error('Non-finite facade UV');
        ab.subVectors(vv[1],vv[0]);ac.subVectors(vv[2],vv[0]);normal.crossVectors(ab,ac);
        // Dimension tests are in world metres, even on a scaled GLTF node.
        const area=world.copy(ab).applyMatrix3(linear).cross(worldAC.copy(ac).applyMatrix3(linear)).length()*.5;
        normal.normalize();
        const worldNormal=world.copy(normal).applyMatrix3(normalMatrix).normalize();
        const normScale=normalScale.copy(normal).applyMatrix3(linear).length();
        const relief=Boolean(binding.sample&&area>.15&&Math.abs(worldNormal.y)<.38&&normScale>1e-8);
        faces.push({xyz,tex,binding,area,relief,normal:normal.toArray(),normScale,index:i});
    }

    // Allocate geometry to large vertical surfaces first, never to roofs.
    // The unsupported/low contrast areas still use the real source mesh and
    // vertex colours; the output has no UV, images, or material texture slots.
    const chosen=new Map();let candidatesSeen=0;
    for(const face of faces.filter(f=>f.relief).sort((a,b)=>b.area-a.area||a.index-b.index)) {
        if(candidatesSeen++%12===0)yield;
        const steps=face.area>=16?7:face.area>=4?6:5;
        const cost=steps**2-1;
        if(cost>budget.left)continue;
        const grid=[],values=[];
        for(let i=0;i<=steps;i++)for(let j=0;j<=steps-i;j++){
            const tex=interpolate(...face.tex,i/steps,j/steps);
            const rgb=sampleColor(face.binding,tex);
            const light=luminance(rgb);
            grid.push({i,j,rgb,light});values.push(light);
        }
        if(Math.max(...values)-Math.min(...values)<.14)continue;
        const mean=values.reduce((a,b)=>a+b,0)/values.length;
        let changed=0;
        for(const point of grid){
            const margin=Math.min(point.i,point.j,steps-point.i-point.j);
            point.delta=margin?-(depth/face.normScale)*clamp((mean-point.light-.075)/.32)*Math.min(1,margin/2):0;
            if(Math.abs(point.delta)>1e-8)changed++;
        }
        if(!changed)continue;
        budget.left-=cost;chosen.set(face.index,{steps,grid});facadeTriangles++;displacedVertices+=changed;
    }
    function point(xyz,rgb,binding){
        const index=positions.length/3;
        positions.push(...xyz);
        if(binding.sample){
            color.setRGB(...rgb,binding.map?.colorSpace===THREE.LinearSRGBColorSpace?THREE.LinearSRGBColorSpace:THREE.SRGBColorSpace).multiply(binding.base);
            colors.push(clamp(color.r),clamp(color.g),clamp(color.b));
        } else colors.push(clamp(binding.base.r),clamp(binding.base.g),clamp(binding.base.b));
        return index;
    }
    for(const face of faces){
        if(face.index%96===0)yield;
        const detail=chosen.get(face.index);
        if(!detail){
            const ids=face.xyz.map((xyz,j)=>point(xyz,face.binding.sample?sampleColor(face.binding,face.tex[j]):null,face.binding));
            indices.push(...ids);continue;
        }
        const ids=Array.from({length:detail.steps+1},()=>[]);
        for(const q of detail.grid){
            const xyz=interpolate(...face.xyz,q.i/detail.steps,q.j/detail.steps);
            ids[q.i][q.j]=point(xyz.map((v,k)=>v+q.delta*face.normal[k]),q.rgb,face.binding);
        }
        for(let i=0;i<detail.steps;i++)for(let j=0;j<detail.steps-i;j++){
            indices.push(ids[i][j],ids[i+1][j],ids[i][j+1]);
            if(i+j+1<detail.steps)indices.push(ids[i+1][j],ids[i+1][j+1],ids[i][j+1]);
        }
    }
    yield;
    const geometry=new THREE.BufferGeometry();
    geometry.setAttribute('position',new THREE.Float32BufferAttribute(positions,3));
    geometry.setAttribute('color',new THREE.Float32BufferAttribute(colors,3));
    geometry.setIndex(indices);geometry.computeVertexNormals();geometry.computeBoundingSphere();
    return {geometry,facadeTriangles,displacedVertices,sourceTriangles:faces.length,outputTriangles:indices.length/3};
}

function sampleColor(binding,uv){
    const value=binding.sample(...uv);
    if(!Array.isArray(value)||value.length!==3||!value.every(Number.isFinite))throw Error('Invalid facade colour sample');
    return value.map(clamp);
}

function* stageFacade(root,{readMap=readFacadeImage,maxExtraTriangles=MAX_EXTRA,depth=MAX_DEPTH}={}){
    if(!Number.isSafeInteger(maxExtraTriangles)||maxExtraTriangles<0||maxExtraTriangles>4096||!Number.isFinite(depth)||depth<=0||depth>MAX_DEPTH)
        throw Error('Unsafe facade limits');
    root.updateMatrixWorld(true);
    const samplers=new Map(),staged=[],geometries=new Set(),materials=new Set(),textures=new Set(),images=new Set(),meshes=[];
    const budget={left:maxExtraTriangles};
    const summary={meshes:0,sourceTriangles:0,outputTriangles:0,facadeTriangles:0,displacedVertices:0,textureSlots:0};
    let committed=false;
    root.traverse(o=>{if(o.isMesh)meshes.push(o);});
    try{
        if(!meshes.length)throw Error('No Jongno facade meshes');
        for(const object of meshes){
            yield;
            const descriptor=mapDescriptor(object,readMap,samplers);
            const out=yield* writeDescriptor(descriptor,budget,depth);
            const material=new THREE.MeshStandardMaterial({vertexColors:true,roughness:.92,metalness:0});
            staged.push({object,geometry:out.geometry,material});
            for(const key of ['sourceTriangles','outputTriangles','facadeTriangles','displacedVertices'])summary[key]+=out[key];
            summary.meshes++;
        }
        yield;
        for(const x of staged){
            geometries.add(x.object.geometry);
            for(const material of Array.isArray(x.object.material)?x.object.material:[x.object.material]){
                if(!material)continue;
                materials.add(material);
                for(const property of Object.values(material))if(property?.isTexture)textures.add(property);
            }
            x.object.geometry=x.geometry;x.object.material=x.material;
        }
        committed=true;
        for(const texture of textures){if(texture.image?.close)images.add(texture.image);texture.dispose();}
        for(const image of images)image.close();
        for(const m of materials)m.dispose();
        for(const g of geometries)g.dispose();
        return summary;
    }finally{
        if(!committed)for(const x of staged){x.geometry.dispose();x.material.dispose();}
    }
}

/** Synchronous counterpart for the offline coverage audit. */
export function bakeJongnoFacade(root,options){
    const job=stageFacade(root,options);
    for(let step=job.next();;step=job.next())if(step.done)return step.value;
}

/** One atomic scene replacement, with bounded cooperative work before it. */
export async function bakeJongnoFacadeAsync(root,{sliceMs=6,yieldControl=()=>new Promise(resolve=>setTimeout(resolve,0)),stillNeeded=()=>true,...options}={}){
    if(!Number.isFinite(sliceMs)||sliceMs<0||sliceMs>16)throw Error('Invalid facade time slice');
    const job=stageFacade(root,options);
    let since=performance.now();
    try{
        for(;;){
            if(!stillNeeded())throw new DOMException('Facade tile is no longer needed','AbortError');
            const step=job.next();
            if(step.done)return step.value;
            if(performance.now()-since>=sliceMs){
                await yieldControl();
                since=performance.now();
            }
        }
    }finally{job.return();}
}
