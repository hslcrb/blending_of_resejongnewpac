"""Page through VWorld GIS features covering Jongno; retain a coverage ledger.

Run with system Python (requests/shapely/pyproj). Credentials stay in .env.
Only feature records and public provenance are cached; no request URLs.
"""
import argparse
import json
import math
from datetime import datetime, timezone
from pathlib import Path
from shapely.geometry import shape, box, mapping
from shapely import make_valid
from shapely.ops import unary_union, transform
from pyproj import Transformer
from vworld_client import Client, CACHE, ROOT

LAYERS = [
    ('buildings', 'LT_C_BLDGINFO', 'building', [.63,.67,.70,1]),
    ('roads', 'LT_L_N3A0020000', 'road', [.23,.25,.28,1]),
    ('water', 'LT_C_WKMSTRM', 'water', [.16,.39,.53,1]),
    ('parks_planning', 'LT_C_UPISUQ153', 'planning', [.35,.47,.29,1]),
    ('urban_nature', 'LT_C_UQ162', 'nature', [.21,.36,.24,1]),
    ('forest_soil', 'LT_C_FSDIFRSTS', 'forest', [.28,.39,.23,1]),
    ('parcels', 'LP_PA_CBND_BUBUN', 'parcel', [.47,.44,.36,1]),
]

def save(path, value):
    path.parent.mkdir(parents=True, exist_ok=True)
    temp = path.with_suffix(path.suffix + '.tmp')
    temp.write_text(json.dumps(value,ensure_ascii=False,separators=(',',':')),encoding='utf-8')
    temp.replace(path)

def collect_pages(client, dataset, geom_filter=None, attr_filter=None, **options):
    params = {'data':dataset}
    params.update(options)
    if geom_filter: params['geomFilter'] = geom_filter
    if attr_filter: params['attrFilter'] = attr_filter
    first = client.request(**params, page=1)
    features = list(first['features'])
    expected, pages = first['total'], first['pages']
    if first['page'] != 1 or expected < 0 or pages < 0 or (expected > 0 and pages < 1):
        raise RuntimeError('Invalid first API page; refusing incomplete data.')
    seen = {f['id'] for f in features}
    if len(seen) != len(features): raise RuntimeError('Duplicate IDs in first API page')
    for page in range(2,pages+1):
        result = client.request(**params,page=page)
        if result['total'] != expected or result['pages'] != pages or result['page'] != page:
            raise RuntimeError('API pagination changed during collection; retry this tile.')
        ids = {f['id'] for f in result['features']}
        if seen.intersection(ids) or len(ids) != len(result['features']):
            raise RuntimeError('Duplicate IDs across pages; refusing incomplete data.')
        seen.update(ids)
        features.extend(result['features'])
    if len(features) != expected:
        raise RuntimeError(f'Incomplete pagination: expected {expected}, received {len(features)}')
    return features, {'expected':expected,'received':len(features),'pages':pages,'complete':True}

def run(selected=None):
    CACHE.mkdir(exist_ok=True)
    client = Client()
    to_geo = Transformer.from_crs(5186,4326,always_xy=True)
    to_grid = Transformer.from_crs(4326,5186,always_xy=True)
    boundary_path = CACHE/'jongno-boundary.json'
    if boundary_path.exists():
        result=json.loads(boundary_path.read_text(encoding='utf-8'))
        boundary_features=result['features']
    else:
        boundary_features, ledger=collect_pages(client,'LT_C_ADSIGG_INFO',attr_filter='sig_cd:=:11110')
        save(boundary_path,{'features':boundary_features,'ledger':ledger})
    if not boundary_features: raise RuntimeError('Jongno administrative boundary is empty.')
    boundary=unary_union([make_valid(shape(f['geometry'])) for f in boundary_features])
    bounds=boundary.bounds
    cells=[]
    for x in range(math.floor(bounds[0]/1000)*1000, math.ceil(bounds[2]/1000)*1000,1000):
        for y in range(math.floor(bounds[1]/1000)*1000, math.ceil(bounds[3]/1000)*1000,1000):
            if boundary.intersects(box(x,y,x+1000,y+1000)): cells.append((x,y))
    report={'source':'VWorld Data API 2.0','retrieved_at':datetime.now(timezone.utc).isoformat(),
            'crs':'EPSG:5186','district_code':'11110','boundary_area_m2':boundary.area,
            'bounds':bounds,'tile_count':len(cells),'layers':[],
            'scope':'All pages of selected API layers intersecting Jongno. Not a complete inventory of all physical objects.'}
    for name,dataset,kind,color in LAYERS:
        if selected and name not in selected: continue
        features={}; ledger=[]; failure=None
        for index,(x,y) in enumerate(cells):
            path=CACHE/'pages'/name/f'{x}_{y}.json'
            try:
                if path.exists(): cached=json.loads(path.read_text(encoding='utf-8'))
                else:
                    # Request and response both use lon/lat; explicitly project locally.
                    left,bottom,right,top=to_geo.transform_bounds(x,y,x+1000,y+1000,densify_pts=21)
                    items,stats=collect_pages(client,dataset,
                        geom_filter=f'BOX({left},{bottom},{right},{top})',crs='EPSG:4326')
                    for item in items:
                        if item.get('geometry'):
                            item['geometry']=mapping(transform(to_grid.transform,shape(item['geometry'])))
                    cached={'features':items,'stats':stats}
                    save(path,cached)
                ledger.append({'tile':[x,y],**cached['stats']})
                for feature in cached['features']:
                    if feature.get('geometry') and boundary.intersects(shape(feature['geometry'])):
                        features[feature['id']]=feature
                print(json.dumps({'layer':name,'tile':index+1,'tiles':len(cells),'unique':len(features),'calls':client.calls}),flush=True)
            except RuntimeError as exc:
                failure=str(exc)
                break
        layer={'name':name,'dataset':dataset,'kind':kind,'color':color,'features':list(features.values())}
        save(CACHE/f'{name}.json',layer)
        report['layers'].append({'name':name,'dataset':dataset,'unique_features':len(features),
            'complete':failure is None and len(ledger)==len(cells),'failure':failure,'tiles':ledger})
        report['api_calls_this_run']=client.calls
        save(CACHE/'coverage.json',report)
        if failure and any(k in failure for k in ['KEY','AUTH','LIMIT','QUOTA']):
            raise RuntimeError(failure)
    save(ROOT/'docs'/'vworld-jongno-coverage.json',report)
    return report

if __name__=='__main__':
    parser=argparse.ArgumentParser()
    parser.add_argument('--layers',nargs='*')
    args=parser.parse_args()
    try:
        report=run(args.layers)
        print(json.dumps({'complete':all(x['complete'] for x in report['layers']),
                          'counts':{x['name']:x['unique_features'] for x in report['layers']}}))
    except RuntimeError as exc:
        print('Collection stopped:',str(exc))
        raise SystemExit(1)
