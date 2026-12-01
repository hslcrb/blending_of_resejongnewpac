import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readJongnoGlbFeatureFaces,compareJongnoFeatureFaces} from '../scripts/audit-jongno-feature-coverage.mjs';

function glb(ids,indices){
 const vertices=Buffer.alloc(ids.length*16), ix=Buffer.alloc((2*(indices?.length??0)+3)&~3);
 ids.forEach((x,i)=>{
  vertices.writeFloatLE(i%3===1?1:0,i*16); vertices.writeFloatLE(i%3===2?1:0,i*16+4);
  if(indices)vertices.writeUInt16LE(x,i*16+12); else vertices.writeFloatLE(x,i*16+12);
 });
 indices?.forEach((x,i)=>ix.writeUInt16LE(x,2*i));
 const body=Buffer.concat([vertices,ix]);
 const doc={asset:{version:'2.0'},buffers:[{byteLength:body.length}],
  bufferViews:[{buffer:0,byteLength:vertices.length,byteStride:16,target:34962}],
  accessors:[{bufferView:0,byteOffset:12,count:ids.length,componentType:indices?5123:5126,type:'SCALAR'},
   {bufferView:0,count:ids.length,componentType:5126,type:'VEC3',min:[0,0,0],max:[1,1,0]}],
  meshes:[{primitives:[{attributes:{_BATCHID:0,POSITION:1}}]}]};
 if(indices){
  doc.bufferViews.push({buffer:0,byteOffset:vertices.length,byteLength:2*indices.length,target:34963});
  doc.accessors.push({bufferView:1,count:indices.length,componentType:5123,type:'SCALAR'});
  doc.meshes[0].primitives[0].indices=2;
 }
 const raw=Buffer.from(JSON.stringify(doc)), pad=(4-raw.length%4)%4;
 const j=Buffer.concat([raw,Buffer.alloc(pad,32)]), bytes=Buffer.alloc(28+j.length+body.length);
 bytes.writeUInt32LE(0x46546c67,0);bytes.writeUInt32LE(2,4);bytes.writeUInt32LE(bytes.length,8);
 bytes.writeUInt32LE(j.length,12);bytes.writeUInt32LE(0x4e4f534a,16);j.copy(bytes,20);
 bytes.writeUInt32LE(body.length,20+j.length);bytes.writeUInt32LE(0x004e4942,24+j.length);body.copy(bytes,28+j.length);
 return bytes;
}
test('mixing feature ownership prevents certification even when the counts match',()=>{
 const x=readJongnoGlbFeatureFaces(glb([1,1,1,7,7,7,1,7,1]));
 assert.equal(x.total,3);
 assert.equal(x.mixed,1);
 assert.deepEqual([...x.features],[[1,1],[7,1]]);
 const y=readJongnoGlbFeatureFaces(glb([1,1,1,7,7,7,1,8,1]));
 assert.equal(compareJongnoFeatureFaces(x,y).valid,false);
});
test('detects lost/invented IDs even when total faces are unchanged',()=>{
 const a=readJongnoGlbFeatureFaces(glb([1,1,1,7,7,7]));
 const b=readJongnoGlbFeatureFaces(glb([1,1,1,9,9,9]));
 const x=compareJongnoFeatureFaces(a,b);
 assert.deepEqual(x.lost,[7]);
 assert.deepEqual(x.invented,[9]);
 assert.equal(x.valid,false);
});
test('reconstructs precise feature lists by increased and equal face counts',()=>{
 const a=readJongnoGlbFeatureFaces(glb([1,1,1,7,7,7]));
 const b=readJongnoGlbFeatureFaces(glb([1,1,1,1,1,1,7,7,7]));
 const x=compareJongnoFeatureFaces(a,b);
 assert.deepEqual(x.equalFaceCount,[7]);
 assert.deepEqual(x.addedFaces,[1]);
 assert.equal(x.valid,true);
});
test('does not accept a fractional source feature identifier',()=>{
 assert.throws(()=>readJongnoGlbFeatureFaces(glb([1,1,1.5])),/feature id/i);
});
test('reads indexed unsigned IDs via interleaved stride and accessor offset',()=>{
 const x=readJongnoGlbFeatureFaces(glb([13,9,13,9,13,9],[0,2,4,1,3,5]));
 assert.deepEqual([...x.features],[[13,1],[9,1]]);
 assert.throws(()=>readJongnoGlbFeatureFaces(glb([13,13,13],[0,1,3])),/index out of bounds/i);
});
