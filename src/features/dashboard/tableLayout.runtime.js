/* 看板和离线 HTML 共用布局。所有位置都用同一组实际列宽计算，避免冻结区和滚动区错位。 */
globalThis.__DASH_TABLE_LAYOUT__ = (function () {
  function size(value, fallback, min, max) {
    return Number.isFinite(value) ? Math.max(min, Math.min(max, Math.round(value))) : fallback;
  }

  function spacing(options) {
    const delta = options.density === "compact" ? -1 : options.density === "relaxed" ? 1 : 0;
    return {
      headerHeight: size(options.headerHeight, 38 + delta * 6, 20, 100),
      rowHeight: size(options.rowHeight, 34 + delta * 6, 20, 100),
      cellPadding: size(options.cellPadding, 10 + delta * 4, 0, 32),
      dimensionWidth: size(options.dimensionWidth, 150, 40, 800),
      metricWidth: size(options.metricWidth, 130, 40, 800),
    };
  }

  function layout(columns, options, viewport) {
    const defaults = spacing(options);
    const widths = columns.map((c) => size(options.columnWidths?.[c.key],
      c.kind === "dim" ? defaults.dimensionWidth : defaults.metricWidth, 40, 800));
    let width = widths.reduce((a, b) => a + b, 0);
    // 只撑开没指定宽度的列。已手动设置的列始终保持像素宽度。
    if (width < viewport) {
      const flexible = columns.flatMap((c, i) =>
        options.columnWidths?.[c.key] == null && (c.kind === "dim" ? options.dimensionWidth : options.metricWidth) == null ? [i] : []);
      flexible.forEach((i, j) => {
        const extra = Math.floor((viewport - width) / (flexible.length - j));
        widths[i] += extra;
        width += extra;
      });
    }

    const offsets = [];
    let left = 0;
    if (options.freezeDimensions !== false) {
      for (let i = 0; i < columns.length && columns[i].kind === "dim"; i++) {
        // 小卡片至少给滚动区留出一段，不能让冻结区把数值全部遮住。
        if (viewport > 0 && width > viewport && left + widths[i] > viewport - 64) break;
        offsets.push(left);
        left += widths[i];
      }
    }
    return { widths, width, offsets };
  }

  return { spacing, layout };
})();
