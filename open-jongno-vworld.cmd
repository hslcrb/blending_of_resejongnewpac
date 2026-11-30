@echo off
cd /d "%~dp0"
start "Jongno VWorld Blender" "C:\Program Files\Blender Foundation\Blender 5.2\blender.exe" "%~dp0blender_work\20261130-vworld-jongno\sejong_jongno_vworld.blend" --python "%~dp0scripts\start_blender_vworld.py"
