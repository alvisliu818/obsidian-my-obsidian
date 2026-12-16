/**
 * Phone-side LAN discovery for hotspot / network switching.
 *
 * Desktop builds broadcast over UDP, but a phone cannot listen for UDP
 * broadcasts or enumerate its own network interfaces. When the network flips
 * between "phone joins PC hotspot" and "PC joins phone hotspot", the saved
 * desktop IP becomes stale and the phone shows "cannot reach ...".
 *
 * This module asks WebRTC for the phone's local IPv4 (host ICE candidates),
 * derives the /24 subnet(s), probes for an open port with short aborted
 * `no-cors` fetches, then confirms the responder with a LAN Sync handshake
 * (vaultId must match). It is strictly local-network and only returns a peer
 * after a valid handshake ack.
 */
import { decodeJSON, decodeMessage, encodeHandshake } from '../transport/protocol';
import { DeviceInfo, HandshakePayload, MessageType } from '../types';

export interface AutoSwitchCandidate {
  ip: string;
  port: number;
}

export interface AutoSwitchOptions {
  localInfo: HandshakePayload;
  ports: number[];
  knownPeerIps: string[];
  /** Max wait for the WebRTC ICE local-IP lookup. */
  localIpTimeoutMs?: number;
  probeTimeoutMs?: number;
  probeConcurrency?: number;
  /** Test seams. */
  fetchLocalIps?: () => Promise<string[]>;
  probeOpen?: (ip: string, port: number, timeoutMs: number) => Promise<boolean>;
  verifyPeer?: (
    ip: string,
    port: number,
    localInfo: HandshakePayload,
  ) => Promise<DeviceInfo | null>;
}

const PRIVATE_V4 = /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/;
const IPV4 = /^(?:\d{1,3}\.){3}\d{1,3}$/;

function isPrivateIpv4(ip: string): boolean {
  return IPV4.test(ip) && PRIVATE_V4.test(ip) && !ip.startsWith('0.');
}

export function subnetPrefix(ip: string): string | null {
  if (!IPV4.test(ip)) return null;
  const parts = ip.split('.');
  if (parts.some((part) => Number(part) > 255)) return null;
  return `${parts[0]}.${parts[1]}.${parts[2]}`;
}

/** Parse `host:port` strings from settings.manualPeers. */
export function splitPeerAddress(address: string): { ip: string; port: number } | null {
  const match = /^\s*([^\s:]+):(\d{1,5})\s*$/.exec(address ?? '');
  if (!match) return null;
  const port = Number(match[2]);
  if (!Number.isInteger(port) || port <= 0 || port > 65535) return null;
  return { ip: match[1], port };
}

/**
 * Candidate scan order: current local subnets first (known peer IPs inside
 * them get first priority), then previous/known subnets from saved peers, and
 * finally the usual hotspot gateways so a failed ICE lookup still works.
 */
export function buildAutoSwitchCandidates(input: {
  localIps: string[];
  knownPeerIps: string[];
  ports: number[];
}): AutoSwitchCandidate[] {
  const ports = Array.from(new Set(input.ports.filter((p) => Number.isInteger(p) && p > 0 && p <= 65535)));
  if (!ports.length) return [];
  const localIps = input.localIps.filter(isPrivateIpv4);
  const knownIps = input.knownPeerIps.filter((ip) => IPV4.test(ip));

  const subnets: string[] = [];
  const addSubnet = (prefix: string | null) => {
    if (prefix && !subnets.includes(prefix)) subnets.push(prefix);
  };
  for (const ip of localIps) addSubnet(subnetPrefix(ip));
  for (const ip of knownIps) addSubnet(subnetPrefix(ip));
  // Common Android/Windows hotspot ranges, only as a fallback.
  if (subnets.length === 0) {
    for (const prefix of ['192.168.137', '192.168.43', '192.168.196', '172.20.10']) {
      addSubnet(prefix);
    }
  } else if (!subnets.includes('192.168.137')) {
    // PC hotspot is the most common switch target; keep it available even if
    // ICE returned only the phone-hotspot interface.
    addSubnet('192.168.137');
  }

  const candidates: AutoSwitchCandidate[] = [];
  const seen = new Set<string>();
  const push = (ip: string, port: number) => {
    const key = `${ip}:${port}`;
    if (seen.has(key)) return;
    seen.add(key);
    candidates.push({ ip, port });
  };

  for (const prefix of subnets) {
    const hosts: string[] = [];
    const addHost = (last: number) => {
      if (last < 1 || last > 254) return;
      const ip = `${prefix}.${last}`;
      if (!hosts.includes(ip)) hosts.push(ip);
    };
    // Known desktop addresses in this subnet first (DHCP often hands back the
    // same last octet), then gateways (.1 is Windows Mobile Hotspot), then
    // the rest of the /24.
    for (const ip of knownIps) {
      if (ip.startsWith(`${prefix}.`)) addHost(Number(ip.split('.')[3]));
    }
    addHost(1);
    addHost(254);
    for (let last = 2; last <= 253; last++) addHost(last);
    for (const ip of hosts) {
      for (const port of ports) push(ip, port);
    }
  }
  return candidates;
}

function extractIpv4(candidate: string): string | null {
  const match = /(?:\d{1,3}\.){3}\d{1,3}/.exec(candidate);
  return match ? match[0] : null;
}

/**
 * Ask WebRTC for local IPv4 host candidates. Chromium exposes them in ICE
 * candidates even when the page has no camera/mic permission; we only read
 * the address strings and close the peer connection immediately.
 */
export function discoverLocalIpv4Addresses(timeoutMs = 1200): Promise<string[]> {
  return new Promise((resolve) => {
    const RTC = (globalThis as { RTCPeerConnection?: typeof RTCPeerConnection }).RTCPeerConnection;
    if (typeof RTC !== 'function') {
      resolve([]);
      return;
    }
    const found = new Set<string>();
    let pc: RTCPeerConnection | null = null;
    let finished = false;
    let settleTimer = 0;
    const finish = () => {
      if (finished) return;
      finished = true;
      window.clearTimeout(timeout);
      if (settleTimer) window.clearTimeout(settleTimer);
      try {
        pc?.close();
      } catch {
        /* ignore */
      }
      resolve([...found].filter(isPrivateIpv4));
    };
    const timeout = window.setTimeout(finish, timeoutMs);
    try {
      pc = new RTC({ iceServers: [] });
      pc.createDataChannel('lan-sync-probe');
      pc.onicecandidate = (event) => {
        const text = event.candidate?.candidate ?? '';
        if (!text) return;
        const ip = extractIpv4(text);
        if (ip && isPrivateIpv4(ip)) {
          found.add(ip);
          // One short settle window to catch a second interface, then done.
          if (!settleTimer) settleTimer = window.setTimeout(finish, 250);
        }
      };
      void pc
        .createOffer()
        .then((offer) => pc?.setLocalDescription(offer))
        .catch(() => finish());
    } catch {
      finish();
    }
  });
}

/**
 * Fast open-port probe: `fetch(..., {mode:'no-cors'})` resolves (opaque) as
 * soon as the TCP/HTTP connection opens, and rejects on refused/timeout.
 * Aborting at `timeoutMs` keeps a /24 scan to a couple of seconds.
 */
export async function probeOpenPort(ip: string, port: number, timeoutMs = 400): Promise<boolean> {
  if (typeof fetch !== 'function') return false;
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), timeoutMs);
  try {
    await fetch(`http://${ip}:${port}/`, {
      mode: 'no-cors',
      cache: 'no-store',
      signal: controller.signal,
    });
    return true;
  } catch {
    return false;
  } finally {
    window.clearTimeout(timer);
  }
}

function bytesOf(data: unknown): Uint8Array | null {
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  if (ArrayBuffer.isView(data)) {
    return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  }
  return null;
}

/** Confirm a host really is a LAN Sync server for this vault. */
export function verifySyncPeer(
  ip: string,
  port: number,
  localInfo: HandshakePayload,
  timeoutMs = 1600,
): Promise<DeviceInfo | null> {
  return new Promise((resolve) => {
    const WS = (globalThis as { WebSocket?: typeof WebSocket }).WebSocket;
    if (typeof WS !== 'function') {
      resolve(null);
      return;
    }
    let done = false;
    let ws: WebSocket | null = null;
    const finish = (peer: DeviceInfo | null) => {
      if (done) return;
      done = true;
      window.clearTimeout(timer);
      try {
        ws?.close();
      } catch {
        /* ignore */
      }
      resolve(peer);
    };
    const timer = window.setTimeout(() => finish(null), timeoutMs);
    try {
      ws = new WS(`ws://${ip}:${port}`);
      ws.binaryType = 'arraybuffer';
    } catch {
      finish(null);
      return;
    }
    ws.onopen = () => {
      try {
        ws?.send(encodeHandshake(localInfo));
      } catch {
        finish(null);
      }
    };
    ws.onerror = () => finish(null);
    ws.onclose = () => finish(null);
    ws.onmessage = (event: MessageEvent) => {
      if (done) return;
      const read = (bytes: Uint8Array | null) => {
        if (!bytes || done) return;
        try {
          const msg = decodeMessage(bytes);
          if (msg.type !== MessageType.HANDSHAKE_ACK) return;
          const payload = decodeJSON<HandshakePayload>(msg.payload);
          if (!payload || typeof payload.deviceId !== 'string') return finish(null);
          if (payload.vaultId !== localInfo.vaultId) return finish(null);
          if (!payload.deviceId || payload.deviceId === localInfo.deviceId) return finish(null);
          const serverPort = Number(payload.port);
          if (!Number.isInteger(serverPort) || serverPort <= 0 || serverPort > 65535) {
            return finish(null);
          }
          finish({
            deviceId: payload.deviceId,
            deviceName: payload.deviceName || payload.deviceId,
            ip,
            // Connect to the port we actually reached; it must equal the
            // advertised listen port for a well-behaved server.
            port: serverPort,
            vaultId: payload.vaultId,
            lastSeen: Date.now(),
            acceptsIncomingConnections: payload.acceptsIncomingConnections !== false,
            maxReceiveBytes:
              typeof payload.maxReceiveBytes === 'number' && payload.maxReceiveBytes > 0
                ? payload.maxReceiveBytes
                : undefined,
          });
        } catch {
          /* malformed response: not ours */
        }
      };
      const raw = event.data;
      if (typeof Blob !== 'undefined' && raw instanceof Blob) {
        void raw.arrayBuffer().then((buf) => read(new Uint8Array(buf)));
      } else {
        read(bytesOf(raw));
      }
    };
  });
}

/** Probe one subnet in parallel batches and return the first verified peer. */
export async function scanForLanSyncPeer(
  candidates: AutoSwitchCandidate[],
  options: {
    localInfo: HandshakePayload;
    probeTimeoutMs?: number;
    probeConcurrency?: number;
    probeOpen?: (ip: string, port: number, timeoutMs: number) => Promise<boolean>;
    verifyPeer?: (ip: string, port: number, localInfo: HandshakePayload) => Promise<DeviceInfo | null>;
  },
): Promise<DeviceInfo | null> {
  const probeTimeoutMs = options.probeTimeoutMs ?? 400;
  const concurrency = Math.max(1, options.probeConcurrency ?? 48);
  const probe = options.probeOpen ?? probeOpenPort;
  const verify = options.verifyPeer ?? verifySyncPeer;
  for (let i = 0; i < candidates.length; i += concurrency) {
    const batch = candidates.slice(i, i + concurrency);
    const opened = await Promise.all(
      batch.map(async (candidate) => ({
        candidate,
        open: await probe(candidate.ip, candidate.port, probeTimeoutMs).catch(() => false),
      })),
    );
    for (const { candidate, open } of opened) {
      if (!open) continue;
      const peer = await verify(candidate.ip, candidate.port, options.localInfo).catch(() => null);
      if (peer) return peer;
    }
  }
  return null;
}

/** Full discovery pass: local IPs → candidates → scan → verified peer. */
export async function discoverPeerWithAutoSwitch(options: AutoSwitchOptions): Promise<DeviceInfo | null> {
  const localIps = options.fetchLocalIps
    ? await options.fetchLocalIps()
    : await discoverLocalIpv4Addresses(options.localIpTimeoutMs);
  const candidates = buildAutoSwitchCandidates({
    localIps,
    knownPeerIps: options.knownPeerIps,
    ports: options.ports,
  });
  if (!candidates.length) return null;
  return scanForLanSyncPeer(candidates, {
    localInfo: options.localInfo,
    probeTimeoutMs: options.probeTimeoutMs,
    probeConcurrency: options.probeConcurrency,
    probeOpen: options.probeOpen,
    verifyPeer: options.verifyPeer,
  });
}