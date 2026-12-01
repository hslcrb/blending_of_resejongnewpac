import {chromium} from 'playwright';
import {spawn} from 'node:child_process';
import {mkdir,readFile,writeFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {createReadStream} from 'node:fs';
import {createServer,request} from 'node:http';
let target='http://127.0.0.1:33137';
const stage=process.env.JONGNO_STAGED_ASSETS_DIR;
const out=process.env.JONGNO_AUDIT_OUT??'/tmp/jongno-vector-site';
const screenshots=process.env.JONGNO_SKIP_SCREENSHOTS!=='1';
const corruptOne=process.env.JONGNO_CORRUPT_ONE_VECTOR_TILE==='1';
if(corruptOne&&!stage)throw Error('Corruption smoke test requires staged assets');
let corruptedPath=null;
await mkdir(out,{recursive:true});
const next=spawn(process.execPath,['node_modules/next/dist/bin/next','start','--hostname','127.0.0.1','-p','33137'],{
 env:{PATH:process.env.PATH,HOME:process.env.HOME,NEXT_TELEMETRY_DISABLED:'1'},stdio:'inherit',
});
let browser,overlay;
try{
 let ready=false;for(let i=0;i<40;i++){try{if((await fetch(target+'/')).ok){ready=true;break}}catch{}await new Promise(r=>setTimeout(r,250));}
 if(!ready)throw Error('Next production build did not start');
 if(stage){
  overlay=createServer((req,res)=>{
   const path=new URL(req.url,'http://127.0.0.1').pathname;
   const manifest=path==='/model/jongno-vworld/manifest.json';
   const vector=/^\/model\/jongno-vector\/real-[A-Za-z0-9_-]+\.glb$/.test(path);
   if(manifest||vector){
    const source=resolve(stage,path.slice(1));
    if(corruptOne&&vector&&(!corruptedPath||corruptedPath===path)){
     corruptedPath=path;
     readFile(source).then(bytes=>{
      bytes[bytes.length-1]^=1;
      res.writeHead(200,{'content-type':'model/gltf-binary','content-length':bytes.length});res.end(bytes);
     },()=>{res.writeHead(404);res.end();});
     return;
    }
    const file=createReadStream(source);
    file.on('open',()=>{res.writeHead(200,{'content-type':manifest?'application/json':'model/gltf-binary'});file.pipe(res)});
    file.on('error',()=>{if(!res.headersSent)res.writeHead(404);res.end()});return;
   }
   const to=request({host:'127.0.0.1',port:33137,path:req.url,method:req.method,headers:req.headers},r=>{res.writeHead(r.statusCode,r.headers);r.pipe(res)});
   to.on('error',()=>{res.writeHead(502);res.end()});req.pipe(to);
  });
  await new Promise(resolve=>overlay.listen(0,'127.0.0.1',resolve));
  target='http://127.0.0.1:'+overlay.address().port;
 }
 for(const route of ['/','/explore/','/map/']){
  const response=await fetch(target+route);
  if(!response.ok||(await response.text()).includes('<title>404'))throw Error(route+' failed');
  console.log(route,response.status);
 }
 browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH,args:['--no-sandbox','--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader','--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1']});
 const results=[];
 for(const mode of corruptOne?['desktop']:['desktop','mobile']){
  const narrow=mode==='mobile';
  const p=await browser.newPage({viewport:narrow?{width:390,height:844}:{width:1366,height:900},isMobile:narrow,hasTouch:narrow,deviceScaleFactor:1});
  const errors=[],network={vector:0,photo:0};p.on('pageerror',e=>errors.push(e.message));
  p.on('response',r=>{const path=new URL(r.url()).pathname;if(path.startsWith('/model/jongno-vector/'))network.vector++;if(path.startsWith('/model/jongno-real/'))network.photo++;});
  await p.addInitScript(()=>{window.longTasks=[];try{new PerformanceObserver(x=>{for(const row of x.getEntries())window.longTasks.push(row.duration)}).observe({type:'longtask',buffered:true})}catch{}});
  await p.goto(target+'/',{waitUntil:'domcontentloaded'});
  await p.waitForFunction(()=>Number(document.querySelector('[data-jongno-vector-tiles]')?.dataset.jongnoVectorTiles)>0,undefined,{timeout:120000});
  const model=p.locator('[data-jongno-vector-tiles]');
  const report=()=>model.evaluate(el=>({state:el.dataset.jongnoState,chunks:Number(el.dataset.jongnoChunks),tiles:Number(el.dataset.jongnoVectorTiles),faces:Number(el.dataset.jongnoVectorFaces),failures:Number(el.dataset.jongnoVectorFailures),mode:el.dataset.walkMode,canvas:Boolean(el.querySelector('canvas')),width:document.documentElement.scrollWidth,viewport:innerWidth,longTasks:window.longTasks}));
  if(corruptOne)await p.waitForFunction(()=>Number(document.querySelector('[data-jongno-vector-tiles]')?.dataset.jongnoVectorFailures)===1,undefined,{timeout:30000});
  const before=await report();
  await model.focus();
  await p.keyboard.press('f');
  await p.waitForFunction(()=>document.querySelector('[data-jongno-vector-tiles]')?.dataset.walkMode==='walk',undefined,{timeout:60000});
  await p.keyboard.down('w');await p.waitForTimeout(450);await p.keyboard.up('w');
  const walking=await report();
  if(!walking.canvas||walking.failures!==(corruptOne?1:0)||!walking.tiles||errors.length||walking.width>walking.viewport)throw Error(JSON.stringify({mode,before,walking,errors}));
  console.log('walk-active',JSON.stringify({mode,before,walking}));
  await p.keyboard.press('Escape');
  await p.waitForFunction(()=>document.querySelector('[data-jongno-vector-tiles]')?.dataset.walkMode==='orbit',undefined,{timeout:12000});
  if(stage&&(!network.vector||network.photo))throw Error('Photo fallback was fetched: '+JSON.stringify(network));
  results.push({mode,before,walking,network,returnedToOrbit:true,errors,corruptedPath});console.log(JSON.stringify(results.at(-1)));
  await writeFile(resolve(out,'results.json'),JSON.stringify(results,null,2)+'\n');
  if(screenshots)await p.screenshot({path:resolve(out,mode+'-orbit.png'),timeout:90_000});
  await p.close();
 }
 await writeFile(resolve(out,'results.json'),JSON.stringify(results,null,2)+'\n');
}finally{await browser?.close();overlay?.close();next.kill()}
