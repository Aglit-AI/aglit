import { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { VRMLoaderPlugin, VRMUtils, type VRM } from '@pixiv/three-vrm';
import { fetchArrayBufferWithSignedHeaders } from '../../shared/SecureMedia';
import type { AvatarSpeech } from './avatarPresentation';
/** The same VRM 0/1 loader handles built-in and user-imported avatars. */
export function VrmAvatar({ url, speech, reducedMotion }: { url: string; speech: AvatarSpeech; reducedMotion: boolean }) {
  const host = useRef<HTMLDivElement>(null);
  const current = useRef(speech); current.current = speech;
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    const target = host.current; if (!target) return;
    let disposed = false, frame = 0, vrm: VRM | undefined;
    let renderer: THREE.WebGLRenderer;
    try { renderer = new THREE.WebGLRenderer({ alpha: true, antialias: true }); } catch { setError('3D rendering is unavailable. Choose an image or GIF.'); return; }
    setError(null);
    renderer.setPixelRatio(Math.min(devicePixelRatio, 1.5)); renderer.setClearColor(0, 0);
    target.appendChild(renderer.domElement);
    const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(30, 1, .01, 100);
    scene.add(new THREE.HemisphereLight(0xffffff, 0x887766, 2));
    const light = new THREE.DirectionalLight(0xffffff, 2); light.position.set(1, 3, 3); scene.add(light);
    let head: THREE.Object3D | null = null;
    const resize = () => { const w = target.clientWidth, h = target.clientHeight; if (!w || !h) return; renderer.setSize(w, h); camera.aspect = w / h; camera.updateProjectionMatrix(); };
    const observer = new ResizeObserver(resize); observer.observe(target); resize();
    const load = async () => {
      try {
        const bytes = await fetchArrayBufferWithSignedHeaders(url); if (disposed) return;
        const loader = new GLTFLoader(); loader.register(parser => new VRMLoaderPlugin(parser));
        const gltf = await loader.parseAsync(bytes, new URL('.', new URL(url, location.href)).href);
        const candidate = gltf.userData.vrm as VRM | undefined;
        if (!candidate) { VRMUtils.deepDispose(gltf.scene); throw Error('Not a VRM model'); }
        if (disposed) { VRMUtils.deepDispose(candidate.scene); return; }
        vrm = candidate; VRMUtils.rotateVRM0(vrm); scene.add(vrm.scene);
        for (const [name, angle] of [['leftUpperArm', 1.15], ['rightUpperArm', -1.15]] as const) {
          const bone = vrm.humanoid.getNormalizedBoneNode(name); if (bone) bone.rotation.z = angle;
        }
        vrm.update(0); scene.updateMatrixWorld(true);
        head = vrm.humanoid.getNormalizedBoneNode('head');
        const box = new THREE.Box3().setFromObject(vrm.scene), size = box.getSize(new THREE.Vector3());
        const focus = head?.getWorldPosition(new THREE.Vector3()) ?? box.getCenter(new THREE.Vector3());
        focus.y -= size.y * .1;
        camera.position.set(focus.x, focus.y, focus.z + Math.max(.5, size.y * 1.4)); camera.lookAt(focus);
      } catch { if (!disposed) setError('This VRM could not load. Choose an image, GIF, or another VRM.'); }
    };
    void load();
    let previous = performance.now();
    const draw = (time: number) => {
      if (disposed) return;
      const dt = Math.min((time - previous) / 1000, .05); previous = time;
      if (vrm) {
        vrm.expressionManager?.setValue('aa', current.current.mouth);
        vrm.expressionManager?.setValue('blink', reducedMotion ? 0 : Math.max(0, 1 - Math.abs((time / 1000 % 4.8) - 4.5) / .12));
        if (head) { head.rotation.y = reducedMotion ? 0 : Math.sin(time / 2200) * .035; head.rotation.z = reducedMotion ? 0 : Math.sin(time / 3100) * .025; }
        vrm.update(reducedMotion ? 0 : dt);
      }
      renderer.render(scene, camera); frame = requestAnimationFrame(draw);
    };
    frame = requestAnimationFrame(draw);
    return () => { disposed = true; cancelAnimationFrame(frame); observer.disconnect(); if (vrm) VRMUtils.deepDispose(vrm.scene); renderer.dispose(); renderer.domElement.remove(); };
  }, [url, reducedMotion]);
  return <div ref={host} className="storybook-vrm-avatar" role="img" aria-label="3D avatar">{error && <p role="alert">{error}</p>}</div>;
}
