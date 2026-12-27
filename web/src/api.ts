export interface CurrentUser {
  id: number;
  username: string;
  role: 'admin' | 'operator' | 'viewer';
}

export interface AppUser {
  id: number;
  username: string;
  role: 'admin' | 'operator' | 'viewer';
  created_at: string;
}

export class ApiError extends Error {
  constructor(
    message: string,
    public status: number,
  ) {
    super(message);
  }
}

async function request<T>(path: string, options: RequestInit = {}): Promise<T> {
  const res = await fetch(path, {
    credentials: 'include',
    ...options,
    headers: options.body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
  });
  const data = res.status === 204 ? null : await res.json().catch(() => null);
  if (!res.ok) {
    throw new ApiError(data?.error ?? 'Erreur serveur', res.status);
  }
  return data as T;
}

export interface AiClassSetting {
  id: number;
  label: string;
  enabled: boolean;
  threshold: number;
}

export interface AiSettingsResponse {
  cpuThreads: number;
  maxCpuThreads: number;
  tiles: boolean;
  classes: AiClassSetting[];
}

export interface AiSettingsInput {
  cpuThreads: number;
  tiles: boolean;
  classes: Record<string, { enabled: boolean; threshold: number }>;
}

export type FeedbackKind = 'bug' | 'suggestion';

// Informations techniques collectées par le navigateur, envoyées avec chaque retour
export interface FeedbackContext {
  section: string;
  userAgent: string;
  language: string;
  timezone: string;
  screen: string;
  cpuCores: number | null;
  gpu: string | null;
}

export interface PtzInfo {
  supported: boolean;
  panTilt: boolean;
  zoom: boolean;
  home: boolean;
}

export interface PtzVelocity {
  pan: number;
  tilt: number;
  zoom: number;
}

export interface PtzPreset {
  token: string;
  name: string;
}

export const api = {
  ptzInfo: (id: number) => request<PtzInfo>(`/api/cameras/${id}/ptz`),
  ptzMove: (id: number, velocity: PtzVelocity) =>
    request(`/api/cameras/${id}/ptz/move`, { method: 'POST', body: JSON.stringify(velocity) }),
  ptzStop: (id: number) => request(`/api/cameras/${id}/ptz/stop`, { method: 'POST' }),
  ptzHome: (id: number) => request(`/api/cameras/${id}/ptz/home`, { method: 'POST' }),
  ptzPresets: (id: number) => request<PtzPreset[]>(`/api/cameras/${id}/ptz/presets`),
  ptzSavePreset: (id: number, name: string) =>
    request(`/api/cameras/${id}/ptz/presets`, { method: 'POST', body: JSON.stringify({ name }) }),
  ptzGotoPreset: (id: number, token: string) =>
    request(`/api/cameras/${id}/ptz/presets/${encodeURIComponent(token)}/goto`, { method: 'POST' }),
  ptzRemovePreset: (id: number, token: string) =>
    request(`/api/cameras/${id}/ptz/presets/${encodeURIComponent(token)}`, { method: 'DELETE' }),
  status: () => request<{ configured: boolean }>('/api/auth/status'),
  setup: (username: string, password: string) =>
    request<CurrentUser>('/api/auth/setup', {
      method: 'POST',
      body: JSON.stringify({ username, password }),
    }),
  login: (username: string, password: string) =>
    request<CurrentUser>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ username, password }),
    }),
  logout: () => request<{ ok: boolean }>('/api/auth/logout', { method: 'POST' }),
  me: () => request<CurrentUser>('/api/auth/me'),
  cameras: () => request<Camera[]>('/api/cameras'),
  createCamera: (input: CameraInput) =>
    request<Camera>('/api/cameras', { method: 'POST', body: JSON.stringify(input) }),
  updateCamera: (id: number, input: Partial<CameraInput>) =>
    request<Camera>(`/api/cameras/${id}`, { method: 'PATCH', body: JSON.stringify(input) }),
  deleteCamera: (id: number) => request<null>(`/api/cameras/${id}`, { method: 'DELETE' }),
  profiles: (id: number) => request<StreamProfileInfo[]>(`/api/cameras/${id}/profiles`),
  // Vignette d'une caméra pour la grille : URL objet pour une balise <img>
  cameraSnapshot: async (id: number): Promise<string> => {
    const res = await fetch(`/api/cameras/${id}/snapshot`, { credentials: 'include' });
    if (!res.ok) {
      const data = await res.json().catch(() => null);
      throw new ApiError(data?.error ?? 'Vignette indisponible', res.status);
    }
    return URL.createObjectURL(await res.blob());
  },
  // Aperçu d'un profil : retourne une URL objet pour une balise <img>
  profilePreview: async (id: number, token: string): Promise<string> => {
    const res = await fetch(`/api/cameras/${id}/profiles/${encodeURIComponent(token)}/preview`, {
      credentials: 'include',
    });
    if (!res.ok) {
      const data = await res.json().catch(() => null);
      throw new ApiError(data?.error ?? 'Aperçu indisponible', res.status);
    }
    return URL.createObjectURL(await res.blob());
  },
  discover: () => request<DiscoveredDevice[]>('/api/onvif/discover', { method: 'POST', body: '{}' }),
  probe: (target: ProbeTarget) =>
    request<ProbeResult>('/api/onvif/probe', { method: 'POST', body: JSON.stringify(target) }),
  recordings: (params: { cameraId?: number; from?: string; to?: string } = {}) => {
    const qs = new URLSearchParams();
    if (params.cameraId !== undefined) qs.set('cameraId', String(params.cameraId));
    if (params.from) qs.set('from', params.from);
    if (params.to) qs.set('to', params.to);
    const suffix = qs.toString() ? `?${qs}` : '';
    return request<Recording[]>(`/api/recordings${suffix}`);
  },
  deleteRecording: (id: number) => request<null>(`/api/recordings/${id}`, { method: 'DELETE' }),
  motionEvents: (params: { from: string; to: string }) => {
    const qs = new URLSearchParams({ from: params.from, to: params.to });
    return request<MotionEvent[]>(`/api/motion/events?${qs}`);
  },
  recordingBoxes: (params: { cameraId: number; from: string; to: string }) => {
    const qs = new URLSearchParams({
      cameraId: String(params.cameraId),
      from: params.from,
      to: params.to,
    });
    return request<BoxFrame[]>(`/api/recordings/boxes?${qs}`);
  },
  liveDetections: () => request<LiveDetectionsResponse>('/api/detections/live'),
  aiSettings: () => request<AiSettingsResponse>('/api/ai/settings'),
  updateAiSettings: (input: AiSettingsInput) =>
    request<AiSettingsResponse>('/api/ai/settings', { method: 'PUT', body: JSON.stringify(input) }),
  storage: () => request<StorageStatus>('/api/storage'),
  updateStorage: (input: { maxGb: number; minFreeGb: number }) =>
    request<StorageStatus>('/api/storage', { method: 'PUT', body: JSON.stringify(input) }),
  notificationChannels: () => request<NotificationChannel[]>('/api/notifications/channels'),
  createNotificationChannel: (input: { name: string; target: string; enabled?: boolean }) =>
    request<NotificationChannel>('/api/notifications/channels', {
      method: 'POST',
      body: JSON.stringify(input),
    }),
  updateNotificationChannel: (id: number, input: { name?: string; target?: string; enabled?: boolean }) =>
    request<NotificationChannel>(`/api/notifications/channels/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(input),
    }),
  deleteNotificationChannel: (id: number) =>
    request<null>(`/api/notifications/channels/${id}`, { method: 'DELETE' }),
  testNotificationChannel: (id: number) =>
    request<{ ok: boolean }>(`/api/notifications/channels/${id}/test`, { method: 'POST', body: '{}' }),
  sendFeedback: (input: { kind: FeedbackKind; title: string; message: string; contact?: string; context: FeedbackContext }) =>
    request<null>('/api/feedback', { method: 'POST', body: JSON.stringify(input) }),
  users: () => request<AppUser[]>('/api/users'),
  createUser: (input: { username: string; password: string; role: AppUser['role'] }) =>
    request<AppUser>('/api/users', { method: 'POST', body: JSON.stringify(input) }),
  updateUser: (id: number, input: { role?: AppUser['role']; password?: string }) =>
    request<AppUser>(`/api/users/${id}`, { method: 'PATCH', body: JSON.stringify(input) }),
  deleteUser: (id: number) => request<null>(`/api/users/${id}`, { method: 'DELETE' }),
  changePassword: (currentPassword: string, newPassword: string) =>
    request<{ ok: boolean }>('/api/auth/password', {
      method: 'PATCH',
      body: JSON.stringify({ currentPassword, newPassword }),
    }),
  detectionEvents: (params: { cameraId?: number; limit?: number } = {}) => {
    const qs = new URLSearchParams();
    if (params.cameraId !== undefined) qs.set('cameraId', String(params.cameraId));
    if (params.limit !== undefined) qs.set('limit', String(params.limit));
    const suffix = qs.toString() ? `?${qs}` : '';
    return request<DetectionEvent[]>(`/api/detections/events${suffix}`);
  },
};

// Boîte normalisée (0..1) relative à l'image complète
export interface Detection {
  label: string;
  score: number;
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface DetectionFrame {
  // ms epoch, déjà recalé sur l'horloge du navigateur
  at: number;
  detections: Detection[];
}

// Boîtes IA d'un enregistrement (at en ms epoch, horloge serveur)
export type BoxFrame = DetectionFrame;

// Réponse serveur brute : horloge du serveur + historique récent par caméra
export interface LiveDetectionsResponse {
  serverNow: number;
  cameras: Record<number, { at: number; detections: Detection[] }[]>;
}

export interface DetectionEvent {
  id: number;
  cameraId: number;
  cameraName: string;
  label: string;
  score: number;
  startedAt: string;
  endedAt: string;
}

export interface Recording {
  id: number;
  cameraId: number;
  cameraName: string;
  startedAt: string;
  endedAt: string;
  sizeBytes: number;
}

export interface StorageStatus {
  maxGb: number;
  minFreeGb: number;
  usedBytes: number;
  freeBytes: number;
  totalBytes: number;
  oldestRecordingAt: string | null;
}

export interface MotionEvent {
  id: number;
  cameraId: number;
  startedAt: string;
  endedAt: string;
}

export interface Camera {
  id: number;
  name: string;
  host: string;
  onvifPort: number;
  username: string;
  hasPassword: boolean;
  rtspUrl: string | null;
  liveProfile: string | null;
  recordProfile: string | null;
  enabled: boolean;
  recordEnabled: boolean;
  recordMode: 'continuous' | 'detection';
  recordSource: 'ai' | 'motion';
  motionThreshold: number;
  retentionDays: number;
  detectEnabled: boolean;
  detectIntervalMs: number;
  notifyEnabled: boolean;
}

export interface NotificationChannel {
  id: number;
  kind: 'discord';
  name: string;
  target: string;
  enabled: boolean;
  createdAt: string;
}

export interface StreamProfileInfo {
  token: string;
  name: string;
  resolution: string | null;
}

export interface CameraInput {
  name: string;
  host: string;
  onvifPort: number;
  username: string;
  password: string;
  rtspUrl?: string | null;
  liveProfile?: string | null;
  recordProfile?: string | null;
  enabled?: boolean;
  recordEnabled?: boolean;
  recordMode?: 'continuous' | 'detection';
  recordSource?: 'ai' | 'motion';
  motionThreshold?: number;
  retentionDays?: number;
  detectEnabled?: boolean;
  detectIntervalMs?: number;
  notifyEnabled?: boolean;
}

export interface DiscoveredDevice {
  host: string;
  port: number;
  alreadyAdded: boolean;
}

export interface ProbeTarget {
  host: string;
  onvifPort: number;
  username: string;
  password: string;
}

export interface ProbeResult {
  manufacturer: string;
  model: string;
  firmware: string;
  serial: string;
  rtspUrl: string;
  profiles: { token: string; name: string; resolution: string | null }[];
}
