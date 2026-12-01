// Bind URL identity to bytes so a fresh manifest cannot reuse stale geometry
// from the previous browser/CDN version.
export function vectorAssetFilename(id,sha256) {
    if(typeof id!=='string'||!/^real-[A-Za-z0-9_-]{1,90}$/.test(id)||
        typeof sha256!=='string'||!(/^[a-f0-9]{64}$/).test(sha256))
        throw Error('Invalid Jongno vector asset identity');
    return id+'--'+sha256+'.glb';
}

export const vectorAssetURL=(id,sha256)=>'/model/jongno-vector/'+vectorAssetFilename(id,sha256);
