import type { CSSProperties } from "react";
import type { DatabaseBrand } from "../lib/databaseIdentity";

interface EngineMark {
  label: string;
  ink: string;
  darkInk: string;
  outline: string;
  solid?: string;
}

// Drawn on one 24-unit grid for the sidebar. The palette belongs to the engine.
const marks: Record<DatabaseBrand, EngineMark> = {
  mysql: {
    label: "MySQL", ink: "#176681", darkInk: "#81c3d7",
    outline: "M3.5 6.5v11c0 2 3.8 3.5 8.5 3.5s8.5-1.5 8.5-3.5v-11M3.5 12c0 2 3.8 3.5 8.5 3.5s8.5-1.5 8.5-3.5",
    solid: "M20.5 6.5c0 2.2-3.8 3.8-8.5 3.8S3.5 8.7 3.5 6.5 7.3 2.7 12 2.7s8.5 1.6 8.5 3.8Z",
  },
  oracle: {
    label: "Oracle", ink: "#a63f3f", darkInk: "#e29892",
    outline: "M4 3.5h16v7H4zM4 13.5h16v7H4zM8 7h4.5M8 17h4.5",
    solid: "M16 6h2v2h-2zM16 16h2v2h-2z",
  },
  doris: {
    label: "Apache Doris", ink: "#926219", darkInk: "#dec080",
    outline: "M3.5 3.5h17v17h-17zM4 8h16",
    solid: "M7 12h2.5v5.5H7zM11 10.5h2.5v7H11zM15 13.5h2.5v4H15z",
  },
  postgres: {
    label: "PostgreSQL", ink: "#495f98", darkInk: "#a4b6e7",
    outline: "M5 11.5v-5h8M5 11.5v6h8M15 3.5h6v5h-6zM15 15h6v5h-6z",
    solid: "M2 9h6v6H2z",
  },
  sqlite: {
    label: "SQLite", ink: "#48727a", darkInk: "#9cc5c9",
    outline: "M5 2.5h9l5 5v14H5zM14 2.5v5h5M8.5 12h7M8.5 16h5",
  },
  mariadb: {
    label: "MariaDB", ink: "#386c73", darkInk: "#96c6c8",
    outline: "M3 5.5h13v12H3zM7 21h13V9M3 10h13",
    solid: "M5.5 7h5v1.5h-5z",
  },
  clickhouse: {
    label: "ClickHouse", ink: "#776421", darkInk: "#d3c783",
    outline: "M3.5 4v16h17M8 15l4-5 3 2 5-7",
    solid: "M17 4h4v4h-2V6h-2z",
  },
  tidb: {
    label: "TiDB", ink: "#914e67", darkInk: "#d4a3b6",
    outline: "M9.5 3h5v5h-5zM3 16h5v5H3zM16 16h5v5h-5zM12 8v4M5.5 16v-4h13v4",
  },
  oceanbase: {
    label: "OceanBase", ink: "#356da0", darkInk: "#93bee1",
    outline: "M3 6h18M3 12h18M3 18h18",
    solid: "M6 3h3v6H6zM15 9h3v6h-3zM8 15h3v6H8z",
  },
  starrocks: {
    label: "StarRocks", ink: "#70548a", darkInk: "#c9aedc",
    outline: "M3 4h8v7H3zM14 4h7v7h-7zM3 14h8v6H3z",
    solid: "M14 14h7v6h-7z",
  },
  polardb: {
    label: "PolarDB", ink: "#365f9d", darkInk: "#9fbced",
    outline: "M4 9l8-5 8 5-8 5zM4 14l8 5 8-5",
  },
  kingbase: {
    label: "Kingbase", ink: "#815c47", darkInk: "#cfaf97",
    outline: "M3 9l9-6 9 6zM3 20.5h18M6 12v5M12 12v5M18 12v5",
  },
  gaussdb: {
    label: "GaussDB", ink: "#695481", darkInk: "#c6abd9",
    outline: "M3.5 4h17v16h-17zM4 9h16M10 9v11M13 13h4M13 16h3",
  },
  greenplum: {
    label: "Greenplum", ink: "#427352", darkInk: "#9dc6a7",
    outline: "M4 5h16M4 19h16M7 5v14M12 5v14M17 5v14",
    solid: "M4 3h16v3H4z",
  },
  opengauss: {
    label: "openGauss", ink: "#386b82", darkInk: "#94c4d9",
    outline: "M8 4H4v16h4M16 4h4v16h-4M8 12h8M12 8v8",
  },
};

export default function DatabaseLogo({ engine }: { engine: DatabaseBrand }) {
  const mark = marks[engine];
  const style = { "--engine-ink": mark.ink, "--engine-dark-ink": mark.darkInk } as CSSProperties;
  return (
    <svg className="database-logo" viewBox="0 0 24 24" role="img" aria-label={mark.label} style={style}>
      <title>{mark.label}</title>
      <path d={mark.outline} fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" />
      {mark.solid && <path d={mark.solid} fill="currentColor" />}
    </svg>
  );
}
