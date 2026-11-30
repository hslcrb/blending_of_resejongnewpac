"""Enable the local MCP bridge in the user's interactive Blender session."""
import bpy
import addon_utils
addon_utils.enable('blender_mcp', default_set=True, persistent=True)
bpy.ops.blendermcp.start_server()
from pathlib import Path
import sys
root = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(root/'scripts'))
if bpy.data.collections.get('VWorld_Real3D') and bpy.data.collections['VWorld_Real3D'].get('viewport_instances'):
    import jongno_viewport
    jongno_viewport.install(root)
