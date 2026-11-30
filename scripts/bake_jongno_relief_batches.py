"""Run verified photo GLBs through isolated Blender processes in restartable batches."""
from argparse import ArgumentParser
from pathlib import Path
import json
import math
import shutil
import subprocess
import sys
import tempfile

from audit_jongno_relief_sources import audit

ROOT=Path(__file__).resolve().parents[1]
BAKER=ROOT/'scripts/bake_jongno_facade_blender.py'


def main():
    p=ArgumentParser(description=__doc__)
    p.add_argument('--out',required=True,type=Path)
    p.add_argument('--blender',default='blender')
    p.add_argument('--batch-size',type=int,default=24,choices=range(1,49))
    p.add_argument('--first',type=int,default=0)
    p.add_argument('--count',type=int,default=None,help='Number of batches to process, not tiles')
    p.add_argument('--steps',type=int,default=12,choices=range(3,25))
    p.add_argument('--depth',type=float,default=.12)
    p.add_argument('--min-free-gib',type=float,default=2.)
    args=p.parse_args()
    if args.first<0 or (args.count is not None and args.count<1) or not 0<args.depth<=.20 or not args.min_free_gib>=1:
        p.error('invalid batch, depth, or free-disk bound')
    public=ROOT/'public'
    manifest=public/'model/jongno-vworld/manifest.json'
    source=audit(public,manifest)
    if source['verified']!=source['tiles'] or source['unsupported']:
        p.error('source audit incomplete; no output produced')
    catalog={x['id']:x for x in json.loads(manifest.read_text())['chunks']}
    def center(item):
        bounds=catalog[item['id']]['bounds']
        return sum(((bounds['min'][i]+bounds['max'][i])/2)**2 for i in (0,2))
    ordered=sorted(source['inventory'],key=lambda x:(center(x),x['id']))
    batch_count=math.ceil(len(ordered)/args.batch_size)
    out=args.out.resolve()
    if out==ROOT or ROOT in out.parents:
        p.error('keep generated .blend files outside the Git checkout')
    if args.first>=batch_count:
        p.error('start batch outside inventory')
    out.mkdir(parents=True,exist_ok=True)
    total=0
    for idx in range(args.first,min(batch_count,args.first+args.count) if args.count else batch_count):
        selected=ordered[idx*args.batch_size:(idx+1)*args.batch_size]
        signature={'inputs':{x['file']:x['sha256'] for x in selected},'steps':args.steps,'depth_m':args.depth,'method_version':1}
        target=out/f'batch-{idx:04d}'
        if target.exists():
            if json.loads((target/'source-signature.json').read_text())!=signature or not (target/'jongno-facade-review.blend').is_file():
                raise SystemExit(f'Existing batch {idx} does not match requested inputs or profile')
            print(f'{idx+1}/{batch_count} already verified: {len(selected)} tiles',flush=True)
            total+=len(selected)
            continue
        if shutil.disk_usage(out).free < args.min_free_gib*(1<<30):
            raise SystemExit(f'Stopping before batch {idx}: insufficient free disk')
        with tempfile.TemporaryDirectory(prefix='.building-',dir=out) as stage:
            batch=Path(stage)
            with (batch/'blender.log').open('w') as log:
                run=subprocess.run([args.blender,'-b','-t','4','--python-exit-code','3','-P',str(BAKER),'--','--batch',
                                    '--out',stage,'--steps',str(args.steps),'--depth',str(args.depth),
                                    *[str(public/x['file']) for x in selected]],stdout=log,stderr=subprocess.STDOUT)
            if run.returncode:
                print((batch/'blender.log').read_text(errors='replace')[-4000:],file=sys.stderr)
                raise SystemExit(f'Blender returned {run.returncode} in batch {idx}')
            receipt=json.loads((batch/'facade-receipt.json').read_text())
            expected={Path(row['file']).name:row['triangles'] for row in selected}
            got={row['input']:row['source_triangles'] for row in receipt['tiles']}
            duplicates={Path(row['file']).name:row['duplicate_index_faces'] for row in selected}
            exact_files=got.keys()==expected.keys()
            coverage=exact_files and all(got[k]==expected[k]-duplicates[k] or got[k]==expected[k] for k in expected)
            if not coverage or (batch/'jongno-facade-review.blend').stat().st_size<=0:
                raise SystemExit(f'Geometry coverage mismatch in batch {idx}: '+str({key:(expected.get(key),got.get(key)) for key in expected.keys()|got.keys() if expected.get(key)!=got.get(key)}))
            for row in receipt['tiles']:
                row['indexed_triangles']=expected[row['input']]
                row['exact_duplicate_index_faces']=duplicates[row['input']]
            (batch/'facade-receipt.json').write_text(json.dumps(receipt,indent=2)+'\n')
            (batch/'source-signature.json').write_text(json.dumps(signature,indent=2)+'\n')
            batch.rename(target)
        total+=len(selected)
        print(f'{idx+1}/{batch_count} saved: {len(selected)} tiles, {sum(row["baked_triangles"] for row in receipt["tiles"])} source triangles detailed',flush=True)
    print(f'{total} tiles in requested batch range; source inventory {source["tiles"]}',flush=True)


if __name__=='__main__':
    main()
