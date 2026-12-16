import { describe, expect, it } from 'vitest';
import {
  buildAutoSwitchCandidates,
  scanForLanSyncPeer,
  splitPeerAddress,
} from '../src/upstream/discovery/auto-network-switch';
import type { DeviceInfo, HandshakePayload } from '../src/upstream/types';

const LOCAL: HandshakePayload = {
  deviceId: 'phone-id',
  deviceName: 'Phone',
  vaultId: 'vault-1',
  port: 54995,
  acceptsIncomingConnections: false,
};

describe('auto-network-switch candidate generation', () => {
  it('prefers the gateway of the current local subnet for PC hotspot', () => {
    const list = buildAutoSwitchCandidates({
      localIps: ['192.168.137.23'],
      knownPeerIps: ['192.168.196.58'],
      ports: [59705],
    });
    expect(list[0]).toEqual({ ip: '192.168.137.1', port: 59705 });
    expect(list.filter((c) => c.ip.startsWith('192.168.137.')).length).toBe(254);
    expect(list.some((c) => c.ip === '192.168.196.58' && c.port === 59705)).toBe(true);
    // every /24 host appears once per port
    const keys = list.map((c) => `${c.ip}:${c.port}`);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('prefers a known desktop IP when it is inside the current subnet', () => {
    const list = buildAutoSwitchCandidates({
      localIps: ['192.168.196.1'],
      knownPeerIps: ['192.168.196.58'],
      ports: [59705],
    });
    expect(list[0]).toEqual({ ip: '192.168.196.58', port: 59705 });
    expect(list[1]).toEqual({ ip: '192.168.196.1', port: 59705 });
  });

  it('falls back to common hotspot ranges when ICE gives no local IP', () => {
    const list = buildAutoSwitchCandidates({
      localIps: [],
      knownPeerIps: ['192.168.196.58'],
      ports: [59705],
    });
    expect(list[0]).toEqual({ ip: '192.168.196.58', port: 59705 });
    expect(list.some((c) => c.ip === '192.168.137.1')).toBe(true);
    expect(list.some((c) => c.ip === '192.168.43.1')).toBe(true);
    expect(list.some((c) => c.ip === '172.20.10.1')).toBe(true);
  });

  it('parses manual peer addresses safely', () => {
    expect(splitPeerAddress('192.168.196.58:59705')).toEqual({ ip: '192.168.196.58', port: 59705 });
    expect(splitPeerAddress('bad')).toBeNull();
    expect(splitPeerAddress('1.2.3.4:99999')).toBeNull();
  });
});

describe('scanForLanSyncPeer', () => {
  it('probes in batches and returns the first verified peer, skipping false positives', async () => {
    let probes = 0;
    const verified: string[] = [];
    const peer: DeviceInfo = {
      deviceId: 'pc-id',
      deviceName: 'PC',
      ip: '192.168.137.1',
      port: 59705,
      vaultId: 'vault-1',
      lastSeen: 1,
      acceptsIncomingConnections: true,
    };
    const candidates = buildAutoSwitchCandidates({
      localIps: ['192.168.137.23'],
      knownPeerIps: [],
      ports: [59705],
    });
    const found = await scanForLanSyncPeer(candidates, {
      localInfo: LOCAL,
      probeConcurrency: 16,
      probeTimeoutMs: 1,
      probeOpen: async (ip) => {
        probes++;
        return ip === '192.168.137.1' || ip === '192.168.137.2';
      },
      verifyPeer: async (ip) => {
        verified.push(ip);
        return ip === '192.168.137.1' ? peer : null;
      },
    });
    expect(found).toEqual(peer);
    expect(verified).toContain('192.168.137.1');
    expect(probes).toBeLessThanOrEqual(16); // stopped after the first batch
  });

  it('returns null when nothing answers', async () => {
    const found = await scanForLanSyncPeer(
      [{ ip: '192.168.137.1', port: 59705 }, { ip: '192.168.137.2', port: 59705 }],
      {
        localInfo: LOCAL,
        probeOpen: async () => true,
        verifyPeer: async () => null,
      },
    );
    expect(found).toBeNull();
  });

  it('verifies directly over WebSocket when no HTTP probe is injected', async () => {
    const peer: DeviceInfo = {
      deviceId: 'pc-id',
      deviceName: 'PC',
      ip: '192.168.137.1',
      port: 59705,
      vaultId: 'vault-1',
      lastSeen: 1,
      acceptsIncomingConnections: true,
    };
    const tried: string[] = [];
    const found = await scanForLanSyncPeer(
      [
        { ip: '192.168.137.2', port: 59705 },
        { ip: '192.168.137.1', port: 59705 },
      ],
      {
        localInfo: LOCAL,
        probeConcurrency: 2,
        probeTimeoutMs: 50,
        verifyPeer: async (ip, _port, _localInfo, timeoutMs) => {
          tried.push(ip);
          expect(timeoutMs).toBe(50);
          return ip === '192.168.137.1' ? peer : null;
        },
      },
    );
    expect(found).toEqual(peer);
    expect(tried.sort()).toEqual(['192.168.137.1', '192.168.137.2']);
  });

  it('uses the built-in handshake verifier when none is injected', async () => {
    const { encodeHandshakeAck } = await import('../src/upstream/transport/protocol');
    const { MessageType } = await import('../src/upstream/types');
    const ack = encodeHandshakeAck({
      deviceId: 'pc-id',
      deviceName: 'PC',
      vaultId: 'vault-1',
      port: 59705,
      acceptsIncomingConnections: true,
    });
    class FakeWebSocket {
      binaryType = 'arraybuffer';
      onopen: (() => void) | null = null;
      onmessage: ((event: { data: unknown }) => void) | null = null;
      onclose: (() => void) | null = null;
      onerror: (() => void) | null = null;
      constructor(_url: string) {
        setTimeout(() => this.onopen?.(), 0);
      }
      send(_data: unknown) {
        const buffer = ack.buffer.slice(ack.byteOffset, ack.byteOffset + ack.byteLength);
        setTimeout(() => this.onmessage?.({ data: buffer }), 0);
      }
      close() {}
    }
    const original = (globalThis as { WebSocket?: unknown }).WebSocket;
    const originalWindow = (globalThis as { window?: unknown }).window;
    (globalThis as { WebSocket?: unknown }).WebSocket = FakeWebSocket;
    (globalThis as { window?: unknown }).window = {
      setTimeout: (fn: () => void, ms?: number) => setTimeout(fn, ms),
      clearTimeout: (id: ReturnType<typeof setTimeout>) => clearTimeout(id),
    };
    try {
      const found = await scanForLanSyncPeer([{ ip: '192.168.137.1', port: 59705 }], {
        localInfo: { ...LOCAL, nonce: '0123456789abcdef0123456789abcdef' },
        probeOpen: async () => true,
      });
      expect(found?.deviceId).toBe('pc-id');
      expect(found?.ip).toBe('192.168.137.1');
      expect(MessageType.HANDSHAKE_ACK).toBe(0x01);
    } finally {
      (globalThis as { WebSocket?: unknown }).WebSocket = original;
      (globalThis as { window?: unknown }).window = originalWindow;
    }
  });
});