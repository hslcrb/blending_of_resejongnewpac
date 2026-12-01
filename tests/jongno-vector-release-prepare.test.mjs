import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,rm,symlink} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {prepareJongnoVectorRelease} from '../scripts/prepare-jongno-vector-release.mjs';

async function input(t){
    const parent=await mkdtemp(join(tmpdir(),'jongno-release-test-'));
    t.after(()=>rm(parent,{recursive:true,force:true}));
    const root=join(parent,'project'), source=join(parent,'source');
    await Promise.all([mkdir(root),mkdir(source)]);
    return {root,source,work:join(parent,'receipt')};
}

test('release preparation only stages, builds, installs and dry-runs in that order',async t=>{
    const f=await input(t),calls=[];
    const prepared=await prepareJongnoVectorRelease({...f,
        environment:{CLOUDFLARE_API_TOKEN:'never-pass',PATH:'/opt/bin'},
        run:async(step,args,options)=>calls.push({step,args,options})});
    assert.deepEqual(calls.map(x=>x.step),['stage','build-local','install-local','dry-run']);
    assert.equal(calls[1].options.command,process.platform==='win32'?'cmd.exe':'npm');
    assert.match(calls[1].args.join(' '),/run build:worker/);
    assert.ok(calls.slice(0,3).every(x=>!x.args.includes('deploy')&&!x.args.includes('--deploy')));
    assert.ok(calls[3].args.includes('deploy')&&calls[3].args.includes('--dry-run'));
    assert.equal(calls[3].options.env.CLOUDFLARE_API_TOKEN,undefined);
    assert.equal(calls[3].options.env.WRANGLER_SEND_METRICS,'false');
    assert.equal(calls[3].options.env.HOME,join(f.work,'wrangler-home'));
    assert.equal(prepared.remoteDeploy,false);
});

test('failed provenance blocks building and preserves earlier state',async t=>{
    const f=await input(t), calls=[];
    await assert.rejects(()=>prepareJongnoVectorRelease({...f,run:async step=>{
        calls.push(step);throw Error('wrong source hash');
    }}),/wrong source hash/);
    assert.deepEqual(calls,['stage']);
    await assert.rejects(()=>prepareJongnoVectorRelease({...f,run:async()=>{}}),{code:'EEXIST'});
});

test('does not stage a release inside the source checkout or replace an existing output',async t=>{
    const f=await input(t);
    await assert.rejects(()=>prepareJongnoVectorRelease({...f,work:join(f.root,'bad'),run:async()=>{}}),/outside/i);
    await mkdir(f.work);
    await assert.rejects(()=>prepareJongnoVectorRelease({...f,run:async()=>{}}),{code:'EEXIST'});
});

test('canonical path checks reject a release directory redirected into Git',async t=>{
    if(process.platform==='win32')return t.skip('symlink permissions may vary');
    const f=await input(t);
    const alias=join(f.source,'outside');
    await symlink(f.root,alias,'dir');
    await assert.rejects(()=>prepareJongnoVectorRelease({...f,work:join(alias,'bad'),run:async()=>{}}),/outside/i);
});
