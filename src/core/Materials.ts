/**
 * Biblioteca PBR compartilhada — Gradiente Expert XP-800.
 *
 * Todos os módulos de cena pegam plástico, metal e borracha daqui. Isso
 * garante que as peças respondam à luz de forma idêntica: nada de "cada parte
 * parece vinda de uma cena diferente".
 *
 * Alvos de valor vêm da SPEC §3.2 (cores) e §4 (PBR). Nenhum material tem
 * iluminação assada no albedo; rugosidade, normal e AO são independentes.
 */

import { MeshPhysicalMaterial, Vector2, type MeshPhysicalMaterialParameters, type WebGLRenderer } from 'three'
import { retile, scratchMaps, setAnisotropy, surfaceMaps, type SurfaceMaps, type SurfaceSpec } from '../textures/procedural'

/**
 * Cores da SPEC §3.2, em sRGB (o ColorManagement do three converte para linear).
 *
 * `caseGraphite` e `caseFascia` foram re-amostradas da fotografia de referência
 * (`CF3000_and_XP800.jpg`); a SPEC §3.2 registra os valores e a medição:
 *
 *  - Tampo superior medido em (42.8, 33.5, 30.0); com o branco corrigido pela
 *    lajota do piso (81.0, 77.7, 72.7 → 1.00 / 0.96 / 0.90) sobra (42.8, 34.9,
 *    33.4). O casco é um **grafite marrom quente**, com R ~28 % acima de B — não
 *    o antigo neutro `#3A3733`, que renderiza azulado assim que a luz de
 *    preenchimento fria encosta nele.
 *  - A faixa frontal é quase preta: o contraste casco-claro / painel-escuro é a
 *    leitura de assinatura do objeto (SPEC §2) e some se os dois valores se
 *    aproximarem.
 */
export const PALETTE = {
  caseGraphite: 0x433630,
  caseFascia: 0x232120,
  caseSilver: 0xa8a49b,
  panelBlack: 0x232323,
  keycapMain: 0x696760,
  keycapModifier: 0x4b4c48,
  keycapStop: 0xc4342a,
  keycapGra: 0x5a9e5c,
  keycapCursor: 0x3e7fa8,
  rubberFoot: 0x171513,
  chrome: 0xbfc2c4,
  brass: 0xb08d4f,
  connectorShell: 0x8f9295,
} as const

/** Os dois plásticos da máquina. A tecla tem grão mais discreto, quase nenhum risco e pouca poeira. */
export const PLASTICS = {
  shell: { grain: 1, scratches: 0.3, dust: 0.3, smoothest: 0.9 },
  keycap: { grain: 0.45, scratches: 0.12, dust: 0.22, smoothest: 0.86 },
} satisfies Record<string, SurfaceSpec>

/** Dá ao material cópias dos mapas de grão em outra densidade. Não custam memória de GPU. */
function tile(material: MeshPhysicalMaterial, u: number, v: number): MeshPhysicalMaterial {
  for (const slot of ['normalMap', 'roughnessMap', 'aoMap'] as const) {
    if (material[slot]) material[slot] = retile(material[slot], u, v)
  }
  return material
}

/**
 * Cópia de um acabamento com `changes` por cima. O `repeat` da biblioteca serve a uma face com
 * UVs de 0 a 1; a peça que projeta as UVs em metros, ou é muito menor, dá a própria densidade.
 */
export function derive(
  base: MeshPhysicalMaterial,
  changes: MeshPhysicalMaterialParameters,
  u = 0,
  v = u,
): MeshPhysicalMaterial {
  const material = base.clone()
  material.setValues(changes)
  return u ? tile(material, u, v) : material
}

/**
 * Espalha manchas, desgaste e poeira por ladrilhos bem maiores que os do grão. Numa peça real
 * essas marcas têm centímetros. Na densidade do grão elas se repetem a cada poucos milímetros, e
 * a face plana lê como colcha, couro ou mármore.
 */
export function spreadWear(material: MeshPhysicalMaterial, u: number, v = u): MeshPhysicalMaterial {
  if (material.roughnessMap) material.roughnessMap = material.aoMap = retile(material.roughnessMap, u, v)
  return material
}

interface Plastic extends MeshPhysicalMaterialParameters {
  readonly name: string
  readonly maps?: SurfaceMaps
  readonly repeat: number
  readonly relief: number
}

export type MaterialLibrary = Awaited<ReturnType<typeof createMaterialLibrary>>

/** Gera os mapas em fatias curtas e devolve as fábricas. Cada acabamento é um material só. */
export async function createMaterialLibrary(renderer: WebGLRenderer) {
  // Anisotropia alta é barata e é o que mantém o grão legível em ângulo rasante; alinhar
  // com o máximo do hardware evita que `MainUnit.sharpen` crie cópias de textura na GPU.
  setAnisotropy(Math.min(16, renderer.capabilities.getMaxAnisotropy()))
  const { shell, keycap } = await surfaceMaps(PLASTICS)
  const scratches = await scratchMaps()

  const made = new Map<string, MeshPhysicalMaterial>()
  const once = (key: string, build: () => MeshPhysicalMaterial): MeshPhysicalMaterial => {
    const material = made.get(key) ?? build()
    made.set(key, material)
    return material
  }

  const plastic = ({ maps = shell, repeat, relief, ...look }: Plastic): MeshPhysicalMaterial =>
    once(look.name, () => tile(new MeshPhysicalMaterial({
      // IOR do ABS. Dá F0 ≈ 0.044, um pouco acima do padrão 1.5 do three.
      ior: 1.52,
      aoMapIntensity: 0.75,
      dithering: true,
      normalScale: new Vector2(relief, relief),
      ...maps,
      ...look,
    }), repeat, repeat))

  return {
    /** Casco da unidade central. */
    caseGraphite: () =>
      plastic({ name: 'case-graphite', color: PALETTE.caseGraphite, roughness: 0.72, repeat: 6, relief: 0.45 }),

    /** Faixa frontal, mais escura. */
    caseFascia: () =>
      plastic({ name: 'case-fascia', color: PALETTE.caseFascia, roughness: 0.7, repeat: 7, relief: 0.38 }),

    /** Casco prateado do teclado. */
    caseSilver: () =>
      plastic({ name: 'case-silver', color: PALETTE.caseSilver, roughness: 0.68, repeat: 6, relief: 0.42 }),

    /** Preto fosco texturizado, de especular quase nulo. */
    panelBlack: () =>
      plastic({
        name: 'panel-black', color: PALETTE.panelBlack, roughness: 0.8, repeat: 9, relief: 0.22,
        specularIntensity: 0.3, aoMapIntensity: 0.6,
      }),

    /** `worn`: a barra de espaço, polida pelos dedos (SPEC §4). */
    keycap: (hex: number, worn = false) =>
      plastic({
        name: `keycap-${hex.toString(16)}${worn ? '-worn' : ''}`,
        color: hex,
        // 0,42 da SPEC lavava o centro do bloco QWERTY num clarão especular sob o softbox
        // de 1,2 m (achado do crítico r1 + verificação em shots/pos-ajuste). ABS de teclado
        // de 1985 é mais fosco que ABS novo; 0,55 mantém o brilho nas quinas sem o clarão.
        roughness: worn ? 0.36 : 0.55,
        maps: keycap,
        repeat: 0.6,
        // Polimento de dedo também achata o micro-relevo do ABS.
        relief: worn ? 0.11 : 0.2,
        aoMapIntensity: 0.45,
        // Óleo da pele fecha os poros: reflexo especular um pouco mais forte.
        ...(worn && { specularIntensity: 1.08, envMapIntensity: 1.15 }),
      }),

    /** Parafusos e carcaças de conector. */
    metal: (hex: number, roughness: number) =>
      once(`metal-${hex}-${roughness}`, () => tile(new MeshPhysicalMaterial({
        name: `metal-${hex.toString(16)}`,
        color: hex,
        metalness: 1,
        roughness,
        envMapIntensity: 1.25,
        dithering: true,
        normalScale: new Vector2(0.5, 0.5),
        ...scratches,
        // Com intensidade 0 o mapa não muda nada, e o metal usa os mesmos programas do plástico:
        // na primeira visita, cada programa a menos poupa cerca de 0,1 s de compilação.
        aoMap: scratches.roughnessMap,
        aoMapIntensity: 0,
      }), 4, 4)),

    /** Pés de borracha. */
    rubber: () =>
      plastic({
        name: 'rubber-foot', color: PALETTE.rubberFoot, roughness: 0.95, repeat: 12, relief: 0.6,
        ior: 1.5, specularIntensity: 0.45, aoMapIntensity: 0.9,
      }),
  }
}
