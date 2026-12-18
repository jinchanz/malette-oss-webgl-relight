export type RelightMotionMode = 'still' | 'orbit' | 'sweep';
export type NormalReconstructionMode = 'depth-gradient' | 'spherical-cap';

export interface DepthField {
  width: number;
  height: number;
  values: Float32Array;
}

export interface NormalDepthMap {
  width: number;
  height: number;
  data: Uint8Array;
  mode: NormalReconstructionMode;
}

export interface LightPosition3D {
  x: number;
  y: number;
  z: number;
}

export interface CoverUvTransform {
  scaleX: number;
  scaleY: number;
  offsetX: number;
  offsetY: number;
}

export interface ClampedDimensions {
  width: number;
  height: number;
  scaled: boolean;
}

export interface RelightState {
  renderer: 'webgl' | '2d' | 'none';
  webglVersion: 0 | 1 | 2;
  contextLost: boolean;
  motion: RelightMotionMode;
  lightX: number;
  lightY: number;
  lightZ: number;
  kelvin: number;
  intensity: number;
  rim: number;
  ambient: number;
  specular: number;
  normalScale: number;
  hasImage: boolean;
  hasDepth: boolean;
  normalMode: NormalReconstructionMode;
  textureWidth: number;
  textureHeight: number;
  naturalWidth: number;
  naturalHeight: number;
  depthWidth: number;
  depthHeight: number;
  reducedMotion: boolean;
  offscreenPaused: boolean;
  rafActive: boolean;
}

export interface NormalReconstructionOptions {
  maxDimension?: number;
  smoothPasses?: number;
  normalScale?: number;
}

export interface SphericalCapOptions {
  centerX?: number;
  centerY?: number;
  radiusX?: number;
  radiusY?: number;
  curvature?: number;
}

export declare const MAX_COLOR_DIMENSION: 2048;
export declare const MAX_DEPTH_DIMENSION: 512;
export declare const VALID_MOTIONS: readonly RelightMotionMode[];
export declare const DEFAULT_LIGHT: Readonly<{
  x: number;
  y: number;
  z: number;
  kelvin: number;
  intensity: number;
  rim: number;
  ambient: number;
  specular: number;
  normalScale: number;
}>;

export declare class RelightRenderer {
  canvas: HTMLCanvasElement;
  mode: 'webgl' | '2d' | 'none';
  webglVersion: 0 | 1 | 2;
  maxTextureSize: number;
  contextLost: boolean;
  constructor(canvas: HTMLCanvasElement, options?: { preserveDrawingBuffer?: boolean; prefer2d?: boolean });
  init(): void;
  markContextLost(): void;
  uploadColor(source: TexImageSource, width?: number, height?: number): void;
  uploadNormalDepth(normalMap: NormalDepthMap): void;
  resize(cssWidth: number, cssHeight: number, maxDpr?: number): { width: number; height: number };
  render(params: {
    x: number;
    y: number;
    z: number;
    kelvin: number;
    intensity: number;
    rim: number;
    ambient: number;
    specular: number;
  }): void;
  dispose(): void;
}

export declare class RelightPortraitElement extends HTMLElement {
  static observedAttributes: string[];
  src: string;
  depthSrc: string;
  lightX: number;
  lightY: number;
  lightZ: number;
  kelvin: number;
  intensity: number;
  rim: number;
  ambient: number;
  specular: number;
  normalScale: number;
  motion: RelightMotionMode;
  aspect: string;
  hoverTrack: boolean;
  showGizmo: boolean;
  disabled: boolean;
  crossOrigin: string;

  setLightPosition(x: number, y: number, z?: number, immediate?: boolean): void;
  resetLight(immediate?: boolean): void;
  setDepthData(values: Float32Array, width: number, height: number, options?: NormalReconstructionOptions): void;
  clearDepthData(): void;
  getNormalDataUrl(): string;
  getState(): RelightState;
}

export declare function registerRelightPortrait(tagName?: string): boolean;
export declare function clamp(value: number, min: number, max: number): number;
export declare function clamp01(value: number): number;
export declare function smoothstep(edge0: number, edge1: number, x: number): number;
export declare function damp(current: number, target: number, lambda: number, dt: number): number;
export declare function resolveAspectRatio(
  aspectAttr: string | null | undefined,
  imgWidth?: number,
  imgHeight?: number,
): number;
export declare function computeCoverUvTransform(imageAspect: number, viewAspect: number): CoverUvTransform;
export declare function clampDimensions(
  width: number,
  height: number,
  maxDimension?: number,
  hardCap?: number,
): ClampedDimensions;
export declare function kelvinToRgb(kelvin?: number): [number, number, number];
export declare function computeRimTint(kelvin?: number): [number, number, number];
export declare function computeLightPosition(
  mode: RelightMotionMode,
  phase: number,
  baseX?: number,
  baseY?: number,
  baseZ?: number,
): LightPosition3D;
export declare function downsampleDepthField(
  values: ArrayLike<number>,
  width: number,
  height: number,
  maxDim?: number,
): DepthField;
export declare function smoothDepthField(
  values: Float32Array,
  width: number,
  height: number,
  passes?: number,
): Float32Array;
export declare function reconstructNormalsFromDepth(
  rawValues: ArrayLike<number>,
  width: number,
  height: number,
  options?: NormalReconstructionOptions,
): NormalDepthMap;
export declare function createSphericalCapNormals(
  width?: number,
  height?: number,
  options?: SphericalCapOptions,
): NormalDepthMap;
