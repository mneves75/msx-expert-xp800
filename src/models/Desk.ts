/**
 * Mesa / palco — o "vazio de estúdio" onde a máquina flutua.
 *
 * SPEC §6: não é uma sala, é um set fotográfico. Existe exatamente uma superfície,
 * em `y = 0`, e nada mais: sem paredes, sem adereços, sem horizonte. Ela precisa
 * fazer três coisas ao mesmo tempo, sem nunca competir com o objeto:
 *
 *  1. **Receber a sombra de contato** — a projetada pela chave, o SSAO do
 *     pós-processamento e, principalmente, um termo analítico de oclusão calculado
 *     contra a pegada real de cada objeto apoiado nela. É esse último que faz o
 *     conjunto *tocar* a mesa em vez de pairar sobre ela.
 *  2. **Ter presença de material** — um grão fino e fosco que só aparece quando a
 *     luz de recorte passa rasante. Sem isso o chão vira um plano morto.
 *  3. **Devolver um reflexo planar suave**, nítido junto ao objeto e desfocado com
 *     a distância — como a bancada preta da foto `reference/raw/Expert_Extras.jpg`.
 *
 * O reflexo é planar de verdade (câmera espelhada renderizando num alvo próprio, o
 * `Reflector` do three), não um truque de espaço de tela: um SSR perderia justamente o
 * que interessa, a parte do objeto que fica fora do quadro. O desfoque por distância sai
 * da cadeia de mipmaps do alvo. A distância ao apoio mais próximo aproxima o caminho
 * do reflexo sem precisar de uma textura de profundidade para o espelho.
 *
 * O desvanecimento radial é feito no fragmento, misturando a cor final com a cor do
 * vazio *antes* do tone mapping. Assim o disco não tem borda: ele simplesmente deixa
 * de existir. Um `alphaMap` traria ordenação de transparência e estragaria a
 * profundidade que o DoF e o SSAO consomem — por isso a malha continua opaca.
 */

import * as THREE from 'three'
import { Reflector } from 'three/addons/objects/Reflector.js'

import { eachRow } from '../core/cooperative'
import { VOID_GRADIENT_GLSL, voidUniforms } from '../core/Lighting'
import type { ModuleContext, SceneModule } from '../core/types'
import { addValueNoise, dataTexture, makeField } from '../textures/procedural'

/**
 * Intensidade do reflexo, sobre o termo de Fresnel. 1.05 punha a bancada em primeiro plano
 * acima do produto em brilho: o espelho é um detalhe de material, não um segundo assunto.
 */
const MIRROR_STRENGTH = 0.28
/**
 * Segundos entre dois reflexos. O espelho é escuro e desfocado, então 30 Hz é indistinguível
 * de 60 Hz e devolve metade do custo. A matriz de textura só muda junto com o alvo, portanto
 * o reflexo atrasado continua ancorado no mundo em vez de escorregar.
 */
const MIRROR_PERIOD = 2 / 60
/** Quantas pegadas o shader considera. */
const CONTACT_MAX = 8
/** Lado do mapa de grão, em texels. Potência de dois: as coordenadas dão a volta por máscara. */
const GRAIN_SIZE = 1024

// ---------------------------------------------------------------------------
// Shader — injeções no MeshPhysicalMaterial
// ---------------------------------------------------------------------------

const VERTEX_DECLARATIONS = /* glsl */ `
uniform mat4 uDeskReflectMatrix;
varying vec3 vDeskWorld;
varying vec4 vDeskReflect;
`

const VERTEX_BODY = /* glsl */ `
vDeskWorld = ( modelMatrix * vec4( transformed, 1.0 ) ).xyz;
vDeskReflect = uDeskReflectMatrix * vec4( transformed, 1.0 );
`

const FRAGMENT_DECLARATIONS = /* glsl */ `
uniform sampler2D uDeskReflectMap;
uniform float uDeskReflectStrength;
uniform vec4 uContactRect[ ${CONTACT_MAX} ];
uniform vec2 uContactTurn[ ${CONTACT_MAX} ];
uniform int uContactCount;
varying vec3 vDeskWorld;
varying vec4 vDeskReflect;

${VOID_GRADIENT_GLSL}

float deskHash( vec2 p ) {
  return fract( sin( dot( p, vec2( 127.1, 311.7 ) ) ) * 43758.5453123 );
}

float deskNoise( vec2 p ) {
  vec2 i = floor( p );
  vec2 f = fract( p );
  vec2 u = f * f * ( 3.0 - 2.0 * f );
  float a = deskHash( i );
  float b = deskHash( i + vec2( 1.0, 0.0 ) );
  float c = deskHash( i + vec2( 0.0, 1.0 ) );
  float d = deskHash( i + vec2( 1.0, 1.0 ) );
  return mix( mix( a, b, u.x ), mix( c, d, u.x ), u.y );
}

/**
 * Sombra de contato: oclusão de ambiente analítica contra a pegada real de cada objeto
 * apoiado na mesa (retângulos lidos da cena em tempo de execução, não valores fixos).
 *
 * É este termo, e não o mapa de sombras, que faz um objeto "tocar" a mesa. Uma sombra
 * projetada por uma fonte de 1.2 m tem penumbra larga por definição; o que o olho
 * procura é o núcleo escuro nos últimos milímetros antes do contato, onde nenhuma luz
 * ambiente consegue entrar. Sem ele tudo levita, por melhor que seja o resto.
 */
float deskContactDistance( vec2 p ) {
  // A um metro a sombra já sumiu e o reflexo chegou ao último nível de desfoque.
  float nearestSq = 1.0;
  for ( int i = 0; i < uContactCount; i ++ ) {
    vec2 turn = uContactTurn[ i ];
    vec2 q = vec2( turn.x * p.x - turn.y * p.y, turn.y * p.x + turn.x * p.y );
    vec2 d = max( abs( q - uContactRect[ i ].xy ) - uContactRect[ i ].zw, vec2( 0.0 ) );
    nearestSq = min( nearestSq, dot( d, d ) );
  }
  return sqrt( nearestSq );
}
`

/**
 * Variação larga de rugosidade calculada a partir da posição no mundo, não da UV:
 * é o que dá manchas de polimento e poeira sem trazer junto a assinatura do
 * ladrilho. Toda estrutura de baixa frequência que vem de textura repetida vira
 * xadrez no rasante — este é o motivo de ela ser analítica aqui.
 */
const ROUGHNESS_BODY = /* glsl */ `
// RGB guarda a normal tangente. O alfa guarda a rugosidade do mesmo grão.
vec4 deskGrain = texture2D( normalMap, vNormalMapUv );
roughnessFactor *= deskGrain.a;
float deskMottle =
  deskNoise( vDeskWorld.xz * 1.7 ) * 0.62 +
  deskNoise( vDeskWorld.xz * 4.1 ) * 0.38 - 0.5;
roughnessFactor = clamp( roughnessFactor + deskMottle * 0.07, 0.08, 1.0 );

// Toksvig, na prática: quando um pixel cobre muitos texels do grão (distância ou
// ângulo rasante), a variância das normais deixa de ser relevo e vira rugosidade.
// Filtragem anisotrópica sozinha não resolve isso — ela suaviza a textura, mas a
// especular continua brilhando em cada crista sobrevivente, e o resultado é a franja
// serrilhada na borda da mesa.
float deskFlatten = smoothstep( 0.0006, 0.0042, length( fwidth( vDeskWorld.xz ) ) );
roughnessFactor = clamp( mix( roughnessFactor, 0.97, deskFlatten * 0.8 ), 0.08, 1.0 );
`

/** Achata a normal perturbada na mesma medida em que a rugosidade sobe. */
const NORMAL_BODY = /* glsl */ `
normal = normalize( mix( normal, nonPerturbedNormal, deskFlatten ) );
`

/**
 * Injetado imediatamente antes de `opaque_fragment`, ainda em espaço linear e
 * antes de qualquer tone mapping — é o único ponto em que somar o reflexo e
 * misturar o vazio dá o mesmo resultado com e sem a cadeia de pós-processamento.
 */
const FRAGMENT_BODY = /* glsl */ `
float deskRadius = length( vDeskWorld.xz );
// A mesa cai a 22 % do valor iluminado no contato e volta a 96 % em 33 mm.
float deskDistance = deskContactDistance( vDeskWorld.xz ) / 0.011;
float deskOcclusion = 0.78 * exp( -deskDistance );
outgoingLight *= ( 1.0 - deskOcclusion );

if ( uDeskReflectStrength > 0.0 && vDeskReflect.w > 0.0 ) {
  // O mesmo grão que espalha a especular também quebra o espelho, de leve: ~3 px em 1920.
  // Com 0.012 (quase 23 px) o reflexo claro do teclado se espalhava em fiapos de 1–2 px ao
  // longo de toda a linha de contato, uma "franja de pelo".
  vec2 deskUv = vDeskReflect.xy / vDeskReflect.w
    + ( deskGrain.xy - 0.5 ) * 0.0016;

  // A mancha cresce com a distância ao apoio e a rugosidade local. Cada mip dobra
  // a largura do filtro. O teto evita misturar o fundo inteiro no reflexo.
  float deskLod = min( log2( 1.0 + deskDistance * roughnessFactor ), 6.0 );
  vec3 deskMirror = textureLod( uDeskReflectMap, clamp( deskUv, vec2( 0.0 ), vec2( 1.0 ) ), deskLod ).rgb;

  // Fresnel com a normal geométrica (não a perturbada): mantém o reflexo estável.
  float deskCos = clamp( normalize( cameraPosition - vDeskWorld ).y, 0.0, 1.0 );
  // F90 bem abaixo de 1: uma bancada de estúdio não vira espelho no rasante. Com o
  // valor antigo (0.545) a mesa em primeiro plano virava a região mais clara do
  // quadro — mais clara que o próprio produto, que é uma inversão de hierarquia.
  float deskFresnel = 0.03 + 0.24 * pow( 1.0 - deskCos, 4.0 );

  // O núcleo da sombra de contato também apaga o espelho: nenhuma luz chega ali.
  outgoingLight += deskMirror * ( uDeskReflectStrength * deskFresnel * ( 1.0 - deskOcclusion * 0.85 ) );
}

// O vazio é a MESMA função usada pela cúpula do fundo, avaliada no mesmo raio de
// visão — então a borda do disco não existe: a mesa vira fundo sem costura.
float deskFade = pow( 1.0 - smoothstep( 0.5, 2.1, deskRadius ), 1.6 );
outgoingLight = mix( msxVoidRadiance( vDeskWorld - cameraPosition ), outgoingLight, deskFade );
`

// ---------------------------------------------------------------------------
// Grão
// ---------------------------------------------------------------------------

/**
 * Só oitavas curtas (16, 8 e 4 px). O grão do gabinete tem estrutura de baixa frequência; num
 * plano visto em ângulo rasante ela repete e o chão vira xadrez. Ruído de alta frequência não
 * tem "desenho" para o olho reconhecer.
 */
async function grainMap(anisotropy: number): Promise<THREE.DataTexture> {
  // Semente fixa: a mesa é idêntica em toda máquina e em todo reload.
  let state = 0x5c9d
  const random = (): number => {
    state = (state * 1664525 + 1013904223) | 0
    return ((state >>> 8) & 0xffffff) / 0x1000000
  }
  const field = makeField(GRAIN_SIZE)
  for (const [cells, weight] of [[64, 0.5], [128, 0.32], [256, 0.18]] as const) {
    await addValueNoise(field, cells, weight, random)
  }
  const height = field.data
  const wrap = GRAIN_SIZE - 1
  const at = (x: number, y: number): number => height[(y & wrap) * GRAIN_SIZE + (x & wrap)]!

  const grain = new Uint8Array(height.length * 4)
  // Sobel sobre o campo de altura: relevo coerente, um único height field.
  const relief = 5.5
  await eachRow(GRAIN_SIZE, (y) => {
    for (let x = 0; x < GRAIN_SIZE; x++) {
      const dx =
        at(x + 1, y - 1) + 2 * at(x + 1, y) + at(x + 1, y + 1) -
        (at(x - 1, y - 1) + 2 * at(x - 1, y) + at(x - 1, y + 1))
      const dy =
        at(x - 1, y + 1) + 2 * at(x, y + 1) + at(x + 1, y + 1) -
        (at(x - 1, y - 1) + 2 * at(x, y - 1) + at(x + 1, y - 1))
      const nx = -dx * relief
      const ny = -dy * relief
      const inv = 1 / Math.sqrt(nx * nx + ny * ny + 1)
      const i = (y * GRAIN_SIZE + x) * 4
      grain[i] = Math.round((nx * inv * 0.5 + 0.5) * 255)
      grain[i + 1] = Math.round((ny * inv * 0.5 + 0.5) * 255)
      grain[i + 2] = Math.round((inv * 0.5 + 0.5) * 255)
      // Rugosidade acompanha o micro-relevo: vale polido, crista áspera.
      grain[i + 3] = Math.round((0.9 + 0.1 * at(x, y)) * 255)
    }
  })
  const map = dataTexture(grain, field)
  map.anisotropy = anisotropy
  // Sobre o disco inteiro: 6 cm por ladrilho, grão de 1 mm. Com 16 cm ele lia como couro.
  map.repeat.set(106, 106)
  return map
}

// ---------------------------------------------------------------------------
// Módulo
// ---------------------------------------------------------------------------

class StudioDesk implements SceneModule {
  readonly name = 'Desk'

  private readonly uniforms = {
    uDeskReflectMatrix: { value: new THREE.Matrix4() },
    uDeskReflectMap: { value: null as THREE.Texture | null },
    /** Zero desliga o passe do espelho, que custa uma renderização extra da cena. */
    uDeskReflectStrength: { value: MIRROR_STRENGTH },
    /** Centro e meia largura, em metros, nos eixos do próprio objeto. */
    uContactRect: { value: Array.from({ length: CONTACT_MAX }, () => new THREE.Vector4()) },
    /** Cosseno e seno do giro do objeto sobre a mesa. */
    uContactTurn: { value: Array.from({ length: CONTACT_MAX }, () => new THREE.Vector2(1, 0)) },
    uContactCount: { value: 0 },
  }

  private ctx!: ModuleContext
  private mirror!: Reflector
  private renderMirror!: () => void
  /** Quadros apresentados. */
  private frame = 0
  private sinceMirror = 0
  private mirrorDirty = true
  private mirrorW = 0
  private mirrorH = 0
  private screenMesh: THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial> | null = null
  private lookProbe: THREE.Mesh | null = null
  private lastScreenKey = ''
  private lastLookKey = ''
  private readonly mirrorView = new THREE.Matrix4()
  private readonly mirrorProjection = new THREE.Matrix4()

  async build(ctx: ModuleContext): Promise<THREE.Group> {
    this.ctx = ctx
    // O espelho já é filtrado pelos mipmaps e pelo AA da cena. Sem MSAA próprio,
    // dispensa os dois buffers multiamostra e sua resolução a cada reflexo.
    const mirror = new Reflector(new THREE.CircleGeometry(3.2, 128), { clipBias: 0.003, multisample: 0 })
    mirror.name = 'mesa-superficie'
    mirror.rotation.x = -Math.PI / 2
    // Um quarto de milímetro abaixo do zero: evita z-fight com a base dos pés.
    mirror.position.y = -0.00025
    // Recebe sombra, nunca projeta: é a base do mundo, não há nada abaixo dela.
    mirror.receiveShadow = true
    // O disco cobre o quadro inteiro em qualquer pose; testar frustum é desperdício.
    mirror.frustumCulled = false

    const { texture } = mirror.getRenderTarget()
    texture.name = 'mesa-reflexo'
    texture.minFilter = THREE.LinearMipmapLinearFilter
    texture.generateMipmaps = true
    this.uniforms.uDeskReflectMap.value = texture
    this.uniforms.uDeskReflectMatrix = (mirror.material as THREE.ShaderMaterial).uniforms['textureMatrix']!

    const material = await this.createMaterial()
    mirror.material = material

    const group = new THREE.Group()
    group.name = 'mesa-estudio'
    group.add(mirror)
    // O primeiro reflexo pode vir antes do primeiro desenho da cena.
    group.updateMatrixWorld()

    // O passe do espelho roda em `beforeRender`, na cadência da mesa, não a cada desenho.
    const render = mirror.onBeforeRender.bind(mirror)
    this.renderMirror = () => render(ctx.renderer, ctx.scene, ctx.camera, mirror.geometry, material, group)
    mirror.onBeforeRender = () => {}
    this.mirror = mirror
    return group
  }

  private async createMaterial(): Promise<THREE.MeshPhysicalMaterial> {
    const normalMap = await grainMap(Math.min(16, this.ctx.renderer.capabilities.getMaxAnisotropy()))
    const material = new THREE.MeshPhysicalMaterial({
      name: 'mesa-estudio',
      // Bancada grafite de estúdio. Com um preto de 0,3 % de albedo não havia mesa para receber
      // luz: os objetos boiavam num vazio e as sombras eram recortes pretos em cima de preto.
      color: 0x2b2927,
      // De pico: o mapa só reduz a partir daqui.
      roughness: 0.84,
      // Superfície fosca e escura devolve pouco especular direto; o brilho que
      // interessa vem do reflexo planar, não do lóbulo do material. F90 baixo é
      // o que impede o lençol leitoso quando a luz de recorte passa rasante.
      specularIntensity: 0.16,
      envMapIntensity: 0.22,
      normalMap,
      // Acima de ~0.5 o chão começa a "chamar atenção".
      normalScale: new THREE.Vector2(0.16, 0.16),
      dithering: true,
    })
    material.onBeforeCompile = (shader): void => {
      // O gradiente do vazio é compartilhado com a cúpula do fundo, por referência.
      Object.assign(shader.uniforms, this.uniforms, voidUniforms)
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', `#include <common>\n${VERTEX_DECLARATIONS}`)
        .replace('#include <project_vertex>', `${VERTEX_BODY}\n#include <project_vertex>`)
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', `#include <common>\n${FRAGMENT_DECLARATIONS}`)
        .replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>\n${ROUGHNESS_BODY}`)
        .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>\n${NORMAL_BODY}`)
        .replace('#include <opaque_fragment>', `${FRAGMENT_BODY}\n#include <opaque_fragment>`)
    }
    return material
  }

  /**
   * Relê a pegada de cada objeto apoiado na mesa e alimenta a sombra de contato.
   *
   * Os retângulos saem da geometria real, não de constantes: outro módulo pode mover,
   * redimensionar ou substituir o console sem que a sombra de contato saia do lugar.
   * Só entram as malhas que *encostam* na mesa. A caixa envolvente do objeto inteiro seria
   * muito maior que o apoio real — o tubo do monitor avança bem além do seu pé — e a sombra
   * viraria um retângulo preto óbvio ao redor da peça. Cabos também encostam, mas a caixa de um
   * cabo é quase toda vazia: o de força esticava em 22 cm a sombra do console.
   *
   * Cada giro sobre a mesa tem a sua pegada, medida nos eixos dele. Nos eixos do mundo, os
   * cantos da caixa de um cartucho torto apareciam como pontas pretas soltas na mesa.
   */
  refreshContacts(): void {
    const found: Array<{ readonly rect: THREE.Vector4; readonly yaw: number }> = []
    const matrix = new THREE.Matrix4()
    const unturn = new THREE.Matrix4()
    const box = new THREE.Box3()

    for (const child of this.ctx.scene.children) {
      if (child === this.mirror.parent || !child.visible) continue
      const footprints = new Map<number, THREE.Box3>()
      child.updateWorldMatrix(true, true)
      child.traverseVisible((node) => {
        if (!(node instanceof THREE.Mesh) || /cabo|plugue/.test(node.name)) return
        const geometry: THREE.BufferGeometry = node.geometry
        if (geometry.boundingBox === null) geometry.computeBoundingBox()
        const count = node instanceof THREE.InstancedMesh ? node.count : 1
        for (let i = 0; i < count; i++) {
          if (node instanceof THREE.InstancedMesh) node.getMatrixAt(i, matrix)
          else matrix.identity()
          const { elements } = matrix.premultiply(node.matrixWorld)
          // Para um retângulo, um quarto de volta não muda nada.
          const angle = Math.atan2(-elements[2]!, elements[0]!)
          const yaw = Math.round((angle - Math.round(angle / (Math.PI / 2)) * (Math.PI / 2)) * 100) / 100
          box.copy(geometry.boundingBox!).applyMatrix4(matrix.premultiply(unturn.makeRotationY(-yaw)))
          if (box.min.y > 0.012 || box.min.y < -0.05) continue
          footprints.set(yaw, (footprints.get(yaw) ?? new THREE.Box3()).union(box))
        }
      })

      for (const [yaw, { min, max }] of footprints) {
        const width = max.x - min.x
        const depth = max.z - min.z
        // Conservador: nada pequeno demais nem maior que um set de estúdio (a cúpula do vazio).
        if (!(width >= 0.03 && depth >= 0.03 && width <= 0.8 && depth <= 0.8)) continue
        // Recolhe 1 mm: a caixa envolvente é sempre um pouco maior que o apoio real.
        found.push({ yaw, rect: new THREE.Vector4(
          (min.x + max.x) * 0.5, (min.z + max.z) * 0.5, width * 0.5 - 0.001, depth * 0.5 - 0.001,
        ) })
      }
    }

    // As maiores primeiro, se um dia não couberem todas.
    found.sort(({ rect: a }, { rect: b }) => b.z * b.w - a.z * a.w)
    const { uContactRect, uContactTurn, uContactCount } = this.uniforms
    uContactCount.value = Math.min(CONTACT_MAX, found.length)
    found.slice(0, CONTACT_MAX).forEach(({ rect, yaw }, i) => {
      uContactRect.value[i]!.copy(rect)
      uContactTurn.value[i]!.set(Math.cos(yaw), Math.sin(yaw))
    })
  }

  /** Snapshot of CRT image/controls and global display mode so the mirror only re-renders on change. */
  private reflectedStateChanged(): boolean {
    if (this.screenMesh === null) {
      const found = this.ctx.scene.getObjectByName('crt-screen')
      if (found instanceof THREE.Mesh) this.screenMesh = found as THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>
    }
    if (this.lookProbe === null) {
      const found = this.ctx.scene.getObjectByName('unidade-graphite')
      if (found instanceof THREE.Mesh) this.lookProbe = found
    }
    let changed = false
    const screen = this.screenMesh
    if (screen !== null) {
      const map = screen.material.map
      const ver = (map?.userData as { crtContentVersion?: number } | undefined)?.crtContentVersion ?? 0
      const u = (screen.material.userData as { crtUniforms?: Record<string, THREE.IUniform> }).crtUniforms
      const w = typeof u?.['uWarmth']?.value === 'number' ? Math.round((u['uWarmth'].value as number) * 1000) : 0
      const b = typeof u?.['uBrightness']?.value === 'number' ? Math.round((u['uBrightness'].value as number) * 1000) : 0
      const c = typeof u?.['uContrast']?.value === 'number' ? Math.round((u['uContrast'].value as number) * 1000) : 0
      const key = `${map?.uuid ?? ''}|${ver}|${w}|${b}|${c}`
      if (key !== this.lastScreenKey) {
        this.lastScreenKey = key
        changed = true
      }
    }
    const probe = this.lookProbe
    if (probe !== null) {
      const mat = probe.material as THREE.MeshPhysicalMaterial
      const lookKey = `${mat.wireframe ? 1 : 0}${mat.transparent ? 1 : 0}`
      if (lookKey !== this.lastLookKey) {
        this.lastLookKey = lookKey
        changed = true
      }
    }
    return changed
  }

  /** A câmera pode parar entre dois reflexos. Não dormir com a pose anterior na mesa. */
  update(): boolean {
    const { camera } = this.ctx
    return this.uniforms.uDeskReflectStrength.value !== 0 &&
      (this.mirrorDirty ||
        !this.mirrorView.equals(camera.matrixWorld) ||
        !this.mirrorProjection.equals(camera.projectionMatrix))
  }

  beforeRender(dt: number): void {
    const { renderer, camera } = this.ctx
    // As pegadas só mudam quando alguém insere um cartucho ou move o joystick — mas o
    // módulo da mesa constrói antes de todos os outros, então a primeira leitura tem
    // de esperar a cena existir (o Engine garante WARM_FRAMES > 8). Quem move geometria
    // projetora levanta o flag de sombra neste mesmo quadro (contrato de types.ts).
    const { frame } = this
    if (renderer.shadowMap.needsUpdate || frame === 8) {
      this.refreshContacts()
      this.mirrorDirty = true
    }
    if (this.reflectedStateChanged()) this.mirrorDirty = true

    this.frame += 1
    if (frame >= 2) this.sinceMirror += dt
    if (frame >= 2 && this.sinceMirror < MIRROR_PERIOD) return
    this.sinceMirror %= MIRROR_PERIOD
    if (this.uniforms.uDeskReflectStrength.value === 0) return

    const canvas = renderer.domElement
    const width = Math.round(Math.min(1600, Math.max(256, canvas.width * 0.7)))
    const height = Math.max(128, Math.round(width * (canvas.height / canvas.width)))
    const cameraMoved =
      !this.mirrorView.equals(camera.matrixWorld) || !this.mirrorProjection.equals(camera.projectionMatrix)
    const sizeChanged = width !== this.mirrorW || height !== this.mirrorH
    if (frame >= 2 && !this.mirrorDirty && !cameraMoved && !sizeChanged) return

    if (sizeChanged) {
      this.mirror.getRenderTarget().setSize(width, height)
      this.mirrorW = width
      this.mirrorH = height
    }
    this.renderMirror()
    this.mirrorDirty = false
    this.mirrorView.copy(camera.matrixWorld)
    this.mirrorProjection.copy(camera.projectionMatrix)
  }
}

export const deskModule = new StudioDesk()
