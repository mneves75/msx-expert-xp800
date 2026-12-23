/**
 * Build-time removal of code that no visitor can reach. The bundler keeps both kinds: it cannot
 * tell that nothing calls a class method, nor read the conditions inside a shader string.
 */

/**
 * Switches that no material or light here turns on. Three compiles a shader with one `#define` per
 * feature in use, so code behind these never runs. Check I37 fails when a shader asks for one.
 */
export const UNUSED_SHADER_FEATURES = new Set(
  `ALPHA_TO_COVERAGE FOG_EXP2 LAMBERT PHONG TOON USE_INSTANCING_MORPH USE_MORPHCOLORS USE_MORPHNORMALS DECODE_VIDEO_TEXTURE DECODE_VIDEO_TEXTURE_EMISSIVE FLAT_SHADED PREMULTIPLIED_ALPHA
  SHADOWMAP_TYPE_BASIC SHADOWMAP_TYPE_VSM USE_ALPHAHASH USE_ALPHAMAP USE_ANISOTROPY USE_ANISOTROPYMAP
  USE_BATCHING USE_BATCHING_COLOR USE_BUMPMAP USE_CLEARCOATMAP USE_CLEARCOAT_NORMALMAP
  USE_CLEARCOAT_ROUGHNESSMAP USE_COLOR_ALPHA USE_DIFFUSE_ROUGHNESS USE_DIFFUSE_ROUGHNESSMAP
  USE_DISPERSION USE_DISPLACEMENTMAP USE_EMISSIVEMAP USE_FOG USE_IRIDESCENCE USE_IRIDESCENCEMAP
  USE_IRIDESCENCE_THICKNESSMAP USE_LIGHTMAP USE_LIGHT_PROBES USE_LIGHT_PROBES_GRID
  USE_LOGARITHMIC_DEPTH_BUFFER USE_METALNESSMAP USE_MORPHTARGETS USE_NORMALMAP_OBJECTSPACE
  USE_PACKED_NORMALMAP USE_POINTS_UV USE_RETROREFLECTION USE_REVERSED_DEPTH_BUFFER USE_SHEEN_COLORMAP
  USE_SHEEN_ROUGHNESSMAP USE_SKINNING USE_SPECULARMAP USE_SPECULAR_COLORMAP
  USE_SPECULAR_INTENSITYMAP USE_TANGENT USE_THICKNESSMAP USE_TRANSMISSION
  USE_TRANSMISSIONMAP`.split(/\s+/),
)

/** `true`, `false`, or `null` when the condition depends on something else. */
function evaluate(condition) {
  const tokens = condition.match(/defined\s*\(\s*\w+\s*\)|defined\s+\w+|&&|\|\||[()!]|[<>=]=?|\w+/g) ?? []
  let at = 0
  const operand = () => {
    const token = tokens[at++]
    if (token === '!') {
      const value = operand()
      return value === null ? null : !value
    }
    if (token === '(') {
      const value = either()
      at++
      return value
    }
    const name = /^defined\W+(\w+)/.exec(token)?.[1]
    // A comparison, such as `NUM_DIR_LIGHTS > 0`, depends on the scene.
    while (/^[<>=]/.test(tokens[at] ?? '')) at += 2
    return name !== undefined && UNUSED_SHADER_FEATURES.has(name) ? false : null
  }
  const chain = (operator, next, decisive) => () => {
    let value = next()
    while (tokens[at] === operator) {
      at++
      const right = next()
      value = value === decisive || right === decisive ? decisive : value === null || right === null ? null : !decisive
    }
    return value
  }
  const both = chain('&&', operand, false)
  const either = chain('||', both, true)
  return either()
}

/** Removes the branches of a shader's `#if` blocks that need an unused feature. */
export function dropUnusedBranches(source) {
  const lines = source.split('\n')
  let at = 0
  const directive = () => /^\s*#\s*(ifdef|ifndef|if|elif|else|endif)\b\s*(.*)$/.exec(lines[at] ?? '')
  const block = () => {
    const out = []
    for (; at < lines.length; ) {
      const [, word, rest] = directive() ?? []
      if (word === undefined) {
        out.push(lines[at++])
        continue
      }
      if (word === 'elif' || word === 'else' || word === 'endif') return out
      let condition = word === 'if' ? rest : `${word === 'ifndef' ? '!' : ''}defined(${rest.trim()})`
      const kept = []
      for (;;) {
        at++
        const body = block()
        const value = condition === '' ? true : evaluate(condition)
        if (value !== false && kept.at(-1)?.value !== true) kept.push({ condition, value, body })
        const [, next, nextCondition] = directive() ?? []
        if (next === undefined) throw new Error('Shader conditional without #endif')
        if (next === 'endif') break
        condition = next === 'else' ? '' : nextCondition
      }
      at++
      if (kept[0]?.value === true) out.push(...kept[0].body)
      else if (kept.length > 0) {
        kept.forEach(({ condition: test, value, body }, i) =>
          out.push(value === true ? '#else' : `#${i === 0 ? 'if' : 'elif'} ${test}`, ...body),
        )
        out.push('#endif')
      }
    }
    return out
  }
  const result = block()
  if (at < lines.length) throw new Error('Shader conditional without #if')
  return result.join('\n')
}

/** Called by the language or the browser, so no source mentions the call. */
const CALLED_IMPLICITLY = ['constructor', 'toString', 'valueOf', 'toJSON', 'then', 'next', 'return', 'throw', 'handleEvent']

export const wordsOf = (text) => text.match(/[\w$]+/g) ?? []

/** The member that `node` defines and nothing else, if that is all it does. */
function definedMember(node) {
  if (node.type === 'MethodDefinition') return node.computed ? undefined : node.key.name
  if (node.type !== 'ExpressionStatement' || node.expression.type !== 'AssignmentExpression') return undefined
  // Three's renderer parts are functions that fill in `this`: `this.clear = function () {…}`.
  const { left, right, operator } = node.expression
  const isMember = operator === '=' && left.type === 'MemberExpression' && left.object.type === 'ThisExpression' && !left.computed
  return isMember && /^(FunctionExpression|ArrowFunctionExpression|Identifier)$/.test(right.type) ? left.property.name : undefined
}

/** Whether `node` reads a member such as `part['on' + name]`, which hides what it uses. */
function buildsName({ type, computed, property }) {
  if (type !== 'MemberExpression' || !computed) return false
  if (property.type === 'TemplateLiteral') return property.expressions.length > 0
  return property.type === 'BinaryExpression' && [property.left, property.right].some(({ value }) => typeof value === 'string')
}

/**
 * Finds the methods whose name no reachable code mentions, not even inside a string. `mentioned`
 * holds the words that code outside this chunk uses. The minifier then drops what only they used.
 * @returns {{ start: number, end: number, name: string }[]} in source order, never overlapping
 */
export function findUnusedMembers(program, mentioned) {
  const waiting = new Map()
  const reached = new Set([...CALLED_IMPLICITLY, ...mentioned])
  const queue = [program.body]
  const reach = (name) => {
    if (reached.has(name)) return
    reached.add(name)
    queue.push(waiting.get(name))
    waiting.delete(name)
  }
  const visit = (node) => {
    if (node === null || typeof node !== 'object') return
    const name = node.type === undefined ? undefined : definedMember(node)
    if (name !== undefined && !reached.has(name)) {
      waiting.set(name, [...(waiting.get(name) ?? []), node])
      return
    }
    if (buildsName(node)) throw new Error('A member name is built at run time, so unused members cannot be told apart')
    if (node.type === 'Identifier') reach(node.name)
    else if (node.type === 'Literal' && typeof node.value === 'string') wordsOf(node.value).forEach(reach)
    else if (node.type === 'TemplateElement') wordsOf(node.value.raw).forEach(reach)
    else Object.values(node).forEach(visit)
  }
  while (queue.length > 0) visit(queue.pop() ?? null)
  return [...waiting]
    .flatMap(([name, nodes]) => nodes.map(({ start, end }) => ({ name, start, end })))
    .sort((a, b) => a.start - b.start)
}
