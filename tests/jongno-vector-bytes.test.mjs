import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {assertJongnoVectorBytes} from '../src/jongnoVectorBytes.js';

const good=Uint8Array.of(10,20,30,40);
const bytes=good.buffer;
const sha256=createHash('sha256').update(good).digest('hex');
const expected={bytes:4,sha256};

test('validated bytes are the same buffer used for decoding, including leading-zero digest bytes',async()=>{
    assert.equal(await assertJongnoVectorBytes(bytes,expected),bytes);
    const leading=Uint8Array.of(3,0,0);
    const sha=createHash('sha256').update(leading).digest('hex');
    assert.equal(await assertJongnoVectorBytes(leading.buffer,{bytes:3,sha256:sha}),leading.buffer);
});

test('stale same-size content and wrong length both fail before decode',async()=>{
    await assert.rejects(assertJongnoVectorBytes(Uint8Array.of(10,20,31,40).buffer,expected),/sha-256/i);
    await assert.rejects(assertJongnoVectorBytes(bytes,{...expected,bytes:5}),/size/i);
});

test('rejects unsupported digests and cannot silently bypass Web Crypto',async()=>{
    await assert.rejects(assertJongnoVectorBytes(bytes,{...expected,sha256:'bad'}),/identity/i);
    await assert.rejects(assertJongnoVectorBytes(bytes,expected,{subtle:null}),/web crypto/i);
});

test('deactivation while hashing rejects before the parser can use the buffer',async()=>{
    const controller=new AbortController();
    let finish;
    const subtle={digest:()=>new Promise(resolve=>{finish=resolve;})};
    const checked=assertJongnoVectorBytes(bytes,expected,{signal:controller.signal,subtle});
    controller.abort();
    finish(Uint8Array.from(Buffer.from(sha256,'hex')));
    await assert.rejects(checked,{name:'AbortError'});
});
