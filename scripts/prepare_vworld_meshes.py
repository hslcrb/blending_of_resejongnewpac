"""Convert source polygons (including courtyards) into triangulated Blender meshes."""
import json
import math
from collections import Counter
from shapely.geometry import shape, Polygon
from shapely.geometry.polygon import orient
from shapely.ops import unary_union
from shapely import make_valid, constrained_delaunay_triangles
from collect_vworld_jongno import CACHE, ROOT, LAYERS, save
from jongno_road_mesh import subdivide_road_triangle

ROAD_MAX_EDGE_M = 16.0

def polygons(geometry):
    if geometry.is_empty: return
    if geometry.geom_type=='Polygon': yield geometry
    elif hasattr(geometry,'geoms'):
        for part in geometry.geoms: yield from polygons(part)

def numeric(props, name):
    try:
        value=float(props.get(name,0) or 0)
        return value if math.isfinite(value) else 0
    except (ValueError,TypeError): return 0

def building_height(props):
    height=numeric(props,'height')
    if 0<height<1000: return height,'reported_height'
    floors=numeric(props,'grnd_flr')
    if 0<floors<200: return floors*3.2,'estimated_floor_height_3.2m'
    return 6.4,'unknown_height_placeholder_6.4m'

def mesh_part(poly,base=0,height=0,elevation=None,max_edge=100,*,road_surface=False):
    """Closed extrusion or hole-preserving surface; drape spacing is horizontal metres."""
    if elevation and height==0 and (not math.isfinite(max_edge) or max_edge<=0):
        raise ValueError('Terrain maximum edge spacing must be finite and positive')
    if road_surface and height != 0:
        raise ValueError('Road surface triangulation cannot be used for an extrusion')
    poly=orient(poly,sign=1)
    vertices=[]; faces=[]; lookup={}; elevation_cache={}
    def vertex(x,y,z):
        # Keep full source precision; rounding can collapse short GIS edges.
        offset=0
        if elevation:
            key=(x,y)
            if key not in elevation_cache: elevation_cache[key]=elevation(x,y)
            offset=elevation_cache[key]
        point=(y-552531,197897-x,z+offset)
        if point not in lookup:
            lookup[point]=len(vertices); vertices.append(list(point))
        return lookup[point]
    for triangle in constrained_delaunay_triangles(poly).geoms:
        ring=list(triangle.exterior.coords)[:-1]
        if not triangle.exterior.is_ccw: ring.reverse()
        if road_surface:
            for points in subdivide_road_triangle(ring, max_edge):
                faces.append([vertex(x,y,base) for x,y in points])
            continue
        pending=[ring]
        while pending:
            points=pending.pop()
            edges=[math.dist(points[i][:2],points[(i+1)%3][:2]) for i in range(3)]
            if elevation and height==0 and max(edges)>max_edge:
                i=edges.index(max(edges)); a,b,c=points[i],points[(i+1)%3],points[(i+2)%3]
                mid=((a[0]+b[0])/2,(a[1]+b[1])/2)
                pending.extend([[a,mid,c],[mid,b,c]])
                continue
            faces.append([vertex(x,y,base+height) for x,y,*_ in points])
            if height>0:
                faces.append(list(reversed([vertex(x,y,base) for x,y,*_ in points])))
    if height>0:
        for ring in [poly.exterior,*poly.interiors]:
            points=list(ring.coords)
            for a,b in zip(points,points[1:]):
                if a[:2]==b[:2]: continue
                faces.append([vertex(a[0],a[1],base),vertex(b[0],b[1],base),
                              vertex(b[0],b[1],base+height),vertex(a[0],a[1],base+height)])
    return {'vertices':vertices,'faces':faces}

def run():
    boundary=unary_union([make_valid(shape(f['geometry'])) for f in json.loads((CACHE/'jongno-boundary.json').read_text(encoding='utf-8'))['features']])
    coverage=json.loads((CACHE/'coverage.json').read_text(encoding='utf-8'))
    terrain=None
    if (CACHE/'terrain'/'manifest.json').exists():
        from vworld_terrain import Terrain
        terrain=Terrain(ROOT)
    def elevation(e,n):
        if terrain is None: return 0
        # Preserve the existing photo-model plaza elevation and blend its edge.
        x,y=n-552531,197897-e
        distance=math.hypot(max(-210-x,0,x-240),max(-260-y,0,y-168))
        t=min(1,distance/150)
        return terrain.height(e,n)*(t*t*(3-2*t))
    ground=elevation if terrain else None
    layers=[{'name':'district_terrain' if terrain else 'district_reference_surface',
             'kind':'terrain' if terrain else 'reference_surface','color':[.52,.54,.49,1],
             'features':[{'id':'11110','properties':{'elevation':'Mapzen terrain' if terrain else 'flat reference, not DEM'},
                          'parts':[mesh_part(p,-.25,elevation=ground) for p in polygons(boundary)]}]}]
    references=[]
    report={'crs':'EPSG:5186','axis_mapping':'X=N-552531;Y=197897-E;Z=up','layers':[],
            'terrain': 'Mapzen Terrarium, relative to Sejong origin; existing plaza flattened with 150m transition' if terrain else 'flat reference, no DEM',
            'limits':['Terrain is a regional DEM, not surveyed stairs or retaining walls.',
                      'Footprint extrusions, not textured facade or roof surveys.',
                      'Roads are buffered centerlines draped to the ground model, not surveyed lane markings, curbs or bridge decks.',
                      'Planning polygons and forest soil polygons are not proof of current physical vegetation.',
                      'Only selected documented API layers; not all real-world objects.']}
    for name,dataset,kind,color in LAYERS:
        path=CACHE/f'{name}.json'
        if not path.exists(): continue
        source=json.loads(path.read_text(encoding='utf-8'))
        counters=Counter(); features=[]; skipped=[]
        for f in source['features']:
            geom=shape(f['geometry']); props=f.get('properties',{})
            if not geom.is_valid:
                geom=make_valid(geom); counters['repaired_source_geometry']+=1
            base={'road':.04,'water':.02,'planning':-.12,'nature':-.08,'forest':-.16,'parcel':-.20}.get(kind,0)
            height=0; basis='source_polygon'
            if kind=='building': height,basis=building_height(props)
            if kind=='road':
                width=numeric(props,'rvwd')
                if not 0<width<200:
                    lane_count=numeric(props,'rdln')
                    if 0<lane_count<200/3.2 and lane_count.is_integer():
                        width=max(3.5,lane_count*3.2); basis='estimated_width_from_lane_count'
                    else:
                        width=3.5; basis='unknown_width_placeholder_3.5m'
                else: basis='reported_width'
                geom=geom.buffer(width/2,quad_segs=2)
            geom=geom.intersection(boundary)
            sampler=ground
            if kind=='building' and terrain:
                point=geom.representative_point()
                base+=elevation(point.x,point.y)
                sampler=None
            mesh_options={'max_edge':ROAD_MAX_EDGE_M,'road_surface':True} if kind=='road' else {}
            parts=[mesh_part(p,base,height,elevation=sampler,**mesh_options) for p in polygons(geom) if p.area>1e-8]
            if not parts:
                skipped.append(f['id']); continue
            counters[basis]+=1
            target=references if kind=='building' and f['id'] in {'LT_C_BLDGINFO.10826063','LT_C_BLDGINFO.10826095'} else features
            properties={'height_m':height,'basis':basis}
            if kind=='road': properties.update(width_m=width,max_horizontal_edge_m=ROAD_MAX_EDGE_M)
            target.append({'id':f['id'],'properties':properties,'parts':parts})
        layers.append({'name':name,'kind':kind,'color':color,'features':features})
        report['layers'].append({'name':name,'source_features':len(source['features']),
             'mesh_features':len(features),'skipped_ids':skipped,'derivations':dict(counters)})
    if references:
        layers.append({'name':'existing_sejong_source_reference','kind':'building_reference',
                       'color':[.75,.4,.2,1],'hidden':True,'features':references})
        report['existing_sejong_reference_ids']=[f['id'] for f in references]
    save(CACHE/'mesh-input.json',{'layers':layers,'coverage':coverage})
    save(ROOT/'docs'/'vworld-jongno-geometry.json',report)
    print(json.dumps({'layers':len(layers),'features':sum(len(l['features']) for l in layers),
                      'vertices':sum(len(p['vertices']) for l in layers for f in l['features'] for p in f['parts'])}))
    return report

if __name__=='__main__': run()
