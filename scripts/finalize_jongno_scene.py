"""Apply verified hybrid ground and export it in the user's live Blender."""
import importlib.util
import json
import traceback
from pathlib import Path
import bpy


def schedule(root,resume_from_ground=False):
    root=Path(root)
    state_path=root/'.vworld-cache/scene-finalization.json'
    completion=json.loads((root/'.vworld-cache/3d-local/complete.json').read_text())
    if completion.get('errors') or completion.get('local_coordinate_version')!=3:
        raise RuntimeError('Verified v3 completion is required before finalization')
    if not (root/'.vworld-cache/hybrid-mesh-input.json').exists():
        raise RuntimeError('Refined ground input is required')
    tick=bpy.app.driver_namespace.get('vworld_real_import_tick')
    if tick and bpy.app.timers.is_registered(tick):bpy.app.timers.unregister(tick)
    flush=bpy.app.driver_namespace.get('vworld_real_import_flush')
    if flush:flush()
    bpy.context.window.scene=bpy.data.scenes['20261115 답사 - 주간']
    if resume_from_ground and bpy.context.scene.get('vworld_jongno_report')!='docs/vworld-jongno-hybrid-report.json':
        raise RuntimeError('The saved scene is not the verified hybrid ground result')

    def status(phase,**extra):
        temp=state_path.with_suffix('.json.pending')
        temp.write_text(json.dumps({'phase':phase,**extra}),encoding='utf-8')
        temp.replace(state_path)

    def module(name):
        spec=importlib.util.spec_from_file_location(name,root/'scripts'/f'{name}.py')
        result=importlib.util.module_from_spec(spec);spec.loader.exec_module(result)
        return result

    def finish():
        try:
            if not resume_from_ground:
                status('applying_ground')
                module('apply_jongno_ground').apply(root)
            status('setting_presentation')
            module('finish_vworld_jongno').finish(root,render=False)
            status('exporting_gis')
            manifest=module('export_jongno_web').export_all(root)
            status('applying_atmosphere')
            sky=module('jongno_panorama');sky.install(root);sky.haze_gis_boundary(root)
            try:bpy.context.scene.render.engine='BLENDER_EEVEE'
            except TypeError as exc:raise RuntimeError('EEVEE unavailable: '+str(exc)) from None
            bpy.ops.wm.save_as_mainfile(filepath=str(root/'blender_work/20261130-vworld-jongno/sejong_jongno_vworld.blend'),compress=True)
            status('ready',web_chunks=len(manifest['chunks']))
            module('import_vworld_real').start(root,batch_size=64)
        except Exception:
            status('error',trace=traceback.format_exc())
            bpy.context.window.scene=bpy.data.scenes['20261115 답사 - 주간']
        return None

    status('scheduled')
    bpy.app.timers.register(finish,first_interval=.2)
    print('Scheduled hybrid ground, web export, atmosphere, and remaining textured imports.')
