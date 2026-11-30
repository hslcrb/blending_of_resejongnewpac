const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const {chromium}=require('playwright');
const base=process.env.IMMERSIVE_ORIGIN||'http://127.0.0.1:3100';
const output=process.env.IMMERSIVE_CAPTURE_DIR||'.gis-runs/next-preview';
const readyTimeout=Number(process.env.IMMERSIVE_READY_TIMEOUT_MS||120000);

(async()=>{
    await fs.mkdir(output,{recursive:true});
    const browser=await chromium.launch({headless:true,executablePath:process.env.CHROME_PATH||'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
        args:['--use-angle=swiftshader','--enable-unsafe-swiftshader']});
    try{
        for(const [name,viewport] of [['desktop',{width:1440,height:900}],['mobile',{width:390,height:844}]]){
            const page=await browser.newPage({viewport});
            const errors=[],shaders=[],models=[],actualModels=[];
            page.on('pageerror',error=>errors.push(error.message));
            page.on('console',message=>{if(message.type()==='error'&&/shader|WebGLProgram|compile|VALIDATE_STATUS/i.test(message.text()))shaders.push(message.text());});
            page.on('response',response=>{
                const url=response.url();
                if(/\/jongno-(?:vworld|real)\//.test(url)&&url.endsWith('.glb'))models.push(response.status());
                if(url.includes('/jongno-real/')&&url.endsWith('.glb'))actualModels.push(response.status());
            });
            const response=await page.goto(base+'/explore',{waitUntil:'domcontentloaded',timeout:60000});
            assert.equal(response.status(),200);
            await page.locator('[data-viewer-state="ready"]').waitFor({timeout:readyTimeout});
            await page.locator('[data-jongno-state="ready"]').waitFor({timeout:readyTimeout});
            await page.waitForTimeout(2000);
            const dimensions=await page.locator('canvas.campus-webgl').boundingBox();
            assert.equal(Math.round(dimensions.width),viewport.width);
            assert.equal(Math.round(dimensions.height),viewport.height);
            assert.equal(await page.locator('header:visible,footer:visible').count(),0);
            assert.equal(await page.getByRole("button",{name:"여기에서 걷기"}).count(),1);
            assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
            if(name==='desktop'){
                await page.locator('.viewer-canvas').focus();
                await page.keyboard.press('f');await page.keyboard.down('w');await page.waitForTimeout(300);await page.keyboard.up('w');
                await page.keyboard.press('Escape');await page.keyboard.press('h');
            }
            await page.screenshot({path:path.join(output,`${name}.png`)});
            assert.deepEqual(errors,[]);assert.deepEqual(shaders,[]);
            const loadedChunks=Number(await page.locator('.viewer-canvas').getAttribute('data-jongno-chunks'));
            assert.ok(loadedChunks>0);assert.ok(models.length>=loadedChunks);assert.ok(models.every(status=>status===200));
            assert.ok(actualModels.length>0,'The initial plaza view must load actual photo-textured buildings');
            console.log(JSON.stringify({name,viewport,loadedModelResponses:models.length,actualModelResponses:actualModels.length,errors:errors.length,shaderErrors:shaders.length}));
            await page.close();
        }
    }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
