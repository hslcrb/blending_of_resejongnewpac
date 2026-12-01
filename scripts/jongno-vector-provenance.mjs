import {createHash} from 'node:crypto';

const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
const sha256=/^[a-f0-9]{64}$/;
export function assertJongnoVectorProvenance(sourceBytes,manifest,report,baked) {
 const exact=digest(sourceBytes);
 if(report.sourceManifestSha256!==exact||baked.sourceManifestSha256!==exact)
    throw Error('Export source manifest changed; rebuild the complete vector export');
 const source=manifest.chunks.filter(row=>['textured_building','building_textured'].includes(row.kind));
 const converted=new Map(report.tiles.map(row=>[row.id,row.sourceSha256]));
 const generated=new Map(baked.files.map(row=>[row.id,row.sourceSha256]));
 if(source.length!==converted.size||source.length!==generated.size||
    source.some(row=>!sha256.test(row.sha256)||converted.get(row.id)!==row.sha256||generated.get(row.id)!==row.sha256))
    throw Error('Tile provenance does not match; regenerate the vector output');
 return exact;
}
