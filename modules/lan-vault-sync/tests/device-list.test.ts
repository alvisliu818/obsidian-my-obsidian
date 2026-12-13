import { beforeAll, describe, expect, it } from 'vitest';
import type { DeviceInfo } from '../src/upstream/types';

let buildDeviceRows: typeof import('../src/upstream/ui/device-list').buildDeviceRows;

beforeAll(async () => {
  // types.ts reads window.require while choosing mobile defaults.
  (globalThis as unknown as { window: Record<string, unknown> }).window = {};
  ({ buildDeviceRows } = await import('../src/upstream/ui/device-list'));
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

describe('buildDeviceRows', () => {
  it('merges a manual address with the connected peer that answers it', () => {
    const rows = buildDeviceRows(
      [
        device({
          deviceId: 'manual-192.168.1.20-53712',
          deviceName: 'Manual (192.168.1.20)',
          ip: '192.168.1.20',
        }),
      ],
      [
        device({
          deviceId: 'phone-real-id',
          deviceName: 'Phone',
          ip: '192.168.1.20',
        }),
      ],
      'vault-a',
    );

    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      deviceName: 'Phone',
      address: '192.168.1.20:53712',
      connected: true,
      manual: false,
      sameVault: true,
    });
  });

  it('keeps an inbound connection that discovery never heard', () => {
    const rows = buildDeviceRows([], [device({ deviceId: 'laptop', deviceName: 'Laptop' })], 'vault-a');

    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ deviceName: 'Laptop', connected: true, sameVault: true });
  });

  it('lists devices of other vaults but marks them as not this vault', () => {
    const rows = buildDeviceRows(
      [device({ deviceId: 'other', deviceName: 'Other vault device', vaultId: 'vault-b' })],
      [],
      'vault-a',
    );

    expect(rows).toHaveLength(1);
    expect(rows[0].sameVault).toBe(false);
    expect(rows[0].connected).toBe(false);
  });

  it('sorts connected devices first and removes duplicates by id', () => {
    const rows = buildDeviceRows(
      [
        device({ deviceId: 'offline', deviceName: 'Offline', ip: '192.168.1.11' }),
        device({ deviceId: 'online', deviceName: 'Online', ip: '192.168.1.12' }),
        device({ deviceId: 'online', deviceName: 'Online duplicate', ip: '192.168.1.12' }),
      ],
      [device({ deviceId: 'online', deviceName: 'Online', ip: '192.168.1.12' })],
      'vault-a',
    );

    expect(rows.map((row) => row.deviceId)).toEqual(['online', 'offline']);
    expect(rows[0].connected).toBe(true);
  });
});
