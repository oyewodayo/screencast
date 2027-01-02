// src/editor/studio/Scene3DPreviewCanvas.tsx
//
// Stage 4 Three.js 3D Workspace Preview (`three` is already bundled in package.json).
// Renders a real interactive 3D camera, key/fill studio lighting, a 3D card/title stage
// with live canvas texture, an animated 3D particle field, and exposes a clean transparent-
// background PNG snapshot function so the 3D title can be placed straight onto the timeline.

import React, { useEffect, useRef, useState } from "react";
import * as THREE from "three";

export interface Scene3DPreviewCanvasProps {
  titleText?: string;
  particlesEnabled?: boolean;
  fovDeg?: number;
  className?: string;
  onCaptureReady?: (capturePng: (() => string | null) | null) => void;
}

export const Scene3DPreviewCanvas: React.FC<Scene3DPreviewCanvasProps> = ({
  titleText = "BRIEFCAST 3D",
  particlesEnabled = true,
  fovDeg = 45,
  className = "",
  onCaptureReady,
}) => {
  const mountRef = useRef<HTMLDivElement | null>(null);
  const [orbitYaw, setOrbitYaw] = useState(0.35);
  const [orbitPitch, setOrbitPitch] = useState(0.15);
  const yawRef = useRef(orbitYaw);
  const pitchRef = useRef(orbitPitch);
  yawRef.current = orbitYaw;
  pitchRef.current = orbitPitch;
  const onCaptureReadyRef = useRef(onCaptureReady);
  onCaptureReadyRef.current = onCaptureReady;

  useEffect(() => {
    const container = mountRef.current;
    if (!container) return;

    const width = Math.max(220, container.clientWidth || 260);
    const height = 150;

    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({
        antialias: true,
        alpha: true,
        preserveDrawingBuffer: true,
      });
    } catch {
      return;
    }
    renderer.setSize(width, height);
    renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
    container.innerHTML = "";
    container.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    const bgColor = new THREE.Color(0x090b10);
    scene.background = bgColor;

    const camera = new THREE.PerspectiveCamera(fovDeg, width / height, 0.1, 100);

    // Studio 3-point lighting
    scene.add(new THREE.AmbientLight(0xffffff, 0.6));
    const keyLight = new THREE.DirectionalLight(0x93c5fd, 1.45);
    keyLight.position.set(3, 4, 5);
    scene.add(keyLight);
    const rimLight = new THREE.DirectionalLight(0xf59e0b, 0.95);
    rimLight.position.set(-4, -2, -3);
    scene.add(rimLight);

    // Floor grid for 3D spatial orientation (hidden during transparent overlay capture)
    const grid = new THREE.GridHelper(8, 12, 0x334155, 0x1e293b);
    grid.position.y = -1.1;
    scene.add(grid);

    // 3D Title Card with extruded depth
    const texCanvas = document.createElement("canvas");
    texCanvas.width = 768;
    texCanvas.height = 288;
    const tctx = texCanvas.getContext("2d");
    if (tctx) {
      const grad = tctx.createLinearGradient(0, 0, 768, 288);
      grad.addColorStop(0, "#1d4ed8");
      grad.addColorStop(1, "#7c3aed");
      tctx.fillStyle = grad;
      tctx.fillRect(0, 0, 768, 288);
      tctx.strokeStyle = "rgba(255,255,255,0.28)";
      tctx.lineWidth = 6;
      tctx.strokeRect(8, 8, 752, 272);
      tctx.fillStyle = "#ffffff";
      tctx.font = "bold 68px ui-sans-serif, system-ui, sans-serif";
      tctx.textAlign = "center";
      tctx.textBaseline = "middle";
      tctx.fillText((titleText.trim() || "BRIEFCAST 3D").slice(0, 22), 384, 144);
    }
    const texture = new THREE.CanvasTexture(texCanvas);
    const cardGeom = new THREE.BoxGeometry(2.6, 0.98, 0.14);
    const cardMat = new THREE.MeshStandardMaterial({
      map: texture,
      roughness: 0.28,
      metalness: 0.22,
    });
    const cardMesh = new THREE.Mesh(cardGeom, cardMat);
    scene.add(cardMesh);

    // Optional 3D Particle System
    let particles: THREE.Points | null = null;
    let pGeom: THREE.BufferGeometry | null = null;
    let pMat: THREE.PointsMaterial | null = null;
    if (particlesEnabled) {
      const count = 160;
      const positions = new Float32Array(count * 3);
      for (let i = 0; i < count; i++) {
        positions[i * 3] = ((Math.sin(i * 12.9898) * 43758.5453) % 1) * 4 - 2;
        positions[i * 3 + 1] = ((Math.sin(i * 78.233) * 12345.678) % 1) * 2.4 - 1.0;
        positions[i * 3 + 2] = ((Math.cos(i * 45.164) * 9876.543) % 1) * 4 - 2;
      }
      pGeom = new THREE.BufferGeometry();
      pGeom.setAttribute("position", new THREE.BufferAttribute(positions, 3));
      pMat = new THREE.PointsMaterial({ color: 0x38bdf8, size: 0.055, transparent: true, opacity: 0.8 });
      particles = new THREE.Points(pGeom, pMat);
      scene.add(particles);
    }

    const renderAt = (t: number) => {
      const radius = 4.1;
      const yaw = yawRef.current + Math.sin(t * 0.4) * 0.08;
      const pitch = pitchRef.current;
      camera.position.set(
        Math.sin(yaw) * Math.cos(pitch) * radius,
        Math.sin(pitch) * radius,
        Math.cos(yaw) * Math.cos(pitch) * radius
      );
      camera.lookAt(0, 0, 0);
      if (particles) {
        particles.rotation.y = t * 0.12;
      }
      renderer.render(scene, camera);
    };

    const start = performance.now();
    // Expose high-res transparent PNG capture for placing onto the timeline as a real overlay.
    onCaptureReadyRef.current?.(() => {
      try {
        const prevW = width;
        const prevH = height;
        const prevPr = renderer.getPixelRatio();
        scene.background = null;
        grid.visible = false;
        renderer.setClearColor(0x000000, 0);
        renderer.setPixelRatio(1);
        renderer.setSize(960, 540, false);
        camera.aspect = 960 / 540;
        camera.updateProjectionMatrix();
        renderAt((performance.now() - start) * 0.001);
        const dataUrl = renderer.domElement.toDataURL("image/png");
        // Restore preview canvas immediately.
        scene.background = bgColor;
        grid.visible = true;
        renderer.setPixelRatio(prevPr);
        renderer.setSize(prevW, prevH, false);
        camera.aspect = prevW / prevH;
        camera.updateProjectionMatrix();
        renderAt((performance.now() - start) * 0.001);
        return dataUrl;
      } catch {
        return null;
      }
    });

    let raf = 0;
    const tick = () => {
      raf = requestAnimationFrame(tick);
      renderAt((performance.now() - start) * 0.001);
    };
    tick();

    return () => {
      onCaptureReadyRef.current?.(null);
      cancelAnimationFrame(raf);
      texture.dispose();
      cardGeom.dispose();
      cardMat.dispose();
      pGeom?.dispose();
      pMat?.dispose();
      renderer.dispose();
    };
  }, [titleText, particlesEnabled, fovDeg]);

  return (
    <div className={`flex flex-col gap-1 ${className}`}>
      <div
        ref={mountRef}
        onPointerMove={(e) => {
          if (e.buttons !== 1) return;
          setOrbitYaw((y) => y - e.movementX * 0.01);
          setOrbitPitch((p) => Math.max(-1.1, Math.min(1.1, p + e.movementY * 0.01)));
        }}
        title="Drag to orbit 3D camera"
        className="w-full h-[150px] rounded overflow-hidden ring-1 ring-white/10 cursor-grab active:cursor-grabbing bg-black touch-none"
      />
      <div className="flex items-center justify-between text-[10px] text-white/45">
        <span>3D Camera · Drag to orbit</span>
        <span className="font-mono">FOV {fovDeg}°</span>
      </div>
    </div>
  );
};

export default Scene3DPreviewCanvas;
