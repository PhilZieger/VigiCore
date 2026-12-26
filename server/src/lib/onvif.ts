import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import { Discovery, Onvif } from 'onvif';

export interface DiscoveredDevice {
  host: string;
  port: number;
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

const isOnvif = (device: unknown): device is Onvif =>
  typeof (device as Onvif).connect === 'function';

const SCAN_PORTS = [80, 8080, 8000, 2020];
const SCAN_CONCURRENCY = 512;
const CONNECT_TIMEOUT_MS = 800;
// Plus large : n'est appliqué qu'aux ports ouverts, donc sans effet sur la durée du balayage
const SOAP_TIMEOUT_MS = 2000;
// Réseaux virtuels de Docker, libvirt et WSL : aucune caméra ne s'y trouve
const VIRTUAL_INTERFACE = /^(docker|br-|veth|virbr|vEthernet \(WSL)/;
const SOAP_PROBE = `<?xml version="1.0" encoding="UTF-8"?>
<s:Envelope xmlns:s="http://www.w3.org/2003/05/soap-envelope" xmlns:tds="http://www.onvif.org/ver10/device/wsdl"><s:Body><tds:GetSystemDateAndTime/></s:Body></s:Envelope>`;

// Adresses IPv4 du sous-réseau local (/24 de chaque interface, hors soi-même)
function localSubnetHosts(): string[] {
  const hosts = new Set<string>();
  for (const [name, addrs] of Object.entries(os.networkInterfaces())) {
    if (VIRTUAL_INTERFACE.test(name)) continue;
    for (const addr of addrs ?? []) {
      if (addr.family !== 'IPv4' || addr.internal) continue;
      const prefix = addr.address.split('.').slice(0, 3).join('.');
      for (let i = 1; i < 255; i++) {
        const host = `${prefix}.${i}`;
        if (host !== addr.address) hosts.add(host);
      }
    }
  }
  return [...hosts];
}

function isPortOpen(host: string, port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.connect({ host, port });
    const done = (open: boolean) => {
      clearTimeout(timer);
      socket.destroy();
      resolve(open);
    };
    const timer = setTimeout(() => done(false), CONNECT_TIMEOUT_MS);
    socket.once('connect', () => done(true));
    socket.once('error', () => done(false));
  });
}

// Un service ONVIF répond à GetSystemDateAndTime sans authentification par une enveloppe SOAP
function isOnvifService(host: string, port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const req = http.request(
      {
        host,
        port,
        path: '/onvif/device_service',
        method: 'POST',
        timeout: SOAP_TIMEOUT_MS,
        headers: { 'Content-Type': 'application/soap+xml; charset=utf-8' },
      },
      (res) => {
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (chunk: string) => {
          body += chunk;
          if (body.length > 65536) req.destroy();
        });
        res.on('end', () => resolve(body.includes('Envelope') && body.includes('Body')));
        res.on('error', () => resolve(false));
      },
    );
    req.on('timeout', () => req.destroy());
    req.on('error', () => resolve(false));
    req.end(SOAP_PROBE);
  });
}

async function scanSubnet(): Promise<DiscoveredDevice[]> {
  const targets = localSubnetHosts().flatMap((host) =>
    SCAN_PORTS.map((port) => ({ host, port })),
  );
  const open: DiscoveredDevice[] = [];
  let next = 0;
  const worker = async () => {
    while (next < targets.length) {
      const target = targets[next++]!;
      if (await isPortOpen(target.host, target.port)) open.push(target);
    }
  };
  await Promise.all(Array.from({ length: SCAN_CONCURRENCY }, worker));
  const onvif = await Promise.all(open.map((t) => isOnvifService(t.host, t.port)));
  return open.filter((_, i) => onvif[i]);
}

// Recherche WS-Discovery (multicast) puis balayage TCP/HTTP du sous-réseau
export async function discoverDevices(timeoutMs = 2500): Promise<DiscoveredDevice[]> {
  const [wsd, scanned] = await Promise.all([
    Discovery.probe({ timeout: timeoutMs }).then(
      (found) =>
        found.filter(isOnvif).map((device) => ({
          host: device.hostname ?? '',
          port: Number(device.port ?? 80),
        })),
      () => [] as DiscoveredDevice[],
    ),
    scanSubnet().catch(() => [] as DiscoveredDevice[]),
  ]);

  const byAddress = new Map<string, DiscoveredDevice>();
  for (const device of [...wsd, ...scanned]) {
    if (!device.host) continue;
    byAddress.set(`${device.host}:${device.port}`, device);
  }
  return [...byAddress.values()];
}

// Se connecte à la caméra, lit ses infos et l'URL RTSP du premier profil
export async function probeDevice(target: ProbeTarget): Promise<ProbeResult> {
  const cam = new Onvif({
    hostname: target.host,
    port: target.onvifPort,
    username: target.username,
    password: target.password,
    timeout: 8000,
  });
  await cam.connect();

  const info = await cam.device.getDeviceInformation();
  const profiles = await cam.media.getProfiles();
  if (profiles.length === 0) throw new Error('Aucun profil vidéo sur cette caméra');

  const profileList = await Promise.all(
    profiles.map(async (profile) => {
      const size = profile.videoEncoderConfiguration?.resolution;
      return {
        token: String(profile.token),
        name: profile.name ?? String(profile.token),
        resolution: size ? `${size.width}x${size.height}` : null,
      };
    }),
  );

  // Le profil principal est généralement le premier
  const stream = await cam.media.getStreamUri({
    profileToken: profiles[0]!.token,
    protocol: 'RTSP',
  });

  return {
    manufacturer: info.manufacturer ?? '',
    model: info.model ?? '',
    firmware: info.firmwareVersion ?? '',
    serial: info.serialNumber ?? '',
    rtspUrl: stream.uri,
    profiles: profileList,
  };
}

export interface StreamProfile {
  token: string;
  name: string;
  resolution: string | null;
  rtspUrl: string;
}

// Liste tous les profils vidéo de la caméra avec leur URL RTSP (sans identifiants)
export async function listProfiles(target: ProbeTarget): Promise<StreamProfile[]> {
  const cam = new Onvif({
    hostname: target.host,
    port: target.onvifPort,
    username: target.username,
    password: target.password,
    timeout: 8000,
  });
  await cam.connect();

  const profiles = await cam.media.getProfiles();
  const list: StreamProfile[] = [];
  // Séquentiel : une requête à la fois pour ne pas surcharger la caméra
  for (const profile of profiles) {
    const token = String(profile.token);
    const size = profile.videoEncoderConfiguration?.resolution;
    const stream = await cam.media.getStreamUri({ profileToken: token, protocol: 'RTSP' });
    list.push({
      token,
      name: profile.name ?? token,
      resolution: size ? `${size.width}x${size.height}` : null,
      rtspUrl: stream.uri,
    });
  }
  return list;
}

// Ajoute les identifiants dans l'URL RTSP pour ffmpeg (jamais renvoyé à l'API)
export function rtspWithCredentials(rtspUrl: string, username: string, password: string): string {
  const url = new URL(rtspUrl);
  if (username) {
    url.username = username;
    url.password = password;
  }
  return url.toString();
}
