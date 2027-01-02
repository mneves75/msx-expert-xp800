/**
 * Joystick de microchave para MSX — periférico do Gradiente Expert XP-800: base
 * de ABS preto com friso vermelho, manche de bola, dois botões de disparo,
 * sanfona que deforma com o manche, quatro ventosas e cabo espiralado em
 * catenária até a máquina (SPEC §8: "cable catenary sag").
 *
 * Coordenadas locais: y = 0 é o tampo da mesa, +z é a frente (lado do jogador),
 * o manche fica atrás e os botões na frente.
 */

import * as THREE from 'three'
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js'
import { derive, PALETTE, spreadWear, type MaterialLibrary } from '../core/Materials'
import type { InteractiveUserData, ModuleContext, SceneModule } from '../core/types'
import { clamp, smoothstep } from '../core/util'
import { silkscreenDecal } from '../textures/procedural'
import { roundedRectShape } from './geom'

// ─── Dimensões (metros) ──────────────────────────────────────────────────────────

/** Corpo da base. Comparável a um Competition Pro: 146 × 180 × 43 mm. */
const BASE_W = 0.146
const BASE_D = 0.18
const BASE_BOTTOM = 0.0052
const BASE_TOP = 0.05
const BASE_CORNER_R = 0.019
const BASE_BEVEL = 0.0026

/** Painel superior rebaixado 1,8 mm — é ele que cria a linha de sombra do topo. */
const DECK_INSET = 0.0085
const DECK_TOP = 0.0482
const DECK_THICK = 0.004
const DECK_W = BASE_W - 2 * DECK_INSET
const DECK_D = BASE_D - 2 * DECK_INSET
/** Boca do rebaixo no casco — o bevel do extrude a alarga ~2 mm no topo. */
const OPENING_W = DECK_W - 0.0015
const OPENING_D = DECK_D - 0.0015
/** Chapa do painel: maior que a boca, para nunca abrir fresta sob o lábio. */
const PLATE_W = DECK_W + 0.004
const PLATE_D = DECK_D + 0.004
/** Plano do decalque: um pouco menor que a boca, para não brigar com o lábio. */
const DECAL_W = DECK_W - 0.003
const DECAL_D = DECK_D - 0.003

/** Manche. Pivô fica *dentro* da base, 6,7 mm abaixo do painel. */
const STICK_Z = -0.036
const PIVOT_Y = 0.0415
const GAITER_H = 0.036
const SHAFT_LEN = 0.056
const BALL_R = 0.0185
const MAX_TILT = THREE.MathUtils.degToRad(24)

/** Botões de disparo. */
const BUTTON_Z = 0.044
const BUTTON_X = 0.0345
const BUTTON_R = 0.0118
const BUTTON_HOLE_R = 0.013
const BUTTON_TRAVEL = 0.0028
const BUTTON_H = 0.0062
const BUTTON_REST_Y = DECK_TOP + 0.0021

/** Cabo, que sai do passa-cabo na traseira da base. */
const CABLE_R = 0.00215
const COIL_R = 0.009
const COIL_PITCH = 0.0049
const CABLE_EXIT = new THREE.Vector3(-0.036, 0.021, -BASE_D / 2 + 0.0008)

/**
 * Densidade do grão de ABS. As ~15 repetições/m do gabinete de 40 cm viram couro
 * grosso num periférico de 15 cm; 36/m dá o "orange peel" de ~0,7 mm da peça real.
 */
const GRAIN_PER_M = 36

/**
 * Pose: à direita da unidade principal, levemente virado para o jogador. O `z`
 * importa: em z ≈ +0,15 a peça entra no "bounce" frontal do estúdio (z ≈ +0,76)
 * e lava para cinza claro, seja qual for o material.
 */
const POSITION = new THREE.Vector3(0.325, 0, 0.05)
const ROTATION_Y = -0.16

/** Temporários de `applyDeflection()`, que roda a cada quadro com o manche em movimento. */
const deflectionAxis = new THREE.Vector3()
const deflectionQuaternion = new THREE.Quaternion()
const deflectionPoint = new THREE.Vector3()

// ─── Utilidades numéricas ────────────────────────────────────────────────────────

/** Acesso indexado seguro (`noUncheckedIndexedAccess`), com clamp nas pontas. */
function at<T>(list: readonly T[], index: number): T {
  const item = list[clamp(index, 0, list.length - 1)]
  if (item === undefined) throw new Error('Joystick: lista vazia onde se esperava pontos.')
  return item
}

interface Spring {
  value: number
  velocity: number
}

/**
 * Mola amortecida (Euler semi-implícito com subpassos). `zeta < 1` dá o leve
 * overshoot de uma mola de retorno real; `zeta = 1` serve ao curso de botão.
 */
function stepSpring(spring: Spring, target: number, omega: number, zeta: number, dt: number): void {
  const steps = Math.max(1, Math.ceil(dt / (1 / 240)))
  const h = dt / steps
  const k = omega * omega
  const c = 2 * zeta * omega
  for (let i = 0; i < steps; i++) {
    const accel = -k * (spring.value - target) - c * spring.velocity
    spring.velocity += accel * h
    spring.value += spring.velocity * h
  }
}

/**
 * `true` só quando a mola está EXATAMENTE no alvo. Dentro do epsilon ela é
 * assentada no alvo e ainda devolve `false`, para que esse quadro escreva a pose
 * final; sem o snap a exponencial orbita o alvo para sempre e o módulo nunca
 * declara idle. O epsilon fica muito abaixo do rebote real da mola de ζ = 0,72.
 */
function settleSpring(spring: Spring, target: number): boolean {
  if (spring.value === target && spring.velocity === 0) return true
  if (Math.abs(spring.value - target) < 1e-4 && Math.abs(spring.velocity) < 1e-3) {
    spring.value = target
    spring.velocity = 0
  }
  return false
}

// ─── Geometria auxiliar ──────────────────────────────────────────────────────────

/** Razão `bevelSize / bevelThickness` dos extrudes da base e do friso. */
const BEVEL_SIZE = 0.8

/**
 * Retângulo arredondado **já compensado pelo bevel**: a `ExtrudeGeometry` infla a
 * seção do meio em `bevelSize` para fora do contorno. Sem encolher a shape na
 * mesma medida, a base de 146 mm sai com 150 mm e engole o friso vermelho.
 */
function roundedRectForBevel(width: number, depth: number, radius: number, bevel: number): THREE.Shape {
  const bs = bevel * BEVEL_SIZE
  return roundedRectShape(width - 2 * bs, depth - 2 * bs, Math.max(0.0004, radius - bs))
}

/**
 * Extruda uma `Shape` no eixo Y, com a base em y = 0. O bevel dá o filete das
 * arestas de cima e de baixo. As UVs saem em **metros** (gerador padrão do
 * three), por isso os materiais derivados usam `repeat = GRAIN_PER_M`.
 */
function extrudeY(shape: THREE.Shape, height: number, bevel: number, bevelSegments = 3): THREE.BufferGeometry {
  const geometry = new THREE.ExtrudeGeometry(shape, {
    depth: height - 2 * bevel,
    bevelThickness: bevel,
    bevelSize: bevel * BEVEL_SIZE,
    bevelSegments,
    curveSegments: 10,
  })
  geometry.rotateX(-Math.PI / 2)
  geometry.translate(0, bevel, 0)
  return geometry
}

/** Sólido de revolução em torno de +y, a partir de pares [raio, altura]. */
function lathe(segments: number, profile: ReadonlyArray<readonly [number, number]>): THREE.BufferGeometry {
  const points = profile.map(([radius, y]) => new THREE.Vector2(radius, y))
  const geometry = new THREE.LatheGeometry(points, segments)
  geometry.computeVertexNormals()
  return geometry
}

/** Malha nomeada que recebe sombra e, salvo indicação contrária, também a projeta. */
function part(name: string, geometry: THREE.BufferGeometry, material: THREE.Material, castShadow = true): THREE.Mesh {
  const mesh = new THREE.Mesh(geometry, material)
  mesh.name = name
  mesh.castShadow = castShadow
  mesh.receiveShadow = true
  return mesh
}

// ─── Cabo: catenária, hélice e tubo ──────────────────────────────────────────────

/**
 * Catenária real entre duas âncoras. `sag` é a flecha (queda máxima abaixo da
 * reta) em metros; `k` controla o quanto o perfil parece corda pesada.
 */
function catenary(a: THREE.Vector3, b: THREE.Vector3, sag: number, samples: number, minY: number): THREE.Vector3[] {
  const k = 1.7
  const denom = 1 - Math.cosh(k)
  const points: THREE.Vector3[] = []
  for (let i = 0; i <= samples; i++) {
    const u = i / samples
    const shape = (Math.cosh(k * (2 * u - 1)) - Math.cosh(k)) / denom
    const p = a.clone().lerp(b, u)
    p.y = Math.max(minY, p.y - sag * shape)
    points.push(p)
  }
  return points
}

/**
 * Suaviza a polilinha (Laplaciano com pontas fixas): sem isso a catenária encontra
 * a espiral num cotovelo, e cabo de borracha não faz quina.
 */
function relax(points: readonly THREE.Vector3[], iterations: number, lambda: number): void {
  const mid = new THREE.Vector3()
  for (let it = 0; it < iterations; it++) {
    const snapshot = points.map((p) => p.clone())
    for (let i = 1; i < points.length - 1; i++) {
      mid.addVectors(at(snapshot, i - 1), at(snapshot, i + 1)).multiplyScalar(0.5)
      at(points, i).lerp(mid, lambda)
    }
  }
}

interface Frames {
  readonly normals: readonly THREE.Vector3[]
  readonly binormals: readonly THREE.Vector3[]
}

/**
 * Referenciais por transporte paralelo. Mais estáveis que Frenet em trechos
 * quase retos — sem isso a hélice do cabo dá um "flip" no meio da mesa.
 */
function parallelTransport(points: readonly THREE.Vector3[]): Frames {
  const tangents = points.map((_, i) => {
    const tangent = at(points, i + 1).clone().sub(at(points, i - 1))
    if (tangent.lengthSq() < 1e-12) tangent.set(0, 0, 1)
    return tangent.normalize()
  })

  const first = at(tangents, 0)
  const normal = new THREE.Vector3(0, 1, 0)
  if (Math.abs(first.dot(normal)) > 0.9) normal.set(1, 0, 0)

  const normals: THREE.Vector3[] = []
  const binormals: THREE.Vector3[] = []
  const rotation = new THREE.Quaternion()
  for (const [i, tangent] of tangents.entries()) {
    if (i > 0) normal.applyQuaternion(rotation.setFromUnitVectors(at(tangents, i - 1), tangent))
    // Reortogonaliza a cada amostra para não acumular deriva.
    normal.sub(tangent.clone().multiplyScalar(normal.dot(tangent))).normalize()
    normals.push(normal.clone())
    binormals.push(tangent.clone().cross(normal).normalize())
  }
  return { normals, binormals }
}

/** Tubo varrido ao longo de uma polilinha com referenciais dados. */
function sweepTube(
  points: readonly THREE.Vector3[],
  frames: Frames,
  radius: number,
  radialSegments: number,
): THREE.BufferGeometry {
  const positions: number[] = []
  const normals: number[] = []
  const uvs: number[] = []
  const indices: number[] = []
  const ringSize = radialSegments + 1
  const circumference = 2 * Math.PI * radius

  let arc = 0
  for (let i = 0; i < points.length; i++) {
    const centre = at(points, i)
    const normal = at(frames.normals, i)
    const binormal = at(frames.binormals, i)
    if (i > 0) arc += centre.distanceTo(at(points, i - 1))
    for (let j = 0; j < ringSize; j++) {
      const theta = (j / radialSegments) * Math.PI * 2
      const cos = Math.cos(theta)
      const sin = Math.sin(theta)
      const nx = normal.x * cos + binormal.x * sin
      const ny = normal.y * cos + binormal.y * sin
      const nz = normal.z * cos + binormal.z * sin
      positions.push(centre.x + nx * radius, centre.y + ny * radius, centre.z + nz * radius)
      normals.push(nx, ny, nz)
      uvs.push(arc / circumference, j / radialSegments)
    }
  }

  for (let i = 0; i < points.length - 1; i++) {
    for (let j = 0; j < radialSegments; j++) {
      const a = i * ringSize + j
      const b = a + ringSize
      indices.push(a, b, a + 1, b, b + 1, a + 1)
    }
  }

  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(positions), 3))
  geometry.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(normals), 3))
  geometry.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(uvs), 2))
  geometry.setIndex(indices)
  geometry.computeBoundingSphere()
  return geometry
}

/** Enrola a alma do cabo em hélice de raio `COIL_R` entre os índices dados (inclusive). */
function coilAroundSpine(spine: readonly THREE.Vector3[], frames: Frames, from: number, to: number): THREE.Vector3[] {
  const lengths = [0]
  for (let i = 1; i < spine.length; i++) {
    lengths.push(at(lengths, i - 1) + at(spine, i).distanceTo(at(spine, i - 1)))
  }
  const startLength = at(lengths, from)
  const coilLength = at(lengths, to) - startLength
  const turns = Math.max(1, Math.round(coilLength / COIL_PITCH))

  return spine.map((point, i) => {
    if (i < from || i > to || coilLength <= 0) return point.clone()
    const local = (at(lengths, i) - startLength) / coilLength
    // Rampa nas pontas: a espiral "nasce" e "morre" no cabo reto.
    const ramp = smoothstep(0, 0.07, local) * smoothstep(0, 0.07, 1 - local)
    const radius = COIL_R * ramp
    const angle = local * turns * Math.PI * 2
    return point
      .clone()
      .addScaledVector(at(frames.normals, i), Math.cos(angle) * radius)
      .addScaledVector(at(frames.binormals, i), Math.sin(angle) * radius)
  })
}

// ─── Materiais ───────────────────────────────────────────────────────────────────

type JoystickMaterials = ReturnType<typeof createMaterials>

function createMaterials(library: MaterialLibrary) {
  const graphite = library.caseGraphite()
  const rubber = library.rubber()
  return {
    // Preto de ABS de periférico: mais quente e menos "buraco" que o painel fosco. A SPEC §4
    // manda 0,55–0,72 no plástico de gabinete: abaixo disso a peça "acende" em ângulo
    // rasante sob a área de luz principal e vira cinza claro.
    shell: spreadWear(derive(graphite, { name: 'joy-shell', color: 0x232120, roughness: 0.66 }, GRAIN_PER_M), 5),
    deck: spreadWear(derive(graphite, { name: 'joy-deck', color: 0x1b1a19, roughness: 0.74 }, GRAIN_PER_M * 1.3), 6),
    // O poço é visto por dentro pela folga do botão — precisa das duas faces.
    well: derive(
      graphite,
      { name: 'joy-button-well', color: 0x0d0d0c, roughness: 0.85, side: THREE.DoubleSide },
      GRAIN_PER_M * 2,
    ),

    // Bola, botões e friso são ABS injetado, como as teclas. O vermelho dos botões e do
    // friso é o mesmo da tecla STOP (SPEC §3.2).
    ball: derive(library.keycap(0xbe3128), { name: 'joy-balltop', roughness: 0.4, envMapIntensity: 1.1 }, 4.2),
    button: derive(
      library.keycap(PALETTE.keycapStop),
      { name: 'joy-button', roughness: 0.38, envMapIntensity: 1.1 },
      1.6,
    ),
    stripe: derive(library.keycap(PALETTE.keycapStop), { name: 'joy-stripe', roughness: 0.44 }, 60),

    // É o sheen que faz as nervuras aparecerem em vez de virarem uma mancha escura.
    boot: derive(
      rubber,
      {
        name: 'joy-gaiter', color: 0x1a1817, roughness: 0.84, side: THREE.DoubleSide,
        sheen: 0.5, sheenRoughness: 0.55, sheenColor: 0x4a4440,
      },
      26,
    ),
    // Borracha macia translúcida: um resto de sheen dá o aspecto de PVC.
    cup: derive(
      rubber,
      {
        name: 'joy-suction-cup', color: 0x1a1917, roughness: 0.86, side: THREE.DoubleSide,
        sheen: 0.35, sheenRoughness: 0.7, sheenColor: 0x3a3430,
      },
      40,
    ),
    cable: derive(rubber, { name: 'joy-cable', color: 0x151413, roughness: 0.58, envMapIntensity: 1.2 }, 1),

    // Haste: aço acetinado escurecido, não cromo de vitrine.
    shaft: library.metal(0x55585b, 0.52),
    plugShell: derive(graphite, { name: 'joy-plug', color: 0x1c1b1a, roughness: 0.6 }, GRAIN_PER_M * 3),
  }
}

// ─── Módulo ──────────────────────────────────────────────────────────────────────

type ButtonId = 'a' | 'b'

interface ButtonRig {
  readonly mesh: THREE.Mesh
  readonly spring: Spring
  pressed: boolean
}

export class Joystick implements SceneModule {
  readonly name = 'Joystick'

  private stickPivot: THREE.Object3D | null = null
  /** Sanfona e suas posições de repouso, de onde parte toda deformação. */
  private gaiter: { readonly geometry: THREE.BufferGeometry; readonly rest: Float32Array } | null = null
  private readonly buttons = new Map<ButtonId, ButtonRig>()

  /** Alvo e estado suavizado da deflexão, ambos em [-1, 1]. */
  private targetX = 0
  private targetY = 0
  private readonly tiltX: Spring = { value: 0, velocity: 0 }
  private readonly tiltY: Spring = { value: 0, velocity: 0 }
  /** Última deflexão aplicada à malha — evita redeformar a sanfona parada. */
  private appliedX = Number.NaN
  private appliedY = Number.NaN

  /** Para levantar `shadowMap.needsUpdate` nos quadros em que o manche se move. */
  private renderer: THREE.WebGLRenderer | null = null

  // ── API pública ────────────────────────────────────────────────────────────────

  /**
   * Deflete o manche. `x` positivo = direita, `y` positivo = para frente
   * (para longe do jogador, −z local). Vetores maiores que 1 são normalizados,
   * como um gate octogonal real. O movimento é amortecido por mola.
   */
  setDirection(x: number, y: number): void {
    const cx = clamp(x, -1, 1)
    const cy = clamp(y, -1, 1)
    const length = Math.max(1, Math.hypot(cx, cy))
    this.targetX = cx / length
    this.targetY = cy / length
  }

  /** Pressiona/solta um botão de disparo. O curso é animado. */
  setButton(id: ButtonId, pressed: boolean): void {
    const rig = this.buttons.get(id)
    if (rig) rig.pressed = pressed
  }

  // ── Construção ─────────────────────────────────────────────────────────────────

  async build({ materials, renderer }: ModuleContext): Promise<THREE.Group> {
    this.renderer = renderer

    const group = new THREE.Group()
    group.name = 'joystick'
    // É por aqui que a camada de interação encontra o joystick.
    group.userData = { joystick: this }
    group.position.copy(POSITION)
    group.rotation.y = ROTATION_Y

    const mats = createMaterials(materials)
    group.add(
      this.buildBody(mats),
      this.buildDeck(mats),
      this.buildAccentStripe(mats),
      await this.buildDeckDecal(),
      this.buildButtonWells(mats),
      this.buildButton('a', mats),
      this.buildButton('b', mats),
      this.buildSuctionCups(mats),
      this.buildGaiter(mats),
      this.buildStick(mats),
    )

    // O cabo é montado em coordenadas de mundo e depende da pose do grupo.
    group.updateMatrixWorld(true)
    group.add(this.buildCable(group, mats))

    this.applyDeflection()
    return group
  }

  update(dt: number): boolean {
    // Sem curto-circuito: cada mola precisa da chance de fazer o snap de repouso.
    const xAtRest = settleSpring(this.tiltX, this.targetX)
    const yAtRest = settleSpring(this.tiltY, this.targetY)
    let busy = !(xAtRest && yAtRest)
    if (busy) {
      stepSpring(this.tiltX, this.targetX, 26, 0.72, dt)
      stepSpring(this.tiltY, this.targetY, 26, 0.72, dt)
      this.applyDeflection()
    }

    for (const rig of this.buttons.values()) {
      const target = rig.pressed ? 1 : 0
      if (settleSpring(rig.spring, target)) continue
      busy = true
      stepSpring(rig.spring, target, 62, 1, dt)
      rig.mesh.position.y = BUTTON_REST_Y - clamp(rig.spring.value, -0.2, 1.15) * BUTTON_TRAVEL
    }

    // Manche e sanfona projetam sombra: quadros com movimento redesenham o atlas
    // congelado (contrato em types.ts).
    if (busy && this.renderer !== null) this.renderer.shadowMap.needsUpdate = true
    return busy
  }

  // ── Peças ──────────────────────────────────────────────────────────────────────

  /**
   * Casco com uma **abertura real** no topo. O bevel do extrude arredonda também
   * a boca do rebaixo: é esse lábio que gera a linha de sombra do painel.
   */
  private buildBody(mats: JoystickMaterials): THREE.Group {
    const holder = new THREE.Group()
    holder.name = 'joystick-casco'

    const bodyShape = roundedRectForBevel(BASE_W, BASE_D, BASE_CORNER_R, BASE_BEVEL)
    const opening = roundedRectShape(OPENING_W, OPENING_D, BASE_CORNER_R - DECK_INSET - 0.0008)
    bodyShape.holes.push(new THREE.Path(opening.getPoints(56)))
    const body = part('joystick-corpo', extrudeY(bodyShape, BASE_TOP - BASE_BOTTOM, BASE_BEVEL), mats.shell)
    body.position.y = BASE_BOTTOM

    // Meia-carcaça inferior, fechando a abertura por baixo sem projetar sombra.
    const floorShape = roundedRectForBevel(PLATE_W, PLATE_D, 0.008, 0.0006)
    const floor = part('joystick-fundo', extrudeY(floorShape, 0.0018, 0.0006, 1), mats.deck, false)
    floor.position.y = BASE_BOTTOM

    holder.add(body, floor)
    return holder
  }

  /** Painel rebaixado, com os dois furos dos botões realmente vazados. */
  private buildDeck(mats: JoystickMaterials): THREE.Mesh {
    const shape = roundedRectForBevel(PLATE_W, PLATE_D, BASE_CORNER_R - DECK_INSET, 0.0008)
    for (const x of [-BUTTON_X, BUTTON_X]) {
      shape.holes.push(new THREE.Path().absarc(x, -BUTTON_Z, BUTTON_HOLE_R, 0, Math.PI * 2, true))
    }
    const deck = part('joystick-painel', extrudeY(shape, DECK_THICK, 0.0008, 2), mats.deck)
    deck.position.y = DECK_TOP - DECK_THICK
    return deck
  }

  private buildAccentStripe(mats: JoystickMaterials): THREE.Mesh {
    const geometry = new THREE.ExtrudeGeometry(roundedRectForBevel(0.092, 0.0092, 0.004, 0.00035), {
      depth: 0.0013,
      bevelThickness: 0.00035,
      bevelSize: 0.00035 * BEVEL_SIZE,
      bevelSegments: 2,
      curveSegments: 6,
    })
    const stripe = part('joystick-friso', geometry, mats.stripe, false)
    // Face frontal do casco em z = BASE_D/2; a plaqueta fica 1,1 mm saliente.
    stripe.position.set(0, 0.0205, BASE_D / 2 - 0.0004)
    return stripe
  }

  /** Serigrafia do painel: `A`, `B` e o dizer `JOYSTICK`, já com desgaste. */
  private async buildDeckDecal(): Promise<THREE.Mesh> {
    const width = 512
    const height = 640
    const toX = (x: number): number => (x / DECAL_W + 0.5) * width
    const toY = (z: number): number => (z / DECAL_D + 0.5) * height

    const decal = await silkscreenDecal(
      (ctx) => {
        ctx.textAlign = 'center'
        ctx.textBaseline = 'middle'
        ctx.font = '700 27px "Helvetica Neue", Helvetica, Arial, sans-serif'
        ctx.fillText('A', toX(-BUTTON_X), toY(BUTTON_Z + 0.0175))
        ctx.fillText('B', toX(BUTTON_X), toY(BUTTON_Z + 0.0175))

        // Dizer discreto atrás da sanfona, para não disputar com os botões.
        ctx.font = '600 12px "Helvetica Neue", Helvetica, Arial, sans-serif'
        ctx.textAlign = 'left'
        const tracking = 5
        const glyphs = [...'JOYSTICK'].map((char) => ({ char, advance: ctx.measureText(char).width }))
        const total = glyphs.reduce((sum, { advance }) => sum + advance, 0) + tracking * (glyphs.length - 1)
        let cursor = toX(0) - total / 2
        for (const { char, advance } of glyphs) {
          ctx.fillText(char, cursor, toY(-0.066))
          cursor += advance + tracking
        }
      },
      // Tinta creme e bem gasta: pad print de 1985 não é branco de escritório.
      { width, height, ink: '#DCD7CB', wear: 0.44, relief: 2.4 },
    )
    const material = new THREE.MeshPhysicalMaterial({
      name: 'joy-silkscreen',
      ...decal,
      normalScale: new THREE.Vector2(0.6, 0.6),
      roughness: 0.175,
      transparent: true,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
    })
    const geometry = new THREE.PlaneGeometry(DECAL_W, DECAL_D).rotateX(-Math.PI / 2)
    const silkscreen = part('joystick-serigrafia', geometry, material, false)
    silkscreen.position.y = DECK_TOP + 0.00012
    silkscreen.renderOrder = 1
    return silkscreen
  }

  /**
   * Poço de cada botão: parede cônica com fundo, aberta só em cima. É o que se
   * vê pela folga de 1,2 mm entre a capa do botão e o furo do painel.
   */
  private buildButtonWells(mats: JoystickMaterials): THREE.InstancedMesh {
    const r = BUTTON_HOLE_R
    const depth = 0.0105
    const geometry = lathe(28, [
      [0, -depth],
      [r * 0.88, -depth],
      [r * 0.93, -depth + 0.0022],
      [r * 0.985, -0.0018],
      [r, 0],
    ])
    const wells = new THREE.InstancedMesh(geometry, mats.well, 2)
    wells.name = 'joystick-pocos'
    wells.receiveShadow = true
    for (const [i, x] of [-BUTTON_X, BUTTON_X].entries()) {
      wells.setMatrixAt(i, new THREE.Matrix4().makeTranslation(x, DECK_TOP, BUTTON_Z))
    }
    return wells
  }

  private buildButton(id: ButtonId, mats: JoystickMaterials): THREE.Group {
    const holder = new THREE.Group()
    holder.name = `joystick-botao-${id}`

    // Perfil de botão de arcade: saia reta, topo abaulado.
    const r = BUTTON_R
    const geometry = lathe(32, [
      [0, -BUTTON_H],
      [r, -BUTTON_H],
      [r, -0.0012],
      [r * 0.985, -0.0002],
      [r * 0.93, 0.0009],
      [r * 0.8, 0.0019],
      [r * 0.58, 0.0026],
      [r * 0.3, 0.003],
      [0, 0.0031],
    ])
    const mesh = part(`joystick-botao-${id}-capa`, geometry, mats.button)
    mesh.position.set(id === 'a' ? -BUTTON_X : BUTTON_X, BUTTON_REST_Y, BUTTON_Z)
    mesh.userData = {
      partId: id === 'a' ? 'joystick-button-a' : 'joystick-button-b',
      label: id === 'a' ? 'Botão de disparo A' : 'Botão de disparo B',
      cursor: 'pointer',
    } satisfies InteractiveUserData

    this.buttons.set(id, { mesh, spring: { value: 0, velocity: 0 }, pressed: false })
    holder.add(mesh)
    return holder
  }

  /** Quatro ventosas de borracha macia: ⌀21 mm, pé estreito e saia flangeada. */
  private buildSuctionCups(mats: JoystickMaterials): THREE.InstancedMesh {
    const r = 0.0105
    const h = BASE_BOTTOM
    const geometry = lathe(26, [
      [0, h],
      [r * 0.25, h],
      [r * 0.26, h * 0.66],
      [r * 0.32, h * 0.5],
      [r * 0.48, h * 0.34],
      [r * 0.7, h * 0.19],
      [r * 0.9, h * 0.075],
      [r, h * 0.015],
      [r * 0.985, 0],
      [r * 0.86, h * 0.075],
      [r * 0.62, h * 0.22],
      [r * 0.38, h * 0.42],
      [r * 0.2, h * 0.6],
      [0, h * 0.68],
    ])
    const cups = new THREE.InstancedMesh(geometry, mats.cup, 4)
    cups.name = 'joystick-ventosas'
    cups.castShadow = true
    cups.receiveShadow = true
    const dx = BASE_W / 2 - 0.021
    const dz = BASE_D / 2 - 0.024
    const spots = [[-dx, -dz], [dx, -dz], [-dx, dz], [dx, dz]] as const
    for (const [i, [x, z]] of spots.entries()) {
      cups.setMatrixAt(i, new THREE.Matrix4().makeTranslation(x, 0, z))
    }
    return cups
  }

  /**
   * Sanfona de borracha. Fica *fora* do pivô: a malha é deformada à mão para
   * que a base continue colada ao painel e o topo acompanhe exatamente a haste.
   */
  private buildGaiter(mats: JoystickMaterials): THREE.Mesh {
    // Quatro nervuras de crista *arredondada*, por seno: crista em aresta viva
    // lê como arruelas empilhadas, não como borracha sanfonada.
    const profile: Array<[number, number]> = [
      [0.0192, 0],
      [0.019, 0.0022],
    ]
    const RIBS = 4
    const STEPS = 40
    for (let i = 0; i <= STEPS; i++) {
      const t = i / STEPS
      const y = 0.0032 + t * (GAITER_H - 0.0032)
      // Cone de base: a sanfona afina rápido perto do topo.
      const cone = 0.0175 - 0.0127 * Math.pow(t, 0.82)
      // Ondulação com amplitude decrescente; começa num vale para casar o flange.
      const amp = 0.0026 * (1 - 0.72 * t)
      const r = cone + amp * Math.sin(RIBS * 2 * Math.PI * t - Math.PI / 2)
      profile.push([Math.max(0.0048, r), y])
    }
    // Boca justa na haste (⌀ 9,6 mm contra ⌀ ~10,0 mm dela): não abre fresta.
    profile.push([0.0048, GAITER_H])
    const geometry = lathe(32, profile)
    this.gaiter = { geometry, rest: Float32Array.from(geometry.getAttribute('position').array) }

    const gaiter = part('joystick-sanfona', geometry, mats.boot)
    gaiter.position.set(0, DECK_TOP, STICK_Z)
    // A malha muda a cada quadro, o que deixaria a esfera de contorno desatualizada.
    // É uma peça pequena: melhor dispensar o culling do que recomputar a esfera.
    gaiter.frustumCulled = false
    return gaiter
  }

  /** Haste + colar + bola. Tudo pendurado no pivô, que fica dentro da base. */
  private buildStick(mats: JoystickMaterials): THREE.Object3D {
    const pivot = new THREE.Object3D()
    pivot.name = 'joystick-pivo'
    pivot.position.set(0, PIVOT_Y, STICK_Z)
    this.stickPivot = pivot

    const shaft = part('joystick-haste', new THREE.CylinderGeometry(0.0047, 0.0059, SHAFT_LEN, 18), mats.shaft)
    shaft.position.y = SHAFT_LEN / 2

    // Colar + bola dividem o mesmo ABS vermelho e giram juntos no pivô; a origem
    // da malha fica no centro da bola (posição lida para mirar o arrasto do manche).
    const ballY = SHAFT_LEN + BALL_R * 0.86
    const collarGeo = new THREE.CylinderGeometry(0.0082, 0.0068, 0.0055, 24).translate(0, SHAFT_LEN - 0.0022 - ballY, 0)
    const ballGeo = new THREE.SphereGeometry(BALL_R, 34, 24).scale(1, 0.96, 1)
    const ball = part('joystick-bola', mergeGeometries([ballGeo, collarGeo]), mats.ball)
    ballGeo.dispose()
    collarGeo.dispose()
    ball.position.y = ballY
    ball.userData = {
      partId: 'joystick-stick',
      label: 'Manche — arraste para inclinar',
      cursor: 'grab',
    } satisfies InteractiveUserData

    pivot.add(shaft, ball)
    return pivot
  }

  /** Passa-cabo de borracha na traseira da base, pronto para fundir com o do plugue. */
  private strainReliefGeometry(): THREE.BufferGeometry {
    return lathe(20, [
      [0.0038, 0],
      [0.007, 0],
      [0.0071, 0.0035],
      [0.0058, 0.0055],
      [0.0057, 0.0085],
      [0.0046, 0.0105],
      [0.0045, 0.013],
      [0.0036, 0.0145],
      [0.0034, 0.0155],
      [0.0022, 0.0155],
    ])
      // Eixo do lathe (+y) apontado para −z: o cabo sai pela traseira.
      .rotateX(-Math.PI / 2)
      .translate(CABLE_EXIT.x, CABLE_EXIT.y, CABLE_EXIT.z)
  }

  /**
   * Cabo: sai da traseira, cai em catenária até a mesa, vira espiral por
   * ~10 cm e termina num plugue DE-9 deitado, apontando para a lateral da
   * unidade principal. Montado em coordenadas de mundo e convertido para o
   * espaço do grupo, para que girar o joystick não torça o cabo.
   */
  private buildCable(group: THREE.Group, mats: JoystickMaterials): THREE.Group {
    const holder = new THREE.Group()
    holder.name = 'joystick-cabo'

    // 1) Queda em catenária, da ponta do passa-cabo traseiro até tocar a mesa.
    const start = group.localToWorld(CABLE_EXIT.clone().add(new THREE.Vector3(0, 0, -0.0157)))
    const deskTouch = new THREE.Vector3(0.296, CABLE_R + 0.0012, -0.096)
    const drop = catenary(start, deskTouch, 0.009, 34, CABLE_R + 0.0009)

    // 2) Alma do trecho espiralado, deitada sobre a mesa (altura = raio da espiral).
    //    São ~26 voltas: com menos de 20 amostras em cada, a hélice faceta sob luz rasante.
    const coilY = COIL_R + CABLE_R + 0.0004
    const coilSpine = new THREE.CatmullRomCurve3([
      deskTouch,
      new THREE.Vector3(0.2935, coilY * 0.7, -0.114),
      new THREE.Vector3(0.2905, coilY, -0.136),
      new THREE.Vector3(0.2785, coilY, -0.178),
      new THREE.Vector3(0.2685, coilY, -0.212),
      new THREE.Vector3(0.2625, coilY * 0.8, -0.23),
    ]).getSpacedPoints(600)

    // 3) Rabicho até o plugue, de novo rente à mesa. O plugue fica à direita da
    //    unidade principal (x ≥ 0,25, contra a borda dela em x = 0,20), longe o
    //    bastante para nunca invadir a geometria de outro módulo.
    const plugTail = new THREE.Vector3(0.2515, 0.0076, -0.1905)
    const tail = new THREE.CatmullRomCurve3([
      at(coilSpine, coilSpine.length - 1),
      new THREE.Vector3(0.2565, CABLE_R + 0.001, -0.2355),
      new THREE.Vector3(0.2545, CABLE_R + 0.0016, -0.2155),
      plugTail,
    ]).getSpacedPoints(56)

    const spine = [...drop, ...coilSpine.slice(1), ...tail.slice(1)]
    relax(spine, 14, 0.4)

    // A volta de baixo fica COIL_R + CABLE_R sob a alma. Onde a alma ainda sobe da
    // mesa (controles em `coilY * 0.7` e `coilY * 0.8`), ela furava o tampo: medido
    // na malha servida, −3,5 mm contra −0,25 mm. Por isso a espiral só existe onde a
    // alma está alta o bastante, o que segue valendo se os controles mudarem.
    let coilFrom = drop.length + 10
    let coilTo = drop.length + coilSpine.length - 14
    while (coilFrom < coilTo && at(spine, coilFrom).y < coilY - 1e-6) coilFrom++
    while (coilTo > coilFrom && at(spine, coilTo).y < coilY - 1e-6) coilTo--
    const coiled = coilAroundSpine(spine, parallelTransport(spine), coilFrom, coilTo)

    // Do mundo para o espaço do grupo. Ele só translada e gira em Y, então a
    // rotação inversa basta para os referenciais.
    const frames = parallelTransport(coiled)
    const inverse = group.quaternion.clone().invert()
    for (const direction of [...frames.normals, ...frames.binormals]) direction.applyQuaternion(inverse)
    for (const point of coiled) group.worldToLocal(point)

    const cable = part('joystick-cabo-malha', sweepTube(coiled, frames, CABLE_R, 7), mats.cable)
    cable.frustumCulled = false
    const localTail = group.worldToLocal(plugTail)
    const { plug, plugRelief } = this.buildPlug(mats, localTail)
    const baseRelief = this.strainReliefGeometry()
    const reliefs = part('joystick-passa-cabos', mergeGeometries([baseRelief, plugRelief]), mats.boot)
    baseRelief.dispose()
    plugRelief.dispose()
    holder.add(cable, plug, reliefs)
    return holder
  }

  /**
   * Plugue DE-9 deitado na mesa, bico voltado para a lateral da unidade
   * principal. A origem do grupo é a **ponta do passa-cabo**, exatamente onde o
   * tubo do cabo termina; o corpo cresce para −x (rumo à máquina).
   */
  private buildPlug(
    mats: JoystickMaterials,
    tail: THREE.Vector3,
  ): { readonly plug: THREE.Group; readonly plugRelief: THREE.BufferGeometry } {
    const plug = new THREE.Group()
    plug.name = 'joystick-plugue'
    plug.position.copy(tail)
    // Cancela o giro do grupo: o plugue aponta para −x no mundo.
    plug.rotation.y = -ROTATION_Y

    // `rotateY(+90°)` leva a extrusão de +z para +x e a largura da shape para z.
    const bodyGeometry = new THREE.ExtrudeGeometry(roundedRectForBevel(0.0215, 0.0138, 0.0028, 0.0012), {
      depth: 0.026,
      bevelThickness: 0.0012,
      bevelSize: 0.0011,
      bevelSegments: 2,
      curveSegments: 6,
    })
    bodyGeometry.rotateY(Math.PI / 2)
    const body = part('joystick-plugue-corpo', bodyGeometry, mats.plugShell)
    body.position.x = -0.0365

    // Capa metálica trapezoidal (o "D" do DE-9), no bico.
    const dShape = new THREE.Shape()
    dShape.moveTo(-0.0086, -0.0042)
    dShape.lineTo(0.0086, -0.0042)
    dShape.lineTo(0.0072, 0.0042)
    dShape.lineTo(-0.0072, 0.0042)
    dShape.closePath()
    const shroudGeometry = new THREE.ExtrudeGeometry(dShape, {
      depth: 0.0074,
      bevelThickness: 0.0005,
      bevelSize: 0.0005,
      bevelSegments: 1,
      curveSegments: 1,
    })
    shroudGeometry.rotateY(Math.PI / 2)
    const shroud = part('joystick-plugue-capa', shroudGeometry, mats.shaft)
    shroud.position.x = -0.0437

    // Passa-cabo traseiro transformado para o espaço do grupo, fundido com o da base.
    const reliefGeometry = lathe(18, [
      [0.0062, 0],
      [0.006, 0.004],
      [0.0045, 0.0074],
      [0.0034, 0.0101],
      [0.0022, 0.0105],
    ])
      .rotateZ(-Math.PI / 2)
      .translate(-0.0105, 0, 0)
      .rotateY(-ROTATION_Y)
      .translate(tail.x, tail.y, tail.z)

    plug.add(body, shroud)
    return { plug, plugRelief: reliefGeometry }
  }

  // ── Deflexão ───────────────────────────────────────────────────────────────────

  /**
   * Aplica a deflexão corrente: gira o pivô e redeforma a sanfona. A base da
   * sanfona fica presa ao painel, o topo acompanha a haste (s(1) = 1) e o lado
   * comprimido incha, como borracha sanfonada de verdade.
   */
  private applyDeflection(): void {
    const x = this.tiltX.value
    const y = this.tiltY.value
    if (Math.abs(x - this.appliedX) < 1e-5 && Math.abs(y - this.appliedY) < 1e-5) return
    this.appliedX = x
    this.appliedY = y

    const magnitude = Math.min(1, Math.hypot(x, y))
    const angle = magnitude * MAX_TILT

    // Direção horizontal da inclinação: +y do input empurra o manche para −z.
    const dirX = magnitude > 1e-6 ? x / magnitude : 0
    const dirZ = magnitude > 1e-6 ? -y / magnitude : 0
    const axis = deflectionAxis.set(dirZ, 0, -dirX)
    if (axis.lengthSq() < 1e-12) axis.set(1, 0, 0)
    else axis.normalize()

    this.stickPivot?.quaternion.setFromAxisAngle(axis, angle)

    if (this.gaiter === null) return
    const { geometry, rest } = this.gaiter
    const position = geometry.getAttribute('position')
    // Pivô em coordenadas da sanfona: ela nasce no painel, o pivô está abaixo.
    const pivotY = PIVOT_Y - DECK_TOP

    for (let i = 0; i < position.count; i++) {
      const { x: rx, y: ry, z: rz } = deflectionPoint.fromArray(rest, i * 3)
      const t = clamp(ry / GAITER_H, 0, 1)
      // s(1) = 1 garante que o topo gire exatamente como a haste.
      const s = Math.pow(t, 1.4)

      // O lado comprimido (para onde o manche pende) dobra a sanfona para fora.
      let bulge = 1
      const radius = Math.hypot(rx, rz)
      if (radius > 1e-6 && magnitude > 1e-4) {
        const side = (rx * dirX + rz * dirZ) / radius
        bulge = 1 + 0.28 * Math.sin(Math.PI * t) * magnitude * side
      }

      deflectionQuaternion.setFromAxisAngle(axis, angle * s)
      deflectionPoint.set(rx * bulge, ry - pivotY, rz * bulge).applyQuaternion(deflectionQuaternion)
      position.setXYZ(i, deflectionPoint.x, deflectionPoint.y + pivotY, deflectionPoint.z)
    }
    position.needsUpdate = true
    geometry.computeVertexNormals()
  }
}

/** Instância única registrada pelo `main.ts`. */
export const joystick = new Joystick()
