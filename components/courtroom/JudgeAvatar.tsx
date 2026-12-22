"use client";

import {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
} from "react";
import * as THREE from "three";
import { highlightWord, clearHighlight } from "@/lib/voice/reading-guide";
import { synthesizeStream, speakAloud, speakFallback, preloadTTS } from "@/lib/voice/tts";

async function collect(stream: AsyncIterable<string>): Promise<string> {
  let out = "";
  for await (const piece of stream) out += piece;
  return out;
}

// TalkingHead reference avatar (ARKit + Oculus viseme morph targets), served
// locally because models.readyplayer.me is unreachable. The GLB is a stock
// Ready Player Me build; the bench look — dark skin, judicial black, horsehair
// wig — is applied at runtime below, so no offline rigging is needed. Swap the
// file in public/avatars/ if a different base is ever wanted.
const AVATAR_URL = "/avatars/judge.glb";

type TalkingHeadInstance = {
  lipsync: Record<string, unknown>;
  armature?: THREE.Object3D;
  showAvatar(
    avatar: Record<string, unknown>,
    onprogress?: (ev: ProgressEvent) => void
  ): Promise<void>;
  speakAudio(r: Record<string, unknown>, opt?: Record<string, unknown>): void;
  playGesture?(name: string, dur?: number): void;
  setMood(mood: string): void;
  start(): void;
  stop(): void;
  stopSpeaking(): void;
};

// Skin colour multiplies the pale base texture; robe turns the stock outfit
// near-black so it reads as judicial dress from the bench's camera. Both must
// be sRGB hex: three.Color(r, g, b) floats are read as linear working-space
// values and come out far too pale.
const SKIN_TINT = new THREE.Color("#4b3525");
// The bench rig is bright: a flat albedo renders at ~2x its sRGB luma, so a
// "dark grey" hex comes out mid-grey on screen. Judicial black needs the
// albedo near the floor.
const ROBE_TINT = new THREE.Color("#131217");
const WIG_COLOR = 0xf3efe4;
// The stock GLB is a female build; the bust is baked into the body and
// garment geometry, so a low-contrast near-black beard/brow geometry alone
// does not carry the male read (the natural hair mesh is hidden).
const HAIR_COLOR = 0x0d0b09;

/** Mark a mutated position attribute dirty — GLTFLoader may interleave it. */
function markGeometryDirty(geo: THREE.BufferGeometry) {
  const pos = geo.getAttribute("position") as
    | THREE.BufferAttribute
    | THREE.InterleavedBufferAttribute
    | undefined;
  if (!pos) return;
  const attr = pos as unknown as {
    needsUpdate?: boolean;
    data?: { needsUpdate?: boolean };
  };
  if (attr.needsUpdate !== undefined) attr.needsUpdate = true;
  if (attr.data) attr.data.needsUpdate = true;
  geo.computeVertexNormals();
}

/**
 * Remove the bust. The stock build has no morph target for it — the shape is
 * baked into the bind-pose vertices of the body and outfit meshes — so pull
 * every forward vertex in the chest band back onto a male chest plane. A
 * robe is flat-fronted anyway, and the deformation is in bind pose, so
 * skinning, idle animation and blend shapes all still apply on top of it.
 */
function flattenChest(geo: THREE.BufferGeometry) {
  const pos = geo.getAttribute("position");
  if (!pos) return;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    // Arms and shoulder caps keep their silhouette.
    if (Math.abs(x) > 0.2) continue;
    const y = pos.getY(i);
    // Full effect across the bust, easing out over the collarbone.
    const band = y < 1.1 ? 0 : y < 1.38 ? 1 : y < 1.46 ? (1.46 - y) / 0.08 : 0;
    if (band <= 0) continue;
    const z = pos.getZ(i);
    // A robe front is a plane, not a figure: pull the whole chest almost
    // flat, and broaden the torso so the frame reads male.
    const limit = 0.074 + 0.006 * (1 - Math.min(1, Math.abs(x) / 0.18));
    if (z > limit) pos.setZ(i, z - (z - limit) * 0.96 * band);
    pos.setX(i, x * (1 + 0.08 * band * (1 - Math.min(1, Math.abs(x) / 0.2))));
  }
  markGeometryDirty(geo);
}

/**
 * The stock jaw is narrow and tapered. Widen the lower face and neck by up
 * to 18% below the cheekbones, so the beard sits on a square jaw instead of
 * a pointed chin. Nothing above the cheekbones moves, so the eyes, brows and
 * the wig's fitted temple band are untouched.
 */
function squareJaw(geo: THREE.BufferGeometry) {
  const pos = geo.getAttribute("position");
  if (!pos) return;
  for (let i = 0; i < pos.count; i++) {
    const y = pos.getY(i);
    if (y > 1.6) continue;
    const t = Math.min(1, (1.6 - y) / 0.09);
    pos.setX(i, pos.getX(i) * (1 + 0.18 * t));
  }
  markGeometryDirty(geo);
}

/**
 * Restyle the stock avatar as the judge: dark complexion, black robes, a
 * barrister's horsehair wig, and beard/brow geometry — the stock mesh is a
 * female build, so the masculine features are added as fitted primitives.
 */
function styleAsJudge(head: TalkingHeadInstance) {
  const armature = head.armature;
  if (!armature) return;

  armature.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (!mesh.isMesh) return;
    const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    for (const m of mats) {
      const mat = m as THREE.MeshStandardMaterial;
      if (!mat || !mat.name) continue;
      if (mat.name === "Wolf3D_Skin" || mat.name === "Wolf3D_Body") {
        mat.color.copy(SKIN_TINT);
      } else if (mat.name.startsWith("Wolf3D_Outfit")) {
        // Flat colour: the stock texture carries bright athletic trim that
        // survives any tint multiplication; a plain robe needs it gone. The
        // GLB leaves metallicFactor unset (= 1.0 spec default), which drags
        // the flat colour onto the harsh specular path — force matte cloth.
        mat.map = null;
        mat.color.copy(ROBE_TINT);
        mat.metalness = 0;
        mat.roughness = 0.95;
        mat.needsUpdate = true;
      }
    }
    // The stock build is a female body. Both tells are baked into the
    // bind-pose geometry rather than the materials: a bust under the robe and
    // a tapered jaw. Correct them once, on load.
    if (mesh.name === "Wolf3D_Body" || mesh.name === "Wolf3D_Outfit_Top") {
      flattenChest(mesh.geometry);
    } else if (mesh.name === "Wolf3D_Head") {
      squareJaw(mesh.geometry);
    }
  });

  // The stock build wears a bob and glasses; neither belongs on the bench.
  for (const name of ["Wolf3D_Hair", "Wolf3D_Glasses"]) {
    const node = armature.getObjectByName(name);
    if (node) node.visible = false;
  }

  addBarristerWig(armature);
  addBeard(armature);
  addBrows(armature);
  addBands(armature);
  masculinizeBones(armature);
}

/**
 * A white horsehair wig: cap dome + scalloped fringe of curls + short tail
 * at the nape, parented to the Head bone so it rides every nod and turn.
 *
 * Fitted offline against judge.glb — in the Head bone's local frame the eyes
 * sit at y≈0.087, the crown at y≈0.187, the face protrudes to z≈+0.124, and
 * the skull is deeper than it is wide (x ±0.092 at the ears, z −0.094..+0.124;
 * temple-to-temple is only ±0.077). Bone-space constants need no runtime
 * measurement: parenting inside the bone's frame makes them pose- and
 * scale-invariant.
 */
function addBarristerWig(armature: THREE.Object3D) {
  const bone = armature.getObjectByName("Head");
  if (!bone) return;

  const wig = new THREE.Group();
  bone.add(wig);

  const mat = new THREE.MeshStandardMaterial({
    color: WIG_COLOR,
    roughness: 0.88,
    metalness: 0,
    side: THREE.DoubleSide,
  });

  // Cap: squat dome over the crown (rim y≈0.110, top ≈0.192), tucked behind
  // the fringe. Deep in z to wrap a skull deeper than it is wide.
  const cap = new THREE.Mesh(
    new THREE.SphereGeometry(1, 32, 20, 0, Math.PI * 2, 0, Math.PI * 0.583),
    mat
  );
  cap.scale.set(0.0824, 0.065, 0.092);
  cap.position.set(0, 0.127, 0.003);
  wig.add(cap);

  // Chunky fringe ringing the brow: bead bottoms at y≈0.103, clearing the
  // eyes (top ≈0.099). Ellipse matches the skull there — x 0.077 temple,
  // z 0.097 at the face — so the band hugs instead of floating.
  const curlGeo = new THREE.SphereGeometry(0.0185, 10, 8);
  for (let i = 0; i < 20; i++) {
    const a = (i / 20) * Math.PI * 2;
    const curl = new THREE.Mesh(curlGeo, mat);
    curl.position.set(
      Math.cos(a) * 0.079,
      0.135 - (i % 2) * 0.014,
      0.003 + Math.sin(a) * 0.099
    );
    wig.add(curl);
  }

  // Curtain of smaller curls draped over the ears (ear tips x ±0.092) and
  // nape, skipping the face. Raised so bead tops (y≈0.102) meet the fringe's
  // lower row instead of leaving a gap of bare temple.
  const lowerGeo = new THREE.SphereGeometry(0.017, 10, 8);
  const span = Math.PI * 2 - 1.7;
  for (let i = 0; i < 14; i++) {
    const a = Math.PI / 2 + 0.85 + (i / 14) * span;
    const curl = new THREE.Mesh(lowerGeo, mat);
    curl.position.set(
      Math.cos(a) * 0.0975,
      0.085,
      0.003 + Math.sin(a) * 0.097
    );
    wig.add(curl);
  }

  // Short tail hanging at the nape.
  const tail = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.062, 0.026), mat);
  tail.position.set(0, 0.062, -0.092);
  wig.add(tail);
}

/**
 * A full dark beard, fitted to the same bone-space measurements as the wig.
 * Every bead is seated from offline column probes of the head mesh (front
 * surface z per x at a given y band) minus 2–4mm, so the chains hug the jaw
 * instead of floating. The mandible chain runs sideburn (0.089, 0.080,
 * −0.014) → jaw angle (0.082, 0.048, 0.042) → mouth corner (0.039, 0.018,
 * 0.097) → chin point (0, −0.002, 0.107). Three overlapping courses — the
 * chain, a cheek band above it and an inner row beneath — give a thick,
 * close-cropped full beard rather than a line of beads; a bulk bead hangs
 * under the chin and the mustache bridges to the chain at the mouth corners.
 * The jaw mesh is widened separately, so the fittings stay proud of it.
 */
function addBeard(armature: THREE.Object3D) {
  const bone = armature.getObjectByName("Head");
  if (!bone) return;

  const beard = new THREE.Group();
  // The jaw is widened further than the original fit assumed; carry the beard
  // outward with it so the chains stay proud of the skin.
  beard.scale.set(1.05, 1, 1.01);
  bone.add(beard);

  const mat = new THREE.MeshStandardMaterial({
    color: HAIR_COLOR,
    roughness: 0.92,
    metalness: 0,
  });
  const jawGeo = new THREE.SphereGeometry(0.0225, 12, 10);
  const fillGeo = new THREE.SphereGeometry(0.0205, 12, 10);
  const bulkGeo = new THREE.SphereGeometry(0.027, 12, 10);
  const moGeo = new THREE.SphereGeometry(0.0165, 12, 10);
  const tipGeo = new THREE.SphereGeometry(0.015, 12, 10);

  const mirror = (x: number) => (x === 0 ? [1] : [1, -1]);
  const at = (geo: THREE.SphereGeometry, x: number, y: number, z: number) => {
    for (const s of mirror(x)) {
      const bead = new THREE.Mesh(geo, mat);
      bead.position.set(s * x, y, z);
      beard.add(bead);
    }
  };

  // Mandible chain, ear to chin.
  at(tipGeo, 0.092, 0.096, -0.038);
  at(fillGeo, 0.09, 0.088, -0.026);
  at(jawGeo, 0.089, 0.08, -0.014);
  at(jawGeo, 0.09, 0.07, -0.01);
  at(jawGeo, 0.086, 0.058, 0.016);
  at(jawGeo, 0.081, 0.048, 0.042);
  at(jawGeo, 0.073, 0.038, 0.062);
  at(jawGeo, 0.062, 0.03, 0.082);
  at(jawGeo, 0.051, 0.024, 0.091);
  at(jawGeo, 0.039, 0.018, 0.097);
  at(jawGeo, 0.027, 0.012, 0.101);
  at(jawGeo, 0.014, 0.006, 0.105);
  at(jawGeo, 0, -0.002, 0.107);
  // Cheek band between the chain and the sideburn.
  at(fillGeo, 0.074, 0.076, 0.044);
  at(fillGeo, 0.082, 0.066, 0.014);
  at(fillGeo, 0.077, 0.057, 0.036);
  at(fillGeo, 0.068, 0.048, 0.062);
  at(fillGeo, 0.056, 0.041, 0.082);
  at(fillGeo, 0.046, 0.034, 0.09);
  // Inner row beneath the chain, filling the jaw down to the neckline.
  at(fillGeo, 0.083, 0.052, 0.03);
  at(fillGeo, 0.075, 0.043, 0.058);
  at(fillGeo, 0.062, 0.035, 0.08);
  at(fillGeo, 0.045, 0.027, 0.094);
  at(fillGeo, 0.028, 0.018, 0.101);
  at(fillGeo, 0.011, 0.009, 0.106);
  // Under-chin bulk and beard point.
  at(bulkGeo, 0, -0.026, 0.09);
  at(fillGeo, 0.018, -0.024, 0.087);
  at(tipGeo, 0.033, -0.016, 0.074);
  at(tipGeo, 0, -0.056, 0.067);
  at(tipGeo, 0, -0.048, 0.072);
  at(tipGeo, 0.016, -0.044, 0.07);
  // Mustache: bridge of the nose down to the mouth corners, kept above the
  // lower lip so the mouth still reads.
  at(moGeo, 0, 0.0455, 0.105);
  at(moGeo, 0.015, 0.0435, 0.102);
  at(moGeo, 0.027, 0.0405, 0.098);
  at(moGeo, 0.032, 0.038, 0.096);
  at(tipGeo, 0.034, 0.034, 0.094);
  at(tipGeo, 0.037, 0.027, 0.09);
}

/**
 * The barrister's white bands: two hanging tabs at the throat, below the
 * beard (which ends at y −0.061). The ×1.32 neck widening pushes the neck's
 * front surface to z≈0.079 in head space, so the tabs sit proud of it
 * (front face ≈0.085) instead of drowning inside the skin.
 */
function addBands(armature: THREE.Object3D) {
  const bone = armature.getObjectByName("Head");
  if (!bone) return;

  const mat = new THREE.MeshStandardMaterial({
    color: 0xefe9dc,
    roughness: 0.85,
    metalness: 0,
  });
  for (const side of [1, -1]) {
    const tab = new THREE.Mesh(new THREE.BoxGeometry(0.024, 0.062, 0.018), mat);
    tab.position.set(side * 0.019, -0.072, 0.076);
    tab.rotation.x = -0.2;
    bone.add(tab);
  }
}

/**
 * Heavy straight brows as flattened beads — the stock mesh's own brows are
 * faint. Seated on the measured brow ridge (front surface z 0.092–0.096 at
 * y 0.10), staying ahead of the eyeballs (front z≈0.079) and below the wig
 * fringe (bead bottoms y≈0.103). Morph-driven brow poses are left to
 * TalkingHead's mood system.
 */
function addBrows(armature: THREE.Object3D) {
  const bone = armature.getObjectByName("Head");
  if (!bone) return;

  const mat = new THREE.MeshStandardMaterial({
    color: HAIR_COLOR,
    roughness: 1,
    metalness: 0,
  });
  const geo = new THREE.SphereGeometry(0.0175, 10, 8);
  const row: [number, number, number][] = [
    [0.012, 0.0975, 0.0865],
    [0.021, 0.0995, 0.0885],
    [0.031, 0.1015, 0.0905],
    [0.041, 0.1015, 0.0895],
    [0.049, 0.1, 0.085],
    [0.056, 0.0985, 0.081],
  ];
  for (const side of [1, -1]) {
    for (const [x, y, z] of row) {
      const bead = new THREE.Mesh(geo, mat);
      bead.scale.set(1.05, 0.6, 0.7);
      bead.position.set(side * x, y, z);
      bone.add(bead);
    }
  }
}

/**
 * Masculinize the stock female build without new meshes. Measured bone axes:
 * Neck local X/Z are world-horizontal, so scaling x/z thickens the neck
 * without lengthening it; the Head child compensates so the face keeps its
 * fitted size, then widens 7% and lengthens 2% for a heavier skull. Shoulders
 * point along local +Y (world-lateral), so scale.y widens the silhouette; the
 * upper spine widens the chest, and the whole armature is widened on world X
 * for a broader frame.
 */
function masculinizeBones(armature: THREE.Object3D) {
  const NECK = 1.32;
  const neck = armature.getObjectByName("Neck");
  if (neck) {
    neck.scale.x *= NECK;
    neck.scale.z *= NECK;
  }
  const headBone = armature.getObjectByName("Head");
  if (headBone) {
    headBone.scale.set(
      (headBone.scale.x * 1.07) / NECK,
      headBone.scale.y * 1.02,
      headBone.scale.z / NECK
    );
  }
  for (const name of ["Spine1", "Spine2"]) {
    const b = armature.getObjectByName(name);
    if (b) {
      b.scale.x *= 1.04;
      b.scale.z *= 1.04;
    }
  }
  for (const name of ["LeftShoulder", "RightShoulder"]) {
    const b = armature.getObjectByName(name);
    if (b) b.scale.y *= 1.24;
  }
  armature.scale.x *= 1.14;
}

export type JudgeAvatarHandle = {
  /**
   * Speak with lip-sync, resolving when speech finishes.
   *
   * Accepts either a complete string or an async stream of text. The stream
   * form is what the live bench uses: synthesis begins on the first sentence
   * while the model is still writing the rest.
   */
  say(text: string | AsyncIterable<string>, options?: { delayMs?: number; voice?: string; requirePlayback?: boolean }): Promise<void>;
  setMood(mood: "neutral" | "happy" | "angry" | "sad"): void;
  stop(): void;
};

type Props = {
  onReady?: () => void;
  onProgress?: (label: string) => void;
  onError?: (message: string) => void;
};

export const JudgeAvatar = forwardRef<JudgeAvatarHandle, Props>(
  function JudgeAvatar({ onReady, onProgress, onError }, ref) {
    const mountRef = useRef<HTMLDivElement>(null);
    const headRef = useRef<TalkingHeadInstance | null>(null);
    const speechControllerRef = useRef<AbortController | null>(null);
    const [failed, setFailed] = useState(false);

    useEffect(() => {
      let disposed = false;
      let head: TalkingHeadInstance | null = null;

      (async () => {
        try {
          onProgress?.("Summoning the judge…");
          // TalkingHead loads lipsync modules via a runtime-computed dynamic
          // import that bundlers can't resolve, so import the English one
          // statically and inject it below (lipsyncModules: [] disables the
          // library's own loader).
          const [{ TalkingHead }, { LipsyncEn }] = await Promise.all([
            import("@met4citizen/talkinghead"),
            import("@met4citizen/talkinghead/modules/lipsync-en.mjs"),
          ]);
          if (disposed || !mountRef.current) return;
          const compactScreen = window.matchMedia("(max-width: 1023px)").matches;
          const devicePixelRatio = window.devicePixelRatio || 1;
          head = new TalkingHead(mountRef.current, {
            lipsyncModules: [],
            lipsyncLang: "en",
            cameraView: "upper",
            cameraRotateEnable: false,
            avatarMood: "neutral",
            avatarIdleEyeContact: 0.4,
            avatarIdleHeadMove: 0.6,
            lightAmbientIntensity: 1.6,
            lightDirectIntensity: 22,
            // TalkingHead multiplies this by devicePixelRatio, so a Retina
            // display renders 4x the pixels by default. Cap the effective
            // ratio at 1.25 — a big GPU/memory cut for a talking head, and
            // drop to 24fps (film rate) from 30.
            modelPixelRatio: compactScreen
              ? Math.min(0.75, 0.9 / devicePixelRatio)
              : Math.min(1, 1.25 / devicePixelRatio),
            modelFPS: compactScreen ? 20 : 24,
          }) as unknown as TalkingHeadInstance;
          head.lipsync.en = new LipsyncEn();
          // Kick off the ~80MB Kokoro download NOW, concurrently with the
          // avatar GLB. These are independent, and awaiting showAvatar first
          // meant TTS hadn't even started downloading by the time the avatar
          // was ready — so the first ruling waited on the whole model.
          preloadTTS().catch(() => {});
          await head.showAvatar(
            {
              url: AVATAR_URL,
              body: "M",
              lipsyncLang: "en",
              avatarMood: "neutral",
            },
            (ev) => {
              if (ev.lengthComputable) {
                onProgress?.(
                  `Loading judge… ${Math.round((ev.loaded / ev.total) * 100)}%`
                );
              }
            }
          );
          if (disposed) return;
          styleAsJudge(head);
          headRef.current = head;
          onReady?.();
        } catch (err) {
          console.error("JudgeAvatar init failed:", err);
          if (!disposed) {
            setFailed(true);
            onError?.(err instanceof Error ? err.message : "Avatar failed to load");
          }
        }
      })();

      return () => {
        disposed = true;
        speechControllerRef.current?.abort();
        try {
          head?.stopSpeaking();
          head?.stop();
        } catch {}
        headRef.current = null;
      };
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    useImperativeHandle(ref, () => ({
      async say(text: string | AsyncIterable<string>, options?: { delayMs?: number; voice?: string; requirePlayback?: boolean }) {
        speechControllerRef.current?.abort();
        const controller = new AbortController();
        speechControllerRef.current = controller;
        const { signal } = controller;
        signal.addEventListener("abort", () => clearHighlight(), { once: true });
        if (options?.delayMs) {
          await new Promise((r) => setTimeout(r, options.delayMs));
        }
        if (signal.aborted) return;
        const head = headRef.current;
        // The browser-speech fallback has no streaming equivalent, so collect
        // the stream before handing it over.
        if (!head) {
          const line = typeof text === "string" ? text : await collect(text);
          const played = await speakAloud(line, options?.voice || "frost", signal);
          if (!played && options?.requirePlayback) throw new Error("Judge audio unavailable");
          return;
        }
        let spokenText = typeof text === "string" ? text : "";
        let spoke = false;
        try {
          const source =
            typeof text === "string"
              ? text
              : (async function* () {
                  for await (const piece of text) {
                    spokenText += piece;
                    yield piece;
                  }
                })();
          for await (const speech of synthesizeStream(source, options?.voice)) {
            if (signal.aborted) return;
            head.speakAudio({
              audio: speech.audio,
              words: speech.words,
              wtimes: speech.wtimes,
              wdurations: speech.wdurations,
              mtimes: [...speech.wtimes, speech.audio.duration * 1000],
              markers: [...speech.words.map((_, index) => () => {
                if (!signal.aborted) highlightWord(speech.words, index);
              }), () => clearHighlight(speech.words)],
            });
            spoke = true;
          }
          if (!spoke) throw new Error("TTS produced no audio");
        } catch (err) {
          if (signal.aborted) return;
          console.warn("Judge speech synthesis failed:", err);
          if (!spoke) {
            const played = spokenText.trim() && await speakFallback(spokenText, signal, options?.voice);
            if (!played && options?.requirePlayback) throw err;
            return;
          }
        }

        // A partial synthesis failure still leaves playable clips in the queue.
        // Let those finish before handing the floor to counsel.
        const h = head as TalkingHeadInstance & {
          isAudioPlaying?: boolean;
          isSpeaking?: boolean;
          speechQueue?: unknown[];
          audioPlaylist?: unknown[];
        };
        const waiting = () =>
          h.isAudioPlaying || h.isSpeaking || h.speechQueue?.length || h.audioPlaylist?.length;
        const deadline = Date.now() + 180_000;
        while (!signal.aborted && waiting() && Date.now() < deadline) {
          await new Promise((r) => setTimeout(r, 40));
        }
        if (!signal.aborted) clearHighlight();
        if (!signal.aborted && waiting()) {
          head.stopSpeaking();
          if (options?.requirePlayback) throw new Error("Judge playback stalled");
        }
      },
      setMood(mood: "neutral" | "happy" | "angry" | "sad") {
        try {
          headRef.current?.setMood(mood);
        } catch {}
      },
      stop() {
        speechControllerRef.current?.abort();
        try {
          headRef.current?.stopSpeaking();
        } catch {}
      }
    }));

    return (
      <div className="relative h-full w-full">
        {/* Courtroom backdrop: wood-paneled wall + bench, CSS-drawn for now */}
        <div className="absolute inset-0" aria-hidden>
          <div
            className="absolute inset-0"
            style={{
              background:
                "linear-gradient(180deg, #2a1e12 0%, #3d2c19 35%, #4a3620 60%, #2e2114 100%)",
            }}
          />
          {/* wall panels */}
          <div className="absolute inset-x-0 top-0 flex h-[55%] justify-center gap-3 px-10 pt-8 opacity-70">
            {[...Array(5)].map((_, i) => (
              <div
                key={i}
                className="h-full flex-1 rounded-t-md border border-[#5a4227]/60"
                style={{
                  background:
                    "linear-gradient(180deg, #4a3620 0%, #3a2a18 100%)",
                }}
              />
            ))}
          </div>
          {/* crest */}
          <div className="absolute left-1/2 top-[8%] -translate-x-1/2 text-4xl opacity-80">
            ⚖️
          </div>
          {/* the bench */}
          <div
            className="absolute inset-x-0 bottom-0 h-[32%]"
            style={{
              background:
                "linear-gradient(180deg, #5c4326 0%, #4a3620 20%, #332514 100%)",
              boxShadow: "0 -12px 40px rgba(0,0,0,0.55)",
              borderTop: "6px solid #6b4f2c",
            }}
          />
        </div>

        {/* TalkingHead mounts its own canvas here */}
        <div ref={mountRef} className="absolute inset-x-0 top-[6%] bottom-[26%]" />

        {failed && (
          <div className="absolute inset-0 flex items-center justify-center bg-black/70 p-8 text-center">
            <p className="max-w-md text-stone-300">
              The 3D judge could not load (WebGL/network issue). Sessions still
              work — the judge will speak with audio only.
            </p>
          </div>
        )}
      </div>
    );
  }
);
