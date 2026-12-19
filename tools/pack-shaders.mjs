/**
 * Build-time GLSL minifier and Three.js ShaderChunk/ShaderLib pruner.
 * Preserves preprocessor line boundaries (#define, #ifdef, #include, ...).
 */

const UNUSED_SHADER_LIB = new Set([
  'lambert',
  'phong',
  'toon',
  'matcap',
  'points',
  'dashed',
  'normal',
  'sprite',
])

const KEPT_SHADER_ROOTS = [
  'background_vert', 'background_frag',
  'backgroundCube_vert', 'backgroundCube_frag',
  'cube_vert', 'cube_frag',
  'depth_vert', 'depth_frag',
  'distance_vert', 'distance_frag',
  'equirect_vert', 'equirect_frag',
  'meshbasic_vert', 'meshbasic_frag',
  'meshphysical_vert', 'meshphysical_frag',
  'shadow_vert', 'shadow_frag',
  // Referenced directly by Three internals, postprocessing, n8ao, or app shader patches.
  'common', 'packing',
  'begin_vertex', 'project_vertex', 'color_fragment', 'map_fragment',
  'roughnessmap_fragment', 'normal_fragment_maps', 'opaque_fragment',
  'clipping_planes_fragment', 'clipping_planes_pars_fragment',
  'clipping_planes_pars_vertex', 'clipping_planes_vertex',
  'morphtarget_pars_vertex', 'morphtarget_vertex',
  'skinbase_vertex', 'skinning_pars_vertex', 'skinning_vertex',
  'dithering_pars_fragment', 'dithering_fragment',
  'tonemapping_pars_fragment', 'colorspace_fragment',
]

const GLSL_MARKER = /(uniform |varying |void main|gl_FragColor|gl_Position|#ifdef|#define |vec[234] )/

export function minifyGlsl(code) {
  const withoutBlock = code.replace(/\/\*[\s\S]*?\*\//g, '')
  const out = []
  for (const rawLine of withoutBlock.split('\n')) {
    const line = rawLine
      .replace(/\/\/[^\n]*/g, '')
      .replace(/[\t ]+/g, ' ')
      .trim()
    if (!line) continue
    out.push(line)
  }
  return out.join('\n')
}

function minifyGlslSegment(part) {
  const lead = /^\s+/.exec(part)?.[0] ?? ''
  const trail = /\s+$/.exec(part)?.[0] ?? ''
  const core = minifyGlsl(part)
  if (!core) return part.includes('\n') ? '\n' : part.length ? ' ' : ''
  const prefix = lead.includes('\n') ? '\n' : lead ? ' ' : ''
  const suffix = trail.includes('\n') ? '\n' : trail ? ' ' : ''
  return prefix + core + suffix
}

export function minifyGlslTemplates(source) {
  return source.replace(/`([^`]*)`/g, (match, body) => {
    if (!GLSL_MARKER.test(body)) return match
    // Preserve JS interpolations and boundary whitespace/newlines around them.
    const parts = body.split(/(\$\{[^}]*\})/)
    const minified = parts.map((part, i) => (i % 2 === 1 ? part : minifyGlslSegment(part))).join('')
    return '`' + minified + '`'
  })
}

export function packThreeShaders(source) {
  const scMatch = /const ShaderChunk = \{([\s\S]*?)\n\};/.exec(source)
  if (!scMatch) throw new Error('Review changed Three ShaderChunk layout')

  const keyToVar = new Map()
  for (const m of scMatch[1].matchAll(/^\s*([a-zA-Z0-9_]+):\s*([a-zA-Z0-9_$]+)\s*,?/gm)) {
    keyToVar.set(m[1], m[2])
  }
  if (keyToVar.size < 100) throw new Error('Review changed Three ShaderChunk entries')

  const headerEnd = scMatch.index
  const varValues = new Map()
  const varDeclRe = /^(?:var|const) ([a-zA-Z0-9_$]+) = ("(?:\\.|[^"\\])*");$/gm
  let match
  while ((match = varDeclRe.exec(source)) !== null) {
    if (match.index >= headerEnd) break
    varValues.set(match[1], JSON.parse(match[2]))
  }
  if (varValues.size < 130) throw new Error('Review changed Three GLSL var declarations')

  const tailRaw = source.slice(headerEnd + scMatch[0].length)
  // Also preserve any chunk referenced directly in WebGLPrograms/helpers outside ShaderLib.
  const queue = [...KEPT_SHADER_ROOTS]
  for (const inc of tailRaw.matchAll(/#include <([a-zA-Z0-9_]+)>/g)) queue.push(inc[1])
  for (const ref of tailRaw.matchAll(/ShaderChunk\.([a-zA-Z0-9_]+)/g)) queue.push(ref[1])

  const usedChunks = new Set()
  while (queue.length > 0) {
    const key = queue.pop()
    if (usedChunks.has(key) || !keyToVar.has(key)) continue
    usedChunks.add(key)
    const text = varValues.get(keyToVar.get(key))
    if (text === undefined) continue
    for (const inc of text.matchAll(/#include <([a-zA-Z0-9_]+)>/g)) {
      queue.push(inc[1])
    }
  }
  const usedVars = new Set()
  for (const key of usedChunks) usedVars.add(keyToVar.get(key))

  const head = source.slice(0, headerEnd).replace(/^(var|const) ([a-zA-Z0-9_$]+) = ("(?:\\.|[^"\\])*");$/gm, (full, kw, name, lit) => {
    if (!varValues.has(name)) return full
    if (!usedVars.has(name)) return `${kw} ${name} = "";`
    const minified = minifyGlsl(JSON.parse(lit))
    return `${kw} ${name} = ${JSON.stringify(minified ? `${minified}\n` : '')};`
  })

  const chunkBody = scMatch[1].replace(/^(\s*)([a-zA-Z0-9_]+):\s*([a-zA-Z0-9_$]+)(,?)$/gm, (full, indent, key, ident, comma) => {
    if (usedChunks.has(key)) return full
    return `${indent}${key}: ""${comma}`
  })

  let tail = tailRaw
  const libStart = tail.indexOf('const ShaderLib = {')
  if (libStart === -1) throw new Error('Review changed Three ShaderLib layout')
  const beforeLib = tail.slice(0, libStart)
  let libSection = tail.slice(libStart)
  for (const libKey of UNUSED_SHADER_LIB) {
    const re = new RegExp(`(\\t${libKey}: \\{[\\s\\S]*?\\n\\t\\})`, 'm')
    const libMatch = re.exec(libSection)
    if (!libMatch) throw new Error(`Review changed Three ShaderLib entry: ${libKey}`)
    libSection = libSection.replace(libMatch[1], `\t${libKey}: { uniforms: {}, vertexShader: "", fragmentShader: "" }`)
  }
  tail = beforeLib + libSection

  return head + `const ShaderChunk = {${chunkBody}\n};` + tail
}
