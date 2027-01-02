/**
 * Monitor CRT de época: geometria-base de ~14", ampliada para ~21,4" nesta composição.
 *
 *  - **A curvatura está na geometria, não num shader** (sagita de ~24 mm do centro ao
 *    canto): um plano com barril no fragment shader lê como adesivo fora da normal.
 *  - **Fósforo e vidro são malhas separadas**, com 13 mm de paralaxe entre elas.
 *  - **O vidro reflete o ambiente** (SPEC §5.8): folha não-transmissiva sobre a IBL.
 *  - **A moldura afunila até o vidro** e segue a sagita da face ponto a ponto: ~21 mm de
 *    fundo nos cantos, ~7 mm no topo.
 *  - **A tela emite luz na cena** (`core/Lighting.ts`), com rampa de aquecimento (SPEC §8:
 *    nunca liga instantaneamente).
 */

import * as THREE from 'three'
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js'
import { clamp, clamp01, smoothstep } from '../core/util'
import { yieldToMain } from '../core/cooperative'
import type { InteractiveUserData, ModuleContext, PartId, PowerState, SceneModule } from '../core/types'
import { derive, spreadWear, type MaterialLibrary } from '../core/Materials'
import { lightingModule } from '../core/Lighting'
import { catenary } from '../interaction/Physics'
import { dustMap, retile, silkscreenDecal } from '../textures/procedural'

// ---------------------------------------------------------------------------
// Dimensões
// ---------------------------------------------------------------------------

/**
 * Medidas em metros (SPEC §1), no **referencial H**: origem no centro da face frontal do
 * bezel, +Z para o observador, +Y para cima. O grupo `tilt` leva esse referencial para a
 * mesa, que fica em y = 0.
 */
const DIM = {
  /** Frente do gabinete = contorno externo do bezel. */
  front: { halfW: 0.186, halfH: 0.15, corner: 0.02 },
  /** Da face frontal até a tampa traseira. */
  depth: 0.365,
  /** Quanto o traseiro encolhe em relação à frente. Traseira ≈ 63 % da frente. */
  taper: { width: 0.068, top: 0.042, bottom: 0.022, cornerGain: 0.018, knee: 0.1 },
  /** Abertura do bezel — o buraco por onde se vê o tubo. */
  aperture: { halfW: 0.143, halfH: 0.108, corner: 0.03, offsetY: 0.018 },
  /** Raster visível (4:3, ~13,2" na diagonal). `corner` vale para o shader e para a máscara. */
  raster: { halfW: 0.134, halfH: 0.1005, corner: 0.019 },
  /** Faceplate: o vidro extrapola a abertura e some atrás do bezel. */
  glass: { halfW: 0.152, halfH: 0.117, corner: 0.038, apexZ: 0.002, thickness: 0.013 },
  /**
   * Curvatura da face; `rim` acelera a queda junto à borda. Calibrada para um tubo de 14"
   * de 1985: ~24 mm de sagita no canto da abertura, ~15 mm na lateral e ~9 mm no topo.
   * O raio é um só porque a face de um TRC é esférica: com 0,70 × 0,95 o raster media 7 %
   * de arqueamento vertical contra 1,9 % de horizontal e o tubo lia como um cilindro.
   */
  face: { radius: 0.77, rim: 0.1 },
  /**
   * Pedestal giratório. `top` é a altura do gabinete sobre a mesa: o queixo e os botões têm
   * de passar por cima da unidade principal (0,092 m) numa vista frontal.
   */
  base: { halfW: 0.148, halfD: 0.142, corner: 0.018, slab: 0.026, footH: 0.004, top: 0.07 },
  /** Bacia de ventilação no tampo. */
  vent: { zFront: -0.135, zBack: -0.29, halfW: 0.128, depth: 0.0062, ribs: 15 },
  /** Fresta entre a moldura e a casca: onde corre, largura e recuo. */
  seam: { z: -0.062, width: 0.0009, depth: 0.00045 },
  /** Inclinação para cima do conjunto (base tilt-swivel), em radianos. */
  tilt: THREE.MathUtils.degToRad(3),
  /** Pivô da inclinação, no referencial do módulo. */
  pivot: { y: 0.048, z: -0.145 },
  /**
   * Atrás da unidade principal, que termina em z = −0,2275 e cujo cabo chega a −0,297. O
   * vão deixa o cabo sair e a câmera caber entre as duas peças.
   */
  placeZ: -0.465,
  /** 40 % acima da calibração de 1,16, a pedido, para leitura: frente de ~0,43 m para ~0,60 m. */
  scale: 1.624,
} as const

/** Faixa da moldura sob a abertura. As peças e a serigrafia dividem estas posições. */
const CHIN_TOP = DIM.aperture.offsetY - DIM.aperture.halfH
const CHIN_BOTTOM = -DIM.front.halfH
const KNOB_Y = CHIN_BOTTOM + (CHIN_TOP - CHIN_BOTTOM) * 0.52
const CHIN_X = { power: -0.146, led: -0.121, brightness: 0.108, contrast: 0.148 } as const

/** Segmentos ao redor do perímetro. Governa o facetamento dos cantos arredondados. */
const PERIM_SEGMENTS = 288
/** Células da grade da face curva (vidro e fósforo). */
const FACE_GRID = { x: 80, y: 60 } as const

/** Superexploração do raster: um CRT sempre corta um pouco da borda do quadro. */
const OVERSCAN = { u: 0.988, v: 0.982 } as const

/**
 * Ganho do derramamento da tela sobre o que o rig de iluminação chama de "1". Lá a tela vale
 * 2,6 nits contra 5 da luz principal, e um tubo de verdade marca 80–150 cd/m².
 */
const SCREEN_LIGHT_GAIN = 6.0

// ---------------------------------------------------------------------------
// Contornos e superfícies
// ---------------------------------------------------------------------------

interface Segment {
  readonly len: number
  point(u: number): readonly [number, number]
}

/**
 * Contorno de um retângulo arredondado em passos de **comprimento de arco constante**
 * (por ângulo, os cantos sairiam facetados), do meio da aresta direita em sentido
 * anti-horário. O último ponto repete o primeiro: a costura de UV precisa de duas colunas.
 */
function roundedRectRing(halfW: number, halfH: number, r: number, centreY = 0): Float32Array {
  const ax = halfW - r
  const ay = halfH - r
  const arc = (from: number, cx: number, cy: number): Segment => ({
    len: (Math.PI * r) / 2,
    point: (u) => {
      const a = from + (u * Math.PI) / 2
      return [cx + r * Math.cos(a), cy + r * Math.sin(a)]
    },
  })
  const segments: readonly Segment[] = [
    { len: ay, point: (u) => [halfW, u * ay] },
    arc(0, ax, ay),
    { len: 2 * ax, point: (u) => [ax - u * 2 * ax, halfH] },
    arc(Math.PI / 2, -ax, ay),
    { len: 2 * ay, point: (u) => [-halfW, ay - u * 2 * ay] },
    arc(Math.PI, -ax, -ay),
    { len: 2 * ax, point: (u) => [-ax + u * 2 * ax, -halfH] },
    arc(1.5 * Math.PI, ax, -ay),
    { len: ay, point: (u) => [halfW, -ay + u * ay] },
  ]
  const total = segments.reduce((sum, segment) => sum + segment.len, 0)

  const ring = new Float32Array((PERIM_SEGMENTS + 1) * 2)
  let index = 0
  let start = 0
  for (let i = 0; i <= PERIM_SEGMENTS; i++) {
    const d = (i / PERIM_SEGMENTS) * total
    while (index < segments.length - 1 && start + segments[index]!.len < d - 1e-9) {
      start += segments[index]!.len
      index++
    }
    const segment = segments[index]!
    const [x, y] = segment.point(clamp01((d - start) / segment.len))
    ring[i * 2] = x
    ring[i * 2 + 1] = y + centreY
  }
  return ring
}

/** Interpola dois anéis com a mesma contagem de colunas. */
function lerpRing(a: Float32Array, b: Float32Array, t: number): Float32Array {
  return a.map((from, i) => from + (b[i]! - from) * t)
}

/** Eleva um anel 2D (xy) para 3D. A função de profundidade recebe também a coluna. */
function raise(ring: Float32Array, z: (x: number, y: number, column: number) => number): Float32Array {
  const cols = ring.length / 2
  const out = new Float32Array(cols * 3)
  for (let c = 0; c < cols; c++) {
    const x = ring[c * 2]!
    const y = ring[c * 2 + 1]!
    out[c * 3] = x
    out[c * 3 + 1] = y
    out[c * 3 + 2] = z(x, y, c)
  }
  return out
}

/**
 * Sagita da face do tubo: quanto a superfície **recua** em relação ao ápice. Esfera em
 * aproximação paraxial, mais um termo de 4ª ordem que acelera a queda junto à borda.
 */
function faceSag(x: number, y: number): number {
  const { radius, rim } = DIM.face
  const sphere = (x * x) / (2 * radius) + (y * y) / (2 * radius)
  const nx = x / DIM.glass.halfW
  const ny = y / DIM.glass.halfH
  return sphere * (1 + rim * (nx * nx * nx * nx + ny * ny * ny * ny))
}

/** Z da superfície externa do vidro (`y` relativo ao centro da abertura). */
const glassZ = (x: number, y: number): number => DIM.glass.apexZ - faceSag(x, y)

/** Z do plano do fósforo, atrás do vidro. O paralaxe que vende o tubo. */
const phosphorZ = (x: number, y: number): number => glassZ(x, y) - DIM.glass.thickness

// ---------------------------------------------------------------------------
// Construtores de malha
// ---------------------------------------------------------------------------

function indexedGeometry(position: Float32Array, uv: Float32Array, index: number[]): THREE.BufferGeometry {
  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.BufferAttribute(position, 3))
  geometry.setAttribute('uv', new THREE.BufferAttribute(uv, 2))
  geometry.setIndex(index)
  geometry.computeVertexNormals()
  geometry.computeBoundingSphere()
  return geometry
}

/** Distância entre o vértice `i` de um anel e o vértice `j` de outro. */
function vertexDistance(a: Float32Array, i: number, b: Float32Array, j: number): number {
  const dx = a[i * 3]! - b[j * 3]!
  const dy = a[i * 3 + 1]! - b[j * 3 + 1]!
  const dz = a[i * 3 + 2]! - b[j * 3 + 2]!
  return Math.sqrt(dx * dx + dy * dy + dz * dz)
}

/**
 * Costura uma pilha de anéis (mesma contagem de colunas) numa casca.
 *
 * UVs são **métricos** — u = comprimento de arco, v = distância percorrida entre anéis,
 * ambos em metros. Isso mantém a densidade do grão constante em peças de tamanhos muito
 * diferentes; quem compensa é o material, na densidade que `derive()` recebe.
 */
function loft(rings: readonly Float32Array[]): THREE.BufferGeometry {
  const rows = rings.length
  const cols = rings[0]!.length / 3
  const position = new Float32Array(rows * cols * 3)
  const uv = new Float32Array(rows * cols * 2)
  const travelled = new Float32Array(cols)

  rings.forEach((ring, r) => {
    position.set(ring, r * cols * 3)
    const previous = rings[r - 1]
    let arc = 0
    for (let c = 0; c < cols; c++) {
      if (c > 0) arc += vertexDistance(ring, c, ring, c - 1)
      if (previous !== undefined) travelled[c] = travelled[c]! + vertexDistance(ring, c, previous, c)
      uv[(r * cols + c) * 2] = arc
      uv[(r * cols + c) * 2 + 1] = travelled[c]!
    }
  })

  const index: number[] = []
  for (let r = 0; r < rows - 1; r++) {
    for (let c = 0; c < cols - 1; c++) {
      const a = r * cols + c
      index.push(a, a + cols, a + 1, a + 1, a + cols, a + cols + 1)
    }
  }
  return indexedGeometry(position, uv, index)
}

/**
 * A face do tubo: grade abaulada, centrada na abertura do bezel. `zAt` recebe coordenadas
 * relativas a esse centro; `uvSpan` é a fração da textura que a grade mostra.
 */
function bulgedGrid(
  halfW: number,
  halfH: number,
  zAt: (x: number, y: number) => number,
  uvSpan: { readonly u: number; readonly v: number } = { u: 1, v: 1 },
): THREE.BufferGeometry {
  const cols = FACE_GRID.x + 1
  const rows = FACE_GRID.y + 1
  const position = new Float32Array(cols * rows * 3)
  const uv = new Float32Array(cols * rows * 2)
  for (let j = 0; j < rows; j++) {
    const sy = j / FACE_GRID.y - 0.5
    const y = sy * 2 * halfH
    for (let i = 0; i < cols; i++) {
      const sx = i / FACE_GRID.x - 0.5
      const x = sx * 2 * halfW
      const k = j * cols + i
      position[k * 3] = x
      position[k * 3 + 1] = y
      position[k * 3 + 2] = zAt(x, y)
      uv[k * 2] = 0.5 + sx * uvSpan.u
      uv[k * 2 + 1] = 0.5 + sy * uvSpan.v
    }
  }

  // Enrolamento anti-horário visto de +Z: a face olha para o observador.
  const index: number[] = []
  for (let j = 0; j < FACE_GRID.y; j++) {
    for (let i = 0; i < FACE_GRID.x; i++) {
      const a = j * cols + i
      index.push(a, a + 1, a + cols, a + 1, a + cols + 1, a + cols)
    }
  }
  return indexedGeometry(position, uv, index).translate(0, DIM.aperture.offsetY, 0)
}

/**
 * Faixa entre dois contornos sobre a face do tubo, centrada na abertura do bezel. `steps` diz
 * onde passam os anéis: 0 em `inner`, 1 em `outer`.
 */
function faceBand(
  inner: Float32Array,
  outer: Float32Array,
  steps: readonly number[],
  zAt: (x: number, y: number, t: number) => number,
): THREE.BufferGeometry {
  const rings = steps.map((t) => raise(lerpRing(inner, outer, t), (x, y) => zAt(x, y, t)))
  return loft(rings).translate(0, DIM.aperture.offsetY, 0)
}

/** `Shape` de retângulo arredondado, para peças extrudadas. */
function roundedShape(halfW: number, halfH: number, r: number): THREE.Shape {
  const shape = new THREE.Shape()
  shape.moveTo(-halfW + r, -halfH)
  shape.lineTo(halfW - r, -halfH)
  shape.quadraticCurveTo(halfW, -halfH, halfW, -halfH + r)
  shape.lineTo(halfW, halfH - r)
  shape.quadraticCurveTo(halfW, halfH, halfW - r, halfH)
  shape.lineTo(-halfW + r, halfH)
  shape.quadraticCurveTo(-halfW, halfH, -halfW, halfH - r)
  shape.lineTo(-halfW, -halfH + r)
  shape.quadraticCurveTo(-halfW, -halfH, -halfW + r, -halfH)
  return shape
}

/** Extrusão com chanfro de mesma largura e profundidade nas duas faces. */
function extrude(
  shape: THREE.Shape,
  depth: number,
  bevel: number,
  bevelSegments: number,
  curveSegments: number,
): THREE.ExtrudeGeometry {
  return new THREE.ExtrudeGeometry(shape, {
    depth,
    bevelThickness: bevel,
    bevelSize: bevel,
    bevelSegments,
    curveSegments,
  })
}

/** Botão estriado de época: estrias radiais na saia, topo rebaixado e um flange na base. */
function knobGeometry(radius: number, height: number, flutes: number): THREE.BufferGeometry {
  const segments = flutes * 4
  const profile: ReadonlyArray<readonly [number, number]> = [
    [radius * 0.62, 0],
    [radius, 0.0012],
    [radius, height * 0.16],
    [radius * 0.94, height * 0.22],
    [radius * 0.94, height * 0.86],
    [radius * 0.9, height * 0.95],
    [radius * 0.74, height],
    [radius * 0.66, height * 0.965],
    [0, height * 0.955],
  ]
  const rings = profile.map(([pr, py]) => {
    // Estrias só na saia do botão; o topo permanece liso.
    const fluteDepth = 0.055 * smoothstep(height * 0.9, height * 0.2, py)
    const ring = new Float32Array((segments + 1) * 3)
    for (let s = 0; s <= segments; s++) {
      const a = (s / segments) * Math.PI * 2
      const ripple = 1 + fluteDepth * Math.cos(a * flutes)
      ring[s * 3] = Math.cos(a) * pr * ripple
      ring[s * 3 + 1] = py
      ring[s * 3 + 2] = Math.sin(a) * pr * ripple
    }
    return ring
  })
  return loft(rings)
}

// ---------------------------------------------------------------------------
// Perfil da carcaça, em função da profundidade `z`
// ---------------------------------------------------------------------------

/** 0 na frente, 1 no fundo. */
const taperEase = (z: number): number => smoothstep(DIM.taper.knee, 1, -z / DIM.depth)
const shellTop = (z: number): number => DIM.front.halfH - DIM.taper.top * taperEase(z)
const shellBottom = (z: number): number => -DIM.front.halfH + DIM.taper.bottom * taperEase(z)
const shellHalfW = (z: number): number => DIM.front.halfW - DIM.taper.width * taperEase(z)
const shellCorner = (z: number): number => DIM.front.corner + DIM.taper.cornerGain * taperEase(z)
/** Meia-largura útil da bacia de ventilação. */
const ventHalfW = (z: number): number => Math.min(DIM.vent.halfW, shellHalfW(z) - 0.02)

const REAR_CENTRE_Y = (shellTop(-DIM.depth) + shellBottom(-DIM.depth)) / 2

/**
 * Recuo da **linha de junção** entre a moldura frontal e a casca traseira: gabinetes
 * injetados de 1985 eram duas conchas atarraxadas. A fresta é geometria, com perfil em V
 * de fundo chato, para receber AO e sombra.
 */
function partingSeamInset(z: number): number {
  const half = DIM.seam.width / 2
  return DIM.seam.depth * smoothstep(half, half * 0.35, Math.abs(z - DIM.seam.z))
}

/**
 * Rebaixo do tampo sob as aletas de ventilação. Em vez de furar a casca (caro e frágil),
 * uma bacia rasa mostra o fundo escuro 6 mm abaixo; de fora, lê como fendas usinadas.
 */
function ventBasinDrop(x: number, y: number, z: number): number {
  const { zFront, zBack, depth } = DIM.vent
  const top = shellTop(z)
  const half = ventHalfW(z)
  const topness = smoothstep(top - 0.013, top - 0.002, y)
  const acrossX = smoothstep(half, half - 0.008, Math.abs(x))
  const alongZ = smoothstep(zFront, zFront - 0.006, z) * smoothstep(zBack, zBack + 0.006, z)
  return depth * topness * acrossX * alongZ
}

/** Seção da casca em `z`, já com a fresta de junção e a bacia de ventilação. */
function shellRing(z: number): Float32Array {
  const seam = partingSeamInset(z)
  const top = shellTop(z) - seam
  const bottom = shellBottom(z) + seam
  const halfH = (top - bottom) / 2
  const outline = roundedRectRing(shellHalfW(z) - seam, halfH, shellCorner(z), (top + bottom) / 2)
  const ring = raise(outline, () => z)
  for (let i = 0; i < ring.length; i += 3) {
    const y = ring[i + 1]!
    ring[i + 1] = y - ventBasinDrop(ring[i]!, y, z)
  }
  return ring
}

/** Tampa traseira: um leque do último anel até o centro, enrolado para olhar para −Z. */
function rearCap(ring: Float32Array): THREE.BufferGeometry {
  const cols = ring.length / 3
  const position = new Float32Array((cols + 1) * 3)
  const uv = new Float32Array((cols + 1) * 2)
  position.set([0, REAR_CENTRE_Y, -DIM.depth])
  position.set(ring, 3)
  for (let c = 0; c < cols; c++) {
    uv[(c + 1) * 2] = ring[c * 3]!
    uv[(c + 1) * 2 + 1] = ring[c * 3 + 1]! - REAR_CENTRE_Y
  }
  const index: number[] = []
  for (let c = 0; c < cols - 1; c++) index.push(0, c + 2, c + 1)
  return indexedGeometry(position, uv, index)
}

// ---------------------------------------------------------------------------
// Shader da tela
// ---------------------------------------------------------------------------

/**
 * Estrutura do fósforo (SPEC §5.3–5.4). Mora aqui e não no alvo fora de tela porque máscara
 * e varredura são grades finas: só na superfície o `fwidth( vMapUv )` diz quantos pixels
 * sobram para cada período. Abaixo de 1,5 px por tríade a máscara viraria ruído, então
 * some. Os dois padrões são normalizados pela própria média: redistribuem a mesma luz em
 * picos que passam de 1.0 e alimentam o bloom.
 */
const SCREEN_UNIFORMS = /* glsl */ `
uniform float uBrightness;
uniform float uContrast;
uniform float uWarmth;
uniform float uVignette;
uniform float uMask;
uniform float uMaskTriads;
uniform float uScan;
uniform float uScanLines;
uniform float uGrain;
uniform float uWarp;
uniform float uExposure;
uniform float uThroughGlass;
uniform vec2 uRasterHalf;
uniform float uRasterCorner;
uniform vec3 uDeadFloor;

/** Proporção da face (4:3). O raio do pincushion é medido em unidades físicas. */
const float CRT_ASPECT = 1.3333333;
const float CRT_SQRT_TAU = 2.5066283;

/**
 * Pincushion do jugo — **idêntico** ao de "CrtShader.ts".
 *
 * Existe duplicado de propósito: a grade de varredura é solidária ao *raster*
 * (é o feixe que a desenha) enquanto a máscara de sombra é solidária ao
 * *vidro* (é uma chapa colada na face). Se as duas usassem a mesma coordenada,
 * uma das duas estaria fisicamente errada — e a que erra é a que produz o
 * batimento visível de meio período nas bordas.
 */
vec2 crtWarpUv( vec2 uv, float k ) {
  vec2 p = ( uv - 0.5 ) * vec2( CRT_ASPECT, 1.0 );
  float r2 = dot( p, p );
  float ref = 0.25 * CRT_ASPECT * CRT_ASPECT;
  float f = ( 1.0 + k * ( r2 + 0.32 * r2 * r2 ) ) / ( 1.0 + k * ( ref + 0.32 * ref * ref ) );
  return 0.5 + p * f / vec2( CRT_ASPECT, 1.0 );
}

// ---------------------------------------------------------------------------
// Resposta fotográfica do tubo, e o desfazimento da AgX
// ---------------------------------------------------------------------------
//
// O pós-processamento aplica AgX na cena inteira (SPEC §7). AgX é uma curva de
// 16,5 EV de latitude: ela comprime tudo o que passa de ~2 em linear e mistura
// canais nas matrizes de inset/outset. Duas consequências medidas na revisão:
// (1) nada na tela chegava a estourar — o branco parava em 207 — e sem recorte
// não existe halação; (2) o azul do TMS9918 saía com verde acima de vermelho,
// porque a linha do verde da matriz de inset carrega 0,101 de azul contra 0,048
// da linha do vermelho. Nenhum dos dois se resolve mexendo em brilho.
//
// A solução é fechar a cadeia aqui: a tela define explicitamente **como quer
// ser fotografada** (transferência sRGB com ombro, que faz um campo de paleta
// cair exatamente no seu hex) e depois inverte a AgX analiticamente, de modo
// que a AgX do pós devolva justo aquilo. As matrizes abaixo são as inversas
// exatas das de "three/src/renderers/shaders/ShaderChunk/tonemapping_pars_fragment".
// Se a three trocar a implementação da AgX, estas constantes têm de mudar com
// ela — é o preço de inverter uma curva de terceiros, e é um preço barato
// comparado a não ter recorte nenhum na imagem.

const mat3 CRT_SRGB_TO_R2020 = mat3(
  vec3( 0.6274, 0.0691, 0.0164 ),
  vec3( 0.3293, 0.9195, 0.0880 ),
  vec3( 0.0433, 0.0113, 0.8956 ) );
const mat3 CRT_R2020_TO_SRGB = mat3(
  vec3( 1.6605, -0.1246, -0.0182 ),
  vec3( -0.5876, 1.1329, -0.1006 ),
  vec3( -0.0728, -0.0083, 1.1187 ) );
const mat3 CRT_AGX_OUTSET_INV = mat3(
  vec3( 0.89979695591161, 0.11142098895748, 0.11142098895748 ),
  vec3( 0.08719961920284, 0.87557558615697, 0.08719961920284 ),
  vec3( 0.01300342488556, 0.01300342488555, 0.80137939183969 ) );
const mat3 CRT_AGX_INSET_INV = mat3(
  vec3( 1.19744107688770, -0.19647462632135, -0.14655741710660 ),
  vec3( -0.14426151269800, 1.35409513146973, -0.10828405878847 ),
  vec3( -0.05317956418970, -0.15762050514838, 1.25484147589507 ) );
const float CRT_AGX_MIN_EV = -12.47393;
const float CRT_AGX_EV_RANGE = 16.499999;

vec3 crtAgxSigmoid( vec3 x ) {
  vec3 x2 = x * x;
  vec3 x4 = x2 * x2;
  return 15.5 * x4 * x2 - 40.14 * x4 * x + 31.96 * x4 - 6.868 * x2 * x
    + 0.4298 * x2 + 0.1191 * x - 0.00232;
}

/**
 * Inverso do sigmoide da AgX por bisseção. 14 passos dão 6e-5 em x, o que vale
 * menos de 0,1 nível de exibição — e bisseção é monótona por construção, ao
 * contrário de Newton num polinômio de 6º grau perto das pontas, onde a
 * derivada cai para 0,12 e o passo explode.
 */
vec3 crtAgxSigmoidInverse( vec3 y ) {
  vec3 lo = vec3( 0.0 );
  vec3 hi = vec3( 1.0 );
  for ( int i = 0; i < 14; i++ ) {
    vec3 mid = 0.5 * ( lo + hi );
    vec3 under = step( crtAgxSigmoid( mid ), y );
    lo = mix( lo, mid, under );
    hi = mix( mid, hi, under );
  }
  return 0.5 * ( lo + hi );
}

/** Radiância que, passada pela AgX do pós, devolve exatamente "display". */
vec3 crtUndoAgX( vec3 display ) {
  vec3 c = CRT_SRGB_TO_R2020 * clamp( display, 0.0, 1.0 );
  c = pow( max( c, 0.0 ), vec3( 1.0 / 2.2 ) );
  c = clamp( CRT_AGX_OUTSET_INV * c, 0.0, 1.0 );
  c = crtAgxSigmoidInverse( c );
  c = exp2( c * CRT_AGX_EV_RANGE + CRT_AGX_MIN_EV );
  c = CRT_R2020_TO_SRGB * ( CRT_AGX_INSET_INV * c );
  // Cores muito saturadas exigem um canal levemente **negativo** — é assim que
  // se cancela o azul que a matriz de inset injeta no verde. O alvo é
  // half-float, então negativo é representável; o limite existe só para o caso
  // patológico (ciano puro pede −1,2) não virar franja em volta do raster.
  float top = max( max( c.r, c.g ), c.b );
  return max( c, vec3( -0.5 * max( top, 0.0 ) ) );
}

/**
 * Resposta fotográfica do tubo: identidade em luz linear, com ombro macio.
 *
 * "Identidade" é o ponto: o alvo é **linear**, porque quem codifica em sRGB é o
 * passe de saída do compositor. Um campo de paleta cujo sinal é
 * "srgbToLinear(hex)" atravessa isto sem mudar e sai da imagem valendo "hex" —
 * é o que a SPEC §5 exige. (Aplicar a transferência sRGB aqui, alimentando um
 * inverso que espera linear, foi o que fez o campo azul virar violeta: o
 * encode levanta 0,098 para 0,345 e destrói a razão entre os canais.)
 *
 * O ombro é o que dá headroom: o perfil do feixe multiplica o núcleo de um glifo
 * branco por ~1,2 e a máscara por mais 1,9, então o miolo passa de 2,0 e
 * **estoura** — que é a condição para existir halação.
 */
vec3 crtDisplay( vec3 signal ) {
  const float knee = 0.78;
  vec3 s = max( signal, 0.0 );
  vec3 over = max( s - knee, 0.0 );
  return min( s, vec3( knee ) ) + ( 1.0 - knee ) * ( 1.0 - exp( -over / ( 1.0 - knee ) ) );
}
`

const SCREEN_PATCH = /* glsl */ `
#ifdef USE_MAP
  {
    // "crt" é o **sinal**, linear, 0..~1,2. Tudo até "crtDisplay" acontece nesse
    // espaço: o feixe multiplica, a máscara multiplica, e nenhum dos dois soma
    // constante — subtrair era o que fazia a scanline desaparecer no canal azul
    // de um campo de 218 níveis e sobrar só nos canais escuros.
    vec3 crt = diffuseColor.rgb;
    // Os dois botões de um monitor de vídeo, com a função que eles têm no
    // circuito: CONTRASTE é ganho do sinal de vídeo, BRILHO é deslocamento do
    // nível de preto (corte do catodo). Não é detalhe de nomenclatura — a versão
    // anterior fazia contraste em torno de 0,5 *linear*, um pivô muito acima do
    // meio-tom real da imagem, então subir o contraste esmagava a tela inteira
    // para preto em vez de separar o texto branco do campo azul.
    crt = max( crt * uContrast + uBrightness, 0.0 ) * uWarmth;
    // Vinheta do tubo: o feixe perde eficiência longe do centro (SPEC §5.9).
    vec2 vc = vMapUv - 0.5;
    float rr = dot( vc, vc );
    crt *= 1.0 - uVignette * rr * ( 0.9 + 0.75 * rr );

    // --- Estrutura do fósforo -------------------------------------------------
    // Quantos pixels de quadro cabem numa unidade de UV, aqui, neste fragmento.
    float pxPerU = 1.0 / max( fwidth( vMapUv.x ), 1e-7 );
    float pxPerV = 1.0 / max( fwidth( vMapUv.y ), 1e-7 );
    float lumBeam = clamp( dot( crt, vec3( 0.2126, 0.7152, 0.0722 ) ), 0.0, 1.0 );

    // Varredura: o feixe é uma gaussiana ao longo da vertical, normalizada para
    // integral 1 dentro de uma linha — o que a torna estritamente
    // multiplicativa e conservativa em energia. Sigma cresce com a corrente
    // (*beam blooming*): uma linha branca engorda e quase fecha o intervalo, uma
    // linha escura fica fina. É esse acoplamento, e não um seno fixo, que faz
    // texto claro parecer derretido no vídeo e o fundo continuar listrado.
    //
    // A coordenada é a **do raster** (com o pincushion do jugo aplicado), não a
    // do vidro: é o feixe que desenha a linha.
    float lineCoord = crtWarpUv( vMapUv, uWarp ).y * uScanLines;
    float linePx = pxPerV / uScanLines;
    float scanFade = smoothstep( 1.2, 2.6, linePx ) * uScan;
    if ( scanFade > 0.001 ) {
      // Sigma em unidades de passo de linha. Os números são pequenos por um
      // motivo aritmético: com passo 1, uma gaussiana de sigma 0,36 já está
      // praticamente uniforme (as caudas das linhas vizinhas preenchem o vale e
      // a modulação cai para 30 %). 0,19 dá ~180 % de oscilação bruta, que é o
      // necessário para **medir** 45–65 % depois da amostragem em ~4 px por linha.
      float sigma = mix( 0.19, 0.33, pow( lumBeam, 0.6 ) );
      // Pegada do pixel somada em quadratura: é a filtragem correta de um padrão
      // procedural: sem ela, um passo de 2,5 px bate contra a grade do monitor
      // do usuário e vira moiré em anéis.
      float sg = sqrt( sigma * sigma + 0.25 * fwidth( lineCoord ) * fwidth( lineCoord ) );
      float f = fract( lineCoord ) - 0.5;
      // Gaussiana **enrolada** no período (3 imagens): mantém a média em 1
      // mesmo quando sigma cresce e as caudas passam para a linha vizinha.
      float beam = exp( -0.5 * ( f * f ) / ( sg * sg ) )
        + exp( -0.5 * ( ( f + 1.0 ) * ( f + 1.0 ) ) / ( sg * sg ) )
        + exp( -0.5 * ( ( f - 1.0 ) * ( f - 1.0 ) ) / ( sg * sg ) );
      beam /= sg * CRT_SQRT_TAU;
      crt *= mix( 1.0, beam, scanFade );
    }

    // Grade de abertura: três faixas de fósforo por tríade, defasadas de 1/3 do
    // passo, cada canal com ganho próprio. O passo é **físico** — 0,60 mm numa
    // face de 270 mm dá ~450 tríades na largura do raster — e vive no espaço do
    // *vidro*, porque a chapa é colada na face e não acompanha a distorção do
    // raster. Normalizada para média 1 no período: acender a máscara redistribui
    // a luz em picos e vales sem mudar o brilho médio, e os picos passam de 1,0
    // e alimentam a halação.
    float triadPx = pxPerU / uMaskTriads;
    float maskFade = smoothstep( 1.5, 3.0, triadPx ) * uMask;
    if ( maskFade > 0.001 ) {
      float phase = fract( vMapUv.x * uMaskTriads );
      float phasePx = fwidth( vMapUv.x * uMaskTriads );
      vec3 d = abs( vec3( phase ) - vec3( 0.16666667, 0.5, 0.83333333 ) );
      d = min( d, 1.0 - d );
      // 0,165 faz o ganho oscilar de 0,26 a 2,42 depois da normalização. A grade
      // física oscila 0,54–1,92; o excedente paga a amostragem em ~3 px por
      // tríade, que é o que sobra do padrão no quadro final.
      float ms = sqrt( 0.165 * 0.165 + 0.25 * phasePx * phasePx );
      vec3 stripe = exp( -0.5 * ( d * d ) / ( ms * ms ) );
      vec3 gain = stripe / ( ms * CRT_SQRT_TAU );
      crt *= mix( vec3( 1.0 ), gain, maskFade );
    }

    // Granulação do grão de fósforo. Fixa ao tubo (espaço UV), não à tela, senão
    // "nada" quando a câmera anda. Some junto com a máscara, pelo mesmo motivo.
    float grainPx = pxPerU / ( uMaskTriads * 1.7 );
    float grainFade = smoothstep( 1.0, 2.4, grainPx ) * uGrain;
    if ( grainFade > 0.001 ) {
      vec2 cell = floor( vMapUv * uMaskTriads * vec2( 1.7, 1.7 ) );
      float h = fract( sin( dot( cell, vec2( 12.9898, 78.233 ) ) ) * 43758.5453 );
      crt *= 1.0 + ( h - 0.5 ) * grainFade * sqrt( lumBeam + 0.04 );
    }

    // Cantos arredondados: nenhum tubo acende um retângulo de cantos vivos. O
    // SDF é medido em **metros** (por isso "uRasterHalf"): em UV normalizado o
    // mesmo raio produz um canto oval, e a área apagada não casava com a máscara
    // de fósforo apagado desenhada por trás — era daí que saía o preto 4,4,4 na
    // quina do tubo.
    vec2 pm = ( vMapUv - 0.5 ) * uRasterHalf * 2.0;
    vec2 qm = abs( pm ) - ( uRasterHalf - uRasterCorner );
    float sd = length( max( qm, 0.0 ) ) + min( max( qm.x, qm.y ), 0.0 ) - uRasterCorner;
    crt *= 1.0 - smoothstep( -0.0007, 0.0007, sd );

    // --- Saída: resposta fotográfica, depois desfaz a AgX do pós --------------
    // O piso é o fósforo apagado devolvendo a luz da sala: um TRC fotografado
    // nunca tem preto digital dentro do raster, tem um cinza-esverdeado de ~15
    // níveis. Sem ele, toda área preta da imagem lê como buraco.
    vec3 disp = max( crtDisplay( crt ), uDeadFloor );
    diffuseColor.rgb = crtUndoAgX( disp ) * uThroughGlass / max( uExposure, 1e-3 );
  }
#endif
`

type ScreenMesh = THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>

/** Pluga brilho, contraste e a rampa de aquecimento no material da tela. */
function attachScreenShader(material: THREE.MeshBasicMaterial, uniforms: Record<string, THREE.IUniform>): void {
  // Publicados para inspecionar ou dirigir o tubo sem passar pelo módulo.
  Object.assign(material.userData, { crtPatched: true, crtUniforms: uniforms })
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms)
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\n${SCREEN_UNIFORMS}`)
      .replace('#include <map_fragment>', `#include <map_fragment>${SCREEN_PATCH}`)
  }
  material.customProgramCacheKey = () => 'crt-screen-v3'
}

/** Fósforo apagado: cinza-esverdeado muito escuro, que ainda escurece rumo à borda. */
function darkPhosphorTexture(): THREE.DataTexture {
  const size = 16
  const data = new Uint8Array(size * size * 4)
  for (let j = 0; j < size; j++) {
    for (let i = 0; i < size; i++) {
      const v = 9 * (1 - 0.35 * ((i / size - 0.5) ** 2 + (j / size - 0.5) ** 2) * 4)
      data.set([Math.round(v * 0.82), Math.round(v), Math.round(v * 0.9), 255], (j * size + i) * 4)
    }
  }
  const texture = new THREE.DataTexture(data, size, size)
  texture.name = 'crt-fosforo-apagado'
  texture.colorSpace = THREE.SRGBColorSpace
  texture.minFilter = texture.magFilter = THREE.LinearFilter
  texture.needsUpdate = true
  return texture
}

// ---------------------------------------------------------------------------
// Peças
// ---------------------------------------------------------------------------

function namedGroup(name: string): THREE.Group {
  const group = new THREE.Group()
  group.name = name
  return group
}

function makeMesh<M extends THREE.Material>(
  name: string,
  geometry: THREE.BufferGeometry,
  material: M,
  shadows: 'none' | 'cast' | 'receive' | 'both',
  position: readonly [number, number, number] = [0, 0, 0],
): THREE.Mesh<THREE.BufferGeometry, M> {
  const mesh = new THREE.Mesh(geometry, material)
  mesh.name = name
  mesh.position.set(...position)
  mesh.castShadow = shadows === 'cast' || shadows === 'both'
  mesh.receiveShadow = shadows === 'receive' || shadows === 'both'
  return mesh
}

/** Matriz de uma instância girada em torno de X e esticada ao longo dele. */
function instanceMatrix(x: number, y: number, z: number, angle: number, stretch = 1): THREE.Matrix4 {
  return new THREE.Matrix4().compose(
    new THREE.Vector3(x, y, z),
    new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), angle),
    new THREE.Vector3(stretch, 1, 1),
  )
}

function makeInstances(
  name: string,
  geometry: THREE.BufferGeometry,
  material: THREE.Material,
  matrices: readonly THREE.Matrix4[],
): THREE.InstancedMesh {
  const mesh = new THREE.InstancedMesh(geometry, material, matrices.length)
  mesh.name = name
  mesh.castShadow = true
  matrices.forEach((matrix, i) => mesh.setMatrixAt(i, matrix))
  mesh.computeBoundingBox()
  mesh.computeBoundingSphere()
  return mesh
}

/** Garante um buffer de índice em geometrias pequenas extrudadas para fundir com malhas indexadas. */
function ensureIndexed(geometry: THREE.BufferGeometry): THREE.BufferGeometry {
  if (geometry.index !== null) return geometry
  const count = geometry.getAttribute('position').count
  const index = count > 65535 ? new Uint32Array(count) : new Uint16Array(count)
  for (let i = 0; i < count; i++) index[i] = i
  geometry.setIndex(new THREE.BufferAttribute(index, 1))
  return geometry
}

function buildShell(material: THREE.Material, extraShellParts: readonly THREE.BufferGeometry[]): THREE.Mesh {
  // Anéis a cada 14 mm, com refino onde a casca muda de direção depressa: as bordas da
  // bacia de ventilação e a fresta de 0,9 mm.
  const depths = new Set<number>()
  for (let i = 0; i <= 26; i++) depths.add(-(i / 26) * DIM.depth)
  for (const edge of [DIM.vent.zFront, DIM.vent.zBack]) {
    for (const d of [-0.009, -0.004, 0, 0.004, 0.009]) depths.add(edge + d)
  }
  for (const d of [-0.0011, -0.00055, -0.0002, 0, 0.0002, 0.00055, 0.0011]) depths.add(DIM.seam.z + d)
  const rings = [...depths].sort((a, b) => b - a).map(shellRing)

  const parts = [loft(rings), rearCap(rings.at(-1)!), ...extraShellParts]
  const merged = mergeGeometries(parts)
  for (const part of parts) part.dispose()
  return makeMesh('monitor-carcaca', merged, material, 'both')
}

function buildBezel(material: THREE.Material, extraBezelParts: readonly THREE.BufferGeometry[]): THREE.Mesh {
  const { halfW, halfH, corner, offsetY } = DIM.aperture
  const inner = roundedRectRing(halfW, halfH, corner, offsetY)
  const outer = roundedRectRing(DIM.front.halfW, DIM.front.halfH, DIM.front.corner)

  // O funil ocupa a metade interna da faixa e chega à face plana com derivada zero; a
  // metade externa é a aba lisa. É o que dá o degrau nítido de uma peça injetada em vez
  // de um travesseiro.
  const rings = [0, 0.025, 0.05, 0.09, 0.14, 0.2, 0.27, 0.35, 0.44, 0.54, 0.7, 0.85, 1].map((t) => {
    const lip = t <= 0.05 ? 0 : t >= 0.54 ? 1 : 1 - Math.pow(1 - (t - 0.05) / 0.49, 1.9)
    // Leve abaulamento na aba externa: molduras de época não são réguas.
    const crown = 0.0007 * Math.sin(Math.PI * clamp01((t - 0.5) / 0.5))
    return raise(lerpRing(inner, outer, t), (_x, _y, column) => {
      // Profundidade do vidro na borda da abertura, não no ponto atual: a moldura
      // acompanha a curvatura do tubo mesmo depois de sair dele.
      const zInner = glassZ(inner[column * 2]!, inner[column * 2 + 1]! - offsetY) + 0.0009
      return zInner * (1 - lip) + crown * lip
    })
  })
  // Os anéis mudam de comprimento da abertura para fora, e as UVs do `loft` torciam o grão em
  // redemoinhos. A moldura olha para a frente: a projeção plana serve à peça inteira.
  const geometry = loft(rings)
  const position = geometry.getAttribute('position')
  const uv = geometry.getAttribute('uv')
  for (let i = 0; i < uv.count; i++) uv.setXY(i, position.getX(i), position.getY(i) + position.getZ(i))
  const parts = [geometry, ...extraBezelParts]
  const merged = mergeGeometries(parts)
  for (const part of parts) part.dispose()
  return makeMesh('monitor-moldura', merged, material, 'both')
}

function buildScreen(uniforms: Record<string, THREE.IUniform>): ScreenMesh {
  const material = new THREE.MeshBasicMaterial({
    name: 'crt-screen',
    map: darkPhosphorTexture(),
    fog: false,
    // A tela **já entrega** a radiância que a AgX do pós transforma na cor de exibição
    // pretendida (ver `SCREEN_UNIFORMS`); no renderer, a curva rodaria duas vezes.
    toneMapped: false,
  })
  attachScreenShader(material, uniforms)

  const face = bulgedGrid(DIM.raster.halfW, DIM.raster.halfH, phosphorZ, OVERSCAN)
  const mesh = makeMesh('crt-screen', face, material, 'none')
  mesh.userData = {
    partId: 'crt-screen',
    label: 'Tela do monitor — clique para focar',
    cursor: 'pointer',
  } satisfies InteractiveUserData
  return mesh
}

/**
 * A faixa preta entre o raster e a borda da abertura, 13 mm atrás do vidro. Fica 0,3 mm
 * **à frente** do fósforo para tapar a área que o SDF de canto apaga: atrás, a malha opaca
 * da tela a esconderia e a quina do raster cairia para preto digital.
 */
function buildShroud(): THREE.Mesh {
  const band = faceBand(
    roundedRectRing(DIM.raster.halfW - 0.0008, DIM.raster.halfH - 0.0008, DIM.raster.corner),
    roundedRectRing(DIM.glass.halfW, DIM.glass.halfH, DIM.glass.corner),
    [0, 0.18, 0.4, 0.68, 1],
    (x, y) => phosphorZ(x, y) + 0.0003,
  )
  // Fósforo P22 apagado, aluminizado: escuro mas **liso**, com albedo de 0,06–0,08 e viés
  // verde-acinzentado. Sem emissão para abafar o reflexo, espelha o softbox e a moldura e
  // assenta nos 22–40 níveis sRGB que se medem numa fotografia.
  const material = new THREE.MeshPhysicalMaterial({
    name: 'crt-fosforo-apagado',
    color: new THREE.Color(0.032, 0.041, 0.036),
    roughness: 0.11,
    envMapIntensity: 1.25,
  })
  return makeMesh('monitor-mascara-tubo', band, material, 'receive')
}

/**
 * O faceplate, uma folha **puramente refletiva** sobre o tubo, com duas decisões medidas:
 *
 * 1. *Nada de `transmission`.* O three amostraria o backbuffer com `textureBicubic` num LOD
 *    derivado da rugosidade, um passa-baixa que nesta cena come 2,4× da modulação da tríade
 *    e 2× da varredura. Perde-se só o deslocamento refrativo de ~3 mm.
 * 2. *Rugosidade alta o bastante para haver penumbra.* Com 0,02 o softbox reflete como um
 *    retângulo de aresta viva. Aqui vai a 0,10–0,23, modulada por um mapa de dedadas.
 */
async function buildGlass(): Promise<THREE.Group> {
  const face = bulgedGrid(DIM.glass.halfW, DIM.glass.halfH, glassZ)
  const dust = await dustMap({ coverage: 0.42, clean: 0.42, seed: 0x5c17ab })

  const reflection = new THREE.MeshPhysicalMaterial({
    name: 'crt-glass-reflexo',
    // Sem difuso, só o lobo especular é somado; com ele viria um véu leitoso.
    color: 0x000000,
    roughness: 0.17,
    roughnessMap: retile(dust, 2.1, 1.7),
    // Vidro de TRC não é incolor: o reflexo puxa levemente para verde.
    specularColor: new THREE.Color(0.94, 1.0, 0.96),
    specularIntensity: 0.6,
    envMapIntensity: 1.35,
    transparent: true,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  })
  const faceplate = makeMesh('monitor-faceplate', face, reflection, 'none', [0, 0, 0.0005])
  faceplate.renderOrder = 2

  // Aresta do vidro onde ele entra na moldura: uma faixa escura de 3 mm, o vidro visto
  // quase de perfil, e uma lasca clara onde o softbox rasa a curvatura.
  const { halfW, halfH, corner } = DIM.aperture
  const band = faceBand(
    roundedRectRing(halfW - 0.0034, halfH - 0.0034, corner - 0.003),
    roundedRectRing(halfW - 0.0004, halfH - 0.0004, corner),
    [0, 0.35, 0.7, 1],
    (x, y, t) => glassZ(x, y) + 0.0004 + 0.0006 * t,
  )
  const edgeGlass = new THREE.MeshPhysicalMaterial({
    name: 'crt-aresta-vidro',
    color: new THREE.Color(0.012, 0.014, 0.013),
    roughness: 0.34,
    // A linha de pó de 41 anos na costura espalha o especular sem mudar o albedo.
    roughnessMap: retile(dust, 9, 1),
    envMapIntensity: 1.1,
  })
  const edge = makeMesh('monitor-aresta-vidro', band, edgeGlass, 'receive')
  edge.renderOrder = 3
  return namedGroup('monitor-vidro').add(faceplate, edge)
}

function ventRibGeometries(): THREE.BufferGeometry[] {
  const { zFront, zBack, ribs } = DIM.vent
  const pitch = (zBack - zFront) / ribs
  const base = new THREE.BoxGeometry(1, 0.008, Math.abs(pitch) * 0.54)
  const parts = Array.from({ length: ribs }, (_, i) => {
    const z = zFront + (i + 0.5) * pitch
    // Inclinação do tampo (dy/dz), para a aleta assentar rente à casca.
    const h = 0.002
    const slope = (shellTop(z - h) - shellTop(z + h)) / (2 * h)
    return base.clone().applyMatrix4(instanceMatrix(0, shellTop(z) - 0.004, z, Math.atan(slope), 2 * (ventHalfW(z) + 0.004)))
  })
  base.dispose()
  return parts
}

function buildBase(
  shellMat: THREE.Material,
  rubber: THREE.Material,
): { readonly group: THREE.Group; readonly puck: THREE.BufferGeometry } {
  const { halfW, halfD, corner, slab, footH, top } = DIM.base
  const z = DIM.pivot.z - 0.005

  // Placa deitada no plano XZ, com a base em y = 0. Fica separada da casca porque o
  // Desk lê sua pegada para a sombra de contato (y < 12 mm).
  const bevel = 0.0035
  const plate = extrude(roundedShape(halfW - bevel, halfD - bevel, corner), slab - 2 * bevel, bevel, 3, 16)
  plate.rotateX(-Math.PI / 2).translate(0, bevel, 0).computeVertexNormals()

  // Prato giratório (y > 30 mm): fundido nos detalhes escuros estáticos do gabinete.
  const puckH = top - footH - slab
  const puck = new THREE.CylinderGeometry(0.072, 0.082, puckH, 44)
    .translate(0, footH + slab + puckH / 2, DIM.pivot.z)

  const foot = new THREE.CylinderGeometry(0.0105, 0.0115, footH, 20)
  const footX = halfW - 0.026
  const footZ = halfD - 0.026
  const feet = [[footX, footZ], [-footX, footZ], [footX, -footZ], [-footX, -footZ]] as const
  return {
    group: namedGroup('monitor-pedestal').add(
      makeMesh('monitor-base', plate, shellMat, 'both', [0, footH, z]),
      makeInstances('monitor-pes', foot, rubber, feet.map(([x, dz]) => instanceMatrix(x, footH / 2, z + dz, 0))),
    ),
    puck,
  }
}

/** As peças do queixo que se movem ou acendem. */
interface Chin {
  readonly brightness: THREE.Object3D
  readonly contrast: THREE.Object3D
  readonly rocker: THREE.Object3D
  readonly led: THREE.MeshPhysicalMaterial
  readonly ledLight: THREE.PointLight
}

async function buildControls(
  materials: MaterialLibrary,
  bezelParts: THREE.BufferGeometry[],
  darkReceiveParts: THREE.BufferGeometry[],
): Promise<{ readonly group: THREE.Group; readonly chin: Chin }> {
  const decal = await buildChinDecal()

  const knobGeo = knobGeometry(0.0072, 0.0092, 22)
  const pointerGeo = new THREE.BoxGeometry(0.0011, 0.0009, 0.0052)
  const pointerMat = materials.keycap(0xd8d5cc, true)
  const knobMat = materials.keycap(0x2a2825)
  const collarBase = new THREE.CylinderGeometry(0.0098, 0.0098, 0.0016, 28).rotateX(Math.PI / 2)
  const knob = (x: number, name: string, partId: PartId, control: string): THREE.Group => {
    const pivot = namedGroup(name)
    pivot.position.set(x, KNOB_Y, 0.0004)
    pivot.rotation.x = Math.PI / 2
    const body = makeMesh(`${name}-corpo`, knobGeo, knobMat, 'both')
    // A marca fica no topo da saia, apontando para fora do eixo do botão.
    const pointer = makeMesh(`${name}-indicador`, pointerGeo, pointerMat, 'none', [0, 0.0088, -0.0046])
    // O colar pertence ao gabinete estático (não gira com o eixo do botão, não projeta sombra).
    darkReceiveParts.push(collarBase.clone().translate(x, KNOB_Y, 0.0012))
    const label = `${control} — arraste na horizontal`
    for (const part of [body, pointer]) {
      part.userData = { partId, label, cursor: 'ew-resize' } satisfies InteractiveUserData
    }
    return pivot.add(body, pointer)
  }
  const brightness = knob(CHIN_X.brightness, 'crt-botao-brilho', 'crt-knob-brightness', 'Brilho')
  const contrast = knob(CHIN_X.contrast, 'crt-botao-contraste', 'crt-knob-contrast', 'Contraste')
  collarBase.dispose()

  const frameGeo = ensureIndexed(extrude(roundedShape(0.0125, 0.0085, 0.0015), 0.0022, 0.0006, 2, 8))
    .translate(CHIN_X.power, KNOB_Y, -0.0004)
  bezelParts.push(frameGeo)
  const powerWell = makeMesh(
    'crt-poco-energia',
    new THREE.BoxGeometry(0.0206, 0.0126, 0.0018),
    materials.keycap(0x141312),
    'none',
    [CHIN_X.power, KNOB_Y, 0.0002],
  )
  const rockerGeo = new THREE.BoxGeometry(0.0186, 0.0108, 0.0042)
  const rockerMat = materials.keycap(0x36332f)
  const rocker = makeMesh('crt-tecla-energia', rockerGeo, rockerMat, 'both', [CHIN_X.power, KNOB_Y, 0.0018])

  const led = new THREE.MeshPhysicalMaterial({
    name: 'crt-led',
    color: 0x123a1a,
    // Verde de LED de 1985 (GaP), saturado. A intensidade sobe a 16 para o miolo passar
    // de 1,0 em linear, recortar em 250+ e alimentar o bloom: um disco verde-menta
    // chapado denuncia um LED de mentira.
    emissive: new THREE.Color(0.15, 1.0, 0.25),
    emissiveIntensity: 0,
    roughness: 0.14,
    clearcoat: 1,
    clearcoatRoughness: 0.04,
    ior: 1.55,
  })
  const lensGeo = new THREE.SphereGeometry(0.0022, 16, 12, 0, Math.PI * 2, 0, Math.PI * 0.62)
  const lens = makeMesh('crt-led-energia', lensGeo, led, 'none', [CHIN_X.led, KNOB_Y, 0.0008])
  lens.rotation.x = Math.PI / 2
  // Lambida verde de 6–10 mm no plástico em volta: um LED aceso a 3 mm sempre contamina.
  const ledLight = new THREE.PointLight(0x4dff7a, 0, 0.05)
  ledLight.name = 'crt-luz-led'
  ledLight.position.set(CHIN_X.led, KNOB_Y, 0.004)

  return {
    group: namedGroup('monitor-controles').add(decal, brightness, contrast, powerWell, rocker, lens, ledLight),
    chin: { brightness, contrast, rocker, led, ledLight },
  }
}

/**
 * Serigrafia do queixo: decalque plano a 0,6 mm da face, com relevo de tinta próprio.
 * Serigrafia real é levemente saliente e mais brilhante que o ABS embaixo (SPEC §4).
 */
async function buildChinDecal(): Promise<THREE.Mesh> {
  const width = DIM.front.halfW * 2
  const height = CHIN_TOP - CHIN_BOTTOM
  // ~9,6 px por milímetro: a letra de 2,3 mm do `MONITOR` recebe 22 px no atlas, o mínimo
  // para sair legível na foto de conjunto, como a marca em `Gradiente_Logo_Detail.jpg`.
  const canvasW = 3584
  const canvasH = Math.round((canvasW * height) / width)

  // Tudo em metros e convertido no fim: serigrafia de época tem ~2,5 mm de altura de letra.
  const px = (metres: number): number => (metres / width) * canvasW
  const toU = (x: number): number => px(x + DIM.front.halfW)
  const toV = (y: number): number => px(CHIN_TOP - y)
  const font = (size: number, weight: number): string =>
    `${weight} ${px(size).toFixed(1)}px "Helvetica Neue", Helvetica, Arial, sans-serif`

  const decal = await silkscreenDecal(
    (c) => {
      c.textAlign = 'center'
      c.font = font(0.0026, 600)
      c.fillText('BRILHO', toU(CHIN_X.brightness), toV(KNOB_Y - 0.0126))
      c.fillText('CONTRASTE', toU(CHIN_X.contrast), toV(KNOB_Y - 0.0126))
      c.fillText('LIGA', toU(CHIN_X.power), toV(KNOB_Y - 0.0126))

      // Marca da casa: anel concêntrico e wordmark.
      const ringR = px(0.0026)
      const ringX = toU(-0.072)
      const ringY = toV(KNOB_Y + 0.0012)
      c.lineWidth = px(0.0007)
      c.beginPath()
      c.arc(ringX, ringY, ringR, 0, Math.PI * 2)
      c.stroke()
      c.beginPath()
      c.arc(ringX, ringY, ringR * 0.4, 0, Math.PI * 2)
      c.fill()

      c.textAlign = 'left'
      c.font = font(0.0052, 700)
      c.fillText('gradiente', ringX + ringR * 1.5, toV(KNOB_Y - 0.0006))
      c.font = font(0.0026, 500)
      // Entreletra larga, como na placa original: sem ela a sublinha vira um borrão cinza.
      c.letterSpacing = `${px(0.00055).toFixed(2)}px`
      c.fillText('MONITOR', ringX + ringR * 1.6, toV(KNOB_Y - 0.0058))
    },
    { width: canvasW, height: canvasH, ink: '#dcd9d0', wear: 0.26, relief: 2.4 },
  )

  const material = new THREE.MeshPhysicalMaterial({
    name: 'crt-serigrafia-queixo',
    ...decal,
    normalScale: new THREE.Vector2(0.5, 0.5),
    roughness: 0.31,
    transparent: true,
    alphaTest: 0.02,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
  })
  const plane = new THREE.PlaneGeometry(width * 0.995, height * 0.98)
  const centreY = (CHIN_TOP + CHIN_BOTTOM) / 2
  return makeMesh('crt-serigrafia-queixo', plane, material, 'receive', [0, centreY, 0.0006])
}

function buildRearPanel(
  materials: MaterialLibrary,
  shellParts: THREE.BufferGeometry[],
  darkReceiveParts: THREE.BufferGeometry[],
): THREE.Group {
  const z = -DIM.depth
  const plateY = REAR_CENTRE_Y - 0.01
  const jackY = REAR_CENTRE_Y - 0.008
  const jackZ = z - 0.0035

  // Placa de conectores dentro de um friso moldado. Sem o friso ela lê como adesivo colado;
  // com ele, como rebaixo, e não é preciso furar a casca.
  darkReceiveParts.push(new THREE.BoxGeometry(0.118, 0.052, 0.0016).translate(-0.02, plateY, z - 0.0008))
  const frameShape = roundedShape(0.066, 0.033, 0.004)
  frameShape.holes.push(roundedShape(0.059, 0.026, 0.003))
  shellParts.push(ensureIndexed(extrude(frameShape, 0.0042, 0.0008, 2, 10)).translate(-0.02, plateY, z - 0.0042))

  // Jacks RCA: casquilho metálico e miolo colorido, amarelo para vídeo e branco para áudio.
  const jacks = makeInstances(
    'monitor-jacks',
    new THREE.CylinderGeometry(0.0046, 0.0046, 0.007, 20),
    materials.metal(0x8f9295, 0.34),
    [-0.052, -0.03].map((x) => instanceMatrix(x, jackY, jackZ, Math.PI / 2)),
  )
  const coreGeo = new THREE.CylinderGeometry(0.0031, 0.0031, 0.0076, 16).rotateX(Math.PI / 2)
  const paintCore = (x: number, hex: number): THREE.BufferGeometry => {
    const g = coreGeo.clone().translate(x, jackY, jackZ)
    const c = new THREE.Color(hex)
    const n = g.getAttribute('position').count
    const colors = new Float32Array(n * 3)
    for (let i = 0; i < n; i++) {
      colors[i * 3] = c.r
      colors[i * 3 + 1] = c.g
      colors[i * 3 + 2] = c.b
    }
    return g.setAttribute('color', new THREE.BufferAttribute(colors, 3))
  }
  const coreParts = [paintCore(-0.052, 0xd9b52c), paintCore(-0.03, 0xd6d2c8)]
  coreGeo.dispose()
  const coreMat = derive(materials.keycap(0xffffff), { name: 'monitor-jacks-miolo', vertexColors: true })
  const cores = makeMesh('monitor-jacks-miolo', mergeGeometries(coreParts), coreMat, 'none')
  for (const part of coreParts) part.dispose()

  // Volume traseiro, como nos monitores compostos da época.
  const volumeGeo = knobGeometry(0.0058, 0.0072, 18)
  const volume = makeMesh('monitor-volume', volumeGeo, materials.keycap(0x2a2825), 'cast', [0.006, jackY, z - 0.0016])
  volume.rotation.x = -Math.PI / 2

  const acInlet = makeMesh(
    'monitor-entrada-ac',
    new THREE.BoxGeometry(0.024, 0.017, 0.009),
    materials.keycap(0x141312),
    'cast',
    [0.078, REAR_CENTRE_Y - 0.02, z - 0.004],
  )

  return namedGroup('monitor-painel-traseiro').add(jacks, cores, volume, acInlet)
}

/**
 * Cabo de força, em coordenadas do módulo. Desce por trás, encosta no tampo e some **sob o
 * pedestal**: nunca termina no ar nem invade o espaço dos módulos à frente do monitor.
 */
function buildPowerCord(rubber: THREE.Material): THREE.Mesh {
  // A entrada AC inclina com o gabinete: leva o ponto do referencial H para o do módulo.
  const { tilt, pivot } = DIM
  const y = REAR_CENTRE_Y - 0.02 + DIM.base.top + DIM.front.halfH - pivot.y
  const z = -DIM.depth - 0.008 - pivot.z
  const inlet = new THREE.Vector3(
    0.078,
    pivot.y + y * Math.cos(tilt) - z * Math.sin(tilt),
    pivot.z + y * Math.sin(tilt) + z * Math.cos(tilt),
  )
  const deskTouch = new THREE.Vector3(0.03, 0.0035, -0.276)
  const curve = new THREE.CatmullRomCurve3([
    ...catenary(inlet, deskTouch, 0.06, 32),
    new THREE.Vector3(0.018, 0.003, -0.215),
  ])
  return makeMesh('monitor-cabo-ac', new THREE.TubeGeometry(curve, 40, 0.0024, 10), rubber, 'both')
}

/**
 * Ancora o emissor do rig na face do tubo, mirando **abaixo** do eixo: a face é convexa, e é
 * a metade de baixo do bulbo que ilumina o queixo, o lábio da moldura e a mesa à frente. Um
 * emissor plano apontado no eixo não entrega irradiância a nada coplanar com ele.
 */
function placeScreenLight(screen: THREE.Mesh): void {
  // A geometria foi transladada: a origem da malha não é o centro do raster.
  const y = DIM.aperture.offsetY
  const z = phosphorZ(0, 0)
  const reach = 0.4
  const tilt = 0.28
  lightingModule.placeScreenLight(
    screen.localToWorld(new THREE.Vector3(0, y, z + 0.02)),
    screen.localToWorld(new THREE.Vector3(0, y - reach * Math.tan(tilt), z + reach)),
    DIM.raster.halfW * 2,
    DIM.raster.halfH * 2,
  )
}

// ---------------------------------------------------------------------------
// Módulo
// ---------------------------------------------------------------------------

/** Média de um quadro sem emissão: a tela antes de o emulador plugar a sua textura. */
const BLACK = new THREE.Color(0)

export class CrtMonitorModule implements SceneModule {
  readonly name = 'CrtMonitor'

  /** Superfície do fósforo, null antes de `build()`. Para trocar a imagem, use `setScreenTexture`. */
  screenMesh: ScreenMesh | null = null

  private powerOn = false
  private warmth = 0
  private brightness = 0.5
  private contrast = 0.5
  private chin: Chin | null = null
  private renderer: THREE.WebGLRenderer | null = null

  private readonly uniforms = {
    uBrightness: { value: 1 },
    uContrast: { value: 1 },
    uWarmth: { value: 0 },
    uVignette: { value: 0.5 },
    // Profundidade da máscara e da varredura, 0..1. As duas entram com peso alto para as
    // tríades serem contáveis no macro.
    uMask: { value: 0.9 },
    // Passo de 0,60 mm, o de um tubo de consumo de 14" da época, sobre a largura do raster
    // (0,268 m / 0,988 de UV): ~450 tríades.
    uMaskTriads: { value: 450 },
    uScan: { value: 1 },
    // O campo NTSC visível, até a fonte dizer a sua altura (ver `update`).
    uScanLines: { value: 240 },
    uGrain: { value: 0.05 },
    // Pincushion do jugo: o **mesmo** valor do passe de tubo em `CrtShader.ts`.
    uWarp: { value: 0.046 },
    uExposure: { value: 1 },
    // Recíproco da transmitância do faceplate, medido na captura. É ganho de **radiância**
    // (`final = agx(emissivo · T)`), então um valor errado não escurece a imagem: ele torce
    // a matiz. Com 1,36 sobre um vidro quase neutro, o campo azul virou violeta.
    uThroughGlass: { value: 1.0 },
    // Meia-extensão física (m) que o UV 0..1 cobre, para o SDF de canto.
    uRasterHalf: { value: new THREE.Vector2(DIM.raster.halfW / OVERSCAN.u, DIM.raster.halfH / OVERSCAN.v) },
    uRasterCorner: { value: DIM.raster.corner },
    // Fósforo P22 apagado devolvendo a luz da sala: ~15 níveis sRGB, com o viés
    // verde-acinzentado do alumínio por trás do fósforo.
    uDeadFloor: { value: new THREE.Color(0.052, 0.062, 0.057) },
  }
  private readonly screenTint = new THREE.Color()

  /** Estado de energia e rampa de aquecimento (0..1). */
  get power(): PowerState {
    return { on: this.powerOn, warmth: this.warmth }
  }

  /** Posição dos botões, 0..1. */
  get controls(): { readonly brightness: number; readonly contrast: number } {
    return { brightness: this.brightness, contrast: this.contrast }
  }

  async build({ materials, renderer }: ModuleContext): Promise<THREE.Group> {
    const root = namedGroup('monitor-crt')
    root.position.z = DIM.placeZ
    // A origem fica no nível da mesa: a escala cresce o gabinete sem descolar os pés do tampo.
    root.scale.setScalar(DIM.scale)

    // As UVs daqui são métricas, antes da escala do gabinete. O grão do ABS injetado mede
    // décimos de milímetro: com um ladrilho de 67 mm as células passavam de 2 mm e o plástico
    // lia como couro. Desgaste e poeira ficam largos, como no console.
    const metric = (material: THREE.MeshPhysicalMaterial): THREE.MeshPhysicalMaterial =>
      spreadWear(
        derive(material, { name: `${material.name}-monitor`, normalScale: new THREE.Vector2(0.14, 0.14) }, 62), 5,
      )
    const shellMat = metric(materials.caseGraphite())
    const bezelMat = metric(materials.caseFascia())
    const darkMat = metric(materials.panelBlack())

    // O pedestal fica na mesa; o gabinete inclina sobre ele.
    const base = buildBase(shellMat, materials.rubber())
    root.add(base.group)
    const tilt = namedGroup('monitor-inclinacao')
    tilt.position.set(0, DIM.pivot.y, DIM.pivot.z)
    tilt.rotation.x = DIM.tilt
    root.add(tilt)

    // Leva o referencial H (origem no centro da face frontal) para cima do pivô.
    const shell = namedGroup('monitor-gabinete')
    shell.position.set(0, DIM.base.top + DIM.front.halfH - DIM.pivot.y, -DIM.pivot.z)
    tilt.add(shell)

    // Transforma o prato giratório (no referencial da base) para o espaço estático de `shell`.
    tilt.updateMatrix()
    shell.updateMatrix()
    const rootToShell = new THREE.Matrix4().multiplyMatrices(tilt.matrix, shell.matrix).invert()
    base.puck.applyMatrix4(rootToShell)

    const shellParts: THREE.BufferGeometry[] = ventRibGeometries()
    const bezelParts: THREE.BufferGeometry[] = []
    const darkReceiveParts: THREE.BufferGeometry[] = []

    const controls = await buildControls(materials, bezelParts, darkReceiveParts)
    const rear = buildRearPanel(materials, shellParts, darkReceiveParts)
    shell.add(buildShell(shellMat, shellParts))
    await yieldToMain()
    const bezel = buildBezel(bezelMat, bezelParts)
    const screen = buildScreen(this.uniforms)
    const puck = makeMesh('monitor-prato', base.puck, darkMat, 'both')
    const darkReceivers = makeMesh('monitor-detalhes-escuros', mergeGeometries(darkReceiveParts), darkMat, 'receive')
    for (const part of darkReceiveParts) part.dispose()
    shell.add(bezel, screen, buildShroud(), await buildGlass(), puck, darkReceivers)
    await yieldToMain()
    shell.add(controls.group, rear)
    // O cabo vive no referencial da mesa, não no gabinete inclinado: assim encosta no tampo
    // em vez de mergulhar 3° dentro dele.
    root.add(buildPowerCord(materials.rubber()))

    this.screenMesh = screen
    this.chin = controls.chin
    this.renderer = renderer
    this.applyControlValues()
    placeScreenLight(screen)
    return root
  }

  update(dt: number): boolean {
    // Constante de tempo (s): o catodo leva ~1,5 s para aquecer e apaga rápido.
    const tau = this.powerOn ? 1.45 : 0.16
    const target = this.powerOn ? 1 : 0
    this.warmth += (target - this.warmth) * (1 - Math.exp(-dt / tau))
    if (!this.powerOn && this.warmth < 0.0015) this.warmth = 0
    this.uniforms.uWarmth.value = Math.pow(this.warmth, 1.35)

    // O `CrtProcessor` carimba na textura a altura da fonte e a cor média do quadro. A grade
    // de varredura segue essa altura: com outra contagem ela bate contra as linhas de pixel
    // da fonte e vira moiré.
    const stamps: Record<string, unknown> = this.screenMesh?.material.map?.userData ?? {}
    const { crtSourceHeight: lines, crtFrameAverage: average } = stamps
    if (typeof lines === 'number') this.uniforms.uScanLines.value = clamp(lines, 96, 400)
    this.driveScreenLight(average instanceof THREE.Color ? average : BLACK)

    let rockerMoving = false
    if (this.chin !== null && this.renderer !== null) {
      const { rocker, led, ledLight } = this.chin
      const glow = clamp01(this.warmth * 1.6)
      led.emissiveIntensity = 16 * glow
      ledLight.intensity = 0.02 * glow

      // Basculante: a metade de cima afunda quando ligado.
      const goal = this.powerOn ? -0.16 : 0.16
      rocker.rotation.x += (goal - rocker.rotation.x) * (1 - Math.exp(-dt / 0.05))
      // A exponencial nunca chega; 1e-4 rad é sub-pixel em qualquer pose.
      rockerMoving = Math.abs(goal - rocker.rotation.x) >= 1e-4
      if (rockerMoving) this.renderer.shadowMap.needsUpdate = true
      else rocker.rotation.x = goal

      // A AgX multiplica pela exposição antes de tudo, então o shader que a inverte divide.
      this.uniforms.uExposure.value = this.renderer.toneMappingExposure
    }

    // Ligado (ou drenando fósforo), a tela é um vídeo. Só desligado, frio e com o basculante
    // assentado o módulo deixa o quadro dormir.
    return this.powerOn || this.warmth > 0 || rockerMoving
  }

  /**
   * A tela como fonte de luz de verdade (SPEC §6). A cor **e** a potência saem da média do
   * quadro: com um fósforo de cor fixa, o queixo da moldura media vermelho acima de azul
   * debaixo de um raster azul.
   */
  private driveScreenLight({ r, g, b }: THREE.Color): void {
    // Normaliza pelo **canal máximo**, não pela luminância: num campo azul do MSX ela é 0,15
    // contra 0,8 de azul, o canal azul sairia em 5,3 e a moldura lavaria de azul-branco.
    const peak = Math.max(r, g, b)
    if (peak > 1e-4) this.screenTint.setRGB(r / peak, g / peak, b / peak)
    else this.screenTint.setRGB(0.42, 0.62, 1.0)
    const power = Math.pow(this.warmth, 1.6) * (0.55 + 0.75 * this.brightness)
    const emission = power * Math.min(1.25, peak * 1.35 + 0.05) * SCREEN_LIGHT_GAIN
    lightingModule.setScreenLight(emission, this.screenTint)
  }

  /** Liga/desliga. O tubo aquece e esfria — nunca salta (SPEC §8). */
  setPower(on: boolean): void {
    this.powerOn = on
  }

  /** Aponta a tela para outra textura (emulador real ou fallback procedural). */
  setScreenTexture(texture: THREE.Texture): void {
    if (this.screenMesh === null) return
    this.screenMesh.material.map = texture
    this.screenMesh.material.needsUpdate = true
  }

  /** 0..1. Gira o botão e muda o nível de preto do fósforo e a luz derramada na cena. */
  setBrightness(value: number): void {
    this.brightness = clamp01(value)
    this.applyControlValues()
  }

  /** 0..1. Gira o botão e muda o contraste do fósforo. */
  setContrast(value: number): void {
    this.contrast = clamp01(value)
    this.applyControlValues()
  }

  /** Traduz as posições dos botões em rotação de malha e resposta do fósforo. */
  private applyControlValues(): void {
    if (this.chin !== null) {
      const sweep = THREE.MathUtils.degToRad(280)
      this.chin.brightness.rotation.y = (this.brightness - 0.5) * sweep
      this.chin.contrast.rotation.y = (this.contrast - 0.5) * sweep
    }
    // CONTRASTE = ganho do **sinal** de vídeo, de meio ganho a duas vezes e meia. No repouso
    // vale ~1, e com ganho 1 um campo de paleta sai da tela valendo o seu hex sRGB (SPEC §5).
    this.uniforms.uContrast.value = 0.55 + 1.9 * (this.contrast * this.contrast)
    // BRILHO = nível de preto, numa faixa pequena em torno de zero: no mínimo o preto some no
    // vidro, no máximo o raster inteiro ganha o véu cinza de um monitor mal ajustado.
    this.uniforms.uBrightness.value = (this.brightness - 0.42) * 0.05
  }
}

/** Monitor avulso, sem cena: `tools/properties.mjs` mede nele a rampa de aquecimento. */
export const createCrtMonitor = (): CrtMonitorModule => new CrtMonitorModule()

/** A instância que o `main.ts` registra e com que os outros módulos falam. */
export const crtMonitorModule = createCrtMonitor()
