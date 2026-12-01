import {chromium} from 'playwright';
import {spawn} from 'node:child_process';
import {mkdir,writeFile} from 'node:fs/promises';
import {resolve} from 'node:path';
const target='http://127.0.0.1:33137';
const out=process.env.JONGNO_AUDIT_OUT??'/tmp/jongno-vector-site';
await mkdir(out,{recursive:true});
const next=spawn(process.execPath,['node_modules/next/dist/bin/next','start','--hostname','127.0.0.1','-p','33137'],{
 env:{PATH:process.env.PATH,HOME:process.env.HOME,NEXT_TELEMETRY_DISABLED:'1'},stdio:'inherit',
});
let browser;
try{
 let ready=false;for(let i=0;i<40;i++){try{if((await fetch(target+'/')).ok){ready=true;break}}catch{}await new Promise(r=>setTimeout(r,250));}
 if(!ready)throw Error('Next production build did not start');
 for(const route of ['/','/explore/','/map/']){
  const response=await fetch(target+route);
  if(!response.ok||(await response.text()).includes('<title>404'))throw Error(route+' failed');
  console.log(route,response.status);
 }
 browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH,args:['--no-sandbox','--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader','--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1']});
 const results=[];
 for(const mode of ['desktop','mobile']){
  const narrow=mode==='mobile';
  const p=await browser.newPage({viewport:narrow?{width:390,height:844}:{width:1366,height:900},isMobile:narrow,hasTouch:narrow,deviceScaleFactor:1});
  const errors=[];p.on('pageerror',e=>errors.push(e.message));
  await p.addInitScript(()=>{window.longTasks=[];try{new PerformanceObserver(x=>{for(const row of x.getEntries())window.longTasks.push(row.duration)}).observe({type:'longtask',buffered:true})}catch{}});
  await p.goto(target+'/',{waitUntil:'domcontentloaded'});
  await p.waitForFunction(()=>Number(document.querySelector('[data-jongno-vector-tiles]')?.dataset.jongnoVectorTiles)>0,undefined,{timeout:120000});
  const model=p.locator('[data-jongno-vector-tiles]');
  const report=()=>model.evaluate(el=>({state:el.dataset.jongnoState,chunks:Number(el.dataset.jongnoChunks),tiles:Number(el.dataset.jongnoVectorTiles),faces:Number(el.dataset.jongnoVectorFaces),failures:Number(el.dataset.jongnoVectorFailures),mode:el.dataset.walkMode,canvas:Boolean(el.querySelector('canvas')),width:document.documentElement.scrollWidth,viewport:innerWidth,longTasks:window.longTasks}));
  const before=await report();
  await model.focus();
  await p.keyboard.press('f');
  await p.waitForFunction(()=>document.querySelector('[data-jongno-vector-tiles]')?.dataset.walkMode==='walk',undefined,{timeout:60000});
  await p.keyboard.down('w');await p.waitForTimeout(450);await p.keyboard.up('w');
  const walking=await report();
  if(!walking.canvas||walking.failures||!walking.tiles||errors.length||walking.width>walking.viewport)throw Error(JSON.stringify({mode,before,walking,errors}));
  if(!narrow)await p.screenshot({path:resolve(out,'desktop-walk.png')});
  else await p.screenshot({path:resolve(out,'mobile-walk.png')});
  await p.keyboard.press('Escape');
  await p.waitForFunction(()=>document.querySelector('[data-jongno-vector-tiles]')?.dataset.walkMode==='orbit',undefined,{timeout:12000});
  results.push({mode,before,walking,errors});console.log(JSON.stringify(results.at(-1)));
  await p.close();
 }
 await writeFile(resolve(out,'results.json'),JSON.stringify(results,null,2)+'\n');
}finally{await browser?.close();next.kill()}
