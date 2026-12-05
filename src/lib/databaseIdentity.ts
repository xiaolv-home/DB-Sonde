import type { ConnectionConfig, DbKind } from "../types";

const compatibleBrands = [
  "polardb", "opengauss", "gaussdb", "kingbase", "greenplum",
  "oceanbase", "starrocks", "doris", "tidb", "mariadb",
] as const;

export type DatabaseBrand = DbKind | typeof compatibleBrands[number];

export function databaseBrand(config: ConnectionConfig, serverVersion = ""): DatabaseBrand {
  const preset = config.brand?.toLowerCase();
  const detected = serverVersion.toLowerCase();
  return compatibleBrands.find(brand => preset?.includes(brand))
    ?? compatibleBrands.find(brand => detected.includes(brand))
    ?? config.kind;
}

/** Saved accents win; stable fallback does not change on disconnect/reorder. */
export function connectionAccent(config: ConnectionConfig): string {
  if (config.color) return config.color;
  let hash = 0;
  for (const c of config.id) hash = (Math.imul(hash, 31) + c.charCodeAt(0)) | 0;
  return `hsl(${((hash >>> 0) * 137.508) % 360} 62% 62%)`;
}
