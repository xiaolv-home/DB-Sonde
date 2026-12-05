/** Numeric column types are right-aligned; everything else (char/date) is left. */
const NUMERIC_TYPE = /(^|[^a-z])(u?int|integer|bigint|smallint|tinyint|mediumint|decimal|numeric|number|dec|float|double|real|money|bit)([^a-z]|$)/i;
export function isNumericType(typeName?: string): boolean {
  return !!typeName && NUMERIC_TYPE.test(typeName);
}
