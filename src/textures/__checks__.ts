import { PLASTICS } from '../core/Materials.ts'
import { dustMap, scratchMaps, surfaceMaps } from './procedural.ts'

/**
 * Verificação de determinismo das texturas procedurais, chamada por
 * `tools/verify-textures.mjs`.
 *
 * Toda textura desta cena é gerada em código a partir de uma semente fixa: a mesma
 * entrada tem de dar exatamente os mesmos bytes, hoje e depois de qualquer otimização.
 * Isso não é preciosismo — é o que permite mexer no gerador (fatiar em worker, trocar
 * a ordem do laço, mudar a precisão) e provar que **nenhum pixel** mudou, sem depender
 * de olhar 15 capturas. Se um hash mudar, ou a mudança foi deliberada (e a linha de
 * base é atualizada junto, com a justificativa) ou é uma regressão visual silenciosa.
 */

export interface TextureHash {
  readonly name: string
  /** FNV-1a de 32 bits sobre os bytes da imagem, em hexadecimal. */
  readonly hash: string
  readonly width: number
  readonly height: number
}

function fnv1a(bytes: ArrayLike<number>): string {
  let hash = 0x811c9dc5
  for (let i = 0; i < bytes.length; i++) hash = Math.imul(hash ^ bytes[i]!, 0x01000193)
  return (hash >>> 0).toString(16).padStart(8, '0')
}

/** Gera as texturas que o boot produz e devolve o hash de cada uma. */
export async function verifyProceduralTextures(): Promise<{ hashes: TextureHash[]; generationMs: number }> {
  const started = performance.now()
  const { shell, keycap } = await surfaceMaps(PLASTICS)
  const metal = await scratchMaps()
  const textures = {
    'case.normalMap': shell.normalMap,
    'case.roughnessMap': shell.roughnessMap,
    'keycap.normalMap': keycap.normalMap,
    'keycap.roughnessMap': keycap.roughnessMap,
    'metalScratches.normalMap': metal.normalMap,
    'metalScratches.roughnessMap': metal.roughnessMap,
    dust: await dustMap({ size: 1024, coverage: 0.5, clean: 0 }),
  }
  const generationMs = performance.now() - started
  const hashes = Object.entries(textures).map(([name, { image: { data, width, height } }]) =>
    ({ name, hash: fnv1a(data!), width, height }))
  return { hashes, generationMs }
}
