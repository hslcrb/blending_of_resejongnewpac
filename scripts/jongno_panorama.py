"""Atmospheric sky dome and boundary haze for the Blender Jongno scene."""
import json,math
from pathlib import Path
import bpy
from mathutils import Vector,kdtree

HAZE=(.52,.66,.78,1)

def _inside_visibility(dome):
    if not dome.get('inward_normals'):
        dome.data.flip_normals()
        dome['inward_normals']=True
    dome.visible_shadow=False
    for material in dome.data.materials:
        material.diffuse_color=HAZE
        material.use_backface_culling=True
        material.use_backface_culling_shadow=True

def install(root):
    root=Path(root)
    scene=bpy.context.scene
    environment=bpy.data.collections.get('VWorld_Jongno_Environment')
    if environment is None:
        environment=bpy.data.collections.new('VWorld_Jongno_Environment')
        scene.collection.children.link(environment)
    old=bpy.data.objects.get('Jongno panoramic sky dome')
    if old:
        for collection in list(old.users_collection):collection.objects.unlink(old)
        environment.objects.link(old)
        _inside_visibility(old)
        return old
    bpy.ops.mesh.primitive_uv_sphere_add(segments=64,ring_count=32,radius=30000,location=(0,0,0))
    dome=bpy.context.object;dome.name='Jongno panoramic sky dome'
    for collection in list(dome.users_collection):collection.objects.unlink(dome)
    environment.objects.link(dome)
    for p in dome.data.polygons:p.use_smooth=True
    material=bpy.data.materials.new('Jongno atmospheric panorama');material.use_nodes=True
    nodes=material.node_tree.nodes;links=material.node_tree.links;nodes.clear()
    output=nodes.new('ShaderNodeOutputMaterial');emission=nodes.new('ShaderNodeEmission')
    tex=nodes.new('ShaderNodeTexCoord');separate=nodes.new('ShaderNodeSeparateXYZ')
    links.new(tex.outputs['Generated'],separate.inputs[0])
    ramp=nodes.new('ShaderNodeValToRGB')
    ramp.color_ramp.elements[0].position=.5;ramp.color_ramp.elements[0].color=HAZE
    ramp.color_ramp.elements[1].position=1;ramp.color_ramp.elements[1].color=(.07,.24,.55,1)
    links.new(separate.outputs['Z'],ramp.inputs[0])
    noise=nodes.new('ShaderNodeTexNoise');noise.inputs['Scale'].default_value=5;noise.inputs['Detail'].default_value=4
    links.new(tex.outputs['Generated'],noise.inputs['Vector'])
    cloud=nodes.new('ShaderNodeValToRGB');cloud.color_ramp.elements[0].position=.56;cloud.color_ramp.elements[1].position=.73
    links.new(noise.outputs['Fac'],cloud.inputs[0])
    above=nodes.new('ShaderNodeMath');above.operation='GREATER_THAN';above.inputs[1].default_value=.515
    links.new(separate.outputs['Z'],above.inputs[0])
    mask=nodes.new('ShaderNodeMath');mask.operation='MULTIPLY';links.new(cloud.outputs['Color'],mask.inputs[0]);links.new(above.outputs[0],mask.inputs[1])
    mix=nodes.new('ShaderNodeMixRGB');mix.inputs[2].default_value=(.8,.85,.9,1)
    links.new(mask.outputs[0],mix.inputs[0]);links.new(ramp.outputs['Color'],mix.inputs[1])
    links.new(mix.outputs[0],emission.inputs['Color']);links.new(emission.outputs[0],output.inputs['Surface'])
    dome.data.materials.append(material)
    _inside_visibility(dome)
    dome['source']='Procedural atmospheric sky panorama; no invented terrain outside the district.'
    for camera in bpy.data.cameras:camera.clip_end=max(camera.clip_end,100000)
    for screen in bpy.data.screens:
        for area in screen.areas:
            if area.type=='VIEW_3D':area.spaces.active.clip_end=100000
    scene['jongno_boundary_treatment']='Atmospheric panorama dome; GIS ground ends at its documented boundary.'
    return dome

def haze_gis_boundary(root,width=180):
    root=Path(root)
    geometry=json.loads((root/'.vworld-cache/jongno-boundary.json').read_text(encoding='utf-8'))['features'][0]['geometry']
    polygons=geometry['coordinates'] if geometry['type']=='MultiPolygon' else [geometry['coordinates']]
    points=[]
    for polygon in polygons:
        ring=polygon[0]
        for a,b in zip(ring,ring[1:]):
            steps=max(1,math.ceil(math.dist(a[:2],b[:2])/10))
            for i in range(steps):
                t=i/steps;points.append((a[1]+t*(b[1]-a[1])-552531,197897-a[0]-t*(b[0]-a[0]),0))
    tree=kdtree.KDTree(len(points))
    for i,p in enumerate(points):tree.insert(p,i)
    tree.balance()
    parent=bpy.data.collections.get('VWorld_Jongno')
    for obj in parent.all_objects:
        if obj.type!='MESH' or obj.library:continue
        attr=obj.data.attributes.get('jongno_boundary_haze') or obj.data.attributes.new('jongno_boundary_haze','FLOAT','POINT')
        values=[]
        for vertex in obj.data.vertices:
            world=obj.matrix_world@vertex.co;distance=tree.find(Vector((world.x,world.y,0)))[2]
            t=min(1,distance/width);values.append(1-t*t*(3-2*t))
        attr.data.foreach_set('value',values)
        for material in obj.data.materials:
            if not material or material.get('jongno_boundary_haze'):continue
            material.use_nodes=True;nodes=material.node_tree.nodes;links=material.node_tree.links
            output=next(n for n in nodes if n.type=='OUTPUT_MATERIAL')
            surface=output.inputs['Surface'].links[0].from_socket
            attribute=nodes.new('ShaderNodeAttribute');attribute.attribute_name='jongno_boundary_haze'
            emission=nodes.new('ShaderNodeEmission');emission.inputs['Color'].default_value=HAZE
            mix=nodes.new('ShaderNodeMixShader');links.new(attribute.outputs['Fac'],mix.inputs[0]);links.new(surface,mix.inputs[1]);links.new(emission.outputs[0],mix.inputs[2]);links.new(mix.outputs[0],output.inputs['Surface'])
            material['jongno_boundary_haze']=True
