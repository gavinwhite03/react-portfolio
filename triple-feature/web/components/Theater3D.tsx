"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import type * as T from "three";
import { withBase } from "@/lib/basePath";

/**
 * The auditorium from public/theater (exported from the Blender model, see scripts/export-theater.py), seen from the
 * middle seat of the top row. The page itself is "projected": it's real DOM, placed on the model's screen with a CSS 3D
 * transform from the same camera, so it stays clickable, scrollable and selectable.
 *
 * `lights`: "up" when you come in and find your seat, "down" once you press Play.
 * `seated`: false behind the black intro; when it turns true you walk down the row into your seat and the projector
 * flickers on, bringing the page up on the screen.
 */

const MODEL = withBase("/theater/theater.glb");
const SEATS = withBase("/theater/theater.json");
// The baked lighting (scripts/bake-theater.py): one lightmap, a light group per channel (R fixtures, G screen,
// B ambient occlusion), mixed per pixel below so each group can still fade and change colour
const BAKE = withBase("/theater/bake.webp");
const BAKE_META = withBase("/theater/bake.json");
// how bright each baked group shows (the bake is normalised: 1 = its brightest 0.4% of texels)
const FIX_GAIN = 0.4;
const SCR_GAIN = 0.22;
// the exit signs' red spill on the walls around them (always on, like real ones)
const EXIT_GLOW: [number, number, number] = [0.4, 0.02, 0.02];
// The screen's front face, in the model's (glTF, Y-up) units: it faces +X. The model's screen is 2.39:1 (15.6 high,
// centred at y 11.75); ours is taller, about 2.1:1, grown mostly upward, so pages have more room. The projected page
// covers the model's own surface, and the masking frame is built to this size.
const SCREEN = { x: -24.33, y: 12.5, z: 0, w: 37.3, h: 17.6 };
// The black masking around the screen (with a lit lip at its inner edge), in model units
const FRAME = { side: 1.5, tb: 1.1 };
const TOP_ROW = 8; 
const MID_SEAT = 8;
const COLS = 17;

let gl2: boolean | null = null;
export function webglAvailable(): boolean {
  if (gl2 === null) {
    try {
      gl2 = !!document.createElement("canvas").getContext("webgl2");
    } catch {
      gl2 = false;
    }
  }
  return gl2;
}

type Props = {
  lights: "up" | "down";
  seated: boolean;
  backdrop?: ReactNode;
  children: ReactNode;
  onFail: () => void;
};

export function Theater3D({ lights, seated, backdrop, children, onFail }: Props) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const overlayRef = useRef<HTMLDivElement>(null);
  const [screenEl, setScreenEl] = useState<HTMLDivElement | null>(null); // for the portal
  const elRef = useRef<HTMLDivElement | null>(null); // the same element, for the effects that move and size it
  const [ready, setReady] = useState(false);
  // Zoom: the camera closes in until the screen covers the window, then the page simply fills the window ("full")
  // and the 3D room is unloaded: you can't see it, so it shouldn't cost anything. Back to your seat rebuilds it on a
  // fresh canvas (`gen`), starting zoomed in and easing back out.
  const [zoomed, setZoomed] = useState(false);
  const [full, setFull] = useState(false);
  const [gen, setGen] = useState(0);
  const entered = useRef(false); // walked in and the projector's on: later rebuilds (back from zoom) skip all that
  const goFull = useCallback(() => setFull(true), []);
  const live = useRef({ lights, seated, onFail, zoomed, goFull });
  useLayoutEffect(() => {
    live.current = { lights, seated, onFail, zoomed, goFull };
  });
  const unzoom = useCallback(() => {
    setZoomed(false);
    setFull((f) => {
      if (f) setGen((g) => g + 1);
      return false;
    });
  }, []);
  useEffect(() => {
    if (!zoomed) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && unzoom();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [zoomed, unzoom]);

  // The projected page: a plain element mapped onto the screen's four corners with one perspective matrix3d (a
  // single flat element hit-tests reliably, unlike nested preserve-3d layers); React portals into it. It outlives
  // the 3D room, so the page keeps its state while zoomed in.
  useEffect(() => {
    const overlay = overlayRef.current;
    if (!overlay) return;
    const el = document.createElement("div");
    el.className = "screen3d";
    // dark until the projector comes on
    el.style.opacity = "0";
    el.style.visibility = "hidden";
    overlay.appendChild(el);
    elRef.current = el;
    setScreenEl(el);
    return () => el.remove();
  }, []);

  // Zoomed all the way: the screen is the whole window, laid flat
  useEffect(() => {
    const el = elRef.current;
    if (!full || !screenEl || !el) return;
    const lay = () => {
      const W = window.innerWidth;
      const H = window.innerHeight;
      const s = Math.min(1.5, Math.max(0.8, Math.min(H / 600, W / 1150)));
      const w = Math.round(W / s);
      const h = Math.round(H / s);
      el.style.width = `${w}px`;
      el.style.height = `${h}px`;
      el.style.transform = `scale(${s})`;
      el.style.setProperty("--vis-w", `${w}px`);
      el.style.setProperty("--vw", `${w / 100}px`);
      el.style.setProperty("--vh", `${h / 100}px`);
      el.dataset.short = h < 470 ? "1" : "";
      el.style.opacity = "1";
      el.style.visibility = "visible";
      el.style.pointerEvents = "";
    };
    lay();
    window.addEventListener("resize", lay);
    return () => window.removeEventListener("resize", lay);
  }, [full, screenEl]);

  useEffect(() => {
    const canvas = canvasRef.current;
    const el = elRef.current;
    if (!canvas || !screenEl || !el || full) return;
    let disposed = false;
    let raf = 0;
    const cleanups: (() => void)[] = [];
    // coming back from zoomed in: no walk in, no projector warm-up, and the page stays laid flat until the room is up
    const resuming = entered.current;
    let hold = resuming;
    cleanups.push(() => setReady(false));

    (async () => {
      const THREE = await import("three");
      const [{ GLTFLoader }, { DRACOLoader }] = await Promise.all([
        import("three/examples/jsm/loaders/GLTFLoader.js"),
        import("three/examples/jsm/loaders/DRACOLoader.js"),
      ]);
      if (disposed) return;

      const renderer = new THREE.WebGLRenderer({
        canvas,
        antialias: false,
        powerPreference: "high-performance",
      });
      // The room is still almost all the time, so it isn't redrawn every frame: it's rendered into a buffer at full
      // resolution with 4x antialiasing once things settle (and at 1x while the lights fade or the mouse moves), and
      // each frame only draws that buffer. Sharp on a 2x display, cheap on a laptop GPU.
      const prHi = Math.min(window.devicePixelRatio, 2);
      const prLo = Math.min(window.devicePixelRatio, 1);
      renderer.setPixelRatio(prHi);
      const hi = new THREE.WebGLRenderTarget(1, 1, {
        type: THREE.HalfFloatType,
        samples: 4,
      });
      const lo = new THREE.WebGLRenderTarget(1, 1, {
        type: THREE.HalfFloatType,
        samples: 2,
      });
      cleanups.push(() => {
        hi.dispose();
        lo.dispose();
      });
      const shown = new THREE.MeshBasicMaterial({
        map: hi.texture,
        depthTest: false,
        depthWrite: false,
      });
      const composite = new THREE.Scene();
      composite.add(new THREE.Mesh(new THREE.PlaneGeometry(2, 2), shown));
      const flat = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
      renderer.outputColorSpace = THREE.SRGBColorSpace;
      renderer.toneMapping = THREE.ACESFilmicToneMapping;
      renderer.toneMappingExposure = 0.9;
      cleanups.push(() => {
        renderer.dispose();
        renderer.forceContextLoss(); // hand the GPU memory back now, not whenever the browser gets round to it
      });

      const scene = new THREE.Scene();
      cleanups.push(() =>
        scene.traverse((o) => {
          const mesh = o as T.Mesh;
          if (!mesh.isMesh) return;
          mesh.geometry.dispose();
          for (const m of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) {
            for (const v of Object.values(m)) if (v && (v as T.Texture).isTexture) (v as T.Texture).dispose();
            m.dispose();
          }
        }),
      );
      scene.background = new THREE.Color(0x020001);
      scene.fog = new THREE.FogExp2(0x040102, 0.01);
      const camera = new THREE.PerspectiveCamera(40, 1, 0.05, 200);

      // ---- light: the screen washes the room; the house lights fade down when the show starts
      // (a wide spot from the screen; an area light would be truer but costs too much per pixel on laptops and phones)
      const screenLight = new THREE.SpotLight(0xe6ebff, 0, 90, 1.1, 0.9, 1.4);
      screenLight.position.set(SCREEN.x + 1, SCREEN.y, SCREEN.z);
      screenLight.target.position.set(20, 7, 0);
      scene.add(screenLight, screenLight.target);
      // the house lights: one per modeled ceiling fixture, added once the room loads (see below)
      const house: (T.SpotLight | T.DirectionalLight)[] = [];
      const halos: T.PointLight[] = []; // the glow each fixture throws on the ceiling and walls around it
      // what bounces back up off the floor and seats while the house lights are on: it's what lights the ceiling
      // (a hemisphere light's "ground" colour falls on surfaces facing down)
      const hemi = new THREE.HemisphereLight(0x3a2c28, 0x8a5c3c, 0.1);
      scene.add(hemi);
      // the light coming back off the screen onto the faces of the seats, a touch of fill so the rows read
      const fill = new THREE.DirectionalLight(0xdfe4ff, 0.06);
      fill.position.set(SCREEN.x, SCREEN.y + 4, 0);
      fill.target.position.set(20, 6, 0);
      scene.add(fill, fill.target);

      scene.add(makeFrame(THREE));

      // ---- camera: the middle seat of the top row (placed once the seats load), framed on the screen
      const eye = new THREE.Vector3(20.6, 12.4, 0);
      // where you start: standing at the end of the row, a few seats along (set from the seat's size once it loads)
      const stand = new THREE.Vector3(0.4, 1.0, 2.6);
      const look = new THREE.Vector3(SCREEN.x, SCREEN.y, SCREEN.z);
      let vis = { w: 1000, h: 400, s: 1 };
      // the screen's corners as you see them: top-left, top-right, bottom-right, bottom-left (you face -X, so left is +Z)
      const corners = [
        new THREE.Vector3(SCREEN.x, SCREEN.y + SCREEN.h / 2, SCREEN.z + SCREEN.w / 2),
        new THREE.Vector3(SCREEN.x, SCREEN.y + SCREEN.h / 2, SCREEN.z - SCREEN.w / 2),
        new THREE.Vector3(SCREEN.x, SCREEN.y - SCREEN.h / 2, SCREEN.z - SCREEN.w / 2),
        new THREE.Vector3(SCREEN.x, SCREEN.y - SCREEN.h / 2, SCREEN.z + SCREEN.w / 2),
      ];
      const v = new THREE.Vector3();
      let lastTransform = "";
      const place = () => {
        if (hold) return;
        const W = window.innerWidth;
        const H = window.innerHeight;
        const p = corners.map((c) => {
          v.copy(c).project(camera);
          return [((v.x + 1) / 2) * W, ((1 - v.y) / 2) * H];
        });
        const t = quadTransform(vis.w, vis.h, p);
        if (t !== lastTransform) {
          el.style.transform = t;
          lastTransform = t;
        }
      };

      // the framing from the seat, and the framing zoomed in on the screen; `zoom` eases between them
      const view = { tanBase: 0.4, tanZoom: 0.4, lookBase: SCREEN.y };
      let zoom = resuming ? 1 : 0;
      let wentFull = false;
      const ez = (x: number) => x * x * (3 - 2 * x);
      const applyZoom = () => {
        const z = ez(zoom);
        const tan = view.tanBase + (view.tanZoom - view.tanBase) * z;
        camera.fov = (2 * Math.atan(tan) * 180) / Math.PI;
        camera.updateProjectionMatrix();
        look.set(SCREEN.x, view.lookBase + (SCREEN.y - view.lookBase) * z, SCREEN.z);
      };
      let sharp = false; // the buffer on show is the full-resolution one, and current
      let settleAt = 0;
      const fit = () => {
        const W = window.innerWidth;
        const H = window.innerHeight;
        renderer.setSize(W, H, false);
        hi.setSize(Math.round(W * prHi), Math.round(H * prHi));
        lo.setSize(Math.round(W * prLo), Math.round(H * prLo));
        sharp = false;
        settleAt = 0;
        const A = W / H;
        const d = eye.x - SCREEN.x;
        // Preferably the screen takes about three quarters of the width, with the room around it, and at least half the
        // height. Always keep the whole screen and its frame in view, unless that would make it too small to read
        // (phones held upright): then lean in, the sides run off the edges and the page keeps to the middle.
        const tanFitW = SCREEN.w / 2 / 0.74 / d / A;
        const tanMinH = SCREEN.h / 0.5 / 2 / d;
        const tanFitH = (SCREEN.h / 2 + FRAME.tb + 0.4) / 0.84 / d;
        const tanFull = (SCREEN.w / 2 + FRAME.side + 0.5) / d / A;
        const fullH = (SCREEN.h / (2 * tanFull * d)) * H;
        const lean = Math.max(tanFitH, Math.min(tanFitW, tanMinH));
        const tanV = fullH >= 240 ? Math.max(tanFull, lean) : lean;
        camera.aspect = A;
        // zoomed: the screen covers the whole window (then the page takes over, laid flat)
        view.tanBase = tanV;
        view.tanZoom = Math.min(tanV, SCREEN.h / 2 / d, SCREEN.w / 2 / d / A);
        // Screen size on the page, in CSS px, and the page scale on it: about 1:1 at a laptop's screen height,
        // bigger on large monitors, and never so small on a phone that the type gets hard to read
        const realH = (SCREEN.h / (2 * tanV * d)) * H;
        const realW = realH * (SCREEN.w / SCREEN.h);
        const s = Math.min(1.6, Math.max(0.8, realH / 560));
        vis = { w: Math.round(realW / s), h: Math.round(realH / s), s };
        // aim (almost) straight at the screen: it sits just above the middle, with the rows in front below
        view.lookBase = SCREEN.y - 0.05 * d * tanV;
        applyZoom();
        camera.position.copy(eye);
        camera.lookAt(look);
        camera.updateMatrixWorld();
        if (hold) return;
        el.style.width = `${vis.w}px`;
        el.style.height = `${vis.h}px`;
        // how much of the screen is actually on the page (all of it, except on narrow screens)
        const visW = Math.min(vis.w, Math.floor(W / s) - 8);
        el.style.setProperty("--vis-w", `${visW}px`);
        el.style.setProperty("--vw", `${visW / 100}px`);
        el.style.setProperty("--vh", `${vis.h / 100}px`);
        // a short screen drops decoration so the page's content fits (see .screen3d[data-short] in globals.css)
        el.dataset.short = vis.h < 470 ? "1" : "";
        place();
      };
      fit();
      window.addEventListener("resize", fit);
      cleanups.push(() => window.removeEventListener("resize", fit));

      // a little parallax with the mouse: you're sitting, not on a tripod. (No idle sway: moving the page every frame
      // would have the browser re-rasterize its text constantly.)
      const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      const pointer = { x: 0, y: 0, tx: 0, ty: 0 };
      const onMove = (e: PointerEvent) => {
        if (e.pointerType !== "mouse") return;
        pointer.tx = (e.clientX / window.innerWidth) * 2 - 1;
        pointer.ty = (e.clientY / window.innerHeight) * 2 - 1;
      };
      window.addEventListener("pointermove", onMove);
      cleanups.push(() => window.removeEventListener("pointermove", onMove));

      // ---- load the room
      const draco = new DRACOLoader().setDecoderPath(withBase("/draco/"));
      const loader = new GLTFLoader().setDRACOLoader(draco);
      cleanups.push(() => draco.dispose());
      const timeout = window.setTimeout(() => {
        console.warn("theater: model load timed out");
        if (!disposed) live.current.onFail();
      }, 25000);
      cleanups.push(() => clearTimeout(timeout));
      // the lightmap loads alongside; without it the room is lit live, as before
      const bakeP = Promise.all([
        new THREE.TextureLoader().loadAsync(BAKE),
        fetch(BAKE_META).then((r) =>
          r.ok ? (r.json() as Promise<{ fix: number; scr: number }>) : Promise.reject(r.status),
        ),
      ]).catch((err) => {
        console.warn("theater: no baked lighting, lighting the room live", err);
        return null;
      });
      let gltf: Awaited<ReturnType<typeof loader.loadAsync>>;
      let seatData: { seats: number[][] };
      try {
        [gltf, seatData] = await Promise.all([
          loader.loadAsync(MODEL),
          fetch(SEATS).then((r) => (r.ok ? r.json() : Promise.reject(r.status))),
        ]);
      } catch (err) {
        console.warn("theater: model failed to load", err);
        if (!disposed) live.current.onFail();
        return;
      }
      clearTimeout(timeout);
      if (disposed) return;
      const room = gltf.scene;

      // The model's screen surface sits under the projected page; keep it a dim, matte white
      const scr = room.getObjectByName("Screen");
      scr?.traverse((o) => {
        if ((o as T.Mesh).isMesh)
          (o as T.Mesh).material = new THREE.MeshBasicMaterial({
            color: 0x141113,
          });
      });

      // Emissive bits (the ceiling fixtures, exit signs) follow the house lights. Textures get full anisotropic
      // filtering: the walls are a fine carpet texture seen edge-on, which otherwise breaks up into sparkly noise.
      const aniso = renderer.capabilities.getMaxAnisotropy();
      const glowing: { m: T.MeshStandardMaterial; base: number }[] = [];
      const seatRoot = room.getObjectByName("Seat");
      const isSeat = (o: T.Object3D) => {
        for (let p: T.Object3D | null = o; p; p = p.parent) if (p === seatRoot) return true;
        return false;
      };
      room.traverse((o) => {
        const mesh = o as T.Mesh;
        if (!mesh.isMesh) return;
        for (const m of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) {
          const sm = m as T.MeshStandardMaterial;
          for (const tex of [sm.map, sm.normalMap, sm.roughnessMap, sm.metalnessMap, sm.emissiveMap, sm.aoMap]) {
            if (tex) {
              tex.anisotropy = aniso;
              tex.needsUpdate = true;
            }
          }
          if (sm.emissive && sm.emissive.getHex() !== 0) glowing.push({ m: sm, base: sm.emissiveIntensity });
          // The walls and ceiling came out of Blender fully metallic; with nothing to reflect, metal renders black
          // whatever light falls on it. Make the room's surfaces matte (the seats keep their own materials).
          if (sm.isMeshStandardMaterial && sm.metalness === 1 && !sm.metalnessMap && !isSeat(o)) sm.metalness = 0;
        }
      });

      // The house lights come from the model's own ceiling fixtures: find the small pieces hanging at ceiling height,
      // group them by position, and put a downlight just under each fixture's face. The fixtures' lenses glow with it.
      room.updateMatrixWorld(true);
      const hb = new THREE.Box3();
      const hs = new THREE.Vector3();
      const fixtures = new Map<string, { x: number; z: number; y: number }>();
      const lens = new THREE.MeshStandardMaterial({
        color: 0x2a2018,
        emissive: 0xffc890,
        emissiveIntensity: 1,
        roughness: 0.6,
      });
      // up: warm white; down (after Play): a soft red, low
      const tint = {
        house: [new THREE.Color(0xff4c42), new THREE.Color(0xffbf80)],
        halo: [new THREE.Color(0xff5248), new THREE.Color(0xffc48a)],
        lens: [new THREE.Color(0xff5a50), new THREE.Color(0xffc890)],
        bounce: [new THREE.Color(0x5a1616), new THREE.Color(0x8a5c3c)],
      };
      room.traverse((o) => {
        const mesh = o as T.Mesh;
        if (!mesh.isMesh || o.name === "Screen") return;
        hb.setFromObject(o);
        hb.getSize(hs);
        if (hb.min.y < 22 || hs.x > 4 || hs.z > 4) return;
        const c = hb.getCenter(new THREE.Vector3());
        const key = `${Math.round(c.x)},${Math.round(c.z)}`;
        const f = fixtures.get(key);
        fixtures.set(key, {
          x: c.x,
          z: c.z,
          y: Math.min(f?.y ?? Infinity, hb.min.y),
        });
        // the lowest, flat piece of each fixture is its lens
        if (hs.y < 0.25) mesh.material = lens;
      });
      glowing.push({ m: lens, base: 1 });

      // Baked: the room's surfaces read their light from the lightmap and need no lights at all. They become unlit
      // materials whose light is the three baked groups, each scaled by a colour set per frame (bakeU). Glowing
      // parts keep their own materials; only the seats and the screen's frame are still lit live.
      const bake = await bakeP;
      const bakeU = bake
        ? {
            uFix: { value: new THREE.Color() },
            uScr: { value: new THREE.Color() },
            uAmb: { value: new THREE.Color() },
            // parked far below the room until the signs are found
            uExit: { value: [new THREE.Vector3(0, -999, 0), new THREE.Vector3(0, -999, 0)] },
            uExitCol: { value: new THREE.Color(...EXIT_GLOW) },
          }
        : null;
      let houseBase = 900 / Math.max(1, fixtures.size); // per light, when lit live
      if (bake && bakeU) {
        const [tex] = bake;
        tex.flipY = false; // glTF's UV convention
        tex.colorSpace = THREE.NoColorSpace; // it's data: gamma-encoded light levels, decoded in the shader
        tex.channel = 1; // the model's second UV map, the lightmap layout
        tex.anisotropy = aniso;
        // the exit signs: small, red, glowing. They weren't in the bake, so their light is a soft falloff around each
        // one, worked out per pixel (cheap: no shadows, just distance)
        const signs: T.Vector3[] = [];
        room.traverse((o) => {
          const mesh = o as T.Mesh;
          if (!mesh.isMesh || Array.isArray(mesh.material)) return;
          const e = (mesh.material as T.MeshStandardMaterial).emissive;
          if (!e || e.r < 0.5 || e.g > 0.1 || e.b > 0.2) return;
          const box = new THREE.Box3().setFromObject(mesh);
          if (box.getSize(new THREE.Vector3()).length() < 3) signs.push(box.getCenter(new THREE.Vector3()));
        });
        signs.slice(0, 2).forEach((c, i) => bakeU.uExit.value[i].copy(c));
        const made = new Map<string, T.Material>();
        const bakedOf = (m: T.Material) => {
          let b = made.get(m.uuid);
          if (!b) {
            const sm = m as T.MeshStandardMaterial;
            const mb = new THREE.MeshBasicMaterial({
              map: sm.map ?? null,
              color: sm.color ?? 0xffffff,
              side: sm.side,
              transparent: sm.transparent,
              opacity: sm.opacity,
              alphaTest: sm.alphaTest,
              lightMap: tex,
            });
            mb.onBeforeCompile = (sh) => {
              Object.assign(sh.uniforms, bakeU);
              sh.fragmentShader = sh.fragmentShader
                .replace(
                  "void main() {",
                  "uniform vec3 uFix;\nuniform vec3 uScr;\nuniform vec3 uAmb;\nuniform vec3 uExit[2];\nuniform vec3 uExitCol;\nvarying vec3 vWPos;\nvoid main() {",
                )
                .replace(
                  "reflectedLight.indirectDiffuse += lightMapTexel.rgb * lightMapIntensity * RECIPROCAL_PI;",
                  [
                    "vec3 bk = pow( lightMapTexel.rgb, vec3( 4.4, 3.3, 2.2 ) );",
                    "reflectedLight.indirectDiffuse += bk.r * uFix + bk.g * uScr + bk.b * uAmb;",
                    "for ( int i = 0; i < 2; i++ ) { vec3 d = vWPos - uExit[ i ]; reflectedLight.indirectDiffuse += uExitCol / ( 1.0 + dot( d, d ) * 0.35 ); }",
                  ].join("\n\t\t"),
                );
              sh.vertexShader = sh.vertexShader
                .replace("void main() {", "varying vec3 vWPos;\nvoid main() {")
                .replace("#include <project_vertex>", "#include <project_vertex>\n\tvWPos = ( modelMatrix * vec4( transformed, 1.0 ) ).xyz;");
            };
            mb.customProgramCacheKey = () => "baked-room";
            made.set(m.uuid, (b = mb));
          }
          return b;
        };
        room.traverse((o) => {
          const mesh = o as T.Mesh;
          if (!mesh.isMesh || o.name === "Screen" || isSeat(o) || !mesh.geometry.attributes.uv1) return;
          const ms = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
          if (ms.some((m) => m === lens || ((m as T.MeshStandardMaterial).emissive?.getHex() ?? 0) !== 0)) return;
          mesh.material = Array.isArray(mesh.material) ? ms.map(bakedOf) : bakedOf(mesh.material);
        });
        // the seats still want the house lights: one soft light from above stands in for the six
        const h = new THREE.DirectionalLight(0xffbf80, 0);
        h.position.set(0, 30, 6);
        h.target.position.set(4, 0, 0);
        scene.add(h, h.target);
        house.push(h);
        houseBase = 1.4;
      }
      for (const f of bake ? [] : fixtures.values()) {
        const p = new THREE.SpotLight(0xffbf80, 0, 60, 1.2, 0.85, 1.7);
        p.position.set(f.x, f.y - 0.12, f.z);
        p.target.position.set(f.x, 0, f.z);
        scene.add(p, p.target);
        house.push(p);
        const h = new THREE.PointLight(0xffc48a, 0, 26, 1.6);
        h.position.set(f.x, f.y - 1.4, f.z);
        scene.add(h);
        halos.push(h);
      }

      // One seat in the file, 204 in the room: draw them instanced. Skip the one we're sitting in.
      const seat = room.getObjectByName("Seat");
      const mats = seatData.seats.map((a) => new THREE.Matrix4().fromArray(a));
      const box = new THREE.Box3();
      if (seat) {
        seat.updateMatrixWorld(true);
        const inv = new THREE.Matrix4().copy(seat.matrixWorld).invert();
        const mine = TOP_ROW * COLS + MID_SEAT;
        seat.traverse((o) => {
          const mesh = o as T.Mesh;
          if (!mesh.isMesh) return;
          const local = new THREE.Matrix4().multiplyMatrices(inv, mesh.matrixWorld);
          const inst = new THREE.InstancedMesh(mesh.geometry, mesh.material, mats.length);
          const m = new THREE.Matrix4();
          mats.forEach((s, i) => {
            m.multiplyMatrices(s, local);
            if (i === mine) {
              mesh.geometry.computeBoundingBox();
              box.union(mesh.geometry.boundingBox!.clone().applyMatrix4(m));
              m.makeScale(0, 0, 0);
            }
            inst.setMatrixAt(i, m);
          });
          inst.computeBoundingSphere();
          room.add(inst);
        });
        seat.removeFromParent();
        if (!box.isEmpty()) {
          // your head: a little forward of the seat back, a hand above its top
          const c = box.getCenter(new THREE.Vector3());
          const size = box.getSize(new THREE.Vector3());
          eye.set(c.x - size.x * 0.1, box.max.y + size.y * 0.08, c.z);
          stand.set(size.x * 0.25, size.y * 0.75, size.z * 3.4);
        }
      }
      scene.add(room);
      hold = false;
      fit();
      setReady(true);

      // ---- loop
      const clock = new THREE.Clock();
      let lastFrame = 0;
      let lightLevel = live.current.lights === "up" ? 1 : 0;
      const base = eye;
      const WALK = reduced ? 0 : 2.6; // seconds down the row
      const WARM = reduced ? 0.3 : 1.0; // seconds for the projector to come up
      let enterAt = resuming ? -1000 : -1;
      let lastOn = -1;
      const ease = (x: number) => x * x * x * (x * (x * 6 - 15) + 10);
      const tick = () => {
        raf = requestAnimationFrame(tick);
        // ~30fps is plenty for a light fade and the parallax
        if (clock.getElapsedTime() - lastFrame < 1 / 31) return;
        const t = clock.elapsedTime;
        const dt = Math.min(t - lastFrame, 0.1);
        lastFrame = t;

        const target = live.current.lights === "up" ? 1 : 0;
        const fading = Math.abs(target - lightLevel) > 0.004;
        lightLevel = fading ? lightLevel + (target - lightLevel) * Math.min(1, dt * 1.4) : target;
        let moving = false;
        if (!reduced) {
          moving = Math.abs(pointer.tx - pointer.x) + Math.abs(pointer.ty - pointer.y) > 0.002;
          pointer.x += (pointer.tx - pointer.x) * Math.min(1, dt * 2.5);
          pointer.y += (pointer.ty - pointer.y) * Math.min(1, dt * 2.5);
        }

        const zt = live.current.zoomed ? 1 : 0;
        const zooming = Math.abs(zt - zoom) > 0.002;
        zoom = zooming ? zoom + (zt - zoom) * Math.min(1, dt * (reduced ? 30 : 3)) : zt;
        if (zooming) applyZoom();
        // all the way in: hand over to the flat page (this effect's cleanup then unloads the room)
        if (zt === 1 && zoom === 1 && !wentFull) {
          wentFull = true;
          live.current.goFull();
        }

        // walking in, then the projector warming up with a few flickers
        if (live.current.seated && enterAt === -1) enterAt = t;
        const waiting = enterAt === -1; // still behind the intro
        const e = waiting ? 0 : t - enterAt;
        const walk = waiting ? 0 : WALK ? Math.min(1, e / WALK) : 1;
        const warm = waiting ? 0 : Math.min(1, Math.max(0, (e - WALK * 0.92) / WARM));
        const on = warm >= 1 ? 1 : warm * (Math.sin(e * 53) * Math.sin(e * 17) > -0.25 ? 1 : 0.2);
        const entering = !waiting && warm < 1;
        if (warm >= 1) entered.current = true;
        if (on !== lastOn) {
          el.style.opacity = String(+on.toFixed(3));
          el.style.visibility = on > 0 ? "visible" : "hidden";
          el.style.pointerEvents = on >= 1 ? "" : "none";
          lastOn = on;
        }

        if (fading || moving || entering || zooming || !sharp) {
          const L = lightLevel;
          house.forEach((p) => {
            p.intensity = houseBase * L; // off after Play: the dark room keeps only a faint wash from the screen
            p.color.lerpColors(tint.house[0], tint.house[1], L);
          });
          if (bakeU) {
            // the baked groups: after Play the room goes almost black. The fixtures fade out entirely (their red LEDs
            // still glow, but light nothing), and only a faint wash of the screen's light remains
            bakeU.uFix.value.lerpColors(tint.house[0], tint.house[1], L).multiplyScalar(FIX_GAIN * L);
            bakeU.uScr.value.setRGB(0.9, 0.92, 1).multiplyScalar(SCR_GAIN * on * (0.25 + 0.75 * L));
            bakeU.uAmb.value.lerpColors(tint.bounce[0], tint.bounce[1], L).multiplyScalar(0.003 + 0.117 * L);
          }
          halos.forEach((p) => {
            p.intensity = 100 * (0.32 + 0.68 * L);
            p.color.lerpColors(tint.halo[0], tint.halo[1], L);
          });
          lens.emissive.lerpColors(tint.lens[0], tint.lens[1], L);
          hemi.groundColor.lerpColors(tint.bounce[0], tint.bounce[1], L);
          hemi.intensity = 0.015 + 0.555 * L;
          screenLight.intensity = (30 + 110 * L) * on;
          fill.intensity = (0.012 + 0.048 * L) * on;
          for (const g of glowing) g.m.emissiveIntensity = g.base * (g.m === lens ? 0.4 + 0.6 * L : 0.03 + 0.97 * L);
          const k = 1 - ease(walk);
          const bob = Math.sin(walk * Math.PI * 7) * stand.y * 0.025 * k;
          camera.position.set(
            base.x + stand.x * k,
            base.y + stand.y * k + bob - pointer.y * 0.12 * (1 - 0.85 * zoom),
            base.z + stand.z * k + pointer.x * 0.22 * (1 - 0.85 * zoom),
          );
          camera.lookAt(look);
          camera.updateMatrixWorld();
          place();
          if (fading || moving || entering || zooming) {
            // while it changes: the quick buffer; once it's been still a moment, one sharp frame
            renderer.setRenderTarget(lo);
            renderer.render(scene, camera);
            shown.map = lo.texture;
            sharp = false;
            settleAt = t + 0.2;
          } else if (t >= settleAt) {
            renderer.setRenderTarget(hi);
            renderer.render(scene, camera);
            shown.map = hi.texture;
            sharp = true;
          }
          renderer.setRenderTarget(null);
          renderer.render(composite, flat);
        }
      };
      tick();
    })().catch((err) => {
      console.warn("theater: 3D failed", err);
      if (!disposed) live.current.onFail();
    });

    return () => {
      disposed = true;
      cancelAnimationFrame(raf);
      cleanups.forEach((f) => f());
    };
  }, [screenEl, full, gen]);

  return (
    <div className="theater3d">
      <canvas
        key={gen}
        ref={canvasRef}
        className={`theater3d-canvas ${ready && !full ? "is-ready" : ""}`}
        aria-hidden
      />
      <div ref={overlayRef} className="theater3d-overlay" />
      {(ready || full) && seated && (
        <button
          className="zoom-toggle mono fixed bottom-4 right-4 z-30 flex items-center gap-2 border border-[color-mix(in_srgb,var(--key)_60%,transparent)] bg-black/60 px-3 py-2 text-[0.64rem] uppercase tracking-[0.18em] text-white backdrop-blur-sm transition hover:bg-[var(--key)] hover:text-[#2a0a0b]"
          onClick={() => (zoomed ? unzoom() : setZoomed(true))}
          aria-pressed={zoomed}
        >
          <svg
            viewBox="0 0 16 16"
            className="h-3.5 w-3.5"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.6"
            aria-hidden
          >
            <circle cx="7" cy="7" r="5" />
            <path d="M11 11l3.5 3.5M4.8 7h4.4" />
            {!zoomed && <path d="M7 4.8v4.4" />}
          </svg>
          {zoomed ? "Back to seat" : "Zoom to screen"}
        </button>
      )}
      {screenEl &&
        createPortal(
          <>
            <div className="screen-backdrop">{backdrop}</div>
            <div className="screen-scroll">
              <FitScreen>{children}</FitScreen>
            </div>
          </>,
          screenEl,
        )}
    </div>
  );
}

/* ---------------------------------------------------------------- the projected page */

/**
 * Nobody scrolls a movie screen: each page is scaled down just enough to fit the screen's height (laid out at a
 * proportionally wider width, so it reflows rather than just shrinking). Measured from layout boxes, so entrance
 * animations don't count, and re-measured whenever the page's content or the screen's size changes.
 */
function FitScreen({ children }: { children: ReactNode }) {
  const frameRef = useRef<HTMLDivElement>(null);
  const innerRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const frame = frameRef.current;
    const inner = innerRef.current;
    if (!frame || !inner) return;
    const MIN = 0.5;
    const apply = (k: number) => {
      inner.style.width = `${100 / k}%`;
      inner.style.height = `${100 / k}%`;
      inner.style.transform = k === 1 ? "" : `scale(${k})`;
      inner.style.transformOrigin = "0 0";
    };
    // the page's own height (its root is min-h-full, so it's at least the screen's) against the room it has
    const fits = (k: number) => {
      apply(k);
      const page = inner.firstElementChild as HTMLElement | null;
      return !page || page.offsetHeight <= frame.clientHeight / k + 1;
    };
    let raf = 0;
    const refit = () => {
      cancelAnimationFrame(raf);
      raf = 0;
      if (fits(1)) return;
      // a wider layout is never taller, so bisect between "fits" and "doesn't"
      let lo = MIN;
      let hi = 1;
      for (let i = 0; i < 6; i++) {
        const mid = (lo + hi) / 2;
        if (fits(mid)) lo = mid;
        else hi = mid;
      }
      apply(lo);
    };
    const soon = () => {
      if (!raf) raf = requestAnimationFrame(refit);
    };
    refit();
    const ro = new ResizeObserver(soon);
    ro.observe(frame);
    const watch = () => {
      if (inner.firstElementChild) ro.observe(inner.firstElementChild);
    };
    watch();
    const mo = new MutationObserver(() => {
      watch();
      soon();
    });
    mo.observe(inner, { childList: true, subtree: true, characterData: true });
    inner.addEventListener("load", soon, true); // images arriving
    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
      mo.disconnect();
      inner.removeEventListener("load", soon, true);
    };
  }, []);
  return (
    <div ref={frameRef} className="screen-frame">
      <div ref={innerRef} className="screen-fit">
        {children}
      </div>
    </div>
  );
}

/**
 * CSS matrix3d taking a w×h element (transform-origin 0 0) onto the quad p (TL, TR, BR, BL, in page px): the
 * perspective mapping of a rectangle onto its projection (Heckbert's square-to-quad).
 */
function quadTransform(w: number, h: number, p: number[][]): string {
  const [[x0, y0], [x1, y1], [x2, y2], [x3, y3]] = p;
  const dx1 = x1 - x2,
    dx2 = x3 - x2,
    dx3 = x0 - x1 + x2 - x3;
  const dy1 = y1 - y2,
    dy2 = y3 - y2,
    dy3 = y0 - y1 + y2 - y3;
  const det = dx1 * dy2 - dx2 * dy1;
  const g = (dx3 * dy2 - dx2 * dy3) / det;
  const k = (dx1 * dy3 - dx3 * dy1) / det;
  const a = x1 - x0 + g * x1,
    b = x3 - x0 + k * x3;
  const d = y1 - y0 + g * y1,
    e = y3 - y0 + k * y3;
  const m = [a / w, d / w, 0, g / w, b / h, e / h, 0, k / h, 0, 0, 1, 0, x0, y0, 0, 1];
  return `matrix3d(${m.map((n) => +n.toPrecision(7)).join(",")})`;
}

/* ---------------------------------------------------------------- the screen's frame */

/**
 * Black velvet masking on all four sides of the screen, standing a little proud of it, with a thin pale lip along the
 * inner edge that catches the picture's light. It sits just outside the screen rectangle, so the projected page (drawn
 * over the canvas) never covers it.
 */
function makeFrame(THREE: Three) {
  const g = new THREE.Group();
  const velvet = new THREE.MeshStandardMaterial({
    color: 0x060405,
    roughness: 1,
  });
  const lip = new THREE.MeshStandardMaterial({
    color: 0x8a7f74,
    emissive: 0x2a2520,
    roughness: 0.8,
  });
  const depth = 0.35;
  const L = 0.07; // lip width
  const W = SCREEN.w / 2;
  const H = SCREEN.h / 2;
  const S = FRAME.side;
  const B = FRAME.tb;
  // a box spanning y0..y1 (up) and z0..z1 (across), standing d out from the screen face
  const bar = (m: T.Material, y0: number, y1: number, z0: number, z1: number, d: number) => {
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(d, y1 - y0, z1 - z0), m);
    mesh.position.set(SCREEN.x + d / 2, SCREEN.y + (y0 + y1) / 2, SCREEN.z + (z0 + z1) / 2);
    g.add(mesh);
  };
  // masking: top and bottom across the full width, then the sides
  bar(velvet, H + L, H + L + B, -W - L - S, W + L + S, depth);
  bar(velvet, -H - L - B, -H - L, -W - L - S, W + L + S, depth);
  bar(velvet, -H - L, H + L, W + L, W + L + S, depth);
  bar(velvet, -H - L, H + L, -W - L - S, -W - L, depth);
  // the lip, right at the screen's edge
  bar(lip, H, H + L, -W - L, W + L, depth * 0.6);
  bar(lip, -H - L, -H, -W - L, W + L, depth * 0.6);
  bar(lip, -H, H, W, W + L, depth * 0.6);
  bar(lip, -H, H, -W - L, -W, depth * 0.6);
  return g;
}

type Three = typeof import("three");
