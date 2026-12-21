import fs from 'node:fs';
import path from 'node:path';
import * as ort from 'onnxruntime-node';
import { config } from '../config.js';
import { db } from '../db/index.js';
import { appendBoxFrame } from './boxes.js';
import { COCO_CLASSES, getAiSettings } from './aiSettings.js';
import { notifyDetection } from './notify.js';
import { markDetection } from './detection-gate.js';
import { rtspWithCredentials } from './onvif.js';
import { FRAME_H, FRAME_W, setDetectTarget } from './streams.js';

// VIGICORE_MODEL_PATH permet de pointer vers le modèle fourni avec le dépôt (utilisé par Docker)
const MODEL_FILE = process.env.VIGICORE_MODEL_PATH ?? path.join(config.dataDir, 'models', 'yolo11s.onnx');
const INPUT_SIZE = 640;
// Image entière réduite à 640 (letterbox) puis 4 tuiles 640×640 en pleine résolution, pour les petits sujets
const GLOBAL_SCALE = FRAME_W / INPUT_SIZE;
const GLOBAL_PAD_Y = (INPUT_SIZE - FRAME_H / GLOBAL_SCALE) / 2;
const TILE_OFFSETS: Array<[number, number]> = [
  [0, 0],
  [FRAME_W - INPUT_SIZE, 0],
  [0, FRAME_H - INPUT_SIZE],
  [FRAME_W - INPUT_SIZE, FRAME_H - INPUT_SIZE],
];
const IOU_THRESHOLD = 0.45;
// Au-delà de ce recouvrement, deux classes différentes sur le même objet => on garde la meilleure
const CROSS_CLASS_IOU_THRESHOLD = 0.5;
// Au-delà de ce délai sans détection, le même objet redevient un nouvel événement
const EVENT_GAP_MS = 10_000;
const SYNC_INTERVAL_MS = 10_000;
const LIVE_MAX_AGE_MS = 5_000;


export interface Detection {
  label: string;
  score: number;
  // Boîte normalisée (0 à 1) par rapport à l'image entière
  x: number;
  y: number;
  w: number;
  h: number;
}

// Détections d'une trame, horodatées à la capture (ms epoch, horloge du serveur)
export interface DetectionFrame {
  at: number;
  detections: Detection[];
}

export interface LiveDetections {
  serverNow: number;
  cameras: Record<number, DetectionFrame[]>;
}

interface Candidate extends Detection {
  cls: number;
}

interface Worker {
  cameraId: number;
  url: string;
  intervalMs: number;
  lastAt: number;
  busy: boolean;
  stopped: boolean;
  // Appelé par le flux partagé pour chaque image ; la cadence est appliquée ici
  onFrame: (frame: Buffer) => void;
}

interface ActiveEvent {
  id: number;
  lastSeen: number;
}

const workers = new Map<number, Worker>();
// Historique court par caméra : le client choisit la trame correspondant à l'image affichée (retard HLS)
const HISTORY_MS = 15_000;
const history = new Map<number, DetectionFrame[]>();
const activeEvents = new Map<number, Map<string, ActiveEvent>>();
const timers: NodeJS.Timeout[] = [];

const insertEvent = db.prepare(
  'INSERT INTO detection_events (camera_id, label, score, started_at, ended_at) VALUES (?, ?, ?, ?, ?)',
);
const updateEvent = db.prepare('UPDATE detection_events SET ended_at = ? WHERE id = ?');

// Le modèle doit être présent dans data/models (export ONNX, voir README)
async function ensureModel(): Promise<void> {
  if (fs.existsSync(MODEL_FILE)) return;
  throw new Error(
    `Modèle YOLO introuvable : ${MODEL_FILE}. Exportez yolo11s.pt en ONNX (voir README, section IA).`,
  );
}

let sessionPromise: Promise<ort.InferenceSession> | null = null;
let sessionThreads = 0;
// Threads limités : sans cela l'inférence monopolise tous les cœurs et ralentit le direct (go2rtc)
function getSession(): Promise<ort.InferenceSession> {
  const threads = getAiSettings().cpuThreads;
  if (sessionPromise && sessionThreads !== threads) {
    // Réglage modifié depuis la page IA : on libère l'ancienne session
    const old = sessionPromise;
    sessionPromise = null;
    old.then((s) => s.release()).catch(() => undefined);
  }
  if (!sessionPromise) {
    sessionThreads = threads;
    const promise = ensureModel()
      .then(() => ort.InferenceSession.create(MODEL_FILE, { intraOpNumThreads: threads, interOpNumThreads: 1 }))
      .catch((err) => {
        if (sessionPromise === promise) sessionPromise = null;
        throw err;
      });
    sessionPromise = promise;
  }
  return sessionPromise;
}

function iou(a: Detection, b: Detection): number {
  const x1 = Math.max(a.x, b.x);
  const y1 = Math.max(a.y, b.y);
  const x2 = Math.min(a.x + a.w, b.x + b.w);
  const y2 = Math.min(a.y + a.h, b.y + b.h);
  const inter = Math.max(0, x2 - x1) * Math.max(0, y2 - y1);
  const union = a.w * a.h + b.w * b.h - inter;
  return union > 0 ? inter / union : 0;
}

// Tenseur CHW 640x640 : la tuile est prise en pleine résolution à partir de (x0, y0)
function packTile(rgb: Buffer, x0: number, y0: number): Float32Array {
  const plane = INPUT_SIZE * INPUT_SIZE;
  const data = new Float32Array(3 * plane);
  for (let y = 0; y < INPUT_SIZE; y++) {
    for (let x = 0; x < INPUT_SIZE; x++) {
      const s = ((y0 + y) * FRAME_W + x0 + x) * 3;
      const d = y * INPUT_SIZE + x;
      data[d] = rgb[s] / 255;
      data[plane + d] = rgb[s + 1] / 255;
      data[2 * plane + d] = rgb[s + 2] / 255;
    }
  }
  return data;
}

// Tenseur CHW 640x640 de l'image entière : réduction 2×2 moyennée, bandes haute/basse remplies en gris (letterbox YOLO)
function packGlobal(rgb: Buffer): Float32Array {
  const plane = INPUT_SIZE * INPUT_SIZE;
  const data = new Float32Array(3 * plane).fill(114 / 255);
  for (let y = 0; y < INPUT_SIZE; y++) {
    const sy = Math.round((y - GLOBAL_PAD_Y) * GLOBAL_SCALE);
    if (sy < 0 || sy + 1 >= FRAME_H) continue;
    for (let x = 0; x < INPUT_SIZE; x++) {
      const sx = x * GLOBAL_SCALE;
      const d = y * INPUT_SIZE + x;
      for (let c = 0; c < 3; c++) {
        const s = (sy * FRAME_W + sx) * 3 + c;
        const sum = rgb[s]! + rgb[s + 3]! + rgb[s + FRAME_W * 3]! + rgb[s + FRAME_W * 3 + 3]!;
        data[c * plane + d] = sum / 4 / 255;
      }
    }
  }
  return data;
}

// Boîte brute en pixels de l'image complète (centre + taille)
interface RawBox extends Candidate {
  cx: number;
  cy: number;
  bw: number;
  bh: number;
}

// Inférence sur un tenseur 640x640. Sortie YOLO11 : [1, 84, 8400] (4 coordonnées puis 80 classes)
async function infer(data: Float32Array, toFrame: (cx: number, cy: number, w: number, h: number) => [number, number, number, number]): Promise<RawBox[]> {
  const session = await getSession();
  const result = await session.run({
    [session.inputNames[0]]: new ort.Tensor('float32', data, [1, 3, INPUT_SIZE, INPUT_SIZE]),
  });
  const output = result[session.outputNames[0]].data as Float32Array;
  const anchors = output.length / 84;
  const settings = getAiSettings();
  const classIds = Object.keys(COCO_CLASSES).map(Number);

  const boxes: RawBox[] = [];
  for (let i = 0; i < anchors; i++) {
    let bestCls = -1;
    let bestScore = 0;
    for (const cls of classIds) {
      const setting = settings.classes[cls];
      if (!setting?.enabled) continue;
      const score = output[(4 + cls) * anchors + i];
      if (score > bestScore && score >= setting.threshold) {
        bestScore = score;
        bestCls = cls;
      }
    }
    if (bestCls < 0) continue;
    const [cx, cy, bw, bh] = toFrame(output[i], output[anchors + i], output[2 * anchors + i], output[3 * anchors + i]);
    boxes.push({
      cls: bestCls,
      label: COCO_CLASSES[bestCls],
      score: bestScore,
      x: cx - bw / 2,
      y: cy - bh / 2,
      w: bw,
      h: bh,
      cx,
      cy,
      bw,
      bh,
    });
  }
  return boxes;
}

// Analyse l'image entière puis chaque tuile ; fusion par NMS par classe
async function detect(rgb: Buffer): Promise<Detection[]> {
  const boxes: RawBox[] = [];

  const globalBoxes = await infer(packGlobal(rgb), (cx, cy, w, h) => [
    cx * GLOBAL_SCALE,
    (cy - GLOBAL_PAD_Y) * GLOBAL_SCALE,
    w * GLOBAL_SCALE,
    h * GLOBAL_SCALE,
  ]);
  boxes.push(...globalBoxes);

  if (!getAiSettings().tiles) return finalize(boxes);
  for (const [x0, y0] of TILE_OFFSETS) {
    const tileBoxes = await infer(packTile(rgb, x0, y0), (cx, cy, w, h) => [cx + x0, cy + y0, w, h]);
    boxes.push(...tileBoxes);
  }
  return finalize(boxes);
}

// Coordonnées normalisées par rapport à l'image complète, puis suppression des doublons
function finalize(boxes: RawBox[]): Detection[] {
  const candidates: Candidate[] = boxes.map(({ cx, cy, bw, bh, ...c }) => ({
    ...c,
    x: Math.max(0, (cx - bw / 2) / FRAME_W),
    y: Math.max(0, (cy - bh / 2) / FRAME_H),
    w: bw / FRAME_W,
    h: bh / FRAME_H,
  }));

  candidates.sort((a, b) => b.score - a.score);
  const kept: Candidate[] = [];
  for (const c of candidates) {
    const duplicate = kept.some((k) =>
      k.cls === c.cls ? iou(k, c) > IOU_THRESHOLD : iou(k, c) > CROSS_CLASS_IOU_THRESHOLD,
    );
    if (!duplicate) kept.push(c);
  }
  return kept.map(({ cls: _cls, score, ...box }) => ({
    ...box,
    score: Math.round(score * 100) / 100,
  }));
}

// Met à jour l'état en direct et ouvre / prolonge les événements par classe
function recordDetections(cameraId: number, detections: Detection[], capturedAt: number, frame: Buffer) {
  const now = Date.now();
  if (detections.length > 0) markDetection(cameraId);
  const frames = history.get(cameraId) ?? [];
  frames.push({ at: capturedAt, detections });
  // Sauvegarde pour l'affichage sur les enregistrements (même horodatage que le direct)
  appendBoxFrame(cameraId, capturedAt, detections);
  while (frames.length && frames[0]!.at < now - HISTORY_MS) frames.shift();
  history.set(cameraId, frames);

  let active = activeEvents.get(cameraId);
  if (!active) {
    active = new Map();
    activeEvents.set(cameraId, active);
  }
  const labels = new Set(detections.map((d) => d.label));
  for (const label of labels) {
    const score = Math.max(...detections.filter((d) => d.label === label).map((d) => d.score));
    const ev = active.get(label);
    const iso = new Date(now).toISOString();
    if (ev && now - ev.lastSeen <= EVENT_GAP_MS) {
      ev.lastSeen = now;
      updateEvent.run(iso, ev.id);
    } else {
      const info = insertEvent.run(cameraId, label, score, iso, iso);
      active.set(label, { id: Number(info.lastInsertRowid), lastSeen: now });
      notifyDetection(cameraId, label, score, frame);
    }
  }
}

function handleFrame(worker: Worker, frame: Buffer, capturedAt: number) {
  worker.busy = true;
  detect(frame)
    .then((detections) => {
      if (!worker.stopped) recordDetections(worker.cameraId, detections, capturedAt, frame);
    })
    .catch((err) => {
      console.warn(`Détection caméra ${worker.cameraId} : ${(err as Error).message}`);
    })
    .finally(() => {
      worker.busy = false;
    });
}

function startWorker(cameraId: number, url: string, intervalMs: number) {
  const worker: Worker = {
    cameraId,
    url,
    intervalMs,
    lastAt: 0,
    busy: false,
    stopped: false,
    onFrame: (frame) => {
      const now = Date.now();
      // Image ignorée si la cadence n'est pas atteinte ou si la précédente est encore analysée
      if (worker.stopped || worker.busy || now - worker.lastAt < worker.intervalMs) return;
      worker.lastAt = now;
      handleFrame(worker, frame, now);
    },
  };
  workers.set(cameraId, worker);
  setDetectTarget(cameraId, url, worker.onFrame);
}

function stopWorker(cameraId: number) {
  const worker = workers.get(cameraId);
  if (worker) {
    worker.stopped = true;
    workers.delete(cameraId);
    setDetectTarget(cameraId, null);
  }
  history.delete(cameraId);
  activeEvents.delete(cameraId);
}

interface DetectableRow {
  id: number;
  rtsp_url: string | null;
  live_rtsp_url: string | null;
  username: string;
  password: string;
  detect_interval_ms: number;
}

// Démarre l'analyse des caméras activées, arrête celles qui ne le sont plus, relance si le flux ou la cadence change
export function syncDetectors() {
  const rows = db
    .prepare(
      `SELECT id, rtsp_url, live_rtsp_url, username, password, detect_interval_ms FROM cameras
       WHERE enabled = 1 AND detect_enabled = 1 AND COALESCE(live_rtsp_url, rtsp_url) IS NOT NULL`,
    )
    .all() as DetectableRow[];

  const wanted = new Set(rows.map((r) => r.id));
  for (const id of [...workers.keys()]) {
    if (!wanted.has(id)) stopWorker(id);
  }
  for (const row of rows) {
    const url = rtspWithCredentials(row.live_rtsp_url ?? row.rtsp_url!, row.username, row.password);
    const current = workers.get(row.id);
    if (current && current.url === url) {
      current.intervalMs = row.detect_interval_ms;
      // Ré-enregistrement idempotent : rétablit la cible si le flux a été arrêté entre-temps
      setDetectTarget(row.id, url, current.onFrame);
      continue;
    }
    if (current) stopWorker(row.id);
    startWorker(row.id, url, row.detect_interval_ms);
  }
}

// Historique récent par caméra (ignoré si la dernière trame est trop ancienne) ; serverNow sert à caler l'horloge client
export function getLiveDetections(): LiveDetections {
  const now = Date.now();
  const cameras: Record<number, DetectionFrame[]> = {};
  for (const [cameraId, frames] of history) {
    const last = frames[frames.length - 1];
    if (last && now - last.at <= LIVE_MAX_AGE_MS) cameras[cameraId] = frames;
  }
  return { serverNow: now, cameras };
}

export function startDetectorService() {
  syncDetectors();
  timers.push(setInterval(syncDetectors, SYNC_INTERVAL_MS));
  for (const t of timers) t.unref();
}

export function stopDetectorService() {
  for (const t of timers.splice(0)) clearInterval(t);
  for (const id of [...workers.keys()]) stopWorker(id);
}
