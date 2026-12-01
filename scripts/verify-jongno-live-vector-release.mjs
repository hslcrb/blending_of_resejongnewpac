// Read-only verification of the publicly served assets; never builds or deploys.
import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {vectorAssetURL} from '../src/jongnoVectorAssetPath.js';

const manifestPath='/model/jongno-vworld/manifest.json';
const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
const photoKind=new Set(['textured_building','building_textured']);
const hashPattern=/^[a-f0-9]{64}$/;
const fileLimit=25*1024*1024;

function canonicalOrigin(value){
    const host=new URL(value);
    if(host.username||host.password||host.pathname!=='/'||host.search||host.hash||
        (host.protocol!=='https:'&&!(host.protocol==='http:'&&['localhost','127.0.0.1','[::1]'].includes(host.hostname))))
        throw Error('Use a canonical HTTPS origin, or a local HTTP test origin');
    return host;
}

async function fetchBounded(fetchImpl,url,max){
    const response=await fetchImpl(url,{redirect:'error',signal:AbortSignal.timeout(30_000)});
    if(!response.ok||!response.body){
        await response.body?.cancel();
        throw Error('HTTP '+response.status+' for '+url.pathname);
    }
    const stream=response.body.getReader(), chunks=[];
    let length=0;
    try{
        for(;;){
            const {value,done}=await stream.read();
            if(done)break;
            length+=value.byteLength;
            if(length>max)throw Error('HTTP asset exceeded byte limit: '+url.pathname);
            chunks.push(value);
        }
    }catch(error){
        await stream.cancel().catch(()=>{});
        throw error;
    }finally{stream.releaseLock();}
    return Buffer.concat(chunks,length);
}

export async function verifyLiveJongnoRelease({
    origin,manifestSha256,expectedTiles=4609,sampleIds=[],fetchImpl=fetch,
}){
    const host=canonicalOrigin(origin);
    if(!hashPattern.test(manifestSha256)||!Number.isSafeInteger(expectedTiles)||expectedTiles<1||
        !Array.isArray(sampleIds)||sampleIds.length>12||new Set(sampleIds).size!==sampleIds.length)
        throw Error('Invalid expected release identity or samples');
    // Use the canonical URL without a cache-busting query. This checks the
    // manifest available through the same URL a normal visitor would request.
    const bytes=await fetchBounded(fetchImpl,new URL(manifestPath,host),8*1024*1024);
    const got=digest(bytes);
    if(got!==manifestSha256)throw Error('Live manifest hash mismatch: expected '+manifestSha256+'; received '+got);
    const catalog=JSON.parse(bytes);
    if(catalog.version!==1||catalog.coordinateSystem!=='gltf-y-up'||!Array.isArray(catalog.chunks))
        throw Error('Unsupported live Jongno manifest');
    if(catalog.chunks.some(c=>photoKind.has(c.kind)))throw Error('Live catalog still lists photo fallback tiles');
    const chunks=new Map();
    for(const c of catalog.chunks.filter(c=>c.kind==='building_vector')){
        if(chunks.has(c.id)||!hashPattern.test(c.sha256)||c.url!==vectorAssetURL(c.id,c.sha256)||
            !Number.isSafeInteger(c.bytes)||c.bytes<28||c.bytes>fileLimit)
            throw Error('Invalid live vector tile identity');
        chunks.set(c.id,c);
    }
    if(chunks.size!==expectedTiles||catalog.vectorEvidence?.exportCount!==expectedTiles)
        throw Error('Unexpected number of deployed vector tiles');
    const rows=[...chunks.values()];
    const samples=sampleIds.length?sampleIds.map(id=>chunks.get(id)):[...new Set([rows[0],rows[Math.floor(rows.length/2)],rows.at(-1)])];
    if(samples.some(x=>!x))throw Error('Unknown requested live sample ID');
    const proof=[];
    for(const c of samples){
        const body=await fetchBounded(fetchImpl,new URL(c.url,host),c.bytes);
        if(body.length!==c.bytes||digest(body)!==c.sha256)throw Error('Live asset hash mismatch: '+c.id);
        if(body.toString('ascii',0,4)!=='glTF'||body.readUInt32LE(4)!==2||body.readUInt32LE(8)!==body.length)
            throw Error('Live asset is not GLB 2: '+c.id);
        proof.push({id:c.id,bytes:c.bytes,sha256:c.sha256,url:c.url});
    }
    return {origin:host.origin,manifestSha256,tiles:chunks.size,samples:proof};
}

if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
    const [origin,manifestPath,...sampleIds]=process.argv.slice(2);
    if(!origin||!manifestPath)throw Error('Usage: node scripts/verify-jongno-live-vector-release.mjs ORIGIN STAGED_MANIFEST.json [SAMPLE_ID...]');
    const manifest=await readFile(manifestPath);
    const out=await verifyLiveJongnoRelease({origin,manifestSha256:digest(manifest),sampleIds});
    console.log(JSON.stringify(out,null,2));
}
