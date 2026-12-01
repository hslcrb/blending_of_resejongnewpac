// Local-only verifier. Uses the same Three loader and runtime conversion as the site.
import {createServer} from 'node:http';
import {createReadStream} from 'node:fs';
import {readFile,mkdir,writeFile} from 'node:fs/promises';
import {resolve,dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {chromium} from 'playwright';
const root=resolve(dirname(fileURLToPath(import.meta.url)),'..');
const output=process.env.JONGNO_AUDIT_OUT??'/tmp/jongno-vector-browser';
const limit=Number(process.env.JONGNO_AUDIT_LIMIT??0);
const engine=process.env.CHROMIUM_PATH;
const manifest=JSON.parse(await readFile(resolve(root,'public/model/jongno-vworld/manifest.json'),'utf8'));
const center=c=>Math.hypot(...[0,2].map(i=>(c.bounds.min[i]+c.bounds.max[i])/2));
const all=manifest.chunks.filter(c=>['textured_building','building_textured'].includes(c.kind)).sort((a,b)=>center(a)-center(b)||a.id.localeCompare(b.id));
const wanted=limit>0?all.slice(0,limit):all;
const paths=new Set(all.map(x=>x.url));
const html=`<!doctype html><html lang="ko"><body style="margin:0;background:#0e2031;color:#eef4fa;font:15px system-ui">
<script type="importmap">{"imports":{"three":"/three/build/three.module.js"}}</script>
<script type="module">
 import * as THREE from 'three';
 import {GLTFLoader} from '/three/examples/jsm/loaders/GLTFLoader.js';
 import {bakeJongnoFacade} from '/facade.js';
 import {disposeModelResources} from '/resources.js';
 const loader=new GLTFLoader();
 const getAsset=async url=>{
  const response=await fetch(url);
  if(!response.ok)throw Error("tile "+response.status);
  const raw=await response.arrayBuffer();
  return {scene:(await loader.parseAsync(raw,new URL('.',new URL(url,location.href)).href)).scene,bytes:raw.byteLength};
 };
 window.convert=async (row,budget)=>{
  let asset;
  try{
   asset=await getAsset(row.url);
   const t=performance.now(),stats=bakeJongnoFacade(asset.scene,{maxExtraTriangles:budget}),ms=performance.now()-t;
   let textureSlots=0,uvMeshes=0;
   asset.scene.traverse(o=>{
    if(!o.isMesh)return;
    const mats=Array.isArray(o.material)?o.material:[o.material];
    for(const m of mats)for(const v of Object.values(m))if(v?.isTexture)textureSlots++;
    if(o.geometry.getAttribute('uv'))uvMeshes++;
   });
   if(textureSlots||uvMeshes||stats.outputTriangles>stats.sourceTriangles+budget||asset.bytes!==row.bytes)throw Error("mesh audit invariant");
   return {id:row.id,...stats,textureSlots,uvMeshes,ms};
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
const server=createServer((req,res)=>{
 const p=new URL(req.url,'http://127.0.0.1').pathname;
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
   const values=await p.evaluate(async batch=>{const x=[];for(const row of batch)x.push(await window.convert(row,1800));return x},batch);
   values.forEach((v,j)=>{results[offset+j]=v});
   if(offset%160===0)console.log('processed group starting',offset,'of',wanted.length);
  }
  await p.close();
 }));
 const errors=results.filter(r=>r.error);
 const stats={catalog:all.length,attempted:wanted.length,converted:results.length-errors.length,withRelief:results.filter(r=>r.displacedVertices>0).length};
 for(const key of ['sourceTriangles','outputTriangles','facadeTriangles','displacedVertices','textureSlots','uvMeshes'])stats[key]=results.reduce((a,r)=>a+(r[key]??0),0);
 const times=results.filter(r=>!r.error).map(r=>r.ms).sort((a,b)=>a-b);
 stats.medianTileMs=times[Math.floor(times.length*.5)];stats.p95TileMs=times[Math.floor(times.length*.95)];
 await writeFile(resolve(output,'results.json'),JSON.stringify({stats,errors,tiles:results},null,2)+'\n');
 console.log(JSON.stringify(stats),JSON.stringify(errors.slice(0,8)));
 const landmark=wanted.slice(0,Math.min(wanted.length,12));
 for(const mode of ['original','mesh','wire']){
  const p=await page();const counts=await p.evaluate(async ({landmark,mode})=>window.draw(landmark,mode),{landmark,mode});
  await p.screenshot({path:resolve(output,mode+'.png')});console.log('render',mode,counts);await p.close();
 }
 if(errors.length)process.exitCode=1;
}finally{await browser?.close();server.close()}
