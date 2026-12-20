import { describe, expect, it } from 'vitest';
import {
  buildSubnetProbeAddresses,
  discoverLocalSubnets,
  discoverPeerWithNativeScan,
  parseNativeErrorSource,
  scanSubnetForHttpServers,
  subnetOf,
  type NativeHttpGet,
} from '../src/upstream/discovery/native-lan-scan';
import type { DeviceInfo, HandshakePayload } from '../src/upstream/types';

const LOCAL: HandshakePayload = {
  deviceId: 'phone-id',
  deviceName: 'Phone',
  vaultId: 'vault-1',
  port: 54995,
  acceptsIncomingConnections: false,
  nonce: '0123456789abcdef0123456789abcdef',
  protocolVersion: 3,
};

const timeoutError = (ip: string, source: string): string =>
  `failed to connect to /${ip} (port 59705) from /${source} (port 42388) after 500ms`;

/** A phone that hosts a hotspot on 192.168.165.0/24; the desktop is .58. */
function hotspotGetter(desktopIp = '192.168.165.58'): NativeHttpGet {
  return async (url, timeoutMs) => {
    const match = /^http:\/\/(\d+\.\d+\.\d+\.\d+)(?::(\d+))?\//.exec(url);
    const ip = match?.[1] ?? '';
    if (ip === desktopIp) return { status: 426, ms: 20 };
    if (subnetOf(ip) === '192.168.165') {
      return { error: timeoutError(ip, '192.168.165.251'), ms: timeoutMs };
    }
    // Every other subnet leaves through the carrier.
    return { error: timeoutError(ip, '10.22.10.134'), ms: timeoutMs };
  };
}

describe('native error source parsing', () => {
  it('reads the local address an Android connect error used', () => {
    expect(
      parseNativeErrorSource('failed to connect to /192.168.165.240 (port 59705) from /192.168.165.251 (port 42388) after 500ms'),
    ).toBe('192.168.165.251');
    expect(parseNativeErrorSource('Failed to connect to /192.168.165.251:59705')).toBeNull();
    expect(parseNativeErrorSource(undefined)).toBeNull();
  });

  it('derives the /24 safely', () => {
    expect(subnetOf('192.168.165.58')).toBe('192.168.165');
    expect(subnetOf('999.1.1.1')).toBeNull();
    expect(subnetOf('not-an-ip')).toBeNull();
  });
});

describe('local subnet discovery', () => {
  it('finds the hotspot subnet through the quoted source address', async () => {
    const subnets = await discoverLocalSubnets(hotspotGetter(), 59705);
    expect(subnets).toEqual(['192.168.165']);
  });

  it('recognises the access point itself when it refuses at once', async () => {
    const get: NativeHttpGet = async (url, timeoutMs) => {
      if (url.includes('192.168.7.250')) return { error: 'Failed to connect to /192.168.7.250:59705', ms: 12 };
      const ip = /^http:\/\/(\d+\.\d+\.\d+\.\d+)\//.exec(url)?.[1] ?? '';
      return { error: timeoutError(ip, '10.22.10.134'), ms: timeoutMs };
    };
    expect(await discoverLocalSubnets(get, 59705)).toEqual(['192.168.7']);
  });

  it('recognises a subnet whose probe host answers', async () => {
    const get: NativeHttpGet = async (url, timeoutMs) => {
      if (url.includes('192.168.31.250')) return { status: 426, ms: 15 };
      const ip = /^http:\/\/(\d+\.\d+\.\d+\.\d+)\//.exec(url)?.[1] ?? '';
      return { error: timeoutError(ip, '10.22.10.134'), ms: timeoutMs };
    };
    expect(await discoverLocalSubnets(get, 59705)).toEqual(['192.168.31']);
  });

  it('builds one probe address per /24', () => {
    const addresses = buildSubnetProbeAddresses([0, 165]);
    expect(addresses).toContain('192.168.0.250');
    expect(addresses).toContain('192.168.165.250');
    expect(addresses).toContain('172.20.10.250');
  });
});

describe('subnet host scan', () => {
  it('returns the answering hosts, LAN Sync servers first', async () => {
    const get: NativeHttpGet = async (url, timeoutMs) => {
      const ip = /^http:\/\/(\d+\.\d+\.\d+\.\d+)(?::\d+)?\//.exec(url)?.[1] ?? '';
      if (ip === '192.168.165.58') return { status: 426, ms: 18 };
      if (ip === '192.168.165.2') return { status: 200, ms: 30 };
      return { error: timeoutError(ip, '192.168.165.251'), ms: timeoutMs };
    };
    const alive = await scanSubnetForHttpServers(get, '192.168.165', 59705, { timeoutMs: 5 });
    expect(alive.map((host) => host.ip)).toEqual(['192.168.165.58', '192.168.165.2']);
  });
});

describe('native discovery pass', () => {
  it('verifies the live host with a WebSocket-sized timeout', async () => {
    const peer: DeviceInfo = {
      deviceId: 'pc-id',
      deviceName: 'PC',
      ip: '192.168.165.58',
      port: 59705,
      vaultId: 'vault-1',
      lastSeen: 1,
      acceptsIncomingConnections: true,
    };
    const verified: Array<{ ip: string; timeout: number | undefined }> = [];
    const found = await discoverPeerWithNativeScan({
      localInfo: LOCAL,
      ports: [59705],
      knownPeerIps: ['192.168.137.1'],
      get: hotspotGetter(),
      subnetTimeoutMs: 5,
      hostTimeoutMs: 5,
      concurrency: 64,
      verifyPeer: async (ip, _port, _localInfo, timeoutMs) => {
        verified.push({ ip, timeout: timeoutMs });
        return ip === '192.168.165.58' ? peer : null;
      },
    });
    expect(found).toEqual(peer);
    expect(verified[0]).toEqual({ ip: '192.168.165.58', timeout: 10_000 });
  });

  it('falls back to the saved address when no local subnet is found', async () => {
    const peer: DeviceInfo = {
      deviceId: 'pc-id',
      deviceName: 'PC',
      ip: '192.168.137.1',
      port: 59705,
      vaultId: 'vault-1',
      lastSeen: 1,
      acceptsIncomingConnections: true,
    };
    const get: NativeHttpGet = async (url, timeoutMs) => {
      const ip = /^http:\/\/(\d+\.\d+\.\d+\.\d+)\//.exec(url)?.[1] ?? '';
      return { error: timeoutError(ip, '10.22.10.134'), ms: timeoutMs };
    };
    const found = await discoverPeerWithNativeScan({
      localInfo: LOCAL,
      ports: [59705],
      knownPeerIps: ['192.168.137.1'],
      get,
      subnetTimeoutMs: 5,
      hostTimeoutMs: 5,
      concurrency: 64,
      verifyPeer: async (ip) => (ip === '192.168.137.1' ? peer : null),
    });
    expect(found).toEqual(peer);
  });
});
