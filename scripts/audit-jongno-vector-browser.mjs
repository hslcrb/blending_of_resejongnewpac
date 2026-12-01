// Local-only verifier. Uses the same Three loader and runtime conversion as the site.
import {createServer} from 'node:http';
import {createReadStream} from 'node:fs';
import {readFile,mkdir,rename,writeFile} from 'node:fs/promises';
import {createHash,randomUUID} from 'node:crypto';
import {resolve,dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {chromium} from 'playwright';
const root=resolve(dirname(fileURLToPath(import.meta.url)),'..');
const output=process.env.JONGNO_AUDIT_OUT??'/tmp/jongno-vector-browser';
const limit=Number(process.env.JONGNO_AUDIT_LIMIT??0);
const engine=process.env.CHROMIUM_PATH;
const bake=process.env.JONGNO_EXPORT_GLB==='1';
const budget=Number(process.env.JONGNO_AUDIT_BUDGET??1800);
if(!Number.isInteger(budget)||budget<0||budget>4096)throw Error('Invalid JONGNO_AUDIT_BUDGET');
const sourceManifest=await readFile(resolve(root,'public/model/jongno-vworld/manifest.json'));
const sourceManifestSha256=createHash('sha256').update(sourceManifest).digest('hex');
const manifest=JSON.parse(sourceManifest);
const center=c=>Math.hypot(...[0,2].map(i=>(c.bounds.min[i]+c.bounds.max[i])/2));
const all=manifest.chunks.filter(c=>['textured_building','building_textured'].includes(c.kind)).sort((a,b)=>center(a)-center(b)||a.id.localeCompare(b.id));
const only=process.env.JONGNO_AUDIT_ONLY;
const listPath=process.env.JONGNO_AUDIT_IDS_FILE;
if(only&&listPath)throw Error('Choose only one tile selector');
const list=listPath?new Set((await readFile(listPath,'utf8')).trim().split(/\s+/)):null;
const wanted=only?all.filter(row=>row.id===only):list?all.filter(row=>list.has(row.id)):limit>0?all.slice(0,limit):all;
if(list&&wanted.length!==list.size)throw Error('One or more requested tile IDs are missing');
if(!wanted.length)throw Error('No requested tiles');
const paths=new Set(all.map(x=>x.url));
const ids=new Map(wanted.map(x=>[x.id,x.sha256]));
if([...ids.values()].some(sha=>!/^[a-f0-9]{64}$/.test(sha)))throw Error('Missing original tile hash');
const exported=new Map();
const html=`<!doctype html><html lang="ko"><body style="margin:0;background:#0e2031;color:#eef4fa;font:15px system-ui">
<script type="importmap">{"imports":{"three":"/three/build/three.module.js"}}</script>
<script type="module">
 import * as THREE from 'three';
 import {GLTFLoader} from '/three/examples/jsm/loaders/GLTFLoader.js';
 import {GLTFExporter} from '/three/examples/jsm/exporters/GLTFExporter.js';
 import {bakeJongnoFacade} from '/facade.js';
 import {disposeModelResources} from '/resources.js';
 const loader=new GLTFLoader();
 const getAsset=async (url,sha)=>{
  const response=await fetch(url);
  if(!response.ok)throw Error("tile "+response.status);
  const raw=await response.arrayBuffer();
  let sourceSha256;
  if(sha){
   const digest=new Uint8Array(await crypto.subtle.digest('SHA-256',raw));
   sourceSha256=Array.from(digest,b=>b.toString(16).padStart(2,'0')).join('');
   if(sourceSha256!==sha)throw Error('Input tile SHA-256 mismatch');
  }
  return {sourceSha256,scene:(await loader.parseAsync(raw,new URL('.',new URL(url,location.href)).href)).scene,bytes:raw.byteLength};
 };
 function idsOf(root){
  const ids=new Set();
  root.traverse(o=>{
   if(!o.isMesh)return;
   const g=o.geometry, attr=g.getAttribute('_batchid')??g.getAttribute('batchid');
   if(!attr)throw Error('Feature IDs missing from a real tile primitive');
   const n=g.index?.count??attr.count;
   for(let i=0;i<n;i++)ids.add(attr.getX(g.index?g.index.getX(i):i));
  });
  return [...ids].sort((a,b)=>a-b).join(',');
 }
 window.convert=async (row,budget,exportGlb)=>{
  let asset;
  try{
   asset=await getAsset(row.url,row.sha256);
   const fromIds=idsOf(asset.scene);
   const t=performance.now(),stats=bakeJongnoFacade(asset.scene,{maxExtraTriangles:budget}),ms=performance.now()-t;
   if(idsOf(asset.scene)!==fromIds)throw Error('Vector feature IDs changed');
   let textureSlots=0,uvMeshes=0;
   asset.scene.traverse(o=>{
    if(!o.isMesh)return;
    const mats=Array.isArray(o.material)?o.material:[o.material];
    for(const m of mats)for(const v of Object.values(m))if(v?.isTexture)textureSlots++;
    if(o.geometry.getAttribute('uv'))uvMeshes++;
   });
   if(textureSlots||uvMeshes||stats.outputTriangles>stats.sourceTriangles+budget||asset.bytes!==row.bytes)throw Error("mesh audit invariant");
   if(exportGlb){
    const bytes=await new GLTFExporter().parseAsync(asset.scene,{binary:true});
    const reopened=(await loader.parseAsync(bytes,location.origin+'/')).scene;
    try{if(idsOf(reopened)!==fromIds)throw Error('Exported feature IDs changed');}
    finally{disposeModelResources(reopened);}
    const save=await fetch('/baked/'+encodeURIComponent(row.id),{method:'POST',body:bytes,headers:{'content-type':'model/gltf-binary'}});
    if(!save.ok)throw Error('Export failed: '+await save.text());
   }
   return {id:row.id,sourceSha256:asset.sourceSha256,...stats,textureSlots,uvMeshes,ms};
  }catch(error){return {id:row.id,error:error.message}}
  finally{if(asset)disposeModelResources(asset.scene)}
 };
 window.draw=async (rows,mode)=>{
  const stage=new THREE.Scene();stage.background=new THREE.Color('#315470');
  const r=new THREE.WebGLRenderer({antialias:true,preserveDrawingBuffer:true});r.setSize(innerWidth,innerHeight);document.body.replaceChildren(r.domElement);
  stage.add(new THREE.HemisphereLight(0xf1f7ff,0x6c6860,2.15));
  const light=new THREE.DirectionalLight(0xffe6c2,2.2);light.position.set(45,68,28);stage.add(light);
  const compound=new THREE.Group();stage.add(compound);
  let totals={source:0,output:0};
  for(const row of rows){
   const {scene}=await getAsset(row.url);
   if(mode!=='original'){
    const x=bakeJongnoFacade(scene);totals.source+=x.sourceTriangles;totals.output+=x.outputTriangles;
    if(mode==='wire')scene.traverse(o=>{if(o.isMesh)o.material.wireframe=true});
   }
   compound.add(scene);
  }
  const box=new THREE.Box3().setFromObject(compound);const center=box.getCenter(new THREE.Vector3()), dimensions=box.getSize(new THREE.Vector3());
  const span=Math.max(dimensions.x,dimensions.z,dimensions.y,12),aspect=innerWidth/innerHeight;
  const camera=new THREE.OrthographicCamera(-span*aspect*.64,span*aspect*.64,span*.64,-span*.64,.1,span*8);
  camera.position.copy(center).add(new THREE.Vector3(1.24,.76,1.19).multiplyScalar(span));camera.lookAt(center);
  r.render(stage,camera);return totals;
 };
</script></body></html>`;
function verifyExport(bytes){
 if(bytes.length<28||bytes.readUInt32LE(0)!==0x46546c67||bytes.readUInt32LE(4)!==2||bytes.readUInt32LE(8)!==bytes.length||
    bytes.readUInt32LE(16)!==0x4e4f534a)throw Error('Invalid exported GLB header');
 const n=bytes.readUInt32LE(12);
 if(n>bytes.length-20)throw Error('Truncated exported GLB');
 const document=JSON.parse(bytes.subarray(20,20+n).toString());
 if(document.images?.length||document.textures?.length||!document.meshes?.length)throw Error('Export is textured or empty');
 let faces=0;const ids=new Set();
 for(const m of document.meshes)for(const p of m.primitives){
    if(p.attributes.TEXCOORD_0!==undefined||p.attributes.COLOR_0===undefined||p.attributes.POSITION===undefined)
        throw Error('Missing vertex colours or unexpected UV in export');
    const count=document.accessors[p.indices??p.attributes.POSITION]?.count;
    if(!Number.isInteger(count)||count<3||count%3)throw Error('Invalid exported triangle count');
    const feature=document.accessors[p.attributes._BATCHID], position=document.accessors[p.attributes.POSITION];
    if(!feature||feature.count!==position.count||feature.componentType!==5126||feature.type!=='SCALAR')
        throw Error('Missing portable _BATCHID');
    const view=document.bufferViews[feature.bufferView], stride=view.byteStride??4;
    const start=28+n+(view.byteOffset??0)+(feature.byteOffset??0);
    if(start<28+n||start+(feature.count-1)*stride+4>bytes.length)throw Error('Invalid feature accessor bounds');
    for(let i=0;i<feature.count;i++){
        const id=bytes.readFloatLE(start+i*stride);
        if(!Number.isInteger(id)||id<0||id>65535)throw Error('Invalid source feature ID in baked mesh');
        ids.add(id);
    }
    faces+=count/3;
 }
 return {faces,featureCount:ids.size};
}
const server=createServer(async (req,res)=>{
 const p=new URL(req.url,'http://127.0.0.1').pathname;
 if(req.method==='POST'&&bake&&p.startsWith('/baked/')){
  const id=p.slice(7);
  if(!ids.has(id)||!/^real-[A-Za-z0-9_-]{1,90}$/.test(id)||exported.has(id)){
    res.writeHead(400);return res.end('Unknown or repeated tile');
  }
  try{
   let size=0;const chunks=[];
   for await(const chunk of req){
    size+=chunk.length;if(size>16*1024*1024)throw Error('Tile exceeds export byte limit');
    chunks.push(chunk);
   }
   const bytes=Buffer.concat(chunks), proof=verifyExport(bytes);
   const file=id+'.glb',dir=resolve(output,'glb'),temp=resolve(dir,id+'.'+randomUUID()+'.part');
   await writeFile(temp,bytes,{flag:'wx'});await rename(temp,resolve(dir,file));
   exported.set(id,{id,file,sourceSha256:ids.get(id),bytes:bytes.length,...proof,sha256:createHash('sha256').update(bytes).digest('hex')});
   res.writeHead(201);return res.end();
  }catch(error){res.writeHead(422);return res.end(error.message);}
 }
 if(req.method!=='GET'){res.writeHead(405);return res.end();}
 if(p==='/'){res.writeHead(200,{'content-type':'text/html; charset=utf-8'});return res.end(html);}
 let file,kind='text/javascript';
 if(p==='/facade.js')file=resolve(root,'src/jongnoVectorFacade.js');
 else if(p==='/resources.js')file=resolve(root,'src/modelResources.js');
 else if(p.startsWith('/three/')&&/^\/three\/(?:build|src|examples\/jsm)\/[A-Za-z0-9_./-]+\.js$/.test(p)&&!p.includes('..'))file=resolve(root,'node_modules',p.slice(1));
 else if(paths.has(p)){file=resolve(root,'public',p.slice(1));kind='model/gltf-binary';}
 if(!file){res.writeHead(404);return res.end();}
 const stream=createReadStream(file);
 stream.on('open',()=>{res.writeHead(200,{'content-type':kind,'Cache-Control':'no-store'});stream.pipe(res);});
 stream.on('error',()=>{if(!res.headersSent)res.writeHead(404);res.end()});
});
await mkdir(output,{recursive:true});
if(bake)await mkdir(resolve(output,'glb'),{recursive:true});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
let browser;
try{
 browser=await chromium.launch({executablePath:engine,args:['--no-sandbox','--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader','--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1']});
 const origin='http://127.0.0.1:'+server.address().port;
 async function page(){const p=await browser.newPage({viewport:{width:1280,height:850}});p.setDefaultTimeout(20000);p.on('pageerror',error=>console.error(error));await p.goto(origin);await p.waitForFunction(()=>typeof window.convert==='function');return p;}
 const results=new Array(wanted.length);
 let at=0;
 await Promise.all(Array.from({length:3},async()=>{
  const p=await page();
  while(at<wanted.length){
   const offset=at;at+=8;
   const batch=wanted.slice(offset,offset+8);
   const values=await p.evaluate(async ({batch,budget,bake})=>{const x=[];for(const row of batch)x.push(await window.convert(row,budget,bake));return x},{batch,budget,bake});
   values.forEach((v,j)=>{results[offset+j]=v});
   if(offset%160===0)console.log('processed group starting',offset,'of',wanted.length);
  }
  await p.close();
 }));
 const errors=results.filter(r=>r.error);
 if(bake){
  const baked=wanted.map(row=>exported.get(row.id)).filter(Boolean);
  for(const row of results)if(!row.error&&(exported.get(row.id)?.faces!==row.outputTriangles||exported.get(row.id)?.featureCount!==row.featureCount))
    throw Error('Exported face count differs: '+row.id);
  await writeFile(resolve(output,'export-manifest.json'),JSON.stringify({version:1,coordinateSystem:'gltf-y-up',sourceCatalog:all.length,sourceManifestSha256,budget,profile:'relief-then-planar-colour-v3',files:baked},null,2)+'\n');
  console.log('verified baked exports:',baked.length,'bytes:',baked.reduce((n,r)=>n+r.bytes,0));
 }
 const stats={catalog:all.length,attempted:wanted.length,converted:results.length-errors.length,withRelief:results.filter(r=>r.displacedVertices>0).length};
 for(const key of ['sourceTriangles','outputTriangles','facadeTriangles','displacedVertices','featureCount','reliefFeatureCount','planarFeatureCount','planarTriangles','mixedFeatureTriangles','textureSlots','uvMeshes'])stats[key]=results.reduce((a,r)=>a+(r[key]??0),0);
 const times=results.filter(r=>!r.error).map(r=>r.ms).sort((a,b)=>a-b);
 stats.medianTileMs=times[Math.floor(times.length*.5)];stats.p95TileMs=times[Math.floor(times.length*.95)];
 await writeFile(resolve(output,'results.json'),JSON.stringify({sourceManifestSha256,stats,errors,tiles:results},null,2)+'\n');
 console.log(JSON.stringify(stats),JSON.stringify(errors.slice(0,8)));
 const landmark=wanted.slice(0,Math.min(wanted.length,12));
 for(const mode of ['original','mesh','wire']){
  const p=await page();const counts=await p.evaluate(async ({landmark,mode})=>window.draw(landmark,mode),{landmark,mode});
  await p.screenshot({path:resolve(output,mode+'.png')});console.log('render',mode,counts);await p.close();
 }
 if(errors.length)process.exitCode=1;
}finally{await browser?.close();server.close()}
