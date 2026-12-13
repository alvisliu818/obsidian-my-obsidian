import { beforeAll, describe, expect, it } from 'vitest';
import type { DeviceInfo } from '../src/upstream/types';

let DiscoveryService: typeof import('../src/upstream/discovery/discovery-service').DiscoveryService;

beforeAll(async () => {
  // types.ts reads window.require while choosing mobile defaults.
  (globalThis as unknown as { window: Record<string, unknown> }).window = {};
  ({ DiscoveryService } = await import('../src/upstream/discovery/discovery-service'));
});

function device(overrides: Partial<DeviceInfo> & Pick<DeviceInfo, 'deviceId'>): DeviceInfo {
  return {
    deviceName: overrides.deviceId,
    ip: '192.168.1.10',
    port: 53712,
    vaultId: 'vault-a',
    lastSeen: Date.now(),
    ...overrides,
  };
}

function see(service: InstanceType<typeof DiscoveryService>, peer: DeviceInfo): void {
  // The UDP callback is private; this is the same entry point it calls.
  (service as unknown as { _handleDeviceSeen(device: DeviceInfo): void })._handleDeviceSeen(peer);
}

describe('DiscoveryService LAN-wide list', () => {
  it('keeps another vault in the LAN list but out of the connectable list', () => {
    const service = new DiscoveryService(device({ deviceId: 'local', vaultId: 'vault-a' }));
    see(service, device({ deviceId: 'other', vaultId: 'vault-b' }));

    expect(service.getAllDiscoveredDevices().map((d) => d.deviceId)).toEqual(['other']);
    expect(service.getOnlineDevices()).toHaveLength(0);
  });

  it('puts a same-vault device in both lists', () => {
    const service = new DiscoveryService(device({ deviceId: 'local', vaultId: 'vault-a' }));
    see(service, device({ deviceId: 'phone', vaultId: 'vault-a' }));

    expect(service.getAllDiscoveredDevices().map((d) => d.deviceId)).toEqual(['phone']);
    expect(service.getOnlineDevices().map((d) => d.deviceId)).toEqual(['phone']);
  });

  it('does not list this device itself', () => {
    const local = device({ deviceId: 'local', vaultId: 'vault-a', instance: 'run-1' });
    const service = new DiscoveryService(local);
    see(service, local);

    expect(service.getAllDiscoveredDevices()).toHaveLength(0);
    expect(service.getOnlineDevices()).toHaveLength(0);
  });
});
