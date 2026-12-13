import { DeviceInfo } from '../types';
import { DEVICE_TIMEOUT_MS } from '../constants';
import { UdpBroadcast } from './udp-broadcast';
import { ManualPeers, parsePeerAddress } from './manual-peers';
import { logger } from '../logger';

export class DiscoveryService {
  /** Devices of this vault, the only ones this device pairs with. */
  private devices = new Map<string, DeviceInfo>();
  /**
   * Every device heard on the LAN, including devices that belong to other
   * vaults. They are shown in the panel but never connected to.
   */
  private allDevices = new Map<string, DeviceInfo>();
  private udp: UdpBroadcast | null = null;
  private manual: ManualPeers;
  private cleanupTimer: number | null = null;

  private onFoundCb: ((device: DeviceInfo) => void) | null = null;
  private onLostCb: ((device: DeviceInfo) => void) | null = null;
  /** The LAN-wide list gained or lost an entry; the panel should redraw. */
  private onDevicesChangedCb: (() => void) | null = null;

  constructor(private localDevice: DeviceInfo) {
    this.manual = new ManualPeers();
  }

  onDeviceFound(cb: (device: DeviceInfo) => void): void {
    this.onFoundCb = cb;
  }

  onDeviceLost(cb: (device: DeviceInfo) => void): void {
    this.onLostCb = cb;
  }

  onDevicesChanged(cb: () => void): void {
    this.onDevicesChangedCb = cb;
  }

  private onDuplicateCb: ((deviceName: string) => void) | null = null;

  /** Another device of this vault announces this device's ID. */
  onDuplicateDevice(cb: (deviceName: string) => void): void {
    this.onDuplicateCb = cb;
  }

  async start(): Promise<void> {
    // Try UDP broadcast (may not work on mobile)
    this.udp = new UdpBroadcast(this.localDevice);
    this.udp.onDeviceSeen((device) => this._handleDeviceSeen(device));

    try {
      await this.udp.start();
    } catch {
      logger.warn('UDP broadcast unavailable, relying on manual peers');
    }

    // Start cleanup timer
    this.cleanupTimer = window.setInterval(() => this._cleanupStale(), DEVICE_TIMEOUT_MS);
  }

  stop(): void {
    this.udp?.stop();
    if (this.cleanupTimer) {
      window.clearInterval(this.cleanupTimer);
      this.cleanupTimer = null;
    }
  }

  getOnlineDevices(): DeviceInfo[] {
    return Array.from(this.devices.values());
  }

  /** Every device heard on the LAN, in any vault. */
  getAllDiscoveredDevices(): DeviceInfo[] {
    return Array.from(this.allDevices.values());
  }

  addManualPeer(address: string, vaultId: string): void {
    const device = this.manual.addPeer(address, vaultId);
    this._handleDeviceSeen(device);
  }

  removeManualPeer(address: string): void {
    const parsed = parsePeerAddress(address);
    this.manual.removePeer(address);
    if (!parsed) return;
    this.devices.delete(`manual-${parsed.ip}-${parsed.port}`);
    if (this.allDevices.delete(`manual-${parsed.ip}-${parsed.port}::`)) {
      this.onDevicesChangedCb?.();
    }
  }

  private _allKey(device: DeviceInfo): string {
    return `${device.deviceId}::${device.instance ?? ""}`;
  }

  /** Remember every LAN device, but only call the connection path for ours. */
  private _handleDeviceSeen(device: DeviceInfo): void {
    // Our own broadcast (or our own manual entry) must not be listed as a
    // separate device. Another instance with this device id is a duplicate
    // device, not us; it is still shown in the LAN-wide list.
    if (
      device.deviceId === this.localDevice.deviceId &&
      (device.instance ?? "") === (this.localDevice.instance ?? "")
    ) {
      return;
    }

    const key = this._allKey(device);
    const knownAll = this.allDevices.get(key);
    const changed =
      !knownAll ||
      knownAll.deviceName !== device.deviceName ||
      knownAll.ip !== device.ip ||
      knownAll.port !== device.port ||
      knownAll.vaultId !== device.vaultId;
    device.lastSeen = Date.now();
    this.allDevices.set(key, device);
    if (changed) this.onDevicesChangedCb?.();

    // UDP discovery hears every vault on the network. Another vault's
    // devices refuse pairing, so they stay out of the connectable list and
    // are never called; the panel shows them only in the LAN-wide list.
    if (device.vaultId !== this.localDevice.vaultId) return;
    if (device.deviceId === this.localDevice.deviceId) {
      if (device.instance && this.localDevice.instance && device.instance !== this.localDevice.instance) {
        this.onDuplicateCb?.(device.deviceName ?? "");
      }
      return;
    }
    const existing = this.devices.get(device.deviceId);
    this.devices.set(device.deviceId, device);

    if (!existing) {
      logger.info(`Device found: ${device.deviceName} (${device.ip}:${device.port})`);
      this.onFoundCb?.(device);
    }
  }

  private _cleanupStale(): void {
    const now = Date.now();
    let lanChanged = false;
    for (const [key, device] of this.allDevices) {
      // Don't clean up manual peers
      if (device.deviceId.startsWith('manual-')) continue;
      if (now - device.lastSeen > DEVICE_TIMEOUT_MS) {
        this.allDevices.delete(key);
        lanChanged = true;
      }
    }
    if (lanChanged) this.onDevicesChangedCb?.();

    for (const [id, device] of this.devices) {
      // Don't clean up manual peers
      if (id.startsWith('manual-')) continue;

      if (now - device.lastSeen > DEVICE_TIMEOUT_MS) {
        this.devices.delete(id);
        logger.info(`Device lost: ${device.deviceName}`);
        this.onLostCb?.(device);
      }
    }
  }
}
