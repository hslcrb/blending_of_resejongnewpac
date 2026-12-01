import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {verifyLiveJongnoRelease} from '../scripts/verify-jongno-live-vector-release.mjs';
import {vectorAssetURL} from '../src/jongnoVectorAssetPath.js';

const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
const origin='https://live.renewsejongpac.rhee.life';
const manifestPath='/model/jongno-vworld/manifest.json';

function fixture({bad=false,photo=false,stale=false}={}){
 const bytes=Buffer.alloc(32);
 bytes.write('glTF');bytes.writeUInt32LE(2,4);bytes.writeUInt32LE(bytes.length,8);
 const sha256=digest(bytes),id='real-release-fixture';
 const url=vectorAssetURL(id,sha256);
 const catalog={version:1,coordinateSystem:'gltf-y-up',vectorEvidence:{exportCount:1},chunks:[
  {id,sha256,url,bytes:bytes.length,kind:photo?'textured_building':'building_vector'},
 ]};
 const data=Buffer.from(JSON.stringify(catalog)), sha=digest(data), calls=[];
 const fetchImpl=async (urlObject,opts)=>{
  calls.push([urlObject.href,opts.redirect]);
  if(urlObject.pathname===manifestPath)return new Response(stale?'{}':data);
  if(urlObject.pathname===url)return new Response(bad?Buffer.alloc(bytes.length):bytes);
  throw Error('Unplanned network access');
 };
 return {sha,id,url,calls,fetchImpl};
}

test('requires the canonical HTTPS manifest and at least one SHA-addressed GLB',async()=>{
 const x=fixture();
 const a=await verifyLiveJongnoRelease({origin,manifestSha256:x.sha,expectedTiles:1,fetchImpl:x.fetchImpl});
 assert.deepEqual(a.samples.map(r=>r.id),[x.id]);
 assert.equal(a.tiles,1);
 assert.deepEqual(x.calls,[[origin+manifestPath,'error'],[origin+x.url,'error']]);
});

test('a stale manifest cannot trigger an asset verification or a successful release claim',async()=>{
 const x=fixture({stale:true});
 await assert.rejects(()=>verifyLiveJongnoRelease({origin,manifestSha256:x.sha,expectedTiles:1,fetchImpl:x.fetchImpl}),/manifest hash/i);
 assert.equal(x.calls.length,1);
});

test('photo fallback and same-length incorrect bytes cannot pass',async()=>{
 for(const [caseName,err] of [['photo',/photo/i],['bad',/asset hash/i]]){
  const x=fixture({[caseName]:true});
  await assert.rejects(()=>verifyLiveJongnoRelease({origin,manifestSha256:x.sha,expectedTiles:1,fetchImpl:x.fetchImpl}),err);
 }
});

test('rejects untrusted origin input and unknown requested samples',async()=>{
 const x=fixture();
 for(const sub of ['https://user@live.renewsejongpac.rhee.life','https://live.renewsejongpac.rhee.life/admin','http://example.com']){
  await assert.rejects(()=>verifyLiveJongnoRelease({origin:sub,manifestSha256:x.sha,expectedTiles:1,fetchImpl:x.fetchImpl}),/origin/i);
 }
 await assert.rejects(()=>verifyLiveJongnoRelease({origin,manifestSha256:x.sha,expectedTiles:1,sampleIds:['real-absent'],fetchImpl:x.fetchImpl}),/sample/i);
});
