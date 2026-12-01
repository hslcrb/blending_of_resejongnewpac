// Apply files to a *local* existing OpenNext Worker package. Never uploads or deploys.
import {createHash} from 'node:crypto';
import {copyFile,lstat,mkdir,mkdtemp,readFile,readdir,rename,rm,writeFile} from 'node:fs/promises';
import {dirname,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {vectorAssetFilename,vectorAssetURL} from '../src/jongnoVectorAssetPath.js';

const digest=bytes=>createHash('sha256').update(bytes).digest('hex');

async function verifyDirectory(path,expected){
    const files=await readdir(path,{withFileTypes:true});
    if(files.length!==expected.size)throw Error('Incomplete or unexpected vector asset directory');
    let largest=0;
    for(const file of files){
        const chunk=expected.get(file.name);
        if(!file.isFile()||!chunk)throw Error('Unexpected vector asset: '+file.name);
        const bytes=await readFile(resolve(path,file.name));
        if(bytes.length!==chunk.bytes||digest(bytes)!==chunk.sha256)
            throw Error('Vector asset integrity mismatch: '+file.name);
        largest=Math.max(largest,bytes.length);
    }
    return largest;
}

async function scan(path,skip,assets,manifestPath,manifestSize){
    for(const row of await readdir(path,{withFileTypes:true})){
        const name=resolve(path,row.name);
        if(name===skip)continue;
        if(row.isDirectory())await scan(name,skip,assets,manifestPath,manifestSize);
        else if(row.isFile()){
            assets.files++;assets.largest=Math.max(assets.largest,name===manifestPath?manifestSize:(await lstat(name)).size);
        }else throw Error('Unexpected asset type');
    }
}

async function isDirectory(path){
    try{
        if(!(await lstat(path)).isDirectory())throw Error('Expected directory: '+path);
        return true;
    }catch(error){
        if(error.code==='ENOENT')return false;
        throw error;
    }
}

export async function applyVectorAssets(from,base){
    if(!await isDirectory(base))throw Error('OpenNext worker assets missing');
    const old=resolve(base,'model/jongno-vworld/manifest.json');
    const source=resolve(from,'jongno-vector'), dest=resolve(base,'model/jongno-vector');
    const manifest=await readFile(resolve(from,'jongno-vworld/manifest.json'));
    const next=JSON.parse(manifest), evidence=next.vectorEvidence;
    const eligible=current=>current.equals(manifest)||(evidence&&digest(current)===evidence.sourceManifestSha256);
    const expected=new Map();
    for(const c of next.chunks.filter(c=>c.kind==='building_vector')){
        const filename=vectorAssetFilename(c.id,c.sha256);
        if(expected.has(filename)||c.url!==vectorAssetURL(c.id,c.sha256))
            throw Error('Duplicate or mismatched vector URL');
        expected.set(filename,c);
    }
    if(!evidence||expected.size===0||expected.size!==evidence.exportCount||!eligible(await readFile(old)))
        throw Error('Mismatched input or incomplete export');
    if(!await isDirectory(source))throw Error('Staged vector directory missing');

    const largest=await verifyDirectory(source,expected);
    const assets={files:0,largest}; await scan(base,dest,assets,old,manifest.length);
    if(assets.files+expected.size>20000||assets.largest>25*1024*1024)
        throw Error('Would exceed Worker static asset limits');

    // Work on the same filesystem, outside the served asset tree. Only a complete
    // directory is renamed into the live package; an orphan after SIGKILL is not served.
    const transaction=await mkdtemp(resolve(dirname(base),'.jongno-vector-stage-'));
    try{
        if(!await isDirectory(dest)){
            const pending=resolve(transaction,'geometry');
            await mkdir(pending);
            for(const filename of expected.keys())
                await copyFile(resolve(source,filename),resolve(pending,filename));
            await verifyDirectory(pending,expected);
            try{await rename(pending,dest)}catch(error){
                if(!['EEXIST','ENOTEMPTY'].includes(error.code))throw error;
            }
        }
        await verifyDirectory(dest,expected);
        const current=await readFile(old);
        if(!eligible(current))throw Error('Manifest changed during staging');
        if(!current.equals(manifest)){
            const pending=resolve(transaction,'manifest.json');
            await writeFile(pending,manifest);
            await rename(pending,old);
        }
    }finally{
        await rm(transaction,{recursive:true,force:true});
    }
    return {verifiedVectorFiles:expected.size,assets:assets.files+expected.size,largestAssetBytes:assets.largest,mode:'local-package-only'};
}

const script=fileURLToPath(import.meta.url);
if(process.argv[1]&&resolve(process.argv[1])===script){
    const [arg]=process.argv.slice(2);
    if(!arg)throw Error('Usage: node scripts/apply-jongno-vector-worker-assets.mjs STAGED_VECTOR_DIR');
    console.log(JSON.stringify(await applyVectorAssets(resolve(arg,'model'),resolve(dirname(script),'../.open-next/assets'))));
}
