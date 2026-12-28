import * as THREE from 'three';

// The room's light is baked, so the only live lighting question is what the character blocks:
// the sun (shadow map, character only) and the sky (a few spheres that follow its body).
export const OCCLUDERS = 4;
export const occluders = { value: Array.from({ length: OCCLUDERS }, () => new THREE.Vector4(0, -100, 0, 0.1)) };

// Sun reaching the character, sampled by height because the building is not in the shadow map.
export const SUN_SAMPLES = 6;
export const sunByHeight = { value: new Array(SUN_SAMPLES).fill(1) };
export const feet = { value: new THREE.Vector2(0, 1.7) };

const chunk = THREE.ShaderChunk;

function swap(source, from, to) {
  if (!source.includes(from)) throw new Error(`three.js shader changed: "${from}" not found`);
  return source.replace(from, to);
}

const WORLD_POS = {
  vertex: (s) => swap(swap(s, '#include <common>', '#include <common>\nvarying vec3 vWorld;'),
    '#include <project_vertex>', '#include <project_vertex>\nvWorld = (modelMatrix * vec4(transformed, 1.0)).xyz;'),
};

// With antialiasing, a pixel on an edge would read the lightmap outside its island: dark dots.
const centroid = (source, name, varying) => swap(source, `#include <${name}>`,
  swap(chunk[name], varying, `centroid ${varying}`));

// Where the baked light and the sun's share of it come from: textures, or the vertex colours of dense parts.
const FROM_MAPS = {
  pars: 'uv_pars', varying: 'varying vec2 vLightMapUv;',
  define: /* glsl */ `
      uniform sampler2D sunMap;
      #define BAKED_LIGHT texture2D( lightMap, vLightMapUv ).rgb
      #define BAKED_SUN texture2D( sunMap, vLightMapUv ).r`,
};
const FROM_VERTICES = {
  pars: 'color_pars', varying: 'varying vec4 vColor;',
  define: /* glsl */ `
      #define BAKED_LIGHT ( vColor.rgb * vColor.rgb )
      #define BAKED_SUN vColor.a`,
};

const bakedMaps = [
  ['#ifdef USE_LIGHTMAP', '#if 1'], // vertex light has no lightMap
  ['vec4 lightMapTexel = texture2D( lightMap, vLightMapUv );', ''],
  ['lightMapTexel.rgb * lightMapIntensity', 'BAKED_LIGHT * bakedRange'],
  ['irradiance += lightMapIrradiance;', /* glsl */ `
    float level = dot( lightMapIrradiance, vec3( 0.3333 ) );
    // Take the sun away where the character blocks it, and only where the bake says it arrives.
    vec3 sun = directionalLights[ 0 ].color * BAKED_SUN;
    lightMapIrradiance = max( lightMapIrradiance - sun * ( 1.0 - bakedShadow ), lightMapIrradiance * 0.08 );
    lightMapIrradiance *= bodyOcclusion( inverseTransformDirection( nonPerturbedNormal, viewMatrix ) );
    // The bake is per surface; lean on the normal map for the relief of the grain.
    lightMapIrradiance *= clamp( 1.0 + dot( geometryNormal - nonPerturbedNormal, directionalLights[ 0 ].direction ) * 0.9, 0.6, 1.4 );
    irradiance += lightMapIrradiance;
    float reflectionLevel = clamp( level * 0.3, 0.05, 1.0 );`],
  ['irradiance += getIBLIrradiance( geometryNormal );', ''],
  ['\tradiance += iblRadiance;', '\tradiance += iblRadiance * reflectionLevel;'],
].reduce((source, [from, to]) => swap(source, from, to), chunk.lights_fragment_maps);

/** Light a material with the bake: from its textures, or without a `lightMap` from COLOR_0. */
export function bakedMaterial(material, { lightMap = null, sunMap = null, range, fade }) {
  const from = lightMap ? FROM_MAPS : FROM_VERTICES;
  material.lightMap = lightMap;
  material.vertexColors = !lightMap;
  material.side = THREE.FrontSide;
  if (fade) material.transparent = true;
  material.onBeforeCompile = (shader) => {
    shader.uniforms.occluders = occluders;
    shader.uniforms.sunMap = { value: sunMap };
    shader.uniforms.bakedRange = { value: range * Math.PI }; // Cycles bakes irradiance / PI
    shader.uniforms.fade = { value: fade ?? new THREE.Vector4() };
    shader.vertexShader = centroid(WORLD_POS.vertex(shader.vertexShader), `${from.pars}_vertex`, from.varying);
    let f = centroid(shader.fragmentShader, `${from.pars}_fragment`, from.varying);
    f = swap(f, '#include <color_fragment>', ''); // COLOR_0 is light, not paint
    f = swap(f, '#include <lights_physical_pars_fragment>', /* glsl */ `#include <lights_physical_pars_fragment>
      varying vec3 vWorld;
      uniform vec4 occluders[ ${OCCLUDERS} ];
      uniform vec4 fade;
      uniform float bakedRange;${from.define}
      float bakedShadow = 1.0;
      void RE_Direct_Baked( const in IncidentLight directLight, const in vec3 a, const in vec3 b, const in vec3 c, const in vec3 d, const in PhysicalMaterial material, inout ReflectedLight reflectedLight ) {
        bakedShadow = min( bakedShadow, directLight.color.r / directionalLights[ 0 ].color.r );
      }
      #undef RE_Direct
      #define RE_Direct RE_Direct_Baked
      float bodyOcclusion( vec3 n ) {
        float open = 1.0;
        for ( int i = 0; i < ${OCCLUDERS}; i ++ ) {
          vec3 d = occluders[ i ].xyz - vWorld;
          float r = occluders[ i ].w, l = max( length( d ), r );
          open *= 1.0 - 0.85 * clamp( dot( n, d / l ), 0.0, 1.0 ) * r * r / ( l * l );
        }
        return open;
      }`);
    f = swap(f, '#include <lights_fragment_maps>', bakedMaps);
    if (fade) {
      f = swap(f, '#include <alphamap_fragment>',
        '#include <alphamap_fragment>\ndiffuseColor.a *= 1.0 - smoothstep( fade.w * 0.55, fade.w * 0.98, distance( vWorld.xz, fade.xz ) );');
    }
    shader.fragmentShader = f;
  };
  material.customProgramCacheKey = () => `baked-${lightMap ? 'maps' : 'vertices'}-${Boolean(fade)}`;
  return material;
}

export function characterMaterial(options) {
  const material = new THREE.MeshStandardMaterial(options);
  material.onBeforeCompile = (shader) => {
    shader.uniforms.sunByHeight = sunByHeight;
    shader.uniforms.feet = feet;
    shader.vertexShader = WORLD_POS.vertex(shader.vertexShader);
    shader.fragmentShader = swap(shader.fragmentShader, '#include <lights_physical_pars_fragment>', /* glsl */ `#include <lights_physical_pars_fragment>
      varying vec3 vWorld;
      uniform float sunByHeight[ ${SUN_SAMPLES} ];
      uniform vec2 feet;
      void RE_Direct_Character( const in IncidentLight light, const in vec3 a, const in vec3 b, const in vec3 c, const in vec3 d, const in PhysicalMaterial material, inout ReflectedLight reflectedLight ) {
        float h = clamp( ( vWorld.y - feet.x ) / feet.y, 0.0, 0.999 ) * ${SUN_SAMPLES - 1}.0;
        int i = int( h );
        IncidentLight seen = light;
        seen.color *= mix( sunByHeight[ i ], sunByHeight[ i + 1 ], fract( h ) );
        RE_Direct_Physical( seen, a, b, c, d, material, reflectedLight );
      }
      #undef RE_Direct
      #define RE_Direct RE_Direct_Character`);
  };
  material.customProgramCacheKey = () => 'character';
  return material;
}

export function sky() {
  const material = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    vertexShader: 'varying vec3 d; void main() { d = position; gl_Position = projectionMatrix * modelViewMatrix * vec4( position, 1.0 ); }',
    fragmentShader: /* glsl */ `varying vec3 d;
      void main() {
        vec3 c = mix( vec3( 1.12, 1.02, 0.9 ), vec3( 0.55, 0.72, 0.98 ), smoothstep( -0.02, 0.75, normalize( d ).y ) );
        gl_FragColor = vec4( c, 1.0 );
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
  });
  const dome = new THREE.Mesh(new THREE.SphereGeometry(150, 48, 24), material);
  dome.renderOrder = -1;
  dome.frustumCulled = false;
  dome.onBeforeRender = (_, __, camera) => {
    dome.matrixWorld.setPosition(camera.position);
    dome.modelViewMatrix.multiplyMatrices(camera.matrixWorldInverse, dome.matrixWorld);
  };
  return dome;
}
