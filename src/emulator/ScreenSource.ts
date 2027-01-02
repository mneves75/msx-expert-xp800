import { CanvasTexture, LinearFilter, SRGBColorSpace, type Color, type Texture } from 'three'

export type Slot = 'A' | 'B'

/** What the tube can show: the internal screen or WebMSX. */
export interface ScreenSource {
  readonly texture: Texture
  /** Columns and lines of the video signal. The canvas behind the texture may have more pixels. */
  readonly width: number
  readonly height: number
  /** The picture's mean colour, which is the colour of the light the tube throws on the desk. */
  readonly frameAverage: Color
  /** `code` is a key's place on the keyboard, whether the visitor's or the 3D one. */
  sendKey(code: string, down: boolean): void
  update(dt: number): void
}

/** The texture of a canvas that the tube reads pixel by pixel, so mipmaps would go unused. */
export function signalTexture(canvas: HTMLCanvasElement, name: string): CanvasTexture {
  const texture = new CanvasTexture(canvas)
  texture.name = name
  texture.colorSpace = SRGBColorSpace
  texture.minFilter = LinearFilter
  texture.generateMipmaps = false
  return texture
}
