import { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { fetchArrayBufferWithSignedHeaders } from '../../shared/SecureMedia';
import type { AvatarAsset, AvatarSpeech } from './avatarPresentation';
/** Shared version of the sprite demo: blink atlas, gaze, breathing and output-audio mouth. */
export function SpriteAvatar({ asset, speech, reducedMotion }: { asset: AvatarAsset; speech: AvatarSpeech; reducedMotion: boolean }) {
  const host = useRef<HTMLDivElement>(null), current = useRef(speech); current.current = speech;
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    const target = host.current, sheet = asset.spriteSheet; if (!target || !sheet) return;
    let disposed = false, frame = 0, image: ImageBitmap | undefined;
    let renderer: THREE.WebGLRenderer;
    try { renderer = new THREE.WebGLRenderer({ alpha: true, antialias: true }); } catch { setError('Animated rendering is unavailable. Choose the Lucas GIF.'); return; }
    setError(null); renderer.setPixelRatio(Math.min(devicePixelRatio, 1.5)); renderer.setClearColor(0, 0); target.appendChild(renderer.domElement);
    const canvas = document.createElement('canvas'); canvas.width = canvas.height = 480;
    const ctx = canvas.getContext('2d')!;
    const texture = new THREE.CanvasTexture(canvas); texture.colorSpace = THREE.SRGBColorSpace;
    const uniforms = { map: { value: texture }, clock: { value: 0 }, gaze: { value: new THREE.Vector2() }, idle: { value: reducedMotion ? 0 : 1 } };
    const material = new THREE.ShaderMaterial({ transparent: true, uniforms,
      vertexShader: `varying vec2 vUv;uniform float clock;uniform float idle;uniform vec2 gaze;void main(){vUv=uv;vec3 p=position;float head=exp(-pow((uv.x-.5)/.42,4.)-pow((uv.y-.60)/.32,4.));p.x+=(gaze.x*.022+sin(clock*1.3)*.008)*head*idle;p.y+=(gaze.y*.012+sin(clock*1.7)*.004)*head*idle;float tilt=sin(clock*.85)*.018*head*idle;vec2 rel=p.xy-vec2(0.,.2);p.xy=vec2(0.,.2)+mat2(cos(tilt),-sin(tilt),sin(tilt),cos(tilt))*rel;p.y+=sin(clock*2.1)*.006*idle;gl_Position=projectionMatrix*modelViewMatrix*vec4(p,1.);}`,
      fragmentShader: `uniform sampler2D map;varying vec2 vUv;void main(){gl_FragColor=texture2D(map,vUv);
#include <tonemapping_fragment>
#include <colorspace_fragment>
}` });
    const geometry = new THREE.PlaneGeometry(2, 2, 40, 40), mesh = new THREE.Mesh(geometry, material);
    const scene = new THREE.Scene(); scene.add(mesh);
    const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, .01, 10); camera.position.z = 2;
    const resize = () => { const w = target.clientWidth, h = target.clientHeight; if (!w || !h) return; renderer.setSize(w, h); const a = w / h; camera.left = -a; camera.right = a; camera.updateProjectionMatrix(); const scale = Math.min(1, a); mesh.scale.setScalar(scale); };
    const observer = new ResizeObserver(resize); observer.observe(target); resize();
    const gaze = new THREE.Vector2();
    const pointer = (e: PointerEvent) => { const box = target.getBoundingClientRect(); gaze.set((e.clientX - box.left) / box.width * 2 - 1, 1 - (e.clientY - box.top) / box.height * 2); };
    const leave = () => gaze.set(0, 0);
    target.addEventListener('pointermove', pointer); target.addEventListener('pointerleave', leave);
    void fetchArrayBufferWithSignedHeaders(asset.url).then(bytes => createImageBitmap(new Blob([bytes]))).then(bitmap => { if (disposed) bitmap.close(); else image = bitmap; }).catch(() => { if (!disposed) setError('The sprite sheet could not load. Choose another avatar.'); });
    let mouth = 0, previous = performance.now();
    const draw = (now: number) => {
      if (disposed) return;
      const dt = Math.min((now - previous) / 1000, .05); previous = now;
      mouth += (current.current.mouth - mouth) * (1 - Math.exp(-dt * 23));
      if (image) {
        const phase = now / 1000 % 5, blink = !reducedMotion && phase > 4.5 && phase < 4.8;
        const index = blink ? sheet.blinkFrames[Math.min(sheet.blinkFrames.length - 1, Math.floor((phase - 4.5) / .3 * sheet.blinkFrames.length))] ?? sheet.idleFrame : sheet.idleFrame;
        const w = image.width / sheet.columns, h = image.height / sheet.rows;
        ctx.clearRect(0, 0, 480, 480); ctx.drawImage(image, index % sheet.columns * w, Math.floor(index / sheet.columns) * h, w, h, 0, 0, 480, 480);
        if (asset.mouth && mouth > .05) { const m = asset.mouth; ctx.fillStyle = '#532b38'; ctx.beginPath(); ctx.ellipse(m.x * 4.8, m.y * 4.8, m.width * 2.4, m.height * mouth * 2.4, 0, 0, Math.PI * 2); ctx.fill(); }
        texture.needsUpdate = true;
      }
      uniforms.clock.value = now / 1000; uniforms.gaze.value.lerp(gaze, 1 - Math.exp(-dt * 5));
      renderer.render(scene, camera); frame = requestAnimationFrame(draw);
    };
    frame = requestAnimationFrame(draw);
    return () => { disposed = true; cancelAnimationFrame(frame); observer.disconnect(); target.removeEventListener('pointermove', pointer); target.removeEventListener('pointerleave', leave); image?.close(); texture.dispose(); geometry.dispose(); material.dispose(); renderer.dispose(); renderer.domElement.remove(); };
  }, [asset.url, asset.spriteSheet, asset.mouth, reducedMotion]);
  return <div ref={host} className="storybook-sprite-avatar" role="img" aria-label={asset.name}>{error && <p role="alert">{error}</p>}</div>;
}
