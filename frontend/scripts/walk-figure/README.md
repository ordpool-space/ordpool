# The walker's figure

The figure the cube worlds' walk follows (mempool 3D and bitmap 3D, `components/_ordpool/cube-world/walk-figure.ts`), and the moves it plays. `build.py` writes both into `src/resources/walk-figure/`.

## Sources

Both by [Quaternius](https://quaternius.com), under **CC0 1.0 Universal** (public domain dedication, <https://creativecommons.org/publicdomain/zero/1.0/>): free to use, change and pass on, in an open-source project as anywhere else, with no attribution required. Credited here all the same. The free Standard downloads, as published on itch.io:

| File | Pack | Download | sha256 of the zip | License file in the zip |
|---|---|---|---|---|
| `figure.glb` | Universal Base Characters, `Base Characters/Godot - UE/Superhero_Male_FullBody.gltf` | <https://quaternius.itch.io/universal-base-characters>, `Universal Base Characters[Standard].zip` | `fdbf1804c90dfc1ea03e992bff7da2dfd1a79318e13270a660180f9308455f40` | `License_Standard.txt`: CC0 1.0 Universal |
| `moves.glb` | Universal Animation Library, `Unreal-Godot/UAL1_Standard.glb` | <https://quaternius.itch.io/universal-animation-library>, `Universal Animation Library[Standard].zip` | `cc73fc4e495b82958207316596317a3f40b9fa38065bde1027937452da537724` | `License.txt`: CC0 1.0 Universal |

Both use the same 65-bone humanoid skeleton, so the clips play on the figure as they are.

## Build

Blender 5.x, from the `frontend` folder, with the two files above unpacked:

```
/Applications/Blender.app/Contents/MacOS/Blender -b --python scripts/walk-figure/build.py -- \
  "<unpacked>/Universal Base Characters[Standard]/Base Characters/Godot - UE/Superhero_Male_FullBody.gltf" \
  "<unpacked>/Universal Animation Library[Standard]/Unreal-Godot/UAL1_Standard.glb" \
  src/resources/walk-figure
```

- `figure.glb`: the body only (no eyes, no brows), closed into one shell by a voxel remesh and laid over with an even, coarse quad mesh that follows its curves (Quadriflow), skinned with the body's own weights; one UV layer that gives every quad its own unit square, so the walk's shader draws the quads' edges as a grid; without normals, materials or textures. `WALK_FIGURE_VOXEL` and `WALK_FIGURE_FACES` set the shell's voxel edge and the quad count (defaults in `build.py`).
- `moves.glb`: the skeleton and the clips the walk plays (`CLIPS` in `build.py`, `WALK_CLIPS` in `walk-figure.ts`).
