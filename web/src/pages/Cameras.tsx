import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import {
  api,
  ApiError,
  type Camera,
  type DiscoveredDevice,
  type ProbeResult,
  type StreamProfileInfo,
} from '../api';

const fieldClass =
  'w-full rounded-lg bg-slate-800 border border-slate-700 px-3 py-2 focus:outline-none focus:ring-2 focus:ring-sky-500';
const buttonClass = 'px-3 py-2 rounded-lg bg-sky-600 hover:bg-sky-500 disabled:opacity-50 text-sm font-medium';
const ghostButton = 'px-3 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 disabled:opacity-50 text-sm';
const errorOf = (err: unknown) => (err instanceof ApiError ? err.message : 'Une erreur est survenue.');

type DetailTab = 'general' | 'stream' | 'detection';

// Gestion des caméras : grille de cartes, fenêtre de détail à onglets et ajout via ONVIF
export default function Cameras({ canWrite }: { canWrite: boolean }) {
  const [cameras, setCameras] = useState<Camera[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [tab, setTab] = useState<DetailTab>('general');
  const [addOpen, setAddOpen] = useState(false);

  const refresh = () =>
    api
      .cameras()
      .then((list) => {
        setCameras(list);
        setLoadError(null);
      })
      .catch((err) => setLoadError(errorOf(err)));

  useEffect(() => {
    refresh();
  }, []);

  const selected = cameras.find((c) => c.id === selectedId) ?? null;

  const openDetail = (camera: Camera) => {
    setSelectedId(camera.id);
    setTab('general');
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-lg font-semibold">Caméras</h2>
          <p className="text-sm text-slate-400">
            {cameras.length} caméra{cameras.length > 1 ? 's' : ''} configurée{cameras.length > 1 ? 's' : ''}
          </p>
        </div>
        {canWrite && (
          <button onClick={() => setAddOpen(true)} className={buttonClass}>
            + Ajouter une caméra
          </button>
        )}
      </div>

      {loadError && <p className="text-red-400 text-sm">{loadError}</p>}
      {cameras.length === 0 && !loadError && (
        <div className="rounded-2xl border border-dashed border-slate-700 p-10 text-center text-sm text-slate-400">
          Aucune caméra pour le moment.
          {canWrite && ' Cliquez sur « Ajouter une caméra » pour commencer.'}
        </div>
      )}

      <ul className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
        {cameras.map((c) => (
          <li key={c.id} className="overflow-hidden rounded-2xl border border-slate-800 bg-slate-900/60 flex flex-col">
            <div className="relative flex aspect-video items-center justify-center bg-slate-950 text-4xl text-slate-700">
              <CameraThumb id={c.id} />
              <div className="absolute left-3 top-3 flex flex-wrap gap-1.5">
                <Badge tone={c.enabled ? 'green' : 'slate'}>{c.enabled ? 'Activée' : 'Désactivée'}</Badge>
                {c.recordEnabled && (
                  <Badge tone="red">
                    ● {c.recordMode === 'continuous' ? 'REC' : c.recordSource === 'motion' ? 'REC MVT' : 'REC IA'}
                  </Badge>
                )}
                {c.detectEnabled && <Badge tone="sky">IA</Badge>}
                {c.notifyEnabled && <Badge tone="violet">Alertes</Badge>}
              </div>
            </div>
            <div className="flex flex-1 items-center justify-between gap-3 p-4">
              <div className="min-w-0">
                <p className="font-medium truncate">{c.name}</p>
                <p className="text-sm text-slate-400 truncate">
                  {c.host}:{c.onvifPort}
                  {!c.rtspUrl && ' · flux RTSP non configuré'}
                </p>
              </div>
              <button onClick={() => openDetail(c)} className={`${ghostButton} shrink-0`}>
                {canWrite ? 'Gérer' : 'Détails'}
              </button>
            </div>
          </li>
        ))}
      </ul>

      {selected && (
        <Modal title={selected.name} subtitle={`${selected.host}:${selected.onvifPort}`} onClose={() => setSelectedId(null)} wide>
          {canWrite ? (
            <>
              <div className="mb-5 flex gap-1 border-b border-slate-800">
                {(
                  [
                    ['general', 'Général'],
                    ['stream', 'Flux'],
                    ['detection', 'Détection'],
                  ] as const
                ).map(([key, label]) => (
                  <button
                    key={key}
                    onClick={() => setTab(key)}
                    className={`-mb-px border-b-2 px-4 py-2 text-sm ${
                      tab === key ? 'border-sky-500 text-sky-400' : 'border-transparent text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
              {tab === 'general' && (
                <GeneralSettings
                  key={selected.id}
                  camera={selected}
                  onChanged={refresh}
                  onDeleted={() => {
                    setSelectedId(null);
                    refresh();
                  }}
                />
              )}
              {tab === 'stream' && <StreamSettings key={selected.id} camera={selected} onChanged={refresh} />}
              {tab === 'detection' && <DetectionSettings key={selected.id} camera={selected} onChanged={refresh} />}
            </>
          ) : (
            <ReadOnlyInfo camera={selected} />
          )}
        </Modal>
      )}

      {addOpen && (
        <Modal title="Ajouter une caméra" subtitle="Recherche sur le réseau local ou saisie manuelle." onClose={() => setAddOpen(false)} wide>
          <AddCamera
            onAdded={() => {
              refresh();
              setAddOpen(false);
            }}
          />
        </Modal>
      )}
    </div>
  );
}

// Vignette d'une caméra, actualisée toutes les 60 s tant que la carte est affichée
function CameraThumb({ id }: { id: number }) {
  const [src, setSrc] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let current: string | null = null;
    let cancelled = false;
    const load = () =>
      api
        .cameraSnapshot(id)
        .then((url) => {
          if (cancelled) {
            URL.revokeObjectURL(url);
            return;
          }
          if (current) URL.revokeObjectURL(current);
          current = url;
          setSrc(url);
        })
        .catch(() => {
          // Pas d'image disponible : la vignette affiche l'état de veille
        })
        .finally(() => {
          if (!cancelled) setLoading(false);
        });
    load();
    const timer = window.setInterval(load, 60_000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
      if (current) URL.revokeObjectURL(current);
    };
  }, [id]);

  if (src) return <img src={src} alt="" className="absolute inset-0 h-full w-full object-cover" />;
  if (loading) return <div className="absolute inset-0 animate-pulse bg-gradient-to-r from-slate-800 via-slate-700 to-slate-800" />;
  return (
    <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-slate-950">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.5} className="h-8 w-8 text-slate-600">
        <path strokeLinecap="round" strokeLinejoin="round" d="M15.75 10.5 21 7.5v9l-5.25-3M3.75 6h9.75A2.25 2.25 0 0 1 15.75 8.25v7.5A2.25 2.25 0 0 1 13.5 18H3.75A2.25 2.25 0 0 1 1.5 15.75v-7.5A2.25 2.25 0 0 1 3.75 6Z" />
      </svg>
      <span className="text-xs text-slate-500">Aperçu en veille</span>
    </div>
  );
}

function Badge({ tone, children }: { tone: 'green' | 'slate' | 'red' | 'sky' | 'violet'; children: ReactNode }) {
  const tones = {
    green: 'bg-emerald-500/20 text-emerald-300',
    slate: 'bg-slate-700/80 text-slate-300',
    red: 'bg-red-500/20 text-red-300',
    sky: 'bg-sky-500/20 text-sky-300',
    violet: 'bg-violet-500/20 text-violet-300',
  };
  return <span className={`rounded-full px-2 py-0.5 text-xs font-medium ${tones[tone]}`}>{children}</span>;
}

// Fenêtre modale réutilisable (fermeture avec Échap ou clic sur le fond)
function Modal({
  title,
  subtitle,
  onClose,
  wide,
  children,
}: {
  title: string;
  subtitle?: string;
  onClose: () => void;
  wide?: boolean;
  children: ReactNode;
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-black/70 p-4 sm:p-10"
      onMouseDown={(e) => e.target === e.currentTarget && onClose()}
    >
      <div className={`w-full ${wide ? 'max-w-3xl' : 'max-w-lg'} rounded-2xl border border-slate-800 bg-slate-900 shadow-2xl`}>
        <div className="flex items-start justify-between gap-4 border-b border-slate-800 px-6 py-4">
          <div className="min-w-0">
            <h3 className="font-semibold truncate">{title}</h3>
            {subtitle && <p className="text-sm text-slate-400 truncate">{subtitle}</p>}
          </div>
          <button onClick={onClose} className="text-slate-400 hover:text-slate-100 text-xl leading-none" aria-label="Fermer">
            ×
          </button>
        </div>
        <div className="p-6">{children}</div>
      </div>
    </div>
  );
}

function ReadOnlyInfo({ camera }: { camera: Camera }) {
  return (
    <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-sm">
      <dt className="text-slate-400">Adresse</dt>
      <dd>
        {camera.host}:{camera.onvifPort}
      </dd>
      <dt className="text-slate-400">Statut</dt>
      <dd>{camera.enabled ? 'Activée' : 'Désactivée'}</dd>
      <dt className="text-slate-400">Enregistrement</dt>
      <dd>{camera.recordEnabled ? 'Actif' : 'Inactif'}</dd>
      <dt className="text-slate-400">Conservation</dt>
      <dd>{camera.retentionDays} jours</dd>
      <dt className="text-slate-400">Détection IA</dt>
      <dd>{camera.detectEnabled ? 'Activée' : 'Désactivée'}</dd>
    </dl>
  );
}

function GeneralSettings({
  camera,
  onChanged,
  onDeleted,
}: {
  camera: Camera;
  onChanged: () => void;
  onDeleted: () => void;
}) {
  const [name, setName] = useState(camera.name);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const update = async (input: Parameters<typeof api.updateCamera>[1]) => {
    setSaving(true);
    setError(null);
    try {
      await api.updateCamera(camera.id, input);
      onChanged();
    } catch (err) {
      setError(errorOf(err));
    } finally {
      setSaving(false);
    }
  };

  const rename = (e: FormEvent) => {
    e.preventDefault();
    const trimmed = name.trim();
    if (!trimmed || trimmed === camera.name) return;
    void update({ name: trimmed });
  };

  const remove = async () => {
    if (!window.confirm(`Supprimer la caméra « ${camera.name} » ?`)) return;
    setSaving(true);
    try {
      await api.deleteCamera(camera.id);
      onDeleted();
    } catch (err) {
      setError(errorOf(err));
      setSaving(false);
    }
  };

  return (
    <div className="space-y-6">
      <form onSubmit={rename} className="space-y-2">
        <label className="text-sm font-medium">Nom de la caméra</label>
        <div className="flex gap-2">
          <input className={fieldClass} value={name} maxLength={100} onChange={(e) => setName(e.target.value)} />
          <button type="submit" disabled={saving || !name.trim() || name.trim() === camera.name} className={buttonClass}>
            Renommer
          </button>
        </div>
      </form>

      <div className="grid gap-4 md:grid-cols-2">
        <label className="flex items-center justify-between gap-3 rounded-xl bg-slate-800/50 p-4 text-sm">
          <span>
            <span className="block font-medium">Caméra activée</span>
            <span className="text-slate-400">Désactivée, elle n'affiche plus de flux.</span>
          </span>
          <input type="checkbox" checked={camera.enabled} disabled={saving} onChange={() => update({ enabled: !camera.enabled })} />
        </label>
        <label className="flex items-center justify-between gap-3 rounded-xl bg-slate-800/50 p-4 text-sm">
          <span>
            <span className="block font-medium">Enregistrement activé</span>
            <span className="text-slate-400">Enregistre le flux selon le mode choisi ci-dessous.</span>
          </span>
          <input
            type="checkbox"
            checked={camera.recordEnabled}
            disabled={saving}
            onChange={() => update({ recordEnabled: !camera.recordEnabled })}
          />
        </label>
      </div>

      <div className="space-y-2">
        <label className="text-sm font-medium">Mode d'enregistrement</label>
        <select
          className={fieldClass}
          value={camera.recordMode === 'continuous' ? 'continuous' : camera.recordSource === 'motion' ? 'motion' : 'ai'}
          disabled={saving || !camera.recordEnabled}
          onChange={(e) => {
            const v = e.target.value;
            if (v === 'continuous') update({ recordMode: 'continuous' });
            else update({ recordMode: 'detection', recordSource: v === 'motion' ? 'motion' : 'ai' });
          }}
        >
          <option value="continuous">Continu</option>
          <option value="ai">Sur détection (IA)</option>
          <option value="motion">Sur mouvement (logiciel)</option>
        </select>
        {camera.recordMode === 'detection' && camera.recordSource === 'ai' && (
          <p className="text-xs text-slate-400">
            Nécessite la détection IA activée. L'enregistrement démarre à la détection et s'arrête 15 s après la dernière.
          </p>
        )}
        {camera.recordMode === 'detection' && camera.recordSource === 'motion' && (
          <div className="space-y-2">
            <p className="text-xs text-slate-400">
              Détection de mouvement sans IA. Garde 5 s avant le mouvement et s'arrête 15 s après le dernier mouvement.
            </p>
            <MotionThresholdField camera={camera} saving={saving} onChanged={onChanged} />
          </div>
        )}
      </div>

      <div className="space-y-2">
        <label className="text-sm font-medium">Durée de conservation</label>
        <select
          className={fieldClass}
          value={camera.retentionDays}
          disabled={saving}
          onChange={(e) => update({ retentionDays: Number(e.target.value) })}
        >
          {[1, 3, 7, 14, 30, 60, 90].map((d) => (
            <option key={d} value={d}>
              {d} jour{d > 1 ? 's' : ''}
            </option>
          ))}
        </select>
      </div>

      {error && <p className="text-sm text-red-400">{error}</p>}

      <div className="flex justify-end border-t border-slate-800 pt-4">
        <button onClick={remove} disabled={saving} className="px-3 py-2 rounded-lg bg-red-900/60 hover:bg-red-800 disabled:opacity-50 text-sm">
          Supprimer la caméra
        </button>
      </div>
    </div>
  );
}

function MotionThresholdField({ camera, saving, onChanged }: { camera: Camera; saving: boolean; onChanged: () => void }) {
  const [value, setValue] = useState(String(camera.motionThreshold));
  const [error, setError] = useState<string | null>(null);

  const save = async () => {
    const n = Math.round(Number(value) * 10) / 10;
    if (!Number.isFinite(n) || n < 0.1 || n > 50) {
      setError('Valeur entre 0,1 et 50 %');
      return;
    }
    if (n === camera.motionThreshold) return;
    setError(null);
    try {
      await api.updateCamera(camera.id, { motionThreshold: n });
      onChanged();
    } catch (err) {
      setError(errorOf(err));
    }
  };

  return (
    <div className="space-y-1">
      <label className="text-sm font-medium">Seuil de mouvement (%)</label>
      <div className="flex items-center gap-3">
        <input
          type="range"
          min={0.1}
          max={50}
          step={0.1}
          value={value}
          disabled={saving}
          onChange={(e) => setValue(e.target.value)}
          onMouseUp={save}
          onTouchEnd={save}
          onKeyUp={save}
          className="flex-1"
        />
        <span className="w-12 text-right text-sm">{Number(value).toLocaleString('fr-FR')} %</span>
      </div>
      <p className="text-xs text-slate-400">Plus le seuil est bas, plus la détection est sensible. Pour un ajustement précis, la valeur est enregistrée au relâchement.</p>
      {error && <p className="text-xs text-red-400">{error}</p>}
    </div>
  );
}

function DetectionSettings({ camera, onChanged }: { camera: Camera; onChanged: () => void }) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const update = async (input: { recordMode?: 'continuous' | 'detection'; detectEnabled?: boolean; detectIntervalMs?: number; notifyEnabled?: boolean }) => {
    setSaving(true);
    setError(null);
    try {
      await api.updateCamera(camera.id, input);
      onChanged();
    } catch (err) {
      setError(errorOf(err));
    } finally {
      setSaving(false);
    }
  };

  const intervals = [250, 500, 1000, 2000, 5000, 10000];
  const label = (ms: number) => (ms < 1000 ? `${ms} ms` : `${ms / 1000} s`);

  return (
    <div className="space-y-4">
      <p className="text-sm text-slate-400">Reconnaissance des personnes, véhicules et animaux (YOLO) sur le flux de direct.</p>
      <div className="grid gap-4 md:grid-cols-2">
        <label className="flex items-center justify-between gap-3 rounded-xl bg-slate-800/50 p-4 text-sm">
          <span>
            <span className="block font-medium">Détection activée</span>
            <span className="text-slate-400">Marque les objets détectés sur la vidéo.</span>
          </span>
          <input
            type="checkbox"
            checked={camera.detectEnabled}
            disabled={saving}
            onChange={(e) => update({ detectEnabled: e.target.checked })}
          />
        </label>
        <label className="flex items-center justify-between gap-3 rounded-xl bg-slate-800/50 p-4 text-sm">
          <span>
            <span className="block font-medium">Alertes Discord</span>
            <span className="text-slate-400">Envoie une capture vers les canaux activés.</span>
          </span>
          <input
            type="checkbox"
            checked={camera.notifyEnabled}
            disabled={saving || !camera.detectEnabled}
            onChange={(e) => update({ notifyEnabled: e.target.checked })}
          />
        </label>
      </div>
      <div className="space-y-2">
        <label className="text-sm font-medium">Fréquence d'analyse</label>
        <select
          className={fieldClass}
          value={camera.detectIntervalMs}
          disabled={saving}
          onChange={(e) => update({ detectIntervalMs: Number(e.target.value) })}
        >
          {intervals.map((ms) => (
            <option key={ms} value={ms}>
              {label(ms)}
            </option>
          ))}
        </select>
      </div>
      {error && <p className="text-sm text-red-400">{error}</p>}
    </div>
  );
}

function StreamSettings({ camera, onChanged }: { camera: Camera; onChanged: () => void }) {
  const [profiles, setProfiles] = useState<StreamProfileInfo[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  // Choix en cours d'édition ('' = défaut pour le direct, identique au direct pour l'enregistrement)
  const [liveChoice, setLiveChoice] = useState(camera.liveProfile ?? '');
  const [recordChoice, setRecordChoice] = useState(camera.recordProfile ?? '');
  const [preview, setPreview] = useState<{ label: string; url: string } | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    api
      .profiles(camera.id)
      .then(setProfiles)
      .catch((err) => setLoadError(errorOf(err)));
  }, [camera.id]);

  const previewUrl = useRef<string | null>(null);
  useEffect(() => {
    previewUrl.current = preview?.url ?? null;
  }, [preview]);
  useEffect(() => () => {
    if (previewUrl.current) URL.revokeObjectURL(previewUrl.current);
  }, []);

  const label = (p: StreamProfileInfo) => `${p.name}${p.resolution ? ` (${p.resolution})` : ''}`;

  const showPreview = async (kind: string, token: string) => {
    const name = profiles?.find((p) => p.token === token)?.name ?? token;
    setPreviewLoading(true);
    try {
      const url = await api.profilePreview(camera.id, token);
      setPreview((prev) => {
        if (prev) URL.revokeObjectURL(prev.url);
        return { label: `${kind} : ${name}`, url };
      });
    } catch (err) {
      setLoadError(errorOf(err));
    } finally {
      setPreviewLoading(false);
    }
  };

  const save = async () => {
    setSaving(true);
    setLoadError(null);
    try {
      await api.updateCamera(camera.id, {
        liveProfile: liveChoice || null,
        recordProfile: recordChoice || null,
      });
      onChanged();
    } catch (err) {
      setLoadError(errorOf(err));
    } finally {
      setSaving(false);
    }
  };

  const unchanged =
    liveChoice === (camera.liveProfile ?? '') && recordChoice === (camera.recordProfile ?? '');

  const selectClass = 'w-full rounded-lg bg-slate-800 border border-slate-700 px-3 py-2 text-sm';

  return (
    <div className="space-y-4">
      {loadError && <p className="text-red-400 text-sm">{loadError}</p>}
      {profiles === null && !loadError && <p className="text-sm text-slate-400">Lecture des profils de la caméra…</p>}
      {profiles && (
        <>
          <div className="grid gap-4 md:grid-cols-2">
            <div className="space-y-2">
              <label className="text-sm font-medium">Flux de direct</label>
              <div className="flex gap-2">
                <select className={selectClass} value={liveChoice} onChange={(e) => setLiveChoice(e.target.value)}>
                  <option value="">Par défaut</option>
                  {profiles.map((p) => (
                    <option key={p.token} value={p.token}>
                      {label(p)}
                    </option>
                  ))}
                </select>
                <button
                  onClick={() => showPreview('Direct', liveChoice || profiles[0]!.token)}
                  disabled={previewLoading}
                  className={`${ghostButton} whitespace-nowrap`}
                >
                  Aperçu
                </button>
              </div>
            </div>
            <div className="space-y-2">
              <label className="text-sm font-medium">Flux d'enregistrement</label>
              <div className="flex gap-2">
                <select className={selectClass} value={recordChoice} onChange={(e) => setRecordChoice(e.target.value)}>
                  <option value="">Identique au direct</option>
                  {profiles.map((p) => (
                    <option key={p.token} value={p.token}>
                      {label(p)}
                    </option>
                  ))}
                </select>
                <button
                  onClick={() => showPreview('Enregistrement', recordChoice || liveChoice || profiles[0]!.token)}
                  disabled={previewLoading}
                  className={`${ghostButton} whitespace-nowrap`}
                >
                  Aperçu
                </button>
              </div>
            </div>
          </div>
          <p className="text-xs text-slate-400">
            Un flux d'enregistrement différent du direct ouvre une deuxième connexion vers la caméra.
          </p>
          <div className="flex justify-end">
            <button onClick={save} disabled={saving || unchanged} className={buttonClass}>
              {saving ? 'Application…' : 'Appliquer les flux'}
            </button>
          </div>
        </>
      )}
      {preview && (
        <div className="space-y-2">
          <p className="text-sm text-slate-400">Aperçu — {preview.label}</p>
          <img src={preview.url} alt="Aperçu du flux" className="w-full rounded-lg bg-black" />
        </div>
      )}
    </div>
  );
}

function AddCamera({ onAdded }: { onAdded: () => void }) {
  const [devices, setDevices] = useState<DiscoveredDevice[] | null>(null);
  const [scanning, setScanning] = useState(false);
  const [host, setHost] = useState('');
  const [port, setPort] = useState(80);
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [probe, setProbe] = useState<ProbeResult | null>(null);
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);

  const scan = async () => {
    setScanning(true);
    setMessage(null);
    try {
      setDevices(await api.discover());
    } catch (err) {
      setMessage({ kind: 'error', text: errorOf(err) });
    } finally {
      setScanning(false);
    }
  };

  const choose = (d: DiscoveredDevice) => {
    setHost(d.host);
    setPort(d.port);
    setProbe(null);
    setMessage(null);
  };

  const testConnection = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setMessage(null);
    try {
      const result = await api.probe({ host: host.trim(), onvifPort: port, username, password });
      setProbe(result);
      setName((current) => current || `${result.manufacturer} ${result.model}`.trim());
    } catch (err) {
      setProbe(null);
      setMessage({ kind: 'error', text: errorOf(err) });
    } finally {
      setBusy(false);
    }
  };

  const save = async () => {
    if (!probe) return;
    setBusy(true);
    try {
      await api.createCamera({
        name: name.trim() || host,
        host: host.trim(),
        onvifPort: port,
        username,
        password,
        rtspUrl: probe.rtspUrl,
        enabled: true,
      });
      onAdded();
    } catch (err) {
      setMessage({ kind: 'error', text: errorOf(err) });
      setBusy(false);
    }
  };

  return (
    <div className="space-y-5">
      <div className="flex justify-end">
        <button onClick={scan} disabled={scanning} className={ghostButton}>
          {scanning ? 'Recherche…' : 'Rechercher sur le réseau'}
        </button>
      </div>

      {devices && (
        <div className="space-y-2">
          {devices.length === 0 && <p className="text-sm text-slate-400">Aucun appareil ONVIF trouvé.</p>}
          {devices.map((d) => (
            <div key={`${d.host}:${d.port}`} className="flex items-center justify-between rounded-lg bg-slate-800/60 px-4 py-2">
              <span className="text-sm">
                {d.host}:{d.port}
                {d.alreadyAdded && <span className="ml-2 text-xs text-emerald-400">déjà ajoutée</span>}
              </span>
              <button onClick={() => choose(d)} disabled={d.alreadyAdded} className={buttonClass}>
                Choisir
              </button>
            </div>
          ))}
        </div>
      )}

      <form onSubmit={testConnection} className="grid gap-3 md:grid-cols-2">
        <input className={fieldClass} placeholder="Adresse IP (ex. 192.168.1.50)" value={host} onChange={(e) => setHost(e.target.value)} required />
        <input
          className={fieldClass}
          type="number"
          min={1}
          max={65535}
          placeholder="Port ONVIF"
          value={port}
          onChange={(e) => setPort(Number(e.target.value))}
          required
        />
        <input className={fieldClass} placeholder="Identifiant caméra" autoComplete="off" value={username} onChange={(e) => setUsername(e.target.value)} />
        <input className={fieldClass} type="password" placeholder="Mot de passe caméra" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} />
        <input className={fieldClass} placeholder="Nom affiché (optionnel)" maxLength={100} value={name} onChange={(e) => setName(e.target.value)} />
        <div className="md:col-span-2 flex justify-end">
          <button type="submit" disabled={busy || !host.trim()} className={buttonClass}>
            {busy && !probe ? 'Test en cours…' : 'Tester la connexion'}
          </button>
        </div>
      </form>

      {probe && (
        <div className="space-y-3 rounded-xl bg-slate-800/60 p-4">
          <p className="text-sm text-emerald-400">Connexion ONVIF réussie.</p>
          <dl className="grid grid-cols-2 gap-x-4 gap-y-1 text-sm">
            <dt className="text-slate-400">Fabricant</dt>
            <dd>{probe.manufacturer || '—'}</dd>
            <dt className="text-slate-400">Modèle</dt>
            <dd>{probe.model || '—'}</dd>
            <dt className="text-slate-400">Firmware</dt>
            <dd>{probe.firmware || '—'}</dd>
            <dt className="text-slate-400">Profils vidéo</dt>
            <dd>{probe.profiles.length}</dd>
          </dl>
          <div className="flex justify-end">
            <button onClick={save} disabled={busy} className={buttonClass}>
              Ajouter la caméra
            </button>
          </div>
        </div>
      )}

      {message && <p className={`text-sm ${message.kind === 'ok' ? 'text-emerald-400' : 'text-red-400'}`}>{message.text}</p>}
    </div>
  );
}
