const maxBytes=25*1024*1024;
const shaPattern=/^[a-f0-9]{64}$/;

export function isJongnoVectorByteIdentity(value){
    return Number.isSafeInteger(value?.bytes)&&value.bytes>0&&value.bytes<=maxBytes&&
        typeof value.sha256==='string'&&shaPattern.test(value.sha256);
}

export async function assertJongnoVectorBytes(data,expected,{signal,subtle=globalThis.crypto?.subtle}={}){
    if(!isJongnoVectorByteIdentity(expected))throw Error('Invalid Jongno vector byte identity');
    signal?.throwIfAborted();
    if(data.byteLength!==expected.bytes)throw Error('Jongno vector byte size mismatch');
    if(!subtle)throw Error('Web Crypto is required to verify Jongno vector assets');
    const checksum=new Uint8Array(await subtle.digest('SHA-256',data));
    signal?.throwIfAborted();
    const hex=Array.from(checksum,x=>x.toString(16).padStart(2,'0')).join('');
    if(hex!==expected.sha256)throw Error('Jongno vector SHA-256 mismatch');
    return data;
}
