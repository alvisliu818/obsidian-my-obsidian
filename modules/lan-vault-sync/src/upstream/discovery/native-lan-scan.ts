/**
 * Phone-side LAN discovery through the native HTTP bridge.
 *
 * A phone that hosts the hotspot cannot learn the hotspot subnet from the
 * WebView: WebRTC only reports the default network (cellular, 10.x), and the
 * AP interface is not a network the page can enumerate. The WebSocket to a
 * LAN peer is also slow to open on Android (several seconds, because the
 * socket first tries the default network), so the short-timeout candidate
 * scan finds nothing and the panel says "cannot reach".
 *
 * The native HTTP bridge (CapacitorHttp) runs on the app's own sockets, and
 * an Android connect error names the local address it used:
 *   failed to connect to /192.168.165.240 (port 59705) from /192.168.165.251
 * Probing one unused host in every 192.168.X.0/24 therefore tells us which
 * subnet the hotspot actually runs on: the probe that leaves through the AP
 * interface reports one of the phone's own addresses, while every other
 * subnet goes out through the carrier and reports the cellular address. The
 * hosts of the found subnet are then scanned over HTTP (which answers in
 * milliseconds), and only the responders are verified with the WebSocket
 * handshake.
 */
import type { DeviceInfo, HandshakePayload } from '../types';
import { verifySyncPeer } from './auto-network-switch';

export interface NativeHttpResult {
  /** HTTP status, when a host answered. */
  status?: number;
  /** Failure message, as the bridge gave it. */
  error?: string;
  /** Milliseconds until the answer or the timeout. */
  ms: number;
}

/** A GET through the app's native HTTP stack (CapacitorHttp on mobile). */
export type NativeHttpGet = (url: string, timeoutMs: number) => Promise<NativeHttpResult>;

interface CapacitorHttpPlugin {
  get(options: {
    url: string;
    connectTimeout?: number;
    readTimeout?: number;
  }): Promise<{ status?: number }>;
}

/** The native HTTP plugin, when the page runs inside the mobile app. */
function loadCapacitorHttp(): CapacitorHttpPlugin | null {
  const capacitor = (globalThis as {
    Capacitor?: { Plugins?: Record<string, unknown> };
  }).Capacitor;
  const plugin = capacitor?.Plugins?.['CapacitorHttp'] as CapacitorHttpPlugin | undefined;
  return plugin && typeof plugin.get === 'function' ? plugin : null;
}

/**
 * A getter backed by CapacitorHttp; null on the desktop, where WebSocket
 * discovery is fast and stays in use.
 */
export function createNativeHttpGet(): NativeHttpGet | null {
  const http = loadCapacitorHttp();
  if (!http) return null;
  return async (url, timeoutMs) => {
    const started = Date.now();
    try {
      const response = await http.get({
        url,
        connectTimeout: timeoutMs,
        readTimeout: timeoutMs,
      });
      return {
        status: typeof response?.status === 'number' ? response.status : 0,
        ms: Date.now() - started,
      };
    } catch (error) {
      const message =
        error instanceof Error
          ? error.message
          : typeof (error as { message?: unknown })?.message === 'string'
            ? String((error as { message: string }).message)
            : String(error);
      return { error: message, ms: Date.now() - started };
    }
  };
}

const IPV4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;

/** The /24 part of an IPv4 address (`192.168.165.58` → `192.168.165`). */
export function subnetOf(ip: string): string | null {
  const match = IPV4.exec(ip.trim());
  if (!match) return null;
  if (match.slice(1).some((part) => Number(part) > 255)) return null;
  return `${match[1]}.${match[2]}.${match[3]}`;
}

const ERROR_SOURCE = /from\s+\/(\d{1,3}(?:\.\d{1,3}){3})/i;

/**
 * The local address quoted by an Android connect error, e.g.
 * `... from /192.168.165.251 (port 42388) ...`.
 */
export function parseNativeErrorSource(message: string | undefined): string | null {
  if (!message) return null;
  const match = ERROR_SOURCE.exec(message);
  if (!match) return null;
  return IPV4.test(match[1]) ? match[1] : null;
}

/**
 * One unused host in every 192.168.X.0/24, plus the usual non-192.168
 * direct-link subnets. `.250` is rarely a DHCP lease and is the phone's own
 * address on some hotspot implementations, which also identifies the subnet.
 */
export function buildSubnetProbeAddresses(octetList?: number[]): string[] {
  const octets = octetList ?? Array.from({ length: 256 }, (_, index) => index);
  const addresses: string[] = [];
  for (const octet of octets) addresses.push(`192.168.${octet}.250`);
  for (const prefix of ['10.0.0', '10.1.1', '10.42.0', '172.20.10', '172.16.0']) {
    addresses.push(`${prefix}.250`);
  }
  return addresses;
}

/**
 * The subnets this phone is really on, found by looking at which local
 * address the native stack used for a probe in each /24.
 */
export async function discoverLocalSubnets(
  get: NativeHttpGet,
  port: number,
  options: {
    timeoutMs?: number;
    concurrency?: number;
    addresses?: string[];
    /** Second wave, tried only when the first finds nothing. */
    fallbackAddresses?: string[];
  } = {},
): Promise<string[]> {
  const timeoutMs = options.timeoutMs ?? 500;
  const concurrency = Math.max(1, options.concurrency ?? 128);
  const prefixes = new Set<string>();

  const runWave = async (addresses: string[]): Promise<void> => {
    for (let index = 0; index < addresses.length; index += concurrency) {
      const batch = addresses.slice(index, index + concurrency);
      const results = await Promise.all(
        batch.map(async (address) => {
          const prefix = subnetOf(address);
          const result = await get(`http://${address}:${port}/`, timeoutMs);
          return { prefix, result };
        }),
      );
      for (const { prefix, result } of results) {
        if (!prefix) continue;
        if (typeof result.status === 'number') {
          // A host answered: the address was reachable on the LAN, so the
          // probe did not leave through the carrier.
          prefixes.add(prefix);
          continue;
        }
        const source = parseNativeErrorSource(result.error);
        if (source) {
          // Only the probe that shares the phone's own /24 reports a source
          // in that /24; every other one reports the cellular address.
          if (subnetOf(source) === prefix) prefixes.add(prefix);
          continue;
        }
        // The AP's own address refuses at once, without quoting a source.
        if (result.ms <= Math.min(150, timeoutMs / 3)) prefixes.add(prefix);
      }
    }
  };

  await runWave(options.addresses ?? buildSubnetProbeAddresses());
  if (prefixes.size === 0) {
    await runWave(
      options.fallbackAddresses ??
        buildSubnetProbeAddresses().map((address) => address.replace(/\.250$/, '.1')),
    );
  }
  return [...prefixes];
}

/**
 * Hosts of `prefix` (0/24) that answered over HTTP, with their status. The
 * LAN Sync server answers a plain GET with 426 Upgrade Required (`ws`), so
 * it sorts first.
 */
export async function scanSubnetForHttpServers(
  get: NativeHttpGet,
  prefix: string,
  port: number,
  options: { timeoutMs?: number; concurrency?: number } = {},
): Promise<Array<{ ip: string; status: number }>> {
  const timeoutMs = options.timeoutMs ?? 500;
  const concurrency = Math.max(1, options.concurrency ?? 128);
  const addresses: string[] = [];
  for (let last = 1; last <= 254; last++) addresses.push(`${prefix}.${last}`);
  const alive: Array<{ ip: string; status: number }> = [];
  for (let index = 0; index < addresses.length; index += concurrency) {
    const batch = addresses.slice(index, index + concurrency);
    const results = await Promise.all(
      batch.map(async (ip) => ({ ip, result: await get(`http://${ip}:${port}/`, timeoutMs) })),
    );
    for (const { ip, result } of results) {
      if (typeof result.status === 'number') alive.push({ ip, status: result.status });
    }
  }
  return alive.sort((a, b) => Number(b.status === 426) - Number(a.status === 426));
}

export interface NativeScanOptions {
  /** Handshake data with a nonce, as a real outbound connection sends. */
  localInfo: HandshakePayload;
  ports: number[];
  /** Addresses that worked before (a stale hotspot address included). */
  knownPeerIps?: string[];
  get?: NativeHttpGet;
  subnetTimeoutMs?: number;
  hostTimeoutMs?: number;
  /** The first WebSocket to a LAN peer can take several seconds to open. */
  verifyTimeoutMs?: number;
  concurrency?: number;
  verifyPeer?: (
    ip: string,
    port: number,
    localInfo: HandshakePayload,
    timeoutMs?: number,
  ) => Promise<DeviceInfo | null>;
}

/** Full native pass: local subnets → HTTP host scan → WebSocket verification. */
export async function discoverPeerWithNativeScan(
  options: NativeScanOptions,
): Promise<DeviceInfo | null> {
  const get = options.get ?? createNativeHttpGet();
  if (!get) return null;
  const ports = Array.from(
    new Set(options.ports.filter((port) => Number.isInteger(port) && port > 0 && port <= 65535)),
  );
  if (!ports.length) return null;

  const subnets = await discoverLocalSubnets(get, ports[0], {
    timeoutMs: options.subnetTimeoutMs,
    concurrency: options.concurrency,
  });

  const candidates: Array<{ ip: string; port: number; status: number }> = [];
  for (const prefix of subnets) {
    const alive = await scanSubnetForHttpServers(get, prefix, ports[0], {
      timeoutMs: options.hostTimeoutMs,
      concurrency: options.concurrency,
    });
    for (const host of alive) {
      for (const port of ports) {
        candidates.push({ ip: host.ip, port, status: host.status });
      }
    }
  }
  // Addresses that worked before are worth one more try after the live
  // hosts; the stale hotspot address is usually dead by now.
  for (const ip of options.knownPeerIps ?? []) {
    if (!subnetOf(ip)) continue;
    for (const port of ports) candidates.push({ ip, port, status: 0 });
  }

  const verify = options.verifyPeer ?? verifySyncPeer;
  const verifyTimeoutMs = options.verifyTimeoutMs ?? 10_000;
  for (const candidate of candidates) {
    try {
      const peer = await verify(candidate.ip, candidate.port, options.localInfo, verifyTimeoutMs);
      if (peer) return peer;
    } catch {
      // keep looking
    }
  }
  return null;
}
