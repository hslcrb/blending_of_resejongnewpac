"""Recover the saved scene without eagerly decoding every city texture."""
from pathlib import Path
import bpy
import addon_utils

root=Path(__file__).resolve().parents[1]
bpy.ops.wm.open_mainfile(filepath=str(root/'blender_work/20261130-vworld-jongno/sejong_jongno_vworld.blend'),load_ui=False)
bpy.context.window.scene=bpy.data.scenes['20261115 답사 - 주간']
for screen in bpy.data.screens:
    for area in screen.areas:
        if area.type=='VIEW_3D':
            area.spaces.active.shading.type='SOLID'
            area.spaces.active.shading.color_type='MATERIAL'
addon_utils.enable('blender_mcp',default_set=True,persistent=True)
bpy.ops.blendermcp.start_server()
print('Recovered the saved Jongno scene in a memory-bounded solid viewport.')
