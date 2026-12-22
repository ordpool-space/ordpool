type Three = typeof import('three');

export interface TronGridOptions {
  /** Largest side of the cube field, in world units; sizes the quad and the fade. */
  extent: number;
  /**
   * The field's corner lies at (-originX, -originZ). Lines are counted from
   * there, so every parcel edge lands on a line even when a side is odd and
   * the corner is half a unit off the whole numbers.
   */
  originX: number;
  originZ: number;
  /** Line colour, linear RGB. */
  color: InstanceType<Three['Color']>;
}

/** One cell per world unit, so a cell is a parcel. */
export const GRID_CELL = 1;
/** A brighter line every this many cells, for the '82-film look. */
export const GRID_MAJOR_EVERY = 10;
/** Quad half-extent, in field extents. */
export const GRID_QUAD_MULT = 60;
/** Fully opaque out to this many field extents from the centre... */
export const GRID_FADE_START_MULT = 4;
/** ...and gone by this many, long before the quad's own edge. */
export const GRID_FADE_END_MULT = 16;

export const TRON_GRID_VERTEX = `
  varying vec3 vWorld;
  void main() {
    vWorld = (modelMatrix * vec4(position, 1.0)).xyz;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }`;

export const TRON_GRID_FRAGMENT = `
  precision highp float;
  uniform vec3 uColor;
  uniform float uCell;
  uniform float uMajor;
  uniform float uFadeStart;
  uniform float uFadeEnd;
  uniform vec2 uOrigin;
  varying vec3 vWorld;

  // Coverage of the nearest grid line, anti-aliased by how fast the
  // grid coordinate changes across this pixel.
  float lineCoverage(vec2 p, float cell) {
    vec2 c = p / cell;
    vec2 d = fwidth(c);
    vec2 g = abs(fract(c - 0.5) - 0.5) / max(d, vec2(1e-5));
    return 1.0 - min(min(g.x, g.y), 1.0);
  }

  void main() {
    vec2 parcel = vWorld.xz + uOrigin;
    float fine  = lineCoverage(parcel, uCell);
    float major = lineCoverage(parcel, uCell * uMajor);
    float a = max(fine * 0.3, major * 0.85);
    a *= 1.0 - smoothstep(uFadeStart, uFadeEnd, length(vWorld.xz));
    if (a < 0.004) discard;
    gl_FragColor = vec4(uColor, a);
  }`;

export interface TronGrid {
  mesh: InstanceType<Three['Mesh']>;
  /** Distance from the centre at which the grid has faded out: the edge of the visible world. */
  fadeEndRadius: number;
  /** Moves the line origin, for a field whose size changes. */
  setOrigin(originX: number, originZ: number): void;
  dispose(): void;
}

/**
 * The Tron floor, drawn analytically in the fragment shader on one quad.
 *
 * The lines are computed from world XZ, so the grid is effectively infinite
 * and simply fades out before the quad's own edge: no "edge of the world" to
 * keep out of frame, and no line geometry at all. The width of a line is
 * derived per pixel via fwidth(), which keeps it crisp at any distance and at
 * the grazing angles of the walk; screen-space fat lines shimmer there because
 * a fixed-width line has no idea how many world units a pixel covers.
 */
export function createTronGrid(THREE: Three, o: TronGridOptions): TronGrid {
  const geometry = new THREE.PlaneGeometry(o.extent * GRID_QUAD_MULT * 2, o.extent * GRID_QUAD_MULT * 2);
  const origin = new THREE.Vector2(o.originX, o.originZ);
  const material = new THREE.ShaderMaterial({
    transparent: true,
    // The floor is a backdrop: it must not occlude anything, and the cubes'
    // own depth still hides the parts behind them.
    depthWrite: false,
    // The grid lies on the shadow-catching ground plane. A fixed height
    // nudge between two planes runs out of depth precision as the camera
    // backs off (a portrait screen frames from far away), and the ground
    // then wins the depth test and blanks the grid over its whole extent.
    // The offset is applied in depth units, so it holds at any distance.
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -4,
    uniforms: {
      uColor: { value: o.color },
      uCell: { value: GRID_CELL },
      uMajor: { value: GRID_MAJOR_EVERY },
      uFadeStart: { value: o.extent * GRID_FADE_START_MULT },
      uFadeEnd: { value: o.extent * GRID_FADE_END_MULT },
      uOrigin: { value: origin },
    },
    vertexShader: TRON_GRID_VERTEX,
    fragmentShader: TRON_GRID_FRAGMENT,
  });
  const mesh = new THREE.Mesh(geometry, material);
  mesh.rotation.x = -Math.PI / 2;
  // Tiny +Y nudge to dodge z-fighting with the shadow ground plane; the
  // polygon offset above does the real work at a distance.
  mesh.position.y = 0.001;
  return {
    mesh,
    fadeEndRadius: o.extent * GRID_FADE_END_MULT,
    setOrigin(x: number, z: number) {
      origin.set(x, z);
    },
    dispose() {
      geometry.dispose();
      material.dispose();
    },
  };
}
