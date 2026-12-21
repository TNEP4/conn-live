// Phone and tailnet (contract v1.3). A page served over the tailnet says so in window.__CONN_LIVE__ ({ remote: true,
// device }); it has no session token and authenticates with its device cookie. The laptop tab makes pairing codes and
// manages devices; both read the room's tailnet URL and the device list.
import { doAction } from "./api";
import { getState, setState } from "./store";
import type { DeviceInfo } from "./types";

const boot = (window as unknown as { __CONN_LIVE__?: { remote?: boolean; device?: DeviceInfo | null } }).__CONN_LIVE__ || {};
/** this page came over the tailnet (a paired phone), not from the laptop's loopback address */
export const remote = !!boot.remote;
/** the paired device this page runs on (null on the laptop) */
export const thisDevice: DeviceInfo | null = boot.device || null;

export type Pairing = { url: string; code: string; expires_at: string; svg: string };

/** a one-time pairing link (QR) and code for a phone; 409 when the room is not on the tailnet */
export const makePairing = () => doAction("device.pair", {}).then((r) => (r.result ?? r) as unknown as Pairing);

export async function refreshDevices() {
  const r = await doAction("device.list", {});
  const out = (r.result ?? r) as unknown as { devices?: DeviceInfo[]; tailnet?: { url: string } | null };
  setState({ devices: out.devices || [], ...(out.tailnet !== undefined ? { tailnet: out.tailnet } : {}) });
  return out;
}

export async function revokeDevice(id: string) {
  await doAction("device.revoke", { id });
  setState((s) => ({ devices: s.devices.filter((d) => d.id !== id) }));
}

/** SSE `devices`: the list changed; a pairing that just happened is flashed (the Join from phone dialog closes) */
export function devicesFromServer(msg: { devices?: DeviceInfo[]; paired?: DeviceInfo }) {
  setState({ devices: msg.devices || getState().devices, ...(msg.paired ? { paired: { ...msg.paired, at: Date.now() } } : {}) });
}
