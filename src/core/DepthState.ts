import { InstancedMesh, Matrix4, Mesh, type PerspectiveCamera, type Scene } from 'three'

interface Surface {
  mesh: Mesh
  geometry: Mesh['geometry']
  world: Matrix4
  positions: number
  instances: number
}

/**
 * The CRT and its light change colour only. Keys move by instance, cables and the
 * joystick boot by vertex, other parts by transform. Compare after the scene draw,
 * when Three has updated every world matrix.
 */
export class DepthState {
  private readonly view = new Matrix4()
  private readonly projection = new Matrix4()
  private readonly surfaces: Surface[] = []
  private revision = 0

  invalidate(): void {
    this.revision++
  }

  capture(scene: Scene, camera: PerspectiveCamera): number | undefined {
    // In motion every depth sample may change. Take the next snapshot at rest.
    if (!this.view.equals(camera.matrixWorld) || !this.projection.equals(camera.projectionMatrix)) {
      this.view.copy(camera.matrixWorld)
      this.projection.copy(camera.projectionMatrix)
      this.invalidate()
      return undefined
    }

    let changed = false
    let count = 0
    scene.traverseVisible((mesh) => {
      if (!(mesh instanceof Mesh)) return
      const { geometry, matrixWorld } = mesh
      const position = geometry.getAttribute('position')
      const positions = 'version' in position ? position.version : position.data.version
      const instances = mesh instanceof InstancedMesh ? mesh.instanceMatrix.version : 0
      const previous = this.surfaces[count]
      if (!previous || previous.mesh !== mesh || previous.geometry !== geometry) {
        this.surfaces[count] = { mesh, geometry, world: matrixWorld.clone(), positions, instances }
        changed = true
      } else if (
        previous.positions !== positions || previous.instances !== instances || !previous.world.equals(matrixWorld)
      ) {
        previous.world.copy(matrixWorld)
        previous.positions = positions
        previous.instances = instances
        changed = true
      }
      count++
    })
    if (changed || count !== this.surfaces.length) this.revision++
    this.surfaces.length = count
    return this.revision
  }
}
