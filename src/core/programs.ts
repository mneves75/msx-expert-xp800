import type { WebGLRenderer } from 'three'

/**
 * Runs `draw` with every render turned into a request for its programs. The driver links those in
 * parallel, while a first draw would wait for them one at a time.
 */
export async function requestPrograms(renderer: WebGLRenderer, draw: () => void): Promise<void> {
  const { render } = renderer
  const requests: Promise<unknown>[] = []
  renderer.render = (scene, camera) => {
    requests.push(renderer.compileAsync(scene, camera))
  }
  try {
    draw()
  } finally {
    renderer.render = render
    renderer.setRenderTarget(null)
  }
  await Promise.all(requests)
}

/**
 * Asks now for what Three needs to know about each linked program. The question waits for every
 * draw submitted before it, and a program's first draw keeps the driver busy for a long time.
 */
export function readPrograms(renderer: WebGLRenderer): void {
  for (const program of renderer.info.programs ?? []) {
    if ((program as { isReady?: () => boolean }).isReady?.() !== false) program.getUniforms()
  }
}
