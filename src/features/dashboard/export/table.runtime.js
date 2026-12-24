/* Standalone table rendering, sorting, paging and Excel export. */
globalThis.__DASH_TABLE__ = function (helpers) {
  "use strict";
  var clearNode = helpers.clearNode;
  var el = helpers.el;
  var stateBox = helpers.stateBox;
  var stateOf = helpers.stateOf;
  var withCi = helpers.withCi;
  var math = globalThis.__DASH_MATH__;
  var metricLabel = math.metricLabel;
  var fmt = math.formatNumber;
  var numberValue = math.numberValue;
  // ---- 明细表(v1 简版:维度列 + 指标列,数字格式化 + 表头样式) ----
  function renderTable(bw, body) {
    clearNode(body);
    var base = bw.data.base;
    if (!base) { body.appendChild(stateBox("暂无数据")); return; }
    var primary = withCi(bw.metrics.primary, base).concat(withCi(bw.metrics.secondary, base));
    var metricCi = {}; primary.forEach(function (m) { metricCi[m.ci] = m; });
    var to = bw.widget.options.table || {};
    var wrap = el("div", "dash-x-tablewrap");
    var table = document.createElement("table"); table.className = "dash-x-table";
    var thead = document.createElement("thead"); var htr = document.createElement("tr");
    var specs = [];
    var geometry = globalThis.__DASH_TABLE_LAYOUT__;
    var spacing = geometry.spacing(to);
    table.style.setProperty("--dt-head-h", spacing.headerHeight + "px");
    table.style.setProperty("--dt-row-h", spacing.rowHeight + "px");
    table.style.setProperty("--dt-pad", spacing.cellPadding + "px");
    if (to.freezeHeader !== false) thead.className = "freeze-header";
    if (to.stripe !== false) table.classList.add("striped");
    var columns = [];
    var colgroup = document.createElement("colgroup");
    table.appendChild(colgroup);
    function addColumn(key, kind) {
      columns.push({ key: key, kind: kind });
      colgroup.appendChild(document.createElement("col"));
    }
    // 维度列头显示中文名(烘焙时带下来的),字段名仅作内部键。
    var dimLabels = bw.dimensionLabels || {};
    base.columns.forEach(function (name, i) { if (!metricCi[i]) specs.push({ label: dimLabels[name] || name, field: name, ci: i, metric: null }); });
    primary.forEach(function (m) { specs.push({ label: metricLabel(m), ci: m.ci, metric: m }); });

    var styleTh = function (th, isMetric) {
      if (to.headerBg) th.style.background = to.headerBg;
      if (to.headerText) th.style.color = to.headerText;
      if (to.headerAlign) th.style.textAlign = to.headerAlign;
      if (to.headerFontSize) th.style.fontSize = to.headerFontSize + "px";
      if (to.headerFontWeight) th.style.fontWeight = to.headerFontWeight;
      if (isMetric) th.style.textAlign = to.headerAlign || "right";
      return th;
    };
    var cell = function (value, metric) {
      var td = document.createElement("td");
      if (metric && value != null) { td.textContent = fmt(numberValue(value), metric.decimals, to.grouping === true) + (metric.unit || ""); td.className = "num"; }
      else td.textContent = value == null ? "" : String(value);
      return td;
    };

    // 透视(交叉表):列维度取值跨列成上层表头,下层是该组下的各指标 —— 与在线一致。
    var dimSpecs = specs.filter(function (s) { return !s.metric; });
    var colDims = dimSpecs.filter(function (s) { return (to.dimensionPlacements || {})[s.field] === "column"; });
    var pivot = to.layout === "pivot" && colDims.length > 0 && dimSpecs.length > colDims.length;
    var tbody = document.createElement("tbody");
    var totalRows = base.rows.length;
    var pageSize = Math.max(1, to.pageSize || 20);
    /* 点表头排序。离线页面里数据全在文件里,排序就是把行重排一遍再重画 ——
       跟看板上一个操作方式:点一下升序,再点降序,第三下回到原样。 */
    var st2 = stateOf(bw.widget.id);
    wrap.onscroll = function () { st2.left = wrap.scrollLeft; };
    if (!st2.sort) st2.sort = null;
    var sortable = function (th, key, compare) {
      th.className = (th.className ? th.className + " " : "") + "sortable";
      if (st2.sort && st2.sort.key === key) {
        var mark = document.createElement("i");
        mark.className = "sortmark";
        mark.textContent = st2.sort.dir === "asc" ? " ↑" : " ↓";
        th.appendChild(mark);
      }
      th.onclick = function () {
        if (!st2.sort || st2.sort.key !== key) st2.sort = { key: key, dir: "asc", compare: compare };
        else if (st2.sort.dir === "asc") st2.sort = { key: key, dir: "desc", compare: compare };
        else st2.sort = null;
        st2.left = wrap.scrollLeft;
        st2.page = 0;
        renderTable(bw, body);
      };
      return th;
    };
    var applySort = function (list, valueOf) {
      if (!st2.sort) return list;
      var dir = st2.sort.dir;
      var keyed = list.map(function (item, i) { return { item: item, i: i, v: valueOf(item) }; });
      keyed.sort(function (x, y) {
        var c = globalThis.__DASH_ORDER__.compareTableValues(x.v, y.v, dir);
        // 并列时保持原来的先后,免得每次重排结果都不一样
        return c || x.i - y.i;
      });
      return keyed.map(function (k) { return k.item; });
    };
    var paint = function () {};
    /* 导出用的列和行 —— 跟屏幕上看到的一致(透视就导透视,平铺就导平铺)。
       指标列给 decimals,让它在 Excel 里是真数字而不是「1,234.56」这样的文本。 */
    // Avoid allocating a second table on every filter/sort/page change.
    var exportCols = [], exportRows;

    if (pivot) {
      var rowDims = dimSpecs.filter(function (s) { return colDims.indexOf(s) < 0; });
      var pivotKeys = [], seenKey = Object.create(null), groups = Object.create(null), order = [];
      /* 列头按层保留(大区一行、主管一行),不是拼成「北京大区 / 刘海涛」挤进一格。
         用 SOH 连接只是为了当 map 的键,渲染时再拆开。 */
      var keyOf = function (r, list) { return list.map(function (s) { return String(r[s.ci] == null ? "" : r[s.ci]); }).join("\u0001"); };
      base.rows.forEach(function (r) {
        var pk = keyOf(r, colDims);
        if (!seenKey[pk]) { seenKey[pk] = 1; pivotKeys.push(pk); }
        var rk = keyOf(r, rowDims);
        if (!groups[rk]) { groups[rk] = { dims: rowDims.map(function (s) { return r[s.ci]; }), vals: Object.create(null) }; order.push(rk); }
        primary.forEach(function (m) { groups[rk].vals[pk + "\u0001" + m.key] = r[m.ci]; });
      });
      /* 列维度有几个就有几行表头,每行把「这一层连同它上面所有层」都相同的合并 ——
         只看本层的话,两个不同大区下同名的主管会被并成一格,数字就串了。 */
      pivotKeys.sort();
      var depth = colDims.length;
      var levelRows = [];
      for (var lv = 0; lv < depth; lv += 1) levelRows.push(document.createElement("tr"));
      rowDims.forEach(function (s2, di) {
        var th = styleTh(document.createElement("th"), false);
        addColumn(s2.field, "dim");
        th.textContent = s2.label; th.rowSpan = depth + 1;
        // 行维度列也能排(按网点名称、主管排),键用 d<第几个> 跟指标列的键区开
        htr.appendChild(sortable(th, "d" + di, null));
      });
      for (var lv2 = 0; lv2 < depth; lv2 += 1) {
        var row = lv2 === 0 ? htr : levelRows[lv2];
        var i = 0;
        while (i < pivotKeys.length) {
          var parts = pivotKeys[i].split("\u0001");
          var path = parts.slice(0, lv2 + 1).join("\u0001");
          var j = i;
          while (j < pivotKeys.length && pivotKeys[j].split("\u0001").slice(0, lv2 + 1).join("\u0001") === path) j += 1;
          var th2 = styleTh(document.createElement("th"), false);
          th2.textContent = parts[lv2];
          th2.colSpan = (j - i) * primary.length;
          th2.className = "grouphead"; th2.style.textAlign = "center";
          row.appendChild(th2);
          i = j;
        }
      }
      var subRow = document.createElement("tr");
      pivotKeys.forEach(function (pk) {
        primary.forEach(function (m) {
          var sub = styleTh(document.createElement("th"), true);
          sub.textContent = metricLabel(m);
          addColumn(JSON.stringify(pk.split("\u0001")) + " \u0001 " + m.key, "metric");
          subRow.appendChild(sortable(sub, pk + "\u0001" + m.key, null));
        });
      });
      thead.appendChild(htr);
      for (var lv3 = 1; lv3 < depth; lv3 += 1) thead.appendChild(levelRows[lv3]);
      thead.appendChild(subRow);
      table.appendChild(thead);
      var sortedOrder = applySort(order, function (rk) {
        var key = String(st2.sort.key);
        // d<n> = 按第 n 个行维度排;否则是某一组下某个指标的值
        if (key.charAt(0) === "d" && key.indexOf("\u0001") < 0) return groups[rk].dims[Number(key.slice(1))];
        return groups[rk].vals[key];
      });
      paint = function (pg) {
        tbody.innerHTML = "";  // 表格的行容器,里面不会有图表实例
        sortedOrder.slice(pg * pageSize, (pg + 1) * pageSize).forEach(function (rk) {
        var g = groups[rk]; var tr = document.createElement("tr");
        g.dims.forEach(function (v) { tr.appendChild(cell(v, null)); });
        pivotKeys.forEach(function (pk) {
          primary.forEach(function (m) {
            var td = cell(g.vals[pk + "\u0001" + m.key], m);
            tr.appendChild(td);
          });
        });
        tbody.appendChild(tr);
        });
      };
      totalRows = sortedOrder.length;
      exportCols = rowDims.map(function (s2) { return { label: s2.label }; });
      pivotKeys.forEach(function (pk) {
        // 透视列头是分层的,导出是一行,拼回「大区 · 主管 · 指标」。
        var prefix = pk.split("\u0001").join(" · ");
        primary.forEach(function (m) { exportCols.push({ label: prefix + " · " + metricLabel(m), decimals: m.decimals == null ? 2 : m.decimals }); });
      });
      exportRows = () => sortedOrder.map(function (rk) {
        var g = groups[rk];
        var row = g.dims.slice();
        pivotKeys.forEach(function (pk) { primary.forEach(function (m) { row.push(g.vals[pk + "\u0001" + m.key]); }); });
        return row;
      });
    } else {
      specs.forEach(function (s2) {
        addColumn(s2.metric ? s2.metric.key : s2.field, s2.metric ? "metric" : "dim");
        var th = styleTh(document.createElement("th"), !!s2.metric);
        th.textContent = s2.label;
        htr.appendChild(sortable(th, "c" + s2.ci, null));
      });
      thead.appendChild(htr); table.appendChild(thead);
      var flatRows = applySort(base.rows, function (r) {
        var ci = Number(String(st2.sort.key).slice(1));
        return r[ci];
      });
      totalRows = flatRows.length;
      exportCols = specs.map(function (s2) { return s2.metric ? { label: s2.label, decimals: s2.metric.decimals == null ? 2 : s2.metric.decimals } : { label: s2.label }; });
      exportRows = () => flatRows.map(function (r) { return specs.map(function (s2) { return r[s2.ci]; }); });
      paint = function (page) {
        tbody.innerHTML = "";  // 表格的行容器,里面不会有图表实例
        flatRows.slice(page * pageSize, (page + 1) * pageSize).forEach(function (r) {
          var tr = document.createElement("tr");
          specs.forEach(function (s) { tr.appendChild(cell(r[s.ci], s.metric)); });
          tbody.appendChild(tr);
        });
      };
    }
    /* 工具条:行列数 + 导出 Excel。跟看板上那颗按钮同一份实现(xlsx.runtime.js),
       所以导出来的文件格式、数字格式、冻结表头都一样。 */
    var xlsx = window.__DASH_XLSX__;
    if (xlsx && exportCols.length) {
      var tools = el("div", "dash-x-tabletools");
      var count = el("span", null);
      var btn2 = el("button", null);
      btn2.textContent = "导出 Excel";
      btn2.onclick = function () {
        btn2.disabled = true;
        xlsx.exportTable(bw.widget.title || "明细表", exportCols, exportRows()).then(function (r) {
          btn2.disabled = false;
          if (r.format === "csv") count.textContent = "超出 Excel 单表上限,已导出 CSV";
        }, function () { btn2.disabled = false; btn2.textContent = "导出失败"; });
      };
      tools.appendChild(count); tools.appendChild(btn2);
      body.appendChild(tools);
    }
    table.appendChild(tbody); wrap.appendChild(table); body.appendChild(wrap);

    /* 分页。原来是把前五千行一次性建进 DOM —— 一百多列的明细表就是五十多万个单元格,
       打开这个网页要愣好几秒,而且滚动也卡。数据全都在文件里(一行不少),只是一次画一页。 */
    var page = st2.page || 0;
    var pages = Math.max(1, Math.ceil(totalRows / pageSize));
    page = Math.min(page, pages - 1);
    var offsets = [];
    var pin = function (row) {
      for (var i = 0; i < row.cells.length; i++) {
        var cell = row.cells[i];
        if (i >= offsets.length && !cell.classList.contains("frozen")) break;
        cell.classList.toggle("frozen", i < offsets.length);
        cell.style.left = i < offsets.length ? offsets[i] + "px" : "";
      }
    };
    var width = -1;
    function resize() {
      if (wrap.clientWidth === width) return;
      width = wrap.clientWidth;
      var layout = geometry.layout(columns, to, width);
      offsets = layout.offsets;
      table.style.width = layout.width + "px";
      layout.widths.forEach(function (size, i) { colgroup.children[i].style.width = size + "px"; });
      pin(htr);
      Array.from(tbody.rows).forEach(pin);
    }
    function showPage(index) {
      st2.page = index;
      paint(index);
      Array.from(tbody.rows).forEach(pin);
      wrap.scrollTop = 0;
    }
    resize();
    if (typeof ResizeObserver !== "undefined") {
      var observer = new ResizeObserver(resize);
      observer.observe(wrap);
      wrap.releaseLayout = function () { observer.disconnect(); };
    }
    showPage(page);
    requestAnimationFrame(function () {
      if (!wrap.isConnected) return;
      resize();
      wrap.scrollLeft = st2.left || 0;
    });
    if (pages > 1) {
      var pager = el("div", "dash-x-pager");
      var prev = el("button", null); prev.textContent = "‹";
      var label = el("span", null);
      var next = el("button", null); next.textContent = "›";
      var sync = function () {
        label.textContent = (page + 1) + " / " + pages + " · 共 " + totalRows + " 行";
        prev.disabled = page <= 0;
        next.disabled = page >= pages - 1;
      };
      prev.onclick = function () { if (page > 0) { page -= 1; showPage(page); sync(); } };
      next.onclick = function () { if (page < pages - 1) { page += 1; showPage(page); sync(); } };
      pager.appendChild(prev); pager.appendChild(label); pager.appendChild(next);
      sync();
      body.appendChild(pager);
    }
    if (base.capped) {
      var note = el("div", "dash-x-note");
      note.textContent = "数据量达到导出上限,只烘进了前 " + totalRows + " 行";
      body.appendChild(note);
    }
  }
  return renderTable;
};
