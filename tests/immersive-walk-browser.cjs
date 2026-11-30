// Run against a Next dev server. Mock geometry makes this a UI integration
// smoke test, not a statement about any exported survey or texture coverage.
const assert=require('node:assert/strict');
const {chromium}=require('playwright');
const origin=process.env.IMMERSIVE_ORIGIN||'http://127.0.0.1:3119';
const square=(w,y)=>[-w,y,-w,-w,y,w,w,y,-w,w,y,-w,-w,y,w,w,y,w];
function glb(vertices,color){
    const points=Array.from({length:3},(_,axis)=>vertices.filter((_,i)=>i%3===axis));
    const binary=Buffer.alloc(vertices.length*4);
    vertices.forEach((point,i)=>binary.writeFloatLE(point,i*4));
    const jsonObj={asset:{version:'2.0'},scenes:[{nodes:[0]}],scene:0,nodes:[{mesh:0}],meshes:[{primitives:[{attributes:{POSITION:0},material:0}]}],
        materials:[{doubleSided:true,pbrMetallicRoughness:{baseColorFactor:[...color,1],metallicFactor:0,roughnessFactor:1}}],
        accessors:[{bufferView:0,componentType:5126,count:vertices.length/3,type:'VEC3',min:points.map(v=>Math.min(...v)),max:points.map(v=>Math.max(...v))}],
        bufferViews:[{buffer:0,byteLength:binary.length,target:34962}],buffers:[{byteLength:binary.length}]};
    const raw=JSON.stringify(jsonObj),json=Buffer.from(raw.padEnd(Math.ceil(raw.length/4)*4));
    const header=Buffer.alloc(12),jsonHeader=Buffer.alloc(8),binaryHeader=Buffer.alloc(8);
    header.writeUInt32LE(0x46546c67,0);header.writeUInt32LE(2,4);header.writeUInt32LE(28+json.length+binary.length,8);
    jsonHeader.writeUInt32LE(json.length,0);jsonHeader.write('JSON',4);binaryHeader.writeUInt32LE(binary.length,0);binaryHeader.write('BIN\0',4);
    return Buffer.concat([header,jsonHeader,json,binaryHeader,binary]);
}
const facade=[-30,0,0,80,0,0,-30,16,0,-30,16,0,80,0,0,80,16,0];
const core=glb([...square(158,-.1),...facade],[.72,.22,.13]),terrain=glb(square(2000,0),[.27,.40,.38]);
const manifest={version:1,coordinateSystem:'gltf-y-up',chunks:[{id:'smoke-terrain',kind:'terrain',
    url:'/model/jongno-vworld/smoke-terrain.glb',bounds:{min:[-2000,0,-2000],max:[2000,0,2000]}}]};
async function open(browser,mobile,route){
    const page=await browser.newPage({viewport:mobile?{width:390,height:844}:{width:1100,height:760},hasTouch:mobile,isMobile:mobile});
    const errors=[];
    page.on('pageerror',error=>errors.push(error.message));
    await page.route('**/model/**',async req=>{
        const path=new URL(req.request().url()).pathname;
        if(path.endsWith('/jongno-vworld/manifest.json'))return req.fulfill({json:manifest});
        if(path.endsWith('/smoke-terrain.glb'))return req.fulfill({body:terrain,contentType:'model/gltf-binary'});
        if(path.endsWith('/sejong_surroundings_latest.glb'))return req.fulfill({body:core,contentType:'model/gltf-binary'});
        return req.fulfill({status:404,body:'Not part of the fixture'});
    });
    const response=await page.goto(origin+route,{waitUntil:'domcontentloaded'});
    assert.equal(response.status(),200);
    await page.locator('[data-viewer-state="ready"]').waitFor();
    await page.locator('[data-jongno-state="ready"]').waitFor();
    const viewer=page.locator('.viewer-canvas'),canvas=page.locator('canvas.campus-webgl');
    const panel=page.getByRole('group',{name:'시점 전환'});
    const box=await canvas.boundingBox();
    assert.equal(Math.round(box.width),mobile?390:1100);
    assert.equal(Math.round(box.height),mobile?844:760);
    if(mobile){
        await panel.getByRole('button',{name:'여기에서 걷기'}).tap();
        await page.locator('[data-walk-mode="walk"]').waitFor();
        const direction=page.getByRole('button',{name:'앞으로',exact:true});
        await direction.waitFor();
        const b=await direction.boundingBox(),x=Math.round(b.x+b.width/2),y=Math.round(b.y+b.height/2);
        const cdp=await page.context().newCDPSession(page);
        await cdp.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x,y}]});
        await page.waitForTimeout(600);
        await cdp.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
        await panel.getByRole('button',{name:'자유 시점으로'}).tap();
    }else{
        await page.keyboard.press('f');
        await page.locator('[data-walk-mode="walk"]').waitFor();
        const before=await canvas.screenshot();
        await page.keyboard.down('w');await page.waitForTimeout(700);await page.keyboard.up('w');
        assert.notDeepEqual(await canvas.screenshot(),before,'Walking changes the rendered viewpoint');
        await page.keyboard.press('Escape');
        await page.locator('[data-walk-mode="orbit"]').waitFor();
        // Shift-arrow pans the same free camera as right-drag. Keep the
        // camera target under a real (fixture) terrain triangle, off campus.
        await viewer.focus();
        for(let i=0;i<35;i++)await page.keyboard.press('Shift+ArrowRight');
        await page.keyboard.press('f');
        await page.locator('[data-walk-mode="walk"]').waitFor();
        await page.keyboard.press('h');
    }
    await page.locator('[data-walk-mode="orbit"]').waitFor();
    await panel.getByRole('button',{name:'여기에서 걷기'}).waitFor();
    assert.deepEqual(errors,[]);
    await page.close();
    console.log(`fixture ${route} ${mobile?'touch':'keyboard and district pan'} passed`);
}
(async()=>{
    const browser=await chromium.launch({executablePath:process.env.CHROME_PATH||'/usr/bin/chromium',headless:true,
        args:['--no-sandbox','--use-angle=swiftshader','--enable-unsafe-swiftshader']});
    try{await open(browser,false,'/explore');await open(browser,true,'/');}
    finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
