import type { AtlasRect } from './cube-image-atlas';

type Three = typeof import('three');
type InstancedAttribute = InstanceType<Three['InstancedBufferAttribute']>;

/** The uniform holding the image atlas; null until one is set. */
export interface AtlasUniform {
  value: InstanceType<Three['Texture']> | null;
}

/**
 * Gives `geometry` the per-instance image attribute for `capacity` cubes: the
 * atlas rect (u, v, edge) and 1 when the cube shows an image. All zero to
 * begin with, so every cube shows its colour.
 */
export function createImageAttribute(THREE: Three, geometry: InstanceType<Three['BufferGeometry']>, capacity: number): InstancedAttribute {
  const attr = new THREE.InstancedBufferAttribute(new Float32Array(capacity * 4), 4);
  attr.setUsage(THREE.DynamicDrawUsage);
  geometry.setAttribute('aImg', attr);
  return attr;
}

/** Writes each instance's image: instance i stands for `ids[i]`; a cube without a rect shows its colour. */
export function writeImageRects(attr: InstancedAttribute, ids: readonly string[], rects: ReadonlyMap<string, AtlasRect>): void {
  const a = attr.array as Float32Array;
  for (let i = 0; i < ids.length; i++) {
    const r = rects.get(ids[i]);
    a[i * 4] = r?.u ?? 0;
    a[i * 4 + 1] = r?.v ?? 0;
    a[i * 4 + 2] = r?.size ?? 0;
    a[i * 4 + 3] = r ? 1 : 0;
  }
  attr.needsUpdate = true;
}

/**
 * Makes the cubes' material sample the image atlas on the artifact face (+Z,
 * the face the walk starts looking at and the left face of the iso view) of
 * every cube whose `aImg.w` is 1, under the same light as the cube, as the
 * 2D drawing's shader puts an image on its square.
 */
export function addImageShader(material: InstanceType<Three['MeshLambertMaterial']>, atlas: AtlasUniform): void {
  material.onBeforeCompile = (shader) => {
    shader.uniforms['uAtlas'] = atlas;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nattribute vec4 aImg;\nvarying vec2 vImgUv;\nvarying float vImg;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvImg = aImg.w * step(0.5, normal.z);\nvImgUv = aImg.xy + uv * aImg.z;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform sampler2D uAtlas;\nvarying vec2 vImgUv;\nvarying float vImg;')
      .replace('#include <color_fragment>', '#include <color_fragment>\nif (vImg > 0.5) { vec4 img = texture2D(uAtlas, vImgUv); diffuseColor.rgb = mix(diffuseColor.rgb, img.rgb, img.a); }');
  };
  // One program whether an atlas is set or not: the uniform starts empty and samples black at alpha 0 until it is.
  material.customProgramCacheKey = () => 'cube-images';
}
