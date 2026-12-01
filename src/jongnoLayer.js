import * as THREE from 'three';
import {disposeModelResources} from './modelResources.js';
import {bakeJongnoFacadeAsync} from './jongnoVectorFacade.js';
import {vectorAssetURL} from './jongnoVectorAssetPath.js';
import {isJongnoVectorByteIdentity} from './jongnoVectorBytes.js';

const MANIFEST='/model/jongno-vworld/manifest.json';
const VISIBLE_KINDS=new Set(['terrain','district_terrain','reference_surface','building','buildings','road','roads','water','building_textured','textured_building','covered_buildings_fallback','building_vector']);
const isPhoto=chunk=>chunk.kind==='textured_building'||chunk.kind==='building_textured';
const isActual=chunk=>isPhoto(chunk)||chunk.kind==='building_vector';
const signature=chunk=>`${chunk.url}:${chunk.bytes||0}:${chunk.sha256||''}`;

export function validateJongnoManifest(value) {
    if(value?.version!==1 || value.coordinateSystem!=='gltf-y-up' || !Array.isArray(value.chunks))
        throw new Error('Unsupported Jongno manifest');
    const ids=new Set();
    for(const chunk of value.chunks) {
        if(typeof chunk.id!=='string'||ids.has(chunk.id)||typeof chunk.url!=='string'||!['/model/jongno-vworld/','/model/jongno-real/','/model/jongno-vector/'].some(prefix=>chunk.url.startsWith(prefix))||chunk.url.includes('..'))
            throw new Error('Invalid Jongno chunk identity');
        if(chunk.kind==='building_vector'&&(!isJongnoVectorByteIdentity(chunk)||chunk.url!==vectorAssetURL(chunk.id,chunk.sha256)))
            throw new Error('Invalid Jongno vector tile path');
        ids.add(chunk.id);
        if(!['min','max'].every(key=>Array.isArray(chunk.bounds?.[key])&&chunk.bounds[key].length===3&&chunk.bounds[key].every(Number.isFinite))||chunk.bounds.min.some((v,i)=>v>chunk.bounds.max[i]))
            throw new Error('Invalid Jongno bounds');
        if(chunk.fallbackFor!==undefined&&(!Array.isArray(chunk.fallbackFor)||!chunk.fallbackFor.every(id=>typeof id==='string')))
            throw new Error('Invalid fallback tile identities');
    }
    return value;
}

function boundaryMask(rings) {
    if(!Array.isArray(rings)||!rings.length)return null;
    const points=rings.flat();
    if(!points.every(p=>Array.isArray(p)&&p.length===2&&p.every(Number.isFinite)))return null;
    const xs=points.map(p=>p[0]),zs=points.map(p=>p[1]);
    const minX=Math.min(...xs),maxX=Math.max(...xs),minZ=Math.min(...zs),maxZ=Math.max(...zs);
    if(maxX===minX||maxZ===minZ)return null;
    const size=1024,source=document.createElement('canvas'),canvas=document.createElement('canvas');
    source.width=source.height=canvas.width=canvas.height=size;
    const context=source.getContext('2d'),blurred=canvas.getContext('2d');
    if(!context||!blurred)return null;
    context.fillStyle='black';context.fillRect(0,0,size,size);
    context.beginPath();
    for(const ring of rings) {
        ring.forEach(([x,z],i)=>context[i?'lineTo':'moveTo']((x-minX)/(maxX-minX)*size,size-(z-minZ)/(maxZ-minZ)*size));
        context.closePath();
    }
    context.fillStyle='white';context.fill();
    // Erode before blurring so geometry reaches zero opacity before its cut
    // edge. This is a visual uncertainty margin, never an added ground plane.
    const feather=150/Math.max(maxX-minX,maxZ-minZ)*size;
    context.lineWidth=feather*1.6;context.lineJoin='round';context.strokeStyle='black';context.stroke();
    blurred.filter=`blur(${Math.max(2,feather*.65)}px)`;blurred.drawImage(source,0,0);
    const texture=new THREE.CanvasTexture(canvas);
    texture.wrapS=texture.wrapT=THREE.ClampToEdgeWrapping;
    texture.minFilter=texture.magFilter=THREE.LinearFilter;
    return {texture,bounds:new THREE.Vector4(minX,minZ,maxX-minX,maxZ-minZ)};
}

function inspectVectorTile(root,chunk){
    let faces=0;const features=new Set();
    root.traverse(object=>{
        if(!object.isMesh)return;
        const g=object.geometry,p=g?.getAttribute('position'),colors=g?.getAttribute('color');
        const count=g?.index?.count??p?.count;
        const materials=Array.isArray(object.material)?object.material:[object.material];
        if(!p||!colors||colors.count!==p.count||g.getAttribute('uv')||!Number.isSafeInteger(count)||count<3||count%3||
            materials.some(m=>!m?.vertexColors||Object.values(m).some(value=>value?.isTexture)))
            throw Error('Invalid untextured vector GLB');
        if(chunk.featureCount!==undefined){
            const attr=g.getAttribute('_batchid');
            if(!attr||attr.count!==p.count)throw Error('Missing portable vector feature IDs');
            for(let i=0;i<count;i++)features.add(attr.getX(g.index?g.index.getX(i):i));
        }
        faces+=count/3;
    });
    if(!faces||chunk.vectorFaces!==undefined&&chunk.vectorFaces!==faces||chunk.featureCount!==undefined&&features.size!==chunk.featureCount)throw Error('Incorrect vector triangle count');
    return {sourceTriangles:chunk.sourceFaces??faces,outputTriangles:faces,displacedVertices:chunk.displacedVertices??0};
}

export function createJongnoLayer({scene,camera,loadGltf,onReady=()=>{},onProgress=()=>{},loadDistance=900,unloadDistance=1200,unloadDelay=15000,
    maxActualTiles=typeof navigator!=='undefined'&&navigator.deviceMemory<=4?48:typeof window!=='undefined'&&window.innerWidth<768?60:150}) {
    const group=new THREE.Group();group.name='Jongno · VWorld and measured terrain';scene.add(group);
    const controller=new AbortController(),loaded=new Map(),pending=new Map(),inflight=new Map(),failed=new Set(),vectorFailed=new Set();
    const uniforms={jongnoMask:{value:null},jongnoMaskBounds:{value:new THREE.Vector4()},jongnoMaskEnabled:{value:0},jongnoHaze:{value:scene.fog?.color||new THREE.Color(.53,.69,.78)}};
    let bakeQueue=Promise.resolve(),ranked=[],rankIndex=0;
    let destroyed=false,active=0,manifestBusy=false,lastRefresh=-Infinity,lastPump=-Infinity,boundaryKey='',desired=new Set(),catalog=new Map(),baseIds=new Set(),now=0;
    let coarseReadyLast=false,coarseCleanupPending=false;
    function decorate(root) {
        root.traverse(object=>{
            if(!object.isMesh)return;
            object.castShadow=false;object.receiveShadow=true;
            for(const material of Array.isArray(object.material)?object.material:[object.material]) {
                if(!material||material.userData.jongnoBoundary)continue;
                material.userData.jongnoBoundary=true;material.fog=true;
                const previous=material.onBeforeCompile;
                material.onBeforeCompile=shader=>{
                    previous?.(shader);
                    Object.assign(shader.uniforms,uniforms);
                    shader.vertexShader='varying vec3 vJongnoPosition;\n'+shader.vertexShader;
                    shader.vertexShader=shader.vertexShader.replace('#include <worldpos_vertex>','#include <worldpos_vertex>\nvJongnoPosition=(modelMatrix*vec4(transformed,1.0)).xyz;');
                    shader.fragmentShader='varying vec3 vJongnoPosition;\nuniform sampler2D jongnoMask;\nuniform vec4 jongnoMaskBounds;\nuniform float jongnoMaskEnabled;\nuniform vec3 jongnoHaze;\n'+shader.fragmentShader;
                    shader.fragmentShader=shader.fragmentShader.replace('#include <tonemapping_fragment>',`
                        if(jongnoMaskEnabled>0.5){
                            vec2 uv=(vJongnoPosition.xz-jongnoMaskBounds.xy)/jongnoMaskBounds.zw;
                            float opacity=smoothstep(.12,.88,texture2D(jongnoMask,uv).r);
                            gl_FragColor.rgb=mix(jongnoHaze,gl_FragColor.rgb,opacity);
                        }
                        #include <tonemapping_fragment>`);
                };
                material.customProgramCacheKey=()=>`jongno-atmosphere-v2`;
                material.needsUpdate=true;
            }
        });
    }
    function stillWanted(chunk) {
        return !destroyed&&desired.has(chunk.id)&&catalog.has(chunk.id)&&signature(catalog.get(chunk.id))===signature(chunk);
    }
    function bakeTile(root,chunk) {
        const next=bakeQueue.then(async()=>{
            // At most one conversion enters a browser frame. Tile loading and
            // eviction still keep the original request and residency limits.
            if(!stillWanted(chunk))return null;
            if(typeof requestAnimationFrame==='function')await new Promise(resolve=>requestAnimationFrame(resolve));
            if(!stillWanted(chunk))return null;
            return bakeJongnoFacadeAsync(root,{maxExtraTriangles:maxActualTiles<=60?1050:1800,stillNeeded:()=>stillWanted(chunk)});
        });
        bakeQueue=next.catch(()=>{});
        return next;
    }
    function distance(chunk){
        const {min,max}=chunk.bounds,{x,y,z}=camera.position;
        return Math.hypot(Math.max(min[0]-x,0,x-max[0]),Math.max(min[1]-y,0,y-max[1]),Math.max(min[2]-z,0,z-max[2]));
    }
    function priority(chunk){
        const d=distance(chunk);
        if(chunk.kind==='terrain'||chunk.kind==='district_terrain')return -1e12+d;
        if(chunk.kind==='covered_buildings_fallback')
            return d<=250 ? d-500 : d+250;
        return d+(isActual(chunk)?50:-500);
    }
    function remove(id) {const item=loaded.get(id);if(item){disposeModelResources(item.root);loaded.delete(id);}}
    function syncVisibility() {
        if(destroyed)return;
        const coarseReady=baseIds.size>0&&[...baseIds].every(id=>loaded.get(id)?.signature===signature(catalog.get(id)));
        const announceReady=coarseReady&&!coarseReadyLast;
        coarseReadyLast=coarseReady;
        if(coarseReady&&coarseCleanupPending){
            for(const [id,item]of loaded)if(!catalog.has(id)&&!isActual(item.chunk))remove(id);
            coarseCleanupPending=false;
        }
        const matches=(id,item)=>{
            const current=catalog.get(id);
            return Boolean(current&&item.signature===signature(current));
        };
        const stale=new Map(),replacing=new Set(),vector=[];
        let actual=0;
        for(const [id,item]of loaded)if(isActual(item.chunk)){
            if(matches(id,item)){
                item.root.visible=true;actual++;
                if(item.vector)vector.push(item.vector);
            }else stale.set(id,item);
        }
        for(const item of loaded.values())if(item.chunk.kind==='covered_buildings_fallback'){
            const replacements=item.chunk.fallbackFor;
            // A cached older mesh is never current coverage. Keep coarse visible
            // while a same-ID revision loads or its downloaded bytes fail.
            item.root.visible=!(replacements?.length&&replacements.every(id=>{
                const current=loaded.get(id);
                return current?.root.parent===group&&isActual(current.chunk)&&matches(id,current);
            }));
            if(stale.size&&item.root.visible)
                for(const id of replacements??[])if(stale.has(id))replacing.add(id);
        }
        let displayedStale=0;
        for(const [id,item]of stale){
            // Some real tiles have no coarse substitute. Show only the last
            // validated geometry as a visual fallback, never as current data.
            item.root.visible=!replacing.has(id);
            if(item.root.visible&&item.vector)displayedStale++;
        }
        group.userData.loadedChunks=loaded.size;
        group.userData.loadedActualTiles=actual;
        group.userData.loadedVectorTiles=vector.length;
        group.userData.displayedStaleVectorTiles=displayedStale;
        group.userData.vectorSourceFaces=vector.reduce((n,row)=>n+row.sourceTriangles,0);
        group.userData.vectorOutputFaces=vector.reduce((n,row)=>n+row.outputTriangles,0);
        group.userData.vectorDisplacedVertices=vector.reduce((n,row)=>n+row.displacedVertices,0);
        group.userData.vectorFailedTiles=vectorFailed.size;
        group.userData.expectedChunks=desired.size;
        onProgress(group.userData);
        if(announceReady&&!destroyed)onReady();
    }
    function select() {
        if(destroyed)return;
        const candidates=[];baseIds=new Set();
        for(const chunk of catalog.values()){
            if(!isActual(chunk)){baseIds.add(chunk.id);continue;}
            const d=distance(chunk),resident=loaded.get(chunk.id);
            if(d<=loadDistance){if(resident)resident.lastNeeded=now;candidates.push({chunk,d});}
            else if(resident&&d<=unloadDistance&&now-resident.lastNeeded<unloadDelay)candidates.push({chunk,d});
        }
        candidates.sort((a,b)=>a.d-b.d);
        desired=new Set([...baseIds,...candidates.slice(0,maxActualTiles).map(item=>item.chunk.id)]);
        // Evict the furthest real tiles before scheduling replacements, so
        // textures and geometry remain bounded even during a large camera jump.
        for(const [id,item]of loaded)if(isActual(item.chunk)&&!desired.has(id))remove(id);
        for(const id of pending.keys())if(!desired.has(id))pending.delete(id);
        for(const id of desired){const chunk=catalog.get(id);if(!inflight.has(id)&&!failed.has(id)&&loaded.get(id)?.signature!==signature(chunk))pending.set(id,chunk);}
        // Score once at this camera selection, not for every comparison of
        // every dispatch. The map remains the source of truth for eviction.
        ranked=[...pending.values()].map(chunk=>({chunk,score:priority(chunk)})).sort((a,b)=>a.score-b.score);
        rankIndex=0;
        syncVisibility();
    }
    function pump() {
        if(destroyed)return;
        while(active<6&&rankIndex<ranked.length) {
            const {chunk}=ranked[rankIndex++];
            if(pending.get(chunk.id)!==chunk)continue;
            pending.delete(chunk.id);active++;
            inflight.set(chunk.id,chunk);
            const expectedVector=chunk.kind==='building_vector'?{bytes:chunk.bytes,sha256:chunk.sha256}:undefined;
            loadGltf(chunk.url,{signal:controller.signal,expectedVector}).then(async gltf=>{
                const root=gltf.scene;
                if(!stillWanted(chunk)){disposeModelResources(root);return;}
                let vector=null;
                if(isActual(chunk)){
                    try{vector=isPhoto(chunk)?await bakeTile(root,chunk):inspectVectorTile(root,chunk);}
                    catch(error){disposeModelResources(root);throw error;}
                    if(!vector||!stillWanted(chunk)){disposeModelResources(root);return;}
                }
                decorate(gltf.scene);gltf.scene.userData.jongnoKind=chunk.kind;gltf.scene.userData.jongnoBounds=chunk.bounds;group.add(gltf.scene);
                const old=loaded.get(chunk.id);if(old){old.root.removeFromParent();disposeModelResources(old.root);}
                loaded.set(chunk.id,{root:gltf.scene,signature:signature(chunk),chunk,vector,lastNeeded:now});
                // The settlement path below publishes the committed result once.
            }).catch(error=>{
                if(error.name!=='AbortError'&&stillWanted(chunk)){
                    failed.add(chunk.id);if(isActual(chunk))vectorFailed.add(chunk.id);group.userData.partial=true;
                }
            })
                .finally(()=>{active--;inflight.delete(chunk.id);pump();syncVisibility();});
        }
    }
    async function refresh() {
        if(destroyed||manifestBusy)return;
        manifestBusy=true;
        try {
            const response=await fetch(MANIFEST,{signal:controller.signal,cache:'no-store'});
            if(!response.ok)throw new Error('Jongno model unavailable');
            const manifest=validateJongnoManifest(await response.json());
            const nextBoundaryKey=JSON.stringify(manifest.boundaryRings||[]);
            group.userData.jongnoBoundaryRings=manifest.boundaryRings||null;
            if(nextBoundaryKey!==boundaryKey){
                const mask=boundaryMask(manifest.boundaryRings);
                uniforms.jongnoMask.value?.dispose();uniforms.jongnoMask.value=mask?.texture||null;
                if(mask)uniforms.jongnoMaskBounds.value.copy(mask.bounds);
                uniforms.jongnoMaskEnabled.value=mask?1:0;boundaryKey=nextBoundaryKey;
            }
            catalog=new Map(manifest.chunks.filter(chunk=>!chunk.hidden&&VISIBLE_KINDS.has(chunk.kind)).map(chunk=>[chunk.id,chunk]));
            coarseCleanupPending=true;
            failed.clear();vectorFailed.clear();group.userData.partial=false;
            select();pump();
        } catch(error) {if(error.name!=='AbortError')group.userData.partial=true;}
        finally {manifestBusy=false;}
    }
    return {group,
        update(time){now=time;if(time-lastRefresh>60000){lastRefresh=time;void refresh();}if(time-lastPump>500){lastPump=time;select();pump();}},
        dispose(){destroyed=true;controller.abort();pending.clear();ranked=[];for(const item of loaded.values())disposeModelResources(item.root);loaded.clear();uniforms.jongnoMask.value?.dispose();group.removeFromParent();}
    };
}
