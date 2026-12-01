// Verify a complete portable export and stage only generated assets, never overwrite public originals.
import {createHash} from 'node:crypto';
import {copyFile,link,lstat,mkdir,readFile,realpath,writeFile} from 'node:fs/promises';
import {basename,dirname,isAbsolute,relative,resolve,sep} from 'node:path';
import {fileURLToPath} from 'node:url';
import {assertJongnoVectorProvenance} from './jongno-vector-provenance.mjs';
import {vectorAssetFilename,vectorAssetURL} from '../src/jongnoVectorAssetPath.js';
const root=resolve(dirname(fileURLToPath(import.meta.url)),'..');
const [sourceArg,outArg]=process.argv.slice(2);
if(!sourceArg||!outArg)throw Error('Usage: node scripts/stage-jongno-vector-assets.mjs EXPORT_DIR EMPTY_STAGE_DIR');
const from=await realpath(sourceArg), target=resolve(outArg);
const out=resolve(await realpath(dirname(target)),basename(target));
const inside=relative(await realpath(root),out);
if(!inside||!isAbsolute(inside)&&inside!=='..'&&!inside.startsWith('..'+sep))throw Error('Stage outside the Git checkout');
const sourceBytes=await readFile(resolve(root,'public/model/jongno-vworld/manifest.json'));
const manifest=JSON.parse(sourceBytes), report=JSON.parse(await readFile(resolve(from,'results.json'))), baked=JSON.parse(await readFile(resolve(from,'export-manifest.json')));
const sha=data=>createHash('sha256').update(data).digest('hex');
const isPhoto=c=>c.kind==='textured_building'||c.kind==='building_textured';
const photos=manifest.chunks.filter(isPhoto);
const sourceManifestSha256=assertJongnoVectorProvenance(sourceBytes,manifest,report,baked);
if(baked.version!==1||baked.coordinateSystem!==manifest.coordinateSystem||baked.sourceCatalog!==photos.length||
   baked.files.length!==photos.length||report.stats.converted!==photos.length||report.errors.length||
   report.stats.textureSlots||report.stats.uvMeshes)throw Error('Incomplete export; keep current district manifest');
const index=new Map(baked.files.map(x=>[x.id,x])), stats=new Map(report.tiles.map(x=>[x.id,x]));
if(index.size!==photos.length||stats.size!==photos.length)throw Error('Repeated export IDs');
await mkdir(out,{recursive:false});
const vectorDir=resolve(out,'model/jongno-vector');
await mkdir(vectorDir,{recursive:true});
let bytes=0,priorBytes=0;
for(const photo of photos){
 const x=index.get(photo.id), s=stats.get(photo.id);
 if(!x||!s||s.error||s.textureSlots||s.uvMeshes||x.faces!==s.outputTriangles||x.featureCount!==s.featureCount||
    !/^real-[A-Za-z0-9_-]+$/.test(x.id)||x.file!==photo.id+'.glb'||!/^([a-f0-9]{64})$/.test(x.sha256))throw Error('Invalid export '+photo.id);
 const input=resolve(from,'glb',x.file), stat=await lstat(input);
 if(!stat.isFile()||stat.size!==x.bytes)throw Error('Missing local vector GLB '+x.id);
 if(sha(await readFile(input))!==x.sha256)throw Error('Vector GLB hash mismatch '+x.id);
 const dest=resolve(vectorDir,vectorAssetFilename(photo.id,x.sha256));
 try{await link(input,dest)}catch(error){if(error.code!=='EXDEV')throw error;await copyFile(input,dest);}
 bytes+=x.bytes;priorBytes+=photo.bytes;
}
const next={...manifest,vectorEvidence:{sourceManifestSha256,exportCount:photos.length,bytes,priorBytes},
 chunks:manifest.chunks.map(c=>{if(!isPhoto(c))return c;const x=index.get(c.id),s=stats.get(c.id);return {...c,kind:'building_vector',
    url:vectorAssetURL(c.id,x.sha256),bytes:x.bytes,sha256:x.sha256,vectorFaces:x.faces,sourceFaces:s.sourceTriangles,featureCount:s.featureCount,reliefFeatureCount:s.reliefFeatureCount,displacedVertices:s.displacedVertices};})};
const manifestDir=resolve(out,'model/jongno-vworld');
await mkdir(manifestDir,{recursive:true});
await writeFile(resolve(manifestDir,'manifest.json'),JSON.stringify(next,null,2)+'\n',{flag:'wx'});
console.log(JSON.stringify(next.vectorEvidence));
