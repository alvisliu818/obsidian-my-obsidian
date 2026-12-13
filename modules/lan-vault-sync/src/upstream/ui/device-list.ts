import type { DeviceInfo } from "../types";

/** One row in the LAN Sync panel's device lists. */
export interface LanDeviceRow {
  deviceId: string;
  deviceName: string;
  ip: string;
  port: number;
  /** "ip:port", or empty when the address is not known yet. */
  address: string;
  /** A live connection to this device exists now. */
  connected: boolean;
  /** The device belongs to this vault, so it can be paired and synced. */
  sameVault: boolean;
  /** The entry came from the manually added address list. */
  manual: boolean;
}

function addressOf(device: DeviceInfo): string {
  return device.ip ? `${device.ip}:${device.port}` : "";
}

function nameOf(device: DeviceInfo): string {
  return device.deviceName || device.deviceId;
}

/**
 * Merge discovered devices and live connections into one row per device.
 *
 * The same physical device can appear twice: a manually added address has
 * its own id (`manual-ip-port`) until the handshake reports the real device
 * id. Matching by id and then by ip:port keeps that from becoming two rows.
 * Connected entries win over discovery entries so the row shows the peer's
 * real name, and a connection that was never heard over UDP (an inbound
 * connection) is still listed.
 */
export function buildDeviceRows(
  discovered: DeviceInfo[],
  connected: DeviceInfo[],
  localVaultId: string,
): LanDeviceRow[] {
  const connectedById = new Map(connected.map((device) => [device.deviceId, device]));
  const connectedByAddress = new Map(
    connected.map((device) => [addressOf(device), device] as const).filter(([address]) => address !== ""),
  );
  const rows = new Map<string, LanDeviceRow>();
  const idByAddress = new Map<string, string>();

  const add = (device: DeviceInfo, forceConnected: boolean): void => {
    const address = addressOf(device);
    const existingById = rows.get(device.deviceId);
    const existingByAddress = address ? rows.get(idByAddress.get(address) ?? "") : undefined;
    const existing = existingById ?? existingByAddress;
    const live =
      connectedById.get(device.deviceId) ?? (address ? connectedByAddress.get(address) : undefined);
    const isConnected = forceConnected || live !== undefined;

    if (existing) {
      existing.connected = existing.connected || isConnected;
      if (address && !existing.address) {
        existing.address = address;
        idByAddress.set(address, existing.deviceId);
      }
      // A manual placeholder is less useful than the real peer name once the
      // handshake or UDP broadcast tells us what the device calls itself.
      if (isConnected && existing.manual) {
        existing.deviceName = nameOf(live ?? device);
        existing.manual = false;
      } else if (existing.manual && !device.deviceId.startsWith("manual-")) {
        existing.deviceName = nameOf(device);
        existing.manual = false;
      }
      return;
    }

    const row: LanDeviceRow = {
      deviceId: device.deviceId,
      deviceName: nameOf(live ?? device),
      ip: (live ?? device).ip,
      port: (live ?? device).port,
      address,
      connected: isConnected,
      sameVault: (live ?? device).vaultId === localVaultId,
      manual: device.deviceId.startsWith("manual-") && !isConnected,
    };
    rows.set(device.deviceId, row);
    if (address) idByAddress.set(address, device.deviceId);
  };

  // Discovery first puts a manual address in its own row; the connected
  // entry that follows then upgrades that row in place.
  for (const device of discovered) add(device, false);
  for (const device of connected) add(device, true);

  return Array.from(rows.values()).sort(
    (a, b) => Number(b.connected) - Number(a.connected) || a.deviceName.localeCompare(b.deviceName),
  );
}
