/** n8ao ships its CC0 shaders as plain modules without types. */
declare module 'n8ao/src/*' {
  interface N8aoShader {
    readonly uniforms: Record<string, import('three').IUniform>
    readonly vertexShader: string
    readonly fragmentShader: string
  }
  export const EffectShader: N8aoShader
  export const PoissionBlur: N8aoShader
  export const EffectCompositer: N8aoShader
  export const DepthDownSample: N8aoShader
}
