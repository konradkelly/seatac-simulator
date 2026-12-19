import { useLayoutEffect, useMemo, useRef } from 'react';
import {
  BackSide,
  BufferAttribute,
  Color,
  ConeGeometry,
  CylinderGeometry,
  MeshLambertMaterial,
  Object3D,
  SphereGeometry,
  Vector2,
  Vector3,
  Vector4,
} from 'three';
import type { BufferGeometry, InstancedMesh } from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { EngineConfiguration } from '../../../packages/simulation/src/engine.js';
import type { SceneExtent } from './camera-framing.js';
import type { Tree } from './scenery-layout.js';

/** The landscape is fictional and decorative; nothing here affects the simulation. */
export const hazeColor = '#c4dcec';
/** Direction toward the sun, shared by the sky and the shadow-casting light. */
export const sunDirection = new Vector3(-0.6, 0.66, 0.45).normalize();

const noise = /* glsl */ `
  float hash(vec2 p) {
    vec3 q = fract(vec3(p.xyx) * 0.1031);
    q += dot(q, q.yzx + 33.33);
    return fract((q.x + q.y) * q.z);
  }
  float valueNoise(vec2 p) {
    vec2 i = floor(p), f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    return mix(
      mix(hash(i), hash(i + vec2(1.0, 0.0)), f.x),
      mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), f.x), f.y);
  }
  float fbm(vec2 p) {
    float sum = 0.0, size = 0.5;
    for (int i = 0; i < 5; i++) {
      sum += size * valueNoise(p);
      p = mat2(1.6, 1.2, -1.2, 1.6) * p + 17.0;
      size *= 0.5;
    }
    return sum;
  }
`;

const skyUniforms = {
  zenith: { value: new Color('#2a6fc0') },
  middle: { value: new Color('#7db5e2') },
  haze: { value: new Color(hazeColor) },
  // Fog is applied after tone mapping, so the horizon has to match it there.
  fogged: { value: new Color(hazeColor).convertLinearToSRGB() },
  mountain: { value: new Color('#6f8fa9') },
  sun: { value: sunDirection },
};

/** Sky, clouds, and a distant mountain skyline, always centered on the camera. */
export function Sky() {
  return (
    <mesh frustumCulled={false} renderOrder={-1000}>
      <sphereGeometry args={[1, 48, 32]} />
      <shaderMaterial
        side={BackSide}
        depthTest={false}
        depthWrite={false}
        uniforms={skyUniforms}
        vertexShader={
          /* glsl */ `
          varying vec3 vDirection;
          void main() {
            vDirection = position;
            gl_Position = projectionMatrix * vec4(mat3(viewMatrix) * position, 1.0);
            // Keep the dome clear of the near plane; it is drawn without depth.
            gl_Position.z = 0.0;
          }
        `
        }
        fragmentShader={
          /* glsl */ `
          uniform vec3 zenith, middle, haze, fogged, mountain, sun;
          varying vec3 vDirection;
          ${noise}
          void main() {
            vec3 direction = normalize(vDirection);
            float up = direction.y;
            vec3 color = mix(haze, middle, smoothstep(0.0, 0.22, up));
            color = mix(color, zenith, smoothstep(0.15, 0.8, up));
            float glow = max(dot(direction, sun), 0.0);
            color += vec3(1.0, 0.86, 0.62)
              * (0.18 * pow(glow, 12.0) + 2.0 * smoothstep(0.9994, 0.9998, glow));
            if (up > 0.0) {
              float puff = fbm(direction.xz / (up + 0.16) * 1.5 + 3.0);
              float cover = smoothstep(0.47, 0.72, puff) * smoothstep(0.01, 0.12, up);
              vec3 cloud = mix(vec3(0.78, 0.84, 0.9), vec3(1.0), smoothstep(0.5, 0.75, puff));
              color = mix(color, cloud, 0.9 * cover);
            }
            // Skyline: rolling ridges with one tall snow-capped peak.
            vec2 around = normalize(direction.xz + 1e-5);
            float crags = fbm(around * 34.0);
            float turn = acos(clamp(dot(around, normalize(vec2(0.55, -0.83))), -1.0, 1.0));
            float ridge = max(
              0.012 + 0.05 * fbm(around * 7.0),
              0.085 * exp(-pow(turn / 0.15, 1.5)) + 0.012 * crags);
            float land = 1.0 - smoothstep(ridge - 0.0015, ridge + 0.0015, up);
            float snow = smoothstep(0.045, 0.062, up + 0.03 * (crags - 0.5));
            vec3 slope = mix(mountain * (0.85 + 0.3 * crags), vec3(0.93, 0.96, 1.0), snow);
            slope = mix(haze, slope, smoothstep(-0.005, 0.06, up) * 0.85);
            color = mix(color, slope, land);
            gl_FragColor = vec4(color, 1.0);
            #include <tonemapping_fragment>
            #include <colorspace_fragment>
            gl_FragColor.rgb = mix(fogged, gl_FragColor.rgb, smoothstep(0.0, 0.03, up));
          }
        `
        }
      />
    </mesh>
  );
}

const groundDeclarations = /* glsl */ `
  uniform vec4 airfield;
  uniform vec2 shore;
  varying vec2 vGround;
  ${noise}
  vec3 landscape(vec2 p) {
    // Fine detail fades out before it gets smaller than a pixel.
    float pixel = max(length(dFdx(p)), length(dFdy(p)));
    float fine = 1.0 - smoothstep(0.4, 1.6, pixel);
    float medium = 1.0 - smoothstep(4.0, 14.0, pixel);
    float broad = fbm(p / 620.0);
    vec3 grass = mix(
      vec3(0.105, 0.215, 0.045), vec3(0.235, 0.335, 0.085),
      smoothstep(0.25, 0.7, broad));
    if (medium > 0.0) grass *= 1.0 + 0.28 * medium * (fbm(p / 26.0) - 0.48);
    if (fine > 0.0) grass *= 1.0 + 0.35 * fine * (valueNoise(p / 1.3) - 0.5);

    vec2 run = airfield.zw - airfield.xy;
    float along = clamp(dot(p - airfield.xy, run) / dot(run, run), 0.0, 1.0);
    float away = length(p - airfield.xy - run * along);
    float country = smoothstep(1100.0, 1900.0, away + 500.0 * (broad - 0.5));

    vec3 color = grass;
    if (country > 0.0) {
      // Patchwork of fields, separated by hedges.
      vec2 bent = p + 420.0 * (vec2(fbm(p / 2600.0), fbm(p / 2600.0 + 31.0)) - 0.5);
      vec2 plot = mat2(0.94, 0.34, -0.34, 0.94) * bent / vec2(1150.0, 640.0);
      // Offset alternate rows and split some plots, so no grid shows from above.
      plot.x += 0.37 * floor(plot.y) + 0.2 * hash(vec2(floor(plot.y), 3.0));
      vec2 split = vec2(1.0 + step(0.45, hash(floor(plot) + 2.0)), 1.0 + step(0.6, hash(floor(plot) + 5.0)));
      plot *= split;
      vec2 cell = floor(plot) + 50.0 * split, edge = abs(fract(plot) - 0.5);
      float crop = hash(cell);
      vec3 field = crop < 0.16 ? vec3(0.40, 0.35, 0.13)
        : crop < 0.42 ? vec3(0.25, 0.35, 0.09)
        : crop < 0.72 ? vec3(0.14, 0.27, 0.065)
        : crop < 0.8 ? vec3(0.23, 0.19, 0.10)
        : vec3(0.19, 0.31, 0.08);
      field *= 0.85 + 0.3 * hash(cell + 7.0);
      float hedge = smoothstep(0.478, 0.49, max(edge.x, edge.y));
      field = mix(field, vec3(0.04, 0.09, 0.03), hedge * 0.8);
      color = mix(grass, field, country);

      float wood = smoothstep(0.45, 0.49, fbm(p / 1700.0 + 9.0)) * country;
      vec3 canopy = vec3(0.03, 0.085, 0.032)
        * (0.75 + 0.6 * mix(0.5, valueNoise(p / 14.0), medium));
      color = mix(color, canopy, wood);
    }

    float coast = shore.x + shore.y * (fbm(vec2(p.y / 2300.0, 4.0)) - 0.5) - p.x;
    if (coast < -70.0) return color;
    vec3 water = mix(
      vec3(0.07, 0.30, 0.36), vec3(0.018, 0.105, 0.20),
      smoothstep(0.0, 900.0, coast));
    water *= 0.92 + 0.16 * fbm(p / vec2(340.0, 900.0));
    color = mix(color, vec3(0.52, 0.45, 0.31), smoothstep(-70.0, -20.0, coast));
    return mix(color, water, smoothstep(-8.0, 12.0, coast));
  }
`;

/** Grass, farmland, woods, and a western shoreline, colored from world position. */
export function Ground({
  config,
  extent,
}: {
  config: EngineConfiguration;
  extent: SceneExtent;
}) {
  const material = useMemo(() => {
    const strip = config.runways?.physicalRunways[0];
    const uniforms = {
      airfield: {
        value: strip
          ? new Vector4(
              strip.endpointA.eastM,
              -strip.endpointA.northM,
              strip.endpointB.eastM,
              -strip.endpointB.northM,
            )
          : new Vector4(0, 0, 0, 1),
      },
      // The shoreline only appears around the large layouts.
      shore: { value: new Vector2(extent.compact ? -1e6 : -5700, 1500) },
    };
    const result = new MeshLambertMaterial();
    result.onBeforeCompile = (shader) => {
      Object.assign(shader.uniforms, uniforms);
      shader.vertexShader = shader.vertexShader
        .replace(
          '#include <common>',
          '#include <common>\nvarying vec2 vGround;',
        )
        .replace(
          '#include <begin_vertex>',
          '#include <begin_vertex>\nvGround = (modelMatrix * vec4(position, 1.0)).xz;',
        );
      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <common>',
          `#include <common>\n${groundDeclarations}`,
        )
        .replace(
          '#include <color_fragment>',
          '#include <color_fragment>\ndiffuseColor.rgb = landscape(vGround);',
        );
    };
    return result;
  }, [config, extent]);
  useLayoutEffect(() => () => material.dispose(), [material]);
  return (
    <mesh
      rotation={[-Math.PI / 2, 0, 0]}
      position={[extent.center.x, -0.6, extent.center.z]}
      receiveShadow
      material={material}
    >
      <circleGeometry args={[Math.max(extent.radiusM * 12, 5000), 96]} />
    </mesh>
  );
}

function painted(geometry: BufferGeometry, color: string): BufferGeometry {
  const { r, g, b } = new Color(color);
  const count = geometry.getAttribute('position').count;
  const values = Array.from({ length: count }, () => [r, g, b]).flat();
  return geometry.setAttribute(
    'color',
    new BufferAttribute(new Float32Array(values), 3),
  );
}
/** One meter tall; instances scale and tint them. */
const conifer = mergeGeometries([
  painted(new CylinderGeometry(0.025, 0.035, 0.2, 5), '#8a6a4c').translate(
    0,
    0.1,
    0,
  ),
  painted(new ConeGeometry(0.24, 0.5, 7), '#b5b5b5').translate(0, 0.4, 0),
  painted(new ConeGeometry(0.18, 0.4, 7), '#dcdcdc').translate(0, 0.62, 0),
  painted(new ConeGeometry(0.11, 0.3, 7), '#ffffff').translate(0, 0.85, 0),
]);
const broadleaf = mergeGeometries([
  painted(new CylinderGeometry(0.03, 0.045, 0.4, 5), '#8a6a4c').translate(
    0,
    0.2,
    0,
  ),
  painted(new SphereGeometry(0.3, 8, 6), '#e8e8e8').translate(0, 0.64, 0),
  painted(new SphereGeometry(0.21, 7, 5), '#ffffff').translate(
    0.16,
    0.78,
    0.06,
  ),
  painted(new SphereGeometry(0.2, 7, 5), '#c4c4c4').translate(
    -0.17,
    0.53,
    -0.05,
  ),
]);

function Grove({
  trees,
  geometry,
  dark,
  light,
}: {
  trees: readonly Tree[];
  geometry: BufferGeometry;
  dark: string;
  light: string;
}) {
  const ref = useRef<InstancedMesh>(null);
  useLayoutEffect(() => {
    const mesh = ref.current;
    if (!mesh) return;
    const place = new Object3D();
    const from = new Color(dark),
      to = new Color(light),
      color = new Color();
    trees.forEach((tree, index) => {
      place.position.set(tree.x, -0.6, tree.z);
      place.rotation.y = tree.tint * 40;
      place.scale.setScalar(tree.heightM);
      place.updateMatrix();
      mesh.setMatrixAt(index, place.matrix);
      mesh.setColorAt(index, color.lerpColors(from, to, tree.tint));
    });
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
  }, [trees, dark, light]);
  return (
    <instancedMesh
      ref={ref}
      key={trees.length}
      args={[geometry, undefined, trees.length]}
      frustumCulled={false}
      castShadow
      dispose={null}
    >
      <meshLambertMaterial vertexColors />
    </instancedMesh>
  );
}

export function Trees({ trees }: { trees: readonly Tree[] }) {
  const conifers = useMemo(() => trees.filter((tree) => tree.conifer), [trees]);
  const broadleaves = useMemo(
    () => trees.filter((tree) => !tree.conifer),
    [trees],
  );
  return (
    <>
      <Grove
        trees={conifers}
        geometry={conifer}
        dark="#1f4a2c"
        light="#3d7440"
      />
      <Grove
        trees={broadleaves}
        geometry={broadleaf}
        dark="#3f7d34"
        light="#8fb54a"
      />
    </>
  );
}
