import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readJongnoGlbFeatureFaces,compareJongnoFeatureFaces} from '../scripts/audit-jongno-feature-coverage.mjs';

function glb(ids){
 const body=Buffer.alloc(ids.length*4);
 ids.forEach((x,i)=>body.writeFloatLE(x,i*4));
 const doc={asset:{version:'2.0'},buffers:[{byteLength:body.length}],
  bufferViews:[{buffer:0,byteLength:body.length}],
  accessors:[{bufferView:0,count:ids.length,componentType:5126,type:'SCALAR'},{count:ids.length}],
  meshes:[{primitives:[{attributes:{_BATCHID:0,POSITION:1}}]}]};
 const raw=Buffer.from(JSON.stringify(doc)), pad=(4-raw.length%4)%4;
 const j=Buffer.concat([raw,Buffer.alloc(pad,32)]), bytes=Buffer.alloc(28+j.length+body.length);
 bytes.writeUInt32LE(0x46546c67,0);bytes.writeUInt32LE(2,4);bytes.writeUInt32LE(bytes.length,8);
 bytes.writeUInt32LE(j.length,12);bytes.writeUInt32LE(0x4e4f534a,16);j.copy(bytes,20);
 bytes.writeUInt32LE(body.length,20+j.length);bytes.writeUInt32LE(0x004e4942,24+j.length);body.copy(bytes,28+j.length);
 return bytes;
}
test('counts uniform feature faces and mixed faces without inferring IDs',()=>{
 const x=readJongnoGlbFeatureFaces(glb([1,1,1,7,7,7,1,7,1]));
 assert.equal(x.total,3);
 assert.equal(x.mixed,1);
 assert.deepEqual([...x.features],[[1,1],[7,1]]);
});
test('detects lost/invented IDs even when total faces are unchanged',()=>{
 const a=readJongnoGlbFeatureFaces(glb([1,1,1,7,7,7]));
 const b=readJongnoGlbFeatureFaces(glb([1,1,1,9,9,9]));
 const x=compareJongnoFeatureFaces(a,b);
 assert.deepEqual(x.lost,[7]);
 assert.deepEqual(x.invented,[9]);
 assert.equal(x.valid,false);
});
test('reconstructs the precise unchanged and detailed feature lists',()=>{
 const a=readJongnoGlbFeatureFaces(glb([1,1,1,7,7,7]));
 const b=readJongnoGlbFeatureFaces(glb([1,1,1,1,1,1,7,7,7]));
 const x=compareJongnoFeatureFaces(a,b);
 assert.deepEqual(x.unchanged,[7]);
 assert.deepEqual(x.detailed,[1]);
 assert.equal(x.valid,true);
});
test('does not accept a fractional source feature identifier',()=>{
 assert.throws(()=>readJongnoGlbFeatureFaces(glb([1,1,1.5])),/feature id/i);
});
