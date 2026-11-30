"""Check the complete local photo-GLB inventory without downloading or decoding images."""
from hashlib import sha256
import argparse
import json
from pathlib import Path
import re
import struct


def audit(root, manifest):
    inventory=[]
    seen=set()
    for entry in json.loads(manifest.read_text())['chunks']:
        if entry['kind'] not in {'textured_building','building_textured'}:
            continue
        url=entry['url']
        if not re.fullmatch(r'/model/jongno-real/[A-Za-z0-9_.-]+\.glb',url) or url in seen:
            raise ValueError(f'Invalid or duplicate tile URL: {url}')
        seen.add(url)
        record={'id':entry['id'],'file':url.lstrip('/')}
        try:
            raw=(root/record['file']).read_bytes()
            digest=sha256(raw).hexdigest()
            if (entry.get('sha256') and entry['sha256']!=digest) or entry.get('bytes',len(raw))!=len(raw):
                raise ValueError('Manifest bytes or hash mismatch')
            magic,version,length,n,kind=struct.unpack_from('<4sIII4s',raw)
            if (magic,version,length,kind)!=(b'glTF',2,len(raw),b'JSON') or n>len(raw)-20:
                raise ValueError('Invalid GLB header')
            gltf=json.loads(raw[20:20+n])
            prim=[p for m in gltf.get('meshes',[]) for p in m['primitives'] if p.get('mode',4)==4]
            if not prim:
                raise ValueError('No triangle primitives')
            def triangles(p):
                idx=p.get('indices',p['attributes']['POSITION'])
                size=gltf['accessors'][idx]['count']
                if size<3 or size%3:raise ValueError('Invalid triangle accessor size')
                return size//3
            def duplicate_index_faces(p):
                if 'indices' not in p:
                    return 0
                a=gltf['accessors'][p['indices']]
                view=gltf['bufferViews'][a['bufferView']]
                if view.get('buffer',0)!=0 or a.get('sparse') or 'EXT_meshopt_compression' in view.get('extensions',{}):
                    raise ValueError('Unsupported index encoding for coverage accounting')
                code={5121:'B',5123:'H',5125:'I'}[a['componentType']]
                unit=struct.calcsize(code)
                begin=28+n+view.get('byteOffset',0)+a.get('byteOffset',0)
                stride=view.get('byteStride',unit)
                count=a['count']
                if count and (count-1)*stride+a.get('byteOffset',0)+unit>view['byteLength']:
                    raise ValueError('Out-of-bounds index accessor')
                if stride==unit:
                    indices=struct.unpack_from('<'+code*count,raw,begin)
                else:
                    indices=tuple(struct.unpack_from('<'+code,raw,begin+j*stride)[0] for j in range(count))
                faces={tuple(sorted(indices[k:k+3])) for k in range(0,count,3)}
                return count//3-len(faces)
            def has_photo(p):
                mat=p.get('material')
                if mat is None or 'TEXCOORD_0' not in p['attributes']:
                    return False
                return isinstance(gltf['materials'][mat].get('pbrMetallicRoughness',{}).get('baseColorTexture'),dict)
            record.update(bytes=len(raw),sha256=digest,triangles=sum(map(triangles,prim)),
                          duplicate_index_faces=sum(map(duplicate_index_faces,prim)),uv_primitives=sum('TEXCOORD_0' in p['attributes'] for p in prim),
                          photo_primitives=sum(has_photo(p) for p in prim),primitives=len(prim))
        except (OSError,ValueError,KeyError,IndexError,struct.error) as exc:
            record['error']=str(exc)
        inventory.append(record)
    return {'tiles':len(inventory),'verified':sum('error' not in row for row in inventory),
            'unsupported':sum('error' not in row and not row['photo_primitives'] for row in inventory),
            'triangles':sum(row.get('triangles',0) for row in inventory),'inventory':inventory}


if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--public',type=Path,default=Path('public'))
    parser.add_argument('--manifest',type=Path,default=Path('public/model/jongno-vworld/manifest.json'))
    parser.add_argument('--out',type=Path,required=True)
    args=parser.parse_args()
    result=audit(args.public,args.manifest)
    with args.out.open('x') as stream:
        json.dump(result,stream,indent=2)
    print({key:value for key,value in result.items() if key!='inventory'})
    raise SystemExit(0 if result['verified']==result['tiles'] else 1)
