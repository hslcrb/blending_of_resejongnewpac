// Build and dry-run a local Jongno Worker candidate. It cannot publish remotely.
import {spawn} from 'node:child_process';
import {mkdir,realpath} from 'node:fs/promises';
import {basename,dirname,isAbsolute,relative,resolve,sep} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';

function runLocal(step,args,{command=process.execPath,...options}){
    console.log('[jongno-local-release] '+step);
    return new Promise((resolve,reject)=>{
        const child=spawn(command,args,{...options,stdio:'inherit'});
        child.once('error',reject);
        child.once('exit',(code,signal)=>code===0?resolve():reject(Error(step+' failed: '+(signal??code))));
    });
}

export async function prepareJongnoVectorRelease({
    root, source, work, environment=process.env, run=runLocal,
}){
    const project=await realpath(root), exports=await realpath(source);
    const destination=resolve(work), workRoot=resolve(await realpath(dirname(destination)),basename(destination));
    const inside=relative(project,workRoot);
    if(!inside||!isAbsolute(inside)&&inside!=='..'&&!inside.startsWith('..'+sep))
        throw Error('Place release work outside the repository');
    await mkdir(workRoot);
    const stage=resolve(workRoot,'stage'), home=resolve(workRoot,'wrangler-home'), dry=resolve(workRoot,'dry-run');
    await mkdir(home);
    const baseEnv={...environment,NEXT_TELEMETRY_DISABLED:'1'};
    // Dry-run has no account context: remove Wrangler auth environment and
    // prevent config or credential lookup in the operator's normal home.
    const dryEnv={...baseEnv,HOME:home,XDG_CONFIG_HOME:resolve(home,'.config'),WRANGLER_SEND_METRICS:'false'};
    for(const key of Object.keys(dryEnv))
        if(/^(CLOUDFLARE|CF)_(API|ACCOUNT|TOKEN|ACCESS|GLOBAL)/i.test(key))delete dryEnv[key];
    await run('stage',['scripts/stage-jongno-vector-assets.mjs',exports,stage],{cwd:project,env:baseEnv});
    // The existing wrapper obtains npm's executable through npm run. Invoke
    // a fixed literal on Windows; never interpolate caller paths into a shell.
    const windows=process.platform==='win32';
    await run('build-local',windows?['/d','/s','/c','npm run build:worker']:['run','build:worker'],
        {cwd:project,env:baseEnv,command:windows?'cmd.exe':'npm'});
    await run('install-local',['scripts/apply-jongno-vector-worker-assets.mjs',stage],{cwd:project,env:baseEnv});
    await run('dry-run',['node_modules/wrangler/bin/wrangler.js','deploy','--dry-run','--outdir',dry],{cwd:project,env:dryEnv});
    return {stagedManifest:resolve(stage,'model/jongno-vworld/manifest.json'),dryRunOutput:dry,remoteDeploy:false};
}

if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
    const [, ,source,work]=process.argv;
    if(process.argv.length!==4||!source||!work)throw Error('Usage: node scripts/prepare-jongno-vector-release.mjs EXPORT_DIR FRESH_WORK_DIR');
    const root=resolve(dirname(fileURLToPath(import.meta.url)),'..');
    console.log(JSON.stringify(await prepareJongnoVectorRelease({root,source,work}),null,2));
}
