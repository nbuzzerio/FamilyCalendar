export type Floors = { minReader: number; minWriter: number };
export type Capabilities = Floors & { protocols: number[]; genericWrites: boolean };
export type Protocol = 1 | 2;

const object = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);
const level = (value: unknown): value is number =>
  typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= 65535;
export function isFloors(value: unknown): value is Floors {
  return object(value) && level(value.minReader) && level(value.minWriter);
}

export function parseCapabilities(value: unknown): Capabilities {
  const error = () => Error("Sync policy is unavailable. Calendar changes are saved on this device.");
  if (!object(value) || (value.appId !== undefined && value.appId !== "family-calendar") ||
      !Array.isArray(value.protocols) || !value.protocols.length || !value.protocols.every(level) ||
      typeof value.genericWrites !== "boolean") throw error();
  const policy = Object.hasOwn(value, "policy") ? value.policy : value;
  if (!isFloors(policy) ||
      (Object.hasOwn(value, "policy") && ((value.minReader !== undefined && value.minReader !== policy.minReader) ||
        (value.minWriter !== undefined && value.minWriter !== policy.minWriter)))) throw error();
  return { protocols: value.protocols, genericWrites: value.genericWrites, minReader: policy.minReader, minWriter: policy.minWriter };
}

export function highestFloors(a: Floors | undefined, b: Floors): Floors {
  return { minReader: Math.max(a?.minReader ?? 1, b.minReader), minWriter: Math.max(a?.minWriter ?? 1, b.minWriter) };
}

export function selectProtocol(capabilities: Capabilities, observed?: Floors) {
  const floors = highestFloors(observed, capabilities);
  const read = capabilities.protocols.includes(2) && floors.minReader <= 2;
  let write: Protocol | null = null;
  if (read && floors.minReader === 1 && floors.minWriter === 1 && capabilities.protocols.includes(1)) write = 1;
  if (read && floors.minWriter === 2 && capabilities.minReader === 2 && capabilities.minWriter === 2 && capabilities.genericWrites) write = 2;
  return { floors, read, write };
}

export const compatibilityErrors = new Set([
  "READER_UPDATE_REQUIRED", "WRITER_UPDATE_REQUIRED", "GENERIC_NOT_ACTIVATED", "GENERIC_DISABLED", "CAPABILITIES_UNAVAILABLE",
]);

export function rejectedFloors(code: string, protocol: Protocol): Floors {
  return { minReader: code === "READER_UPDATE_REQUIRED" ? protocol + 1 : 1,
    minWriter: code === "WRITER_UPDATE_REQUIRED" ? protocol + 1 : 1 };
}
