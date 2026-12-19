type Three = typeof import('three');

export interface SunLighting {
  directional: InstanceType<Three['DirectionalLight']>;
  ground: InstanceType<Three['Mesh']>;
  /** Re-render the shadow map on the next frame: call whenever a cube moved or changed height. */
  markShadowsDirty(): void;
  /** The shadow map's edge in px; 0 casts no shadows (a shader compile, so the quality ladder changes it late). */
  setShadows(mapSize: number): void;
  dispose(): void;
}

/**
 * A fixed sun, an ambient fill, and the shadow-catching ground, sized to a
 * cube field `extent` units across.
 *
 * The sun sits upper-right of the field as seen from the iso corner camera
 * (which looks from (+, +, +)): the top faces take the strongest light, the
 * +X side is medium-lit, the +Z side is in shadow. It stays fixed in world
 * space as the reader orbits, which is what real light does. Intensities are
 * set for three's physical light model: a low ambient so unlit faces read as
 * shadow, a strong directional so the lit face stands out.
 */
export function createSunLighting(THREE: Three, extent: number, mobileLike: boolean): SunLighting {
  const directional = new THREE.DirectionalLight(new THREE.Color('white'), 1.6);
  directional.position.set(extent * 0.6, extent * 2.2, -extent * 0.6);
  directional.target.position.set(0, 0, 0);
  directional.castShadow = true;
  // A 2048² map is a 16 MB texture plus the PCF filter cost; a phone gets
  // 1024², and on a field of cubes the difference is hard to see.
  const mapSize = mobileLike ? 1024 : 2048;
  directional.shadow.mapSize.set(mapSize, mapSize);
  // Spreads the PCF taps over a wider footprint, so a shadow edge falling
  // across a cube face blurs over the map's texels instead of showing them
  // as steps. Same tap count, so no extra cost per pixel.
  directional.shadow.radius = 3;
  directional.shadow.camera.near = 0.1;
  directional.shadow.camera.far = extent * 6;
  directional.shadow.camera.left = -extent;
  directional.shadow.camera.right = extent;
  directional.shadow.camera.top = extent;
  directional.shadow.camera.bottom = -extent;
  // The depth map only changes when a cube moves. It is rendered on the
  // first frame and then on request: with the SSAA pass on desktop a render
  // call happens 16 times a frame, and each would redraw every cube into
  // the map.
  directional.shadow.autoUpdate = false;
  directional.shadow.needsUpdate = true;

  const groundGeometry = new THREE.PlaneGeometry(extent * 2, extent * 2);
  const groundMaterial = new THREE.ShadowMaterial({ opacity: 0.1 });
  const ground = new THREE.Mesh(groundGeometry, groundMaterial);
  ground.receiveShadow = true;
  ground.rotation.x = -Math.PI / 2;

  return {
    directional,
    ground,
    markShadowsDirty() {
      directional.shadow.needsUpdate = true;
    },
    setShadows(size: number) {
      directional.castShadow = size > 0;
      if (size > 0 && directional.shadow.mapSize.x !== size) {
        directional.shadow.mapSize.set(size, size);
        // A new size needs a new map; three makes it on the next shadow pass.
        directional.shadow.map?.dispose();
        directional.shadow.map = null;
      }
      directional.shadow.needsUpdate = true;
    },
    dispose() {
      groundGeometry.dispose();
      groundMaterial.dispose();
      directional.shadow.map?.dispose();
    },
  };
}

/** Adds the sun, its target, an ambient fill and the ground to `scene`. */
export function addSunLighting(THREE: Three, scene: InstanceType<Three['Scene']>, sun: SunLighting): void {
  scene.add(sun.ground);
  scene.add(sun.directional);
  scene.add(sun.directional.target);
  scene.add(new THREE.AmbientLight(new THREE.Color('white'), 1.2));
}
