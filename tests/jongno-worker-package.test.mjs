import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtemp,mkdir,readFile,readdir,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {vectorAssetFilename,vectorAssetURL} from '../src/jongnoVectorAssetPath.js';
import {applyVectorAssets} from '../scripts/apply-jongno-vector-worker-assets.mjs';
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');

async function fixture(t){
    const dir=await mkdtemp(join(tmpdir(),'jongno-package-test-'));
    t.after(()=>rm(dir,{recursive:true,force:true}));
    const base=join(dir,'worker','assets'), from=join(dir,'stage','model');
    const old=join(base,'model','jongno-vworld','manifest.json');
    const dest=join(base,'model','jongno-vector');
    const previous='{"chunks":[]}\n', id='real-fixture', data=Buffer.from('fixture-geometry');
    const filename=vectorAssetFilename(id,sha(data));
    const next=JSON.stringify({vectorEvidence:{sourceManifestSha256:sha(previous),exportCount:1},
        chunks:[{kind:'building_vector',id,sha256:sha(data),bytes:data.length,url:vectorAssetURL(id,sha(data))}]});
    for(const path of [join(base,'model','jongno-vworld'),join(from,'jongno-vworld'),join(from,'jongno-vector')])
        await mkdir(path,{recursive:true});
    await writeFile(old,previous);
    await writeFile(join(from,'jongno-vworld','manifest.json'),next);
    await writeFile(join(from,'jongno-vector',filename),data);
    return {base,from,old,dest,previous,next,filename,data};
}

test('package can replay a completed identical install without double-counting files',async t=>{
    const f=await fixture(t);
    const first=await applyVectorAssets(f.from,f.base);
    const next=await applyVectorAssets(f.from,f.base);
    assert.deepEqual(first,next);
    assert.equal(next.assets,2);
    assert.equal(await readFile(f.old,'utf8'),f.next);
    assert.deepEqual(await readdir(f.dest),[f.filename]);
});

test('exact published directory can resume after interruption before manifest replacement',async t=>{
    const f=await fixture(t);
    await mkdir(f.dest); await writeFile(join(f.dest,f.filename),f.data);
    assert.equal(await readFile(f.old,'utf8'),f.previous);
    const result=await applyVectorAssets(f.from,f.base);
    assert.equal(result.assets,2);
    assert.equal(await readFile(f.old,'utf8'),f.next);
});

test('mismatched published directory stays untouched and cannot advance the manifest',async t=>{
    const f=await fixture(t);
    await mkdir(f.dest); await writeFile(join(f.dest,f.filename),'different data!!');
    await assert.rejects(()=>applyVectorAssets(f.from,f.base),/integrity mismatch/);
    assert.equal(await readFile(f.old,'utf8'),f.previous);
    assert.equal(await readFile(join(f.dest,f.filename),'utf8'),'different data!!');
});

test('corrupt staging cannot create a live vector directory or modify the manifest',async t=>{
    const f=await fixture(t);
    await writeFile(join(f.from,'jongno-vector',f.filename),'bad');
    await assert.rejects(()=>applyVectorAssets(f.from,f.base),/integrity mismatch/);
    assert.equal(await readFile(f.old,'utf8'),f.previous);
    await assert.rejects(()=>readdir(f.dest),{code:'ENOENT'});
});

test('parallel identical installs converge on the same package, leaving no staging files in assets',async t=>{
    const f=await fixture(t);
    const result=await Promise.all([applyVectorAssets(f.from,f.base),applyVectorAssets(f.from,f.base)]);
    assert.deepEqual(result,[result[0],result[0]]);
    assert.deepEqual((await readdir(join(f.base,'model'))).sort(),['jongno-vector','jongno-vworld']);
    assert.deepEqual(await readdir(join(f.base,'model','jongno-vworld')),['manifest.json']);
    assert.equal(await readFile(f.old,'utf8'),f.next);
});
