// Deterministic tile-local feature coverage, independent of Three/glTF rendering.
import {createHash} from 'node:crypto';
import {readFile,writeFile} from 'node:fs/promises';
import {dirname,resolve} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
const hex=/^[a-f0-9]{64}$/;
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const integers=new Map([[5121,[1,'readUInt8']],[5123,[2,'readUInt16LE']],[5125,[4,'readUInt32LE']]]);
const scalar=new Map([...integers,[5126,[4,'readFloatLE']]]);

function splitGlb(bytes){
 if(bytes.length<28||bytes.readUInt32LE(0)!==0x46546c67||bytes.readUInt32LE(4)!==2||
    bytes.readUInt32LE(8)!==bytes.length||bytes.readUInt32LE(16)!==0x4e4f534a)throw Error('Invalid GLB header');
 const length=bytes.readUInt32LE(12),offset=20+length;
 if(offset+8>bytes.length||bytes.readUInt32LE(offset+4)!==0x004e4942||
    offset+8+bytes.readUInt32LE(offset)!==bytes.length)throw Error('Invalid binary GLB chunk');
 return {doc:JSON.parse(bytes.subarray(20,offset).toString('utf8')),data:bytes.subarray(offset+8)};
}

function readScalar(doc,data,id,types){
 const a=doc.accessors?.[id],v=doc.bufferViews?.[a?.bufferView],kind=types.get(a?.componentType);
 if(!a||!v||!kind||a.type!=='SCALAR'||a.sparse||a.normalized||v.buffer!==0||
    !Number.isSafeInteger(a.count)||a.count<1)throw Error('Unsupported GLB scalar attribute');
 const [size,fn]=kind, start=(v.byteOffset??0)+(a.byteOffset??0), stride=v.byteStride??size;
 if(![start,stride,v.byteLength].every(Number.isSafeInteger)||start<0||stride<size||
    (a.byteOffset??0)+(a.count-1)*stride+size>v.byteLength||start+(a.count-1)*stride+size>data.length)
     throw Error('GLB scalar outside its binary view');
 return {size:a.count,get:i=>data[fn](start+i*stride)};
}

export function readJongnoGlbFeatureFaces(bytes){
 const {doc,data}=splitGlb(bytes), features=new Map();
 let total=0,mixed=0;
 for(const mesh of doc.meshes??[])for(const p of mesh.primitives??[]){
  if((p.mode??4)!==4)throw Error('Expected triangles');
  const vertices=doc.accessors?.[p.attributes?.POSITION]?.count;
  const ids=readScalar(doc,data,p.attributes?._BATCHID,scalar);
  const idx=p.indices===undefined?{size:vertices,get:x=>x}:readScalar(doc,data,p.indices,integers);
  if(vertices!==ids.size||!Number.isSafeInteger(idx.size)||idx.size<3||idx.size%3)throw Error('Invalid mesh accessor sizes');
  const getId=i=>{
    const j=idx.get(i);
    if(j<0||j>=ids.size)throw Error('Triangle index out of bounds');
    const id=ids.get(j);
    if(!Number.isInteger(id)||id<0||id>65535)throw Error('Invalid source feature ID');
    return id;
  };
  for(let i=0;i<idx.size;i+=3){
   const id=getId(i),b=getId(i+1),c=getId(i+2);
   total++;
   if(id!==b||id!==c){mixed++;continue;}
   features.set(id,(features.get(id)??0)+1);
  }
 }
 if(!total)throw Error('Empty GLB geometry');
 return {total,mixed,features};
}

export function compareJongnoFeatureFaces(source,output){
 const lost=[],invented=[],decreased=[],addedFaces=[],equalFaceCount=[];
 for(const [id,count] of [...source.features].sort((a,b)=>a[0]-b[0])){
  const next=output.features.get(id);
  if(next===undefined)lost.push(id);
  else if(next<count)decreased.push(id);
  else if(next>count)addedFaces.push(id);
  else equalFaceCount.push(id);
 }
 for(const id of [...output.features.keys()].sort((a,b)=>a-b))if(!source.features.has(id))invented.push(id);
 return {lost,invented,decreased,addedFaces,equalFaceCount,valid:!(lost.length||invented.length||decreased.length)&&source.mixed===0&&output.mixed===0};
}

async function main(){
 const root=resolve(dirname(fileURLToPath(import.meta.url)),'..');
 const [, ,exportFolder,resultPath]=process.argv;
 if(!exportFolder||!resultPath)throw Error('Usage: node scripts/audit-jongno-feature-coverage.mjs V2_EXPORT_DIR RESULT.json');
 const folder=resolve(exportFolder), publicRoot=resolve(root,'public');
 const manifestBytes=await readFile(resolve(publicRoot,'model/jongno-vworld/manifest.json'));
 const exportManifestBytes=await readFile(resolve(folder,'export-manifest.json'));
 const raw=JSON.parse(manifestBytes), exported=JSON.parse(exportManifestBytes);
 if(!Number.isSafeInteger(exported.version)||!Number.isSafeInteger(exported.budget)||exported.budget<0||
    exported.sourceManifestSha256!==hash(manifestBytes))throw Error('Export does not match original manifest');
 const source=raw.chunks.filter(x=>['textured_building','building_textured'].includes(x.kind));
 const files=new Map(exported.files.map(x=>[x.id,x]));
 if(source.length!==files.size||files.size!==exported.files.length)throw Error('Incomplete export');
 const totals={tiles:0,sourceFaces:0,outputFaces:0,featureIds:0,featuresWithAddedFaces:0,featuresWithEqualFaceCount:0,mixedFaces:0};
 const rows=[];
 for(const x of source){
  const y=files.get(x.id);
  if(!y||!/^\/model\/jongno-real\/[A-Za-z0-9_.-]+\.glb$/.test(x.url)||
     !/^real-[A-Za-z0-9_-]+$/.test(x.id)||y.file!==x.id+'.glb'||!hex.test(x.sha256)||!hex.test(y.sha256)||y.sourceSha256!==x.sha256)
      throw Error('Malformed tile linkage: '+x.id);
  const [a,b]=await Promise.all([readFile(resolve(publicRoot,x.url.slice(1))),readFile(resolve(folder,'glb',y.file))]);
  if(hash(a)!==x.sha256||hash(b)!==y.sha256)throw Error('Tile byte identity changed: '+x.id);
  const before=readJongnoGlbFeatureFaces(a), after=readJongnoGlbFeatureFaces(b), check=compareJongnoFeatureFaces(before,after);
  if(!check.valid||after.total!==y.faces||after.features.size!==y.featureCount)throw Error('Feature coverage mismatch: '+x.id);
  totals.tiles++;totals.sourceFaces+=before.total;totals.outputFaces+=after.total;totals.featureIds+=before.features.size;
  totals.featuresWithAddedFaces+=check.addedFaces.length;totals.featuresWithEqualFaceCount+=check.equalFaceCount.length;totals.mixedFaces+=before.mixed;
  rows.push({id:x.id,sourceFaces:before.total,outputFaces:after.total,addedFaces:check.addedFaces,equalFaceCount:check.equalFaceCount,mixedFaces:before.mixed});
 }
 await writeFile(resolve(resultPath),JSON.stringify({version:2,sourceManifestSha256:hash(manifestBytes),exportManifestSha256:hash(exportManifestBytes),
  exportManifestVersion:exported.version,faceBudgetPerTile:exported.budget,totals,tiles:rows})+'\n',{flag:'wx'});
 console.log(JSON.stringify(totals));
}

if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href)await main();
