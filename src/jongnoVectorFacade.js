import * as THREE from 'three';

// Photo shadows are only evidence for approximate relief, never measured depth.
// Budgets count actual output faces above the original tile geometry.
const MAX_EXTRA = 1800;
const MAX_DEPTH = .12;
const PLANAR_PROBES=[[1/3,1/3],[.5,.25],[.25,.5],[.25,.25],
    [1/6,1/6],[2/3,1/6],[1/6,2/3],[.5,1/6],[1/6,.5]];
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
    const batch=g.getAttribute('_batchid')??g.getAttribute('batchid')??g.getAttribute('_BATCHID');
    const count=g.index?.count??p?.count;
    if(!p||p.itemSize<3||!Number.isSafeInteger(count)||count<3||count%3||object.isSkinnedMesh||object.isInstancedMesh||
        Object.keys(g.morphAttributes).length||batch&&(batch.itemSize!==1||batch.count!==p.count))throw Error('Unsupported Jongno facade geometry');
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
    return {object,g,p,uv,batch,count,binds,
        geometryGroups:g.groups.length?g.groups:[{start:0,count,materialIndex:0}],
        normalMatrix:new THREE.Matrix3().getNormalMatrix(object.matrixWorld),
        linear:new THREE.Matrix3().setFromMatrix4(object.matrixWorld)};
}

function* describeFaces(d) {
    const {p,uv,batch,g,count,geometryGroups,binds,normalMatrix,linear}=d;
    const faces=[],featureIds=new Set();
    const vv=[new THREE.Vector3(),new THREE.Vector3(),new THREE.Vector3()];
    const ab=new THREE.Vector3(),ac=new THREE.Vector3(),normal=new THREE.Vector3(),world=new THREE.Vector3(),worldAC=new THREE.Vector3(),normalScale=new THREE.Vector3();
    const color=new THREE.Color();
    let lastGroup=0,mixedFeatureTriangles=0;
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
        const features=batch?slots.map(j=>batch.getX(j)):null;
        if(features?.some(x=>!Number.isInteger(x)||x<0||x>65535))throw Error('Invalid Jongno feature ID');
        for(const id of features??[])featureIds.add(id);
        const mixed=Boolean(features&&features.some(x=>x!==features[0]));
        if(mixed)mixedFeatureTriangles++;
        if(tex&&!tex.every(a=>a.every(Number.isFinite)))throw Error('Non-finite facade UV');
        ab.subVectors(vv[1],vv[0]);ac.subVectors(vv[2],vv[0]);normal.crossVectors(ab,ac);
        // Dimension tests are in world metres, even on a scaled GLTF node.
        const area=world.copy(ab).applyMatrix3(linear).cross(worldAC.copy(ac).applyMatrix3(linear)).length()*.5;
        normal.normalize();
        const worldNormal=world.copy(normal).applyMatrix3(normalMatrix).normalize();
        const normScale=normalScale.copy(normal).applyMatrix3(linear).length();
        const relief=Boolean(!mixed&&binding.sample&&area>.15&&Math.abs(worldNormal.y)<.38&&normScale>1e-8);
        faces.push({xyz,tex,features,binding,area,relief,
            planar:!mixed&&Boolean(features&&binding.sample)&&area>.15,normal:normal.toArray(),normScale,index:i});
    }

    return {...d,faces,featureIds,mixedFeatureTriangles};
}

function makeRelief(face,steps,depth){
    const grid=[],values=[];
    for(let i=0;i<=steps;i++)for(let j=0;j<=steps-i;j++){
        const tex=interpolate(...face.tex,i/steps,j/steps);
        const rgb=sampleColor(face.binding,tex),light=luminance(rgb);
        grid.push({i,j,rgb,light});values.push(light);
    }
    if(Math.max(...values)-Math.min(...values)<.14)return null;
    const mean=values.reduce((a,b)=>a+b,0)/values.length;
    let changed=0;
    for(const point of grid){
        const margin=Math.min(point.i,point.j,steps-point.i-point.j);
        point.delta=margin?-(depth/face.normScale)*clamp((mean-point.light-.075)/.32)*Math.min(1,margin/2):0;
        if(Math.abs(point.delta)>1e-8)changed++;
    }
    return changed?{steps,grid,changed}:null;
}

function* allocateTile(descriptions,budget,depth){
    const candidates=[], groups=new Map(), planarGroups=new Map(), chosen=new Map(), reliefIds=new Set();
    const reliefUses=new Map(), expansions=[];
    let planarFeatureCount=0;
    const workingSample=new THREE.Color(), displaySample=new THREE.Color();
    const gammaSample=linear=>displaySample.setRGB(...linear).getRGB({},THREE.SRGBColorSpace);
    let used=0,displacedVertices=0;
    for(let i=0;i<descriptions.length;i++){
        const {faces}=descriptions[i];
        for(let j=0;j<faces.length;j++){
            if(j%128===0)yield;
            const face=faces[j];
            if(face.planar){
                const key=face.features[0];
                if(!planarGroups.has(key))planarGroups.set(key,[]);
                planarGroups.get(key).push(face);
            }
            if(!face.relief)continue;
            candidates.push(face);
            // Missing source IDs are grouped by original primitive, but never
            // invented or substituted for a known VWorld feature.
            const key=face.features?.[0]??-(i+1);
            if(!groups.has(key))groups.set(key,[]);
            groups.get(key).push(face);
        }
    }
    const largest=(a,b)=>b.area-a.area||a.xyz[0][0]-b.xyz[0][0]||a.xyz[0][1]-b.xyz[0][1]||
        a.xyz[0][2]-b.xyz[0][2]||a.index-b.index;
    function use(face,steps,expansion=false){
        const cost=steps**2-1;
        if(chosen.has(face)||used+cost>budget)return false;
        const detail=makeRelief(face,steps,depth);
        if(!detail)return false;
        chosen.set(face,detail);used+=cost;displacedVertices+=detail.changed;
        if(face.features){
            const id=face.features[0];
            reliefIds.add(id);reliefUses.set(id,(reliefUses.get(id)??0)+1);
        }
        if(expansion)expansions.push(face);
        return true;
    }
    // First give each eligible feature a chance at one low-cost wall, across
    // all primitives. Use the remainder on larger surfaces across the tile.
    let sampled=0;
    for(const key of [...groups.keys()].sort((a,b)=>a-b)){
        if(used+24>budget)break;
        for(const face of groups.get(key).sort(largest)){
            if(sampled++%12===0)yield;
            if(use(face,5))break;
        }
    }
    if(used+24<=budget){
        for(const face of candidates.sort(largest)){
            if(sampled++%12===0)yield;
            const steps=face.area>=16?7:face.area>=4?6:5;
            if(used+24>budget)break;
            use(face,used+steps**2-1<=budget?steps:5,true);
        }
    }
    // Preserve at least one relief face for every originally refined feature.
    // If necessary, trade a *redundant* late expansion for colour coverage on
    // another feature. A centre fan never adds points to boundary edges.
    let facadeTriangles=chosen.size;
    function makePlanarRoom(){
        while(used+2>budget&&expansions.length){
            const face=expansions.pop(), id=face.features?.[0];
            if(id===undefined||reliefUses.get(id)<=1)continue;
            const detail=chosen.get(face);
            chosen.delete(face); reliefUses.set(id,reliefUses.get(id)-1);
            used-=detail.steps**2-1; displacedVertices-=detail.changed;facadeTriangles--;
        }
        return used+2<=budget;
    }
    planar: for(const id of [...planarGroups.keys()].sort((a,b)=>a-b)){
        if(used+2>budget&&!expansions.length)break;
        if(reliefIds.has(id))continue;
        for(const face of planarGroups.get(id).sort(largest)){
            if(sampled++%12===0)yield;
            const corner=face.tex.map(uv=>sampleColor(face.binding,uv));
            const linearCorners=corner.map(rgb=>vertexColor(workingSample,rgb,face.binding));
            let probe=null;
            for(const [u,v] of PLANAR_PROBES){
                const actual=sampleColor(face.binding,interpolate(...face.tex,u,v));
                const observed=gammaSample(vertexColor(workingSample,actual,face.binding));
                const inferred=gammaSample(interpolate(...linearCorners,u,v));
                if(['r','g','b'].some(key=>Math.abs(observed[key]-inferred[key])>.025)){
                    probe={u,v,rgb:actual};
                    break;
                }
            }
            if(!probe)continue;
            if(!makePlanarRoom())break planar;
            chosen.set(face,{planar:true,corner,probe});
            used+=2;planarFeatureCount++;
            break;
        }
    }
    return {chosen,facadeTriangles,displacedVertices,reliefFeatureCount:reliefIds.size,planarFeatureCount,planarTriangles:planarFeatureCount};
}

function* writeDescriptor({faces,batch},chosen){
    const positions=[],colors=[],indices=[],featureValues=[];
    const color=new THREE.Color();
    function point(xyz,rgb,binding,feature){
        const index=positions.length/3;
        positions.push(...xyz);
        if(batch)featureValues.push(feature);
        colors.push(...vertexColor(color,rgb,binding));
        return index;
    }
    for(const face of faces){
        if(face.index%96===0)yield;
        const detail=chosen.get(face);
        if(!detail){
            const ids=face.xyz.map((xyz,j)=>point(xyz,face.binding.sample?sampleColor(face.binding,face.tex[j]):null,face.binding,face.features?.[j]));
            indices.push(...ids);continue;
        }
        if(detail.planar){
            const feature=face.features[0], ids=face.xyz.map((xyz,i)=>point(xyz,detail.corner[i],face.binding,feature));
            const {u,v,rgb}=detail.probe;
            const middle=point(interpolate(...face.xyz,u,v),rgb,face.binding,feature);
            indices.push(ids[0],ids[1],middle,ids[1],ids[2],middle,ids[2],ids[0],middle);
            continue;
        }
        const ids=Array.from({length:detail.steps+1},()=>[]);
        for(const q of detail.grid){
            const xyz=interpolate(...face.xyz,q.i/detail.steps,q.j/detail.steps);
            ids[q.i][q.j]=point(xyz.map((v,k)=>v+q.delta*face.normal[k]),q.rgb,face.binding,face.features?.[0]);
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
    // GLTFExporter prefixes the custom "batchid" name, serializing _BATCHID.
    if(batch)geometry.setAttribute('batchid',new THREE.Float32BufferAttribute(featureValues,1));
    geometry.setIndex(indices);geometry.computeVertexNormals();geometry.computeBoundingSphere();
    return {geometry,sourceTriangles:faces.length,outputTriangles:indices.length/3};
}

// glTF stores linear vertex colours; compare the same interpolation used by
// the renderer, then express the threshold in display sRGB signal units.
function vertexColor(color,rgb,binding){
    if(!binding.sample)return [clamp(binding.base.r),clamp(binding.base.g),clamp(binding.base.b)];
    const source=binding.map?.colorSpace===THREE.LinearSRGBColorSpace?THREE.LinearSRGBColorSpace:THREE.SRGBColorSpace;
    color.setRGB(...rgb,source).multiply(binding.base);
    return [clamp(color.r),clamp(color.g),clamp(color.b)];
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
    const samplers=new Map(),staged=[],geometries=new Set(),materials=new Set(),textures=new Set(),images=new Set(),meshes=[],prepared=[];
    const summary={meshes:0,sourceTriangles:0,outputTriangles:0,facadeTriangles:0,displacedVertices:0,mixedFeatureTriangles:0,featureCount:0,reliefFeatureCount:0,planarFeatureCount:0,planarTriangles:0,textureSlots:0};
    const features=new Set();
    let committed=false;
    root.traverse(o=>{if(o.isMesh)meshes.push(o);});
    try{
        if(!meshes.length)throw Error('No Jongno facade meshes');
        for(const object of meshes){
            yield;
            const descriptor=mapDescriptor(object,readMap,samplers);
            prepared.push(yield* describeFaces(descriptor));
        }
        const {chosen,...detail}=yield* allocateTile(prepared,maxExtraTriangles,depth);
        Object.assign(summary,detail);
        for(const description of prepared){
            const out=yield* writeDescriptor(description,chosen);
            const material=new THREE.MeshStandardMaterial({vertexColors:true,roughness:.92,metalness:0});
            staged.push({object:description.object,geometry:out.geometry,material});
            for(const key of ['sourceTriangles','outputTriangles'])summary[key]+=out[key];
            summary.mixedFeatureTriangles+=description.mixedFeatureTriangles;
            for(const id of description.featureIds)features.add(id);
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
        summary.featureCount=features.size;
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
