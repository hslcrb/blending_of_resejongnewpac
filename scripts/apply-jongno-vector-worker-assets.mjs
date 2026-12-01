// Apply files to a *local* existing OpenNext Worker package. Never uploads or deploys.
import {createHash} from 'node:crypto';
import {copyFile,lstat,link,mkdir,readFile,readdir,rename} from 'node:fs/promises';
import {dirname,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {vectorAssetFilename,vectorAssetURL} from '../src/jongnoVectorAssetPath.js';
const root=resolve(dirname(fileURLToPath(import.meta.url)),'..');
const [arg]=process.argv.slice(2);
if(!arg)throw Error('Usage: node scripts/apply-jongno-vector-worker-assets.mjs STAGED_VECTOR_DIR');
const from=resolve(arg,'model'), base=resolve(root,'.open-next/assets');
if(!(await lstat(base)).isDirectory())throw Error('OpenNext worker assets missing');
const old=resolve(base,'model/jongno-vworld/manifest.json');
const staged=resolve(from,'jongno-vworld/manifest.json');
const files=await readdir(resolve(from,'jongno-vector'),{withFileTypes:true});
const current=await readFile(old), next=JSON.parse(await readFile(staged));
const evidence=next.vectorEvidence, contentHash=bytes=>createHash('sha256').update(bytes).digest('hex');
const vector=new Map(next.chunks.filter(c=>c.kind==='building_vector').map(c=>[vectorAssetFilename(c.id,c.sha256),c]));
if(!evidence||contentHash(current)!==evidence.sourceManifestSha256||
    files.length!==evidence.exportCount||vector.size!==files.length)throw Error('Mismatched input or incomplete export');
const seen=new Set(), assets={files:0,largest:0};
async function scan(path){
    for(const row of await readdir(path,{withFileTypes:true})){
        const name=resolve(path,row.name);
        if(row.isSymbolicLink())throw Error('Symlink in asset bundle');
        if(row.isDirectory())await scan(name);
        else if(row.isFile()){
            assets.files++;assets.largest=Math.max(assets.largest,(await lstat(name)).size);
        }else throw Error('Unexpected asset type');
    }
}
await scan(base);
for(const file of files){
    if(!file.isFile()||!/^real-[A-Za-z0-9_-]+\.glb$/.test(file.name)||seen.has(file.name))throw Error('Invalid staged vector file');
    const c=vector.get(file.name), path=resolve(from,'jongno-vector',file.name);
    const bytes=await readFile(path);
    if(!c||c.url!==vectorAssetURL(c.id,c.sha256)||bytes.length!==c.bytes||contentHash(bytes)!==c.sha256)
        throw Error('Vector asset integrity mismatch: '+file.name);
    assets.largest=Math.max(assets.largest,bytes.length);seen.add(file.name);
}
if(assets.files+files.length>20000||assets.largest>25*1024*1024)
    throw Error('Would exceed Worker static asset limits');
const dest=resolve(base,'model/jongno-vector');
await mkdir(dest);
for(const file of files){
    const source=resolve(from,'jongno-vector',file.name), target=resolve(dest,file.name);
    try{await link(source,target)}catch(error){if(error.code!=='EXDEV')throw error;await copyFile(source,target);}
}
await copyFile(staged,old+'.vector-stage');
await rename(old+'.vector-stage',old);
console.log(JSON.stringify({verifiedVectorFiles:files.length,assets:assets.files+files.length,largestAssetBytes:assets.largest,mode:'local-package-only'}));
