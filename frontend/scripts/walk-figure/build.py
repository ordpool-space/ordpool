"""The walker's figure and its moves for the cube worlds' walk (mempool 3D, bitmap 3D).

Both come from Quaternius (CC0 1.0, public domain, see README.md beside this script): the male
Superhero body of the Universal Base Characters kit and a few clips of the Universal Animation
Library, on the same 65-bone skeleton.

- figure.glb: the body only (no eyes or brows), laid over with an even, coarse quad mesh that
  follows its curves (voxel remesh to close it, then Quadriflow), skinned with the body's weights;
  one UV layer that gives every quad its own unit square, so the walk's shader can draw the quads'
  edges as a grid; no normals (the grid shader reads none), no materials, no textures.
- moves.glb: the skeleton and the clips the walk plays, nothing else.

Run with Blender (5.x), from the frontend folder:
  Blender -b --python scripts/walk-figure/build.py -- <Superhero_Male_FullBody.gltf> <UAL1_Standard.glb> src/resources/walk-figure
"""
import os
import sys

import bpy

FIGURE_SRC, MOVES_SRC, OUT = sys.argv[sys.argv.index('--') + 1:][:3]
# The figure's grid: the body is closed into one shell by a voxel remesh of
# this edge (in the body's metres); 0 keeps the body's own surface.
VOXEL = float(os.environ.get('WALK_FIGURE_VOXEL', '0.012'))
# The shell is then laid over with about this many quads that follow the
# body's curves (Blender's Quadriflow); 0 keeps the shell (axis-aligned quads),
# and 0 with VOXEL 0 keeps the body's own mesh.
FACES = int(os.environ.get('WALK_FIGURE_FACES', '1700'))

# The clips the walk plays (WALK_CLIPS in cube-world/walk-figure.ts).
CLIPS = ['Idle_Loop', 'Walk_Loop', 'Jog_Fwd_Loop', 'Sprint_Loop', 'Jump_Start', 'Jump_Loop', 'Jump_Land']


def remesh(body):
    """An even quad mesh over `body`, skinned by `body`'s weights; `body` goes."""
    arm_mod = next((m for m in body.modifiers if m.type == 'ARMATURE'), None)
    rig = arm_mod.object if arm_mod else body.parent
    suit = body.copy()
    suit.data = body.data.copy()
    bpy.context.collection.objects.link(suit)
    for m in list(suit.modifiers):
        suit.modifiers.remove(m)
    suit.vertex_groups.clear()
    bpy.ops.object.select_all(action='DESELECT')
    suit.select_set(True)
    bpy.context.view_layer.objects.active = suit
    if VOXEL > 0:
        suit.data.remesh_voxel_size = VOXEL
        bpy.ops.object.voxel_remesh()
    else:
        # The body's own surface, closed: holes filled, duplicates merged.
        bpy.ops.object.mode_set(mode='EDIT')
        bpy.ops.mesh.select_all(action='SELECT')
        bpy.ops.mesh.remove_doubles(threshold=1e-4)
        bpy.ops.mesh.fill_holes(sides=0)
        bpy.ops.mesh.quads_convert_to_tris(quad_method='BEAUTY', ngon_method='BEAUTY')
        bpy.ops.object.mode_set(mode='OBJECT')
    bpy.ops.object.mode_set(mode='EDIT')
    bpy.ops.mesh.select_all(action='SELECT')
    bpy.ops.mesh.remove_doubles(threshold=1e-5)
    bpy.ops.mesh.delete_loose()
    bpy.ops.mesh.normals_make_consistent(inside=False)
    bpy.ops.mesh.select_all(action='DESELECT')
    bpy.ops.mesh.select_non_manifold()
    bpy.ops.object.mode_set(mode='OBJECT')
    # Keep the outer shell only: the voxel grid can close small cavities into
    # separate inner shells, which Quadriflow refuses.
    import bmesh
    bm = bmesh.new()
    bm.from_mesh(suit.data)
    islands = []
    seen = set()
    for f in bm.faces:
        if f.index in seen:
            continue
        stack, island = [f], []
        seen.add(f.index)
        while stack:
            cur = stack.pop()
            island.append(cur)
            for e in cur.edges:
                for n in e.link_faces:
                    if n.index not in seen:
                        seen.add(n.index)
                        stack.append(n)
        islands.append(island)
    islands.sort(key=len, reverse=True)
    for island in islands[1:]:
        bmesh.ops.delete(bm, geom=island, context='FACES')
    bm.to_mesh(suit.data)
    bm.free()
    bpy.ops.object.mode_set(mode='EDIT')
    bpy.ops.mesh.select_all(action='DESELECT')
    bpy.ops.mesh.select_non_manifold(extend=False, use_wire=True, use_boundary=True, use_multi_face=True, use_non_contiguous=True, use_verts=True)
    bpy.ops.object.mode_set(mode='OBJECT')
    print('VOXEL', VOXEL, len(suit.data.polygons), 'shells dropped', len(islands) - 1, 'non-manifold verts', sum(1 for v in suit.data.vertices if v.select))
    if FACES:
        # A bare copy of the surface (points and faces only): attributes left
        # from the glTF import make Quadriflow refuse an otherwise closed mesh.
        bare = bpy.data.meshes.new('suit-bare')
        bare.from_pydata([v.co.copy() for v in suit.data.vertices], [], [tuple(p.vertices) for p in suit.data.polygons])
        bare.update()
        old = suit.data
        suit.data = bare
        bpy.data.meshes.remove(old)
        # Quadriflow refuses an edge shorter than 1e-4 (Blender's
        # mesh_is_manifold_consistent); the voxel shell has some. Merged away.
        bpy.ops.object.mode_set(mode='EDIT')
        bpy.ops.mesh.select_all(action='SELECT')
        bpy.ops.mesh.remove_doubles(threshold=5e-4)
        bpy.ops.mesh.dissolve_degenerate(threshold=5e-4)
        bpy.ops.mesh.normals_make_consistent(inside=False)
        bpy.ops.object.mode_set(mode='OBJECT')
        result = bpy.ops.object.quadriflow_remesh(target_faces=FACES, use_mesh_symmetry=True, use_preserve_sharp=False,
                                                  use_preserve_boundary=False, smooth_normals=False, seed=0)
        print('QUADRIFLOW', result, len(suit.data.polygons))
    for g in body.vertex_groups:
        suit.vertex_groups.new(name=g.name)
    dt = suit.modifiers.new('weights', 'DATA_TRANSFER')
    dt.object = body
    dt.use_vert_data = True
    dt.data_types_verts = {'VGROUP_WEIGHTS'}
    dt.vert_mapping = 'POLYINTERP_NEAREST'
    dt.layers_vgroup_select_src = 'ALL'
    dt.layers_vgroup_select_dst = 'NAME'
    bpy.ops.object.modifier_apply(modifier=dt.name)
    arm = suit.modifiers.new('rig', 'ARMATURE')
    arm.object = rig
    bpy.data.objects.remove(body, do_unlink=True)
    return suit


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
    if VOXEL or FACES:
        body = remesh(body)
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
