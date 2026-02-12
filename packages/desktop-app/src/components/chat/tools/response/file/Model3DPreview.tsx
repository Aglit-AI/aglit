import { useEffect, useMemo, useRef, useState } from 'react';

import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { FBXLoader } from 'three/addons/loaders/FBXLoader.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { STLLoader } from 'three/addons/loaders/STLLoader.js';

import { resolveSessionAssetSrc } from '../../../../../utils/sessionAssetUtils';

type ModelKind = 'gltf' | 'stl' | 'fbx';

function normalizeErrorMessage(error: unknown): string {
  if (!error) {
    return 'Unknown error';
  }
  if (error instanceof Error) {
    return error.message || error.name || 'Unknown error';
  }
  if (typeof error === 'string') {
    return error;
  }
  return String(error);
}

function parseAsciiStlGeometry(text: string): THREE.BufferGeometry | null {
  if (typeof text !== 'string' || text.trim().length === 0) {
    return null;
  }

  // Require canonical ASCII STL markers to avoid false positives from binary payload decoding.
  const trimmed = text.trimStart().toLowerCase();
  if (!trimmed.startsWith('solid') || !/facet\s+normal/i.test(text) || !/vertex\s+/i.test(text)) {
    return null;
  }

  const vertexPattern =
    /vertex\s+([+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?)\s+([+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?)\s+([+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?)/gi;
  const positions: number[] = [];
  let match: RegExpExecArray | null;

  while ((match = vertexPattern.exec(text)) !== null) {
    const x = Number.parseFloat(match[1] ?? '');
    const y = Number.parseFloat(match[2] ?? '');
    const z = Number.parseFloat(match[3] ?? '');
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
      continue;
    }
    positions.push(x, y, z);
  }

  // Require at least one triangle and full triangle groups.
  if (positions.length < 9 || positions.length % 9 !== 0) {
    return null;
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.computeVertexNormals();
  return geometry;
}

function isLikelyHtmlPayload(text: string): boolean {
  const trimmed = text.trimStart().slice(0, 256).toLowerCase();
  return (
    trimmed.startsWith('<!doctype html') ||
    trimmed.startsWith('<html') ||
    trimmed.includes('<head') ||
    trimmed.includes('<body')
  );
}

function getExtension(filePath: string): string | null {
  const clean = filePath.split('?')[0]?.split('#')[0] ?? filePath;
  const match = clean.toLowerCase().match(/\.([a-z0-9]+)$/i);
  return match?.[1] ?? null;
}

function inferModelKind(filePath: string, mimeType?: string): ModelKind | null {
  const ext = getExtension(filePath);
  if (ext === 'glb' || ext === 'gltf') return 'gltf';
  if (ext === 'stl') return 'stl';
  if (ext === 'fbx') return 'fbx';
  const mime = (mimeType ?? '').toLowerCase();
  if (mime.includes('gltf')) return 'gltf';
  if (mime.includes('stl')) return 'stl';
  if (mime.includes('fbx')) return 'fbx';
  return null;
}

function toLoadableUrl(filePath: string): string {
  const trimmed = filePath.trim();
  const resolvedSessionAsset = resolveSessionAssetSrc([trimmed]);
  if (resolvedSessionAsset) return resolvedSessionAsset;
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  if (/^file:\/\//i.test(trimmed)) return trimmed;
  if (/^[a-z]:[\\/]/i.test(trimmed)) {
    return encodeURI(`file:///${trimmed.replace(/\\/g, '/')}`);
  }
  if (trimmed.startsWith('/')) {
    // Encode spaces etc. Keep slashes intact.
    return encodeURI(`file://${trimmed}`);
  }
  return trimmed;
}

// Copied (simplified) from VRMAvatar: patch GLTFLoader texture handling in mobile WebView where
// blob URLs can break embedded textures.
const blobRegistry = new Map<string, Blob>();
let mobilePatchesApplied = false;
function isMobileWebView(): boolean {
  if (typeof navigator === 'undefined') return false;
  const ua = (navigator.userAgent || '').toLowerCase();
  const isIOS = /iphone|ipad|ipod/.test(ua);
  const isAndroid = /android/.test(ua);
  const isWebView = /(wv|webview)/.test(ua) || (isIOS && !/safari/.test(ua));
  return (isIOS || isAndroid) && isWebView;
}

function applyMobilePatchesOnce(): void {
  if (mobilePatchesApplied || !isMobileWebView()) return;
  mobilePatchesApplied = true;

  if (typeof window !== 'undefined' && (window as any).createImageBitmap) {
    (window as any).createImageBitmap = undefined;
  }

  const origCreateObjectURL = URL.createObjectURL;
  const origRevokeObjectURL = URL.revokeObjectURL;
  const origImageLoaderLoad = THREE.ImageLoader.prototype.load;

  URL.createObjectURL = function (obj: Blob | MediaSource): string {
    const url = origCreateObjectURL.call(URL, obj);
    if (obj instanceof Blob) blobRegistry.set(url, obj);
    return url;
  };

  URL.revokeObjectURL = function (url: string): void {
    blobRegistry.delete(url);
    origRevokeObjectURL.call(URL, url);
  };

  THREE.ImageLoader.prototype.load = function (
    url: string,
    onLoad?: (image: HTMLImageElement) => void,
    onProgress?: (event: ProgressEvent) => void,
    onError?: (err: unknown) => void
  ): HTMLImageElement {
    if (url.startsWith('blob:') && blobRegistry.has(url)) {
      const blob = blobRegistry.get(url)!;
      const img = document.createElement('img');
      const reader = new FileReader();
      reader.onload = () => {
        img.onload = () => onLoad?.(img);
        img.onerror = e => onError?.(e);
        img.src = reader.result as string;
      };
      reader.onerror = () => onError?.(new Error('FileReader failed'));
      reader.readAsDataURL(blob);
      return img;
    }
    return origImageLoaderLoad.call(this, url, onLoad, onProgress, onError);
  };
}

export function Model3DPreview({
  filePath,
  mimeType,
  height = 260,
  viewResetKey,
  showHeader = false,
}: {
  filePath: string;
  mimeType?: string;
  height?: number | string;
  viewResetKey?: string | number;
  showHeader?: boolean;
}) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const rendererRef = useRef<THREE.WebGLRenderer | null>(null);
  const sceneRef = useRef<THREE.Scene | null>(null);
  const cameraRef = useRef<THREE.PerspectiveCamera | null>(null);
  const controlsRef = useRef<OrbitControls | null>(null);
  const mixerRef = useRef<THREE.AnimationMixer | null>(null);
  const clockRef = useRef(new THREE.Clock());
  const rafRef = useRef<number | null>(null);
  const resizeObserverRef = useRef<ResizeObserver | null>(null);
  const modelRootRef = useRef<THREE.Object3D | null>(null);
  const frameModelRef = useRef<((root: THREE.Object3D) => void) | null>(null);

  const kind = useMemo(() => inferModelKind(filePath, mimeType), [filePath, mimeType]);
  const url = useMemo(() => toLoadableUrl(filePath), [filePath]);
  const ext = useMemo(() => getExtension(filePath), [filePath]);

  const [loadError, setLoadError] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [hasAnimation, setHasAnimation] = useState<boolean>(false);
  const [isPlaying, setIsPlaying] = useState<boolean>(true);
  const isPlayingRef = useRef<boolean>(true);

  useEffect(() => {
    isPlayingRef.current = isPlaying;
  }, [isPlaying]);

  useEffect(() => {
    if (!containerRef.current || !kind) return;

    setLoadError(null);
    setIsLoading(true);
    setHasAnimation(false);
    setIsPlaying(true);

    applyMobilePatchesOnce();

    const container = containerRef.current;
    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x0b1220); // deep slate
    sceneRef.current = scene;

    const camera = new THREE.PerspectiveCamera(45, 1, 0.01, 1000);
    camera.position.set(0, 0.6, 2.0);
    cameraRef.current = camera;

    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.domElement.style.display = 'block';
    renderer.domElement.style.width = '100%';
    renderer.domElement.style.height = '100%';
    rendererRef.current = renderer;
    container.appendChild(renderer.domElement);

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = false;
    controls.enablePan = false;
    controlsRef.current = controls;

    // Lighting tuned to show materials well (GLB) while still showing STL/FBX geometry.
    scene.add(new THREE.AmbientLight(0xffffff, 0.7));
    const key = new THREE.DirectionalLight(0xffffff, 0.9);
    key.position.set(2.2, 3.0, 2.0);
    scene.add(key);
    const fill = new THREE.DirectionalLight(0x88ccff, 0.25);
    fill.position.set(-2.5, 1.2, -2.5);
    scene.add(fill);

    const grid = new THREE.GridHelper(10, 10, 0x334155, 0x1f2937);
    grid.position.y = -0.001;
    scene.add(grid);

    const cleanupModel = () => {
      if (modelRootRef.current) {
        scene.remove(modelRootRef.current);
        modelRootRef.current.traverse(obj => {
          const mesh = obj as THREE.Mesh;
          if (mesh.geometry) mesh.geometry.dispose?.();
          const mat = (mesh as any).material;
          if (Array.isArray(mat)) {
            mat.forEach(m => m?.dispose?.());
          } else {
            mat?.dispose?.();
          }
        });
        modelRootRef.current = null;
      }
      mixerRef.current = null;
    };

    const frameModel = (root: THREE.Object3D) => {
      root.updateMatrixWorld(true);

      const box = new THREE.Box3().setFromObject(root);
      if (box.isEmpty()) {
        return;
      }

      const center = box.getCenter(new THREE.Vector3());
      const sphere = box.getBoundingSphere(new THREE.Sphere());
      const radius = Math.max(sphere.radius, 0.1);

      controls.target.copy(center);

      const vFovRad = THREE.MathUtils.degToRad(camera.fov);
      const hFovRad = 2 * Math.atan(Math.tan(vFovRad / 2) * Math.max(camera.aspect, 0.1));
      const fitFov = Math.max(0.001, Math.min(vFovRad, hFovRad));
      const fitDist = radius / Math.sin(fitFov * 0.5);
      const dist = fitDist * 1.15;
      // Keep X at 0 to avoid introducing a right/left framing bias.
      const cameraDir = new THREE.Vector3(0, 0.7, 1).normalize();
      camera.position.copy(center).addScaledVector(cameraDir, dist);
      camera.lookAt(center);
      camera.near = Math.max(0.01, dist / 200);
      camera.far = Math.max(1000, dist * 20);
      camera.updateProjectionMatrix();
      controls.minDistance = Math.max(0.05, radius * 0.2);
      controls.maxDistance = Math.max(50, dist * 10);
      controls.update();
    };
    frameModelRef.current = frameModel;

    const manager = new THREE.LoadingManager();
    manager.onError = () => {
      // we'll handle via loader error callback too
    };

    const handleLoaded = (root: THREE.Object3D, animations?: THREE.AnimationClip[]) => {
      cleanupModel();
      modelRootRef.current = root;
      scene.add(root);
      frameModel(root);

      const anims = animations ?? [];
      if (anims.length > 0) {
        setHasAnimation(true);
        const mixer = new THREE.AnimationMixer(root);
        mixerRef.current = mixer;
        const action = mixer.clipAction(anims[0]!);
        action.reset();
        action.play();
      }

      // Give materials a sane default encoding.
      root.traverse(obj => {
        if (obj instanceof THREE.Mesh) {
          obj.castShadow = false;
          obj.receiveShadow = false;
          if ((obj.material as any)?.map) {
            (obj.material as any).map.colorSpace = THREE.SRGBColorSpace;
          }
        }
      });

      setIsLoading(false);
    };

    const handleError = (err: unknown) => {
      const msg = normalizeErrorMessage(err);
      setLoadError(msg || 'Failed to load model');
      setIsLoading(false);
    };

    try {
      if (kind === 'gltf') {
        const loader = new GLTFLoader(manager);
        loader.load(url, gltf => handleLoaded(gltf.scene, gltf.animations), undefined, handleError);
      } else if (kind === 'fbx') {
        const loader = new FBXLoader(manager);
        loader.load(
          url,
          fbx => handleLoaded(fbx, (fbx as any).animations ?? []),
          undefined,
          handleError
        );
      } else if (kind === 'stl') {
        const stlLoader = new STLLoader(manager);
        const finalizeGeometry = (geo: THREE.BufferGeometry) => {
          geo.computeBoundingBox();
          geo.center();
          geo.computeVertexNormals();
          const mat = new THREE.MeshStandardMaterial({
            color: 0xe2e8f0,
            roughness: 0.6,
            metalness: 0.05,
          });
          const mesh = new THREE.Mesh(geo, mat);
          mesh.rotateX(-Math.PI / 2);
          handleLoaded(mesh);
        };

        const fileLoader = new THREE.FileLoader(manager);
        fileLoader.setResponseType('arraybuffer');
        fileLoader.load(
          url,
          rawData => {
            try {
              const buffer =
                rawData instanceof ArrayBuffer
                  ? rawData
                  : ArrayBuffer.isView(rawData)
                    ? (() => {
                        const sourceBuffer = rawData.buffer;
                        if (sourceBuffer instanceof ArrayBuffer) {
                          return sourceBuffer.slice(
                            rawData.byteOffset,
                            rawData.byteOffset + rawData.byteLength
                          );
                        }
                        if (sourceBuffer instanceof SharedArrayBuffer) {
                          const source = new Uint8Array(
                            sourceBuffer,
                            rawData.byteOffset,
                            rawData.byteLength
                          );
                          const copy = new Uint8Array(rawData.byteLength);
                          copy.set(source);
                          return copy.buffer;
                        }
                        return null;
                      })()
                    : null;

              if (!buffer) {
                throw new Error('Unexpected STL payload type');
              }

              const text = new TextDecoder().decode(buffer);
              if (isLikelyHtmlPayload(text)) {
                throw new Error('Received HTML instead of STL data');
              }

              // Prefer three.js STL parser first; it handles standard binary and ASCII payloads.
              try {
                const geometry = stlLoader.parse(buffer);
                finalizeGeometry(geometry);
                return;
              } catch (binaryOrAutoParseError) {
                const asciiGeometry = parseAsciiStlGeometry(text);
                if (asciiGeometry) {
                  finalizeGeometry(asciiGeometry);
                  return;
                }
                throw binaryOrAutoParseError;
              }
            } catch (error) {
              handleError(error);
            }
          },
          undefined,
          handleError
        );
      }
    } catch (e) {
      handleError(e);
    }

    const resize = () => {
      const w = Math.max(1, container.clientWidth);
      const h = Math.max(1, container.clientHeight);
      renderer.setSize(w, h, true);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      if (modelRootRef.current && frameModelRef.current) {
        frameModelRef.current(modelRootRef.current);
      }
    };

    resizeObserverRef.current = new ResizeObserver(() => resize());
    resizeObserverRef.current.observe(container);
    resize();

    const animate = () => {
      rafRef.current = requestAnimationFrame(animate);
      const delta = clockRef.current.getDelta();
      if (controlsRef.current) controlsRef.current.update();
      if (mixerRef.current && isPlayingRef.current) mixerRef.current.update(delta);
      renderer.render(scene, camera);
    };
    animate();

    return () => {
      if (rafRef.current) cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
      resizeObserverRef.current?.disconnect();
      resizeObserverRef.current = null;
      cleanupModel();
      controls.dispose();
      renderer.dispose();
      container.removeChild(renderer.domElement);
      rendererRef.current = null;
      controlsRef.current = null;
      sceneRef.current = null;
      cameraRef.current = null;
      frameModelRef.current = null;
    };
  }, [kind, url]);

  useEffect(() => {
    if (!modelRootRef.current || !frameModelRef.current) {
      return;
    }
    frameModelRef.current(modelRootRef.current);
  }, [viewResetKey]);

  if (!kind) return null;

  return (
    <div className="rounded border border-slate-800/70 bg-slate-950/70 overflow-hidden h-full flex flex-col">
      {showHeader ? (
        <div className="flex items-center justify-between gap-2 px-2 py-1 border-b border-slate-800/70 bg-slate-900/50">
          <div className="text-[10px] text-slate-300 font-mono truncate">
            3D preview{ext ? ` (.${ext})` : ''}{' '}
            {ext === 'stl' ? <span className="text-slate-400">(STL has no color)</span> : null}
          </div>
          <div className="flex items-center gap-1">
            {hasAnimation ? (
              <button
                className="px-2 py-0.5 rounded border border-slate-700 text-[10px] text-slate-200 hover:bg-slate-800/60"
                onClick={() => setIsPlaying(p => !p)}
                type="button"
              >
                {isPlaying ? 'Pause' : 'Play'}
              </button>
            ) : null}
          </div>
        </div>
      ) : null}
      <div
        ref={containerRef}
        className="relative w-full flex-1 min-h-0"
        style={{
          height: typeof height === 'number' || typeof height === 'string' ? height : undefined,
        }}
        aria-label="3D model preview"
      >
        {isLoading ? (
          <div className="absolute inset-0 flex items-center justify-center text-[11px] text-slate-300">
            Loading 3D preview…
          </div>
        ) : null}
        {loadError ? (
          <div className="absolute inset-0 flex items-center justify-center text-[11px] text-rose-300 px-3 text-center">
            Failed to load preview: {loadError}
          </div>
        ) : null}
      </div>
    </div>
  );
}
