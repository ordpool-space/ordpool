"""The walker's figure and its moves for the cube worlds' walk (mempool 3D, bitmap 3D).

Both come from Quaternius (CC0 1.0, public domain, see README.md beside this script): the male
Superhero body of the Universal Base Characters kit and a few clips of the Universal Animation
Library, on the same 65-bone skeleton.

- figure.glb: the body mesh only (no eyes or brows), its triangles joined back into quads, one UV
  layer that gives every quad its own unit square, so the walk's shader can draw the quads' edges
  as a grid; skinned, no normals (the grid shader reads none), no materials, no textures.
- moves.glb: the skeleton and the clips the walk plays, nothing else.

Run with Blender (5.x), from the frontend folder:
  Blender -b --python scripts/walk-figure/build.py -- <Superhero_Male_FullBody.gltf> <UAL1_Standard.glb> src/resources/walk-figure
"""
import os
import sys

import bpy

FIGURE_SRC, MOVES_SRC, OUT = sys.argv[sys.argv.index('--') + 1:][:3]
os.makedirs(OUT, exist_ok=True)

# The clips the walk plays (WALK_CLIPS in cube-world/walk-figure.ts).
CLIPS = ['Idle_Loop', 'Walk_Loop', 'Jog_Fwd_Loop', 'Sprint_Loop', 'Jump_Start', 'Jump_Loop', 'Jump_Land']


def figure():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.import_scene.gltf(filepath=FIGURE_SRC)
    meshes = [o for o in bpy.data.objects if o.type == 'MESH']
    body = max(meshes, key=lambda o: len(o.data.polygons))
    for o in meshes:
        if o != body:
            bpy.data.objects.remove(o, do_unlink=True)
    bpy.ops.object.select_all(action='DESELECT')
    body.select_set(True)
    bpy.context.view_layer.objects.active = body
    bpy.ops.object.mode_set(mode='EDIT')
    bpy.ops.mesh.select_all(action='SELECT')
    bpy.ops.mesh.tris_convert_to_quads(face_threshold=3.14159, shape_threshold=3.14159)
    bpy.ops.object.mode_set(mode='OBJECT')
    for uv in list(body.data.uv_layers):
        body.data.uv_layers.remove(uv)
    for attr in list(body.data.color_attributes):
        body.data.color_attributes.remove(attr)
    body.data.materials.clear()
    layer = body.data.uv_layers.new(name='quad')
    corners = [(0.0, 0.0), (1.0, 0.0), (1.0, 1.0), (0.0, 1.0)]
    for poly in body.data.polygons:
        for k, loop in enumerate(range(poly.loop_start, poly.loop_start + poly.loop_total)):
            layer.data[loop].uv = corners[min(k, 3)]
    for action in list(bpy.data.actions):
        bpy.data.actions.remove(action)
    path = os.path.join(OUT, 'figure.glb')
    bpy.ops.export_scene.gltf(filepath=path, export_format='GLB', use_selection=False, export_yup=True,
                              export_animations=False, export_skins=True, export_morph=False,
                              export_materials='NONE', export_texcoords=True, export_normals=False)
    quads = sum(1 for p in body.data.polygons if len(p.vertices) == 4)
    print('FIGURE', path, 'quads', quads, 'other', len(body.data.polygons) - quads, os.path.getsize(path))


def moves():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.import_scene.gltf(filepath=MOVES_SRC)
    for o in [o for o in bpy.data.objects if o.type == 'MESH']:
        bpy.data.objects.remove(o, do_unlink=True)
    missing = [c for c in CLIPS if c not in bpy.data.actions]
    if missing:
        raise SystemExit(f'clips missing in {MOVES_SRC}: {missing}')
    for action in list(bpy.data.actions):
        if action.name not in CLIPS:
            bpy.data.actions.remove(action)
    rig = next(o for o in bpy.data.objects if o.type == 'ARMATURE')
    rig.animation_data_create()
    rig.animation_data.action = None
    path = os.path.join(OUT, 'moves.glb')
    bpy.ops.export_scene.gltf(filepath=path, export_format='GLB', use_selection=False, export_yup=True,
                              export_animations=True, export_animation_mode='ACTIONS', export_skins=True,
                              export_morph=False, export_materials='NONE', export_force_sampling=True,
                              export_optimize_animation_size=True)
    print('MOVES', path, sorted(a.name for a in bpy.data.actions), os.path.getsize(path))


figure()
moves()
