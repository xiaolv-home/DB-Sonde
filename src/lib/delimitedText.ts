export function quoteDelimitedField(value: string, delimiter: string): string {
  return value.startsWith('"') || value.includes(delimiter) || /[\r\n]/.test(value)
    ? '"' + value.replace(/"/g, '""') + '"'
    : value;
}

/** Quoted fields may contain separators and physical line breaks. */
export function parseDelimitedRecords(text: string, delimiter: string, strict = false): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  let closedQuote = false;
  let started = false;
  const endField = () => {
    row.push(field);
    field = "";
    closedQuote = false;
  };

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') {
        field += '"';
        i++;
      } else if (ch === '"') {
        quoted = false;
        closedQuote = true;
      } else {
        field += ch;
      }
    } else if (ch === delimiter) {
      endField();
      started = true;
    } else if (ch === "\r" || ch === "\n") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      endField();
      rows.push(row);
      row = [];
      started = false;
    } else if (ch === '"' && !field && !closedQuote) {
      started = true;
      quoted = true;
    } else {
      if (strict && closedQuote) throw new Error("第 " + (rows.length + 1) + " 行的字段在结束引号后还有内容");
      field += ch;
      started = true;
    }
  }
  if (quoted && strict) throw new Error("第 " + (rows.length + 1) + " 行的字段缺少结束引号");
  if (started) {
    endField();
    rows.push(row);
  }
  return rows;
}
