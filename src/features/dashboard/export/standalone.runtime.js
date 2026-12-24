/**
 * Sonde 离线看板运行时 —— 以 ?inline-min 压缩后内嵌进导出的 HTML
 * (仓库里这份带完整注释,产物里不带;见 vite/exportAssets.mjs)。
 * 读取 window.__DASH__(烘焙数据)+ 全局 echarts,在浏览器里离线渲染并支持
 * 下钻 / 指标切换 / 悬停(含副指标) / KPI 同环比。不联网、不碰数据库。
 * 纯 ES2019 JS(不走 TS 编译),故本文件不参与类型检查。
 */
(function () {
  "use strict";
  var DATA = window.__DASH__ || { widgets: [] };
  /* tooltip 里的外来文本转义 —— 实现在 tooltipText.runtime.js,由 htmlExport
     内联在本脚本之前。和看板共用同一份,免得修了一处漏另一处。 */
  var esc = globalThis.__DASH_TIP__.esc;
  var echarts = window.echarts;
  var PALETTE = ["#4d8dff", "#2ed6a1", "#ffb547", "#a98bff", "#ff6b8a", "#35c6f4", "#ff7a45", "#66e0e5"];
  var ROW = 96; // 每个网格行的像素高度(近似在线画布)
  /* 图表实例不攒在数组里 —— 攒了就永远不释放。
     每次下钻 / 切指标 / 改筛选都会重渲染,老的 DOM 被清掉、实例却还被数组拽着,
     连同它的 canvas 和内部状态一起留在内存里。下钻二十次就是二十份。
     改成用的时候从 DOM 现取(echarts 自己有 dom → 实例的映射),清容器前先 dispose。
     数据量大时这是实打实的占用。 */
  function liveCharts() {
    var out = [];
    var nodes = document.querySelectorAll(".dash-x-chart");
    for (var i = 0; i < nodes.length; i++) {
      var inst = echarts.getInstanceByDom(nodes[i]);
      if (inst) out.push(inst);
    }
    return out;
  }

  /** 清空一个容器:先把里面的图表实例释放掉,再清 DOM。 */
  function clearNode(node) {
    node.querySelectorAll(".dash-x-tablewrap").forEach(function (wrap) {
      if (wrap.releaseLayout) wrap.releaseLayout();
    });
    var nodes = node.querySelectorAll ? node.querySelectorAll(".dash-x-chart") : [];
    for (var i = 0; i < nodes.length; i++) {
      var inst = echarts.getInstanceByDom(nodes[i]);
      if (inst) { try { inst.dispose(); } catch (e) {} }
    }
    node.innerHTML = "";
  }

  // ---- 数值 / 指标工具(共用 metricMath.runtime.js,与在线看板完全同源) ----
  var MATH = globalThis.__DASH_MATH__;
  var CROSSHAIR = globalThis.__DASH_CROSSHAIR__;
  var SCALE_DIV = MATH.SCALE_DIV;
  var numberValue = MATH.numberValue;
  var fmt = MATH.formatNumber;
  var metricLabel = MATH.metricLabel;
  var scaled = MATH.scaledText;
  var metricValue = MATH.metricValue;
  var axisUnit = MATH.axisUnit;
  function colIndex(table, field) { return table.columns.indexOf(field); }
  function aggregate(rows, m) { return MATH.aggregateColumn(rows, m.ci, m.aggregation); }
  function withCi(defs, table) {
    return defs.map(function (m) { var c = Object.assign({}, m); c.ci = colIndex(table, m.field); return c; }).filter(function (m) { return m.ci >= 0; });
  }
  function buildMetricChoices(displayMode, groups, metrics) {
    return MATH.buildMetricChoices(displayMode, groups, metrics, "指标");
  }
  function cssVar(name, fallback) {
    var v = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
    return v || fallback;
  }
  function gradient(from, to, vertical) {
    return { type: "linear", x: 0, y: 0, x2: vertical ? 0 : 1, y2: vertical ? 1 : 0, colorStops: [{ offset: 0, color: from }, { offset: 1, color: to }] };
  }
  /* 哪些字段是时间,由烘焙时用 isTimeField(看数据库列类型)定好写进文件。
     原来这儿是拿字段名做正则猜的,写死了「日期/周/月/年」这些词 —— 换个公司
     换套命名(比如 biz_dt、p_date)就全不认识,时间轴当普通维度处理。
     老文件里没带 timeFields 就退回按名字猜,总比完全不认强。 */
  var isTimeDimOf = function (bw) {
    var list = bw && bw.timeFields;
    if (list && list.length) return function (name) { return list.indexOf(name) >= 0; };
    return function (name) { return /日期|周|月|年|day|week|month|year|date|time|^dt$/i.test(name); };
  };

  /** v1 风格自由准星:委托共用的 freeCrosshair.runtime.js(与在线一致)。 */
  function installFreeCrosshair(chart, horizontalValueAxis, nf, decimals, grouping) {
    return CROSSHAIR.installFreeCrosshair(echarts, chart, {
      horizontalValueAxis: horizontalValueAxis,
      lineColor: cssVar("--text-3", "#8b96a8"),
      labelColor: cssVar("--text", "#e8edf6"),
      labelBackground: cssVar("--surface-3", "#1a2230"),
      labelBorder: cssVar("--border-2", "rgba(151,170,203,.24)"),
      formatValue: nf
        ? function (v) { return scaled(v, decimals == null ? 2 : decimals, "", nf, !!grouping); }
        : undefined,
    });
  }

  // ---- 每个组件的 UI 状态(下钻路径 / 切换项) ----
  var STATE = Object.create(null);
  function stateOf(id) { if (!STATE[id]) STATE[id] = { path: [], active: null }; return STATE[id]; }

  // ---- 计算当前视图:选表 + 过滤路径 + x 维度 + 系列维度 + 显示指标 ----
  function computeChartView(bw) {
    var st = stateOf(bw.widget.id);
    var opt = bw.widget.options || {};
    var chartOpt = opt.chart || {};
    var primary = bw.metrics.primary, secondary = bw.metrics.secondary;
    // 指标切换
    var choices = buildMetricChoices(chartOpt.displayMode, chartOpt.metricGroups, primary);
    var switching = (chartOpt.displayMode === "switch" || chartOpt.displayMode === "group_switch") && choices.length > 1;
    var activeChoice = null;
    if (switching) {
      activeChoice = find(choices, function (c) { return c.id === st.active; })
        || find(choices, function (c) { return c.id === chartOpt.metricSwitchDefault; })
        || choices[0];
    }
    var displayMetrics = activeChoice ? activeChoice.metrics : primary;
    var displaySecondary = switching ? [] : secondary;

    var table, rows, xField, seriesFields = [];
    if (bw.drillDimensions && bw.drillDimensions.length && st.path.length) {
      /* 第 0 层就是组件自己绑的维度,第 k 层才换成链里的第 k-1 个 —— 跟在线一套算法。
         原来是 dims[min(path.length, len-1)],没钻的时候就已经按下一层维度出图了。 */
      var level = Math.min(st.path.length, bw.drillDimensions.length) - 1;
      table = bw.drill(level, st.path);
      if (!table) return null;
      xField = bw.drillDimensions[level];
      rows = table.rows;
    } else {
      table = bw.data.base;
      if (!table) return null;
      rows = table.rows;
      var analysisDims = (bw.widget.bindings.dimensions && bw.widget.bindings.dimensions.length)
        ? bw.widget.bindings.dimensions
        : (bw.widget.bindings.dimension ? [bw.widget.bindings.dimension] : []);
      xField = find(analysisDims, isTimeDimOf(bw)) || analysisDims[0] || table.columns[0];
      var extra = analysisDims.filter(function (d) { return d !== xField; });
      if (bw.widget.bindings.seriesDimension && bw.widget.bindings.seriesDimension !== xField) extra.push(bw.widget.bindings.seriesDimension);
      seriesFields = uniq(extra).filter(function (d) { return colIndex(table, d) >= 0; });
    }
    return {
      table: table, rows: rows, xField: xField, seriesFields: seriesFields,
      displayMetrics: withCi(displayMetrics, table), displaySecondary: withCi(displaySecondary, table),
      switching: switching, choices: choices, activeChoice: activeChoice,
      primaryAll: withCi(primary, table),
    };
  }

  function find(arr, fn) { for (var i = 0; i < arr.length; i++) if (fn(arr[i])) return arr[i]; return null; }
  function uniq(arr) { var o = Object.create(null), r = []; arr.forEach(function (x) { if (x != null && !o[x]) { o[x] = 1; r.push(x); } }); return r; }

  // ---- ECharts option 构建(对齐 ChartWidget) ----
  function buildChartOption(bw, view) {
    var w = bw.widget, co = w.options.chart || {}, type = w.type;
    var muted = cssVar("--text-3", "#8b96a8");
    var border = cssVar("--border", "rgba(140,150,170,.2)");
    var surface = cssVar("--surface", "#ffffff");
    var accent = cssVar("--accent", "#4d8dff");
    var palette = (co.palette && co.palette.length) ? co.palette : PALETTE;
    var grouping = co.grouping === true;
    var showValues = co.showLabels === true || co.barShowValues === true;
    var horizontal = type === "bar" && co.barOrientation === "horizontal";
    var colorOf = function (name) { return co.dimensionColors ? co.dimensionColors[name] : undefined; };

    // 分组:x → 行
    /* 列号先查一次。colIndex 是在列名数组上做 indexOf,原来写在按行循环里面 ——
       每行每个字段都要把列名从头扫一遍。 */
    var xi = colIndex(view.table, view.xField);
    var seriesIdx = view.seriesFields.map(function (f) { return colIndex(view.table, f); });
    var seriesKey = function (r) {
      var parts = [];
      for (var i = 0; i < seriesIdx.length; i++) {
        var v = r[seriesIdx[i]];
        parts.push(String(v == null ? "NULL" : v));
      }
      return parts.join(" · ");
    };

    /* 一遍过把行分好三份索引:按 x 轴分组、按系列分组、以及「x 轴 × 系列」。
       下面排序和造系列都直接查表,不再反复 filter 全表。 */
    var grouped = Object.create(null); var labelOrder = [];
    var bySeries = Object.create(null); var seriesOrder = [];
    var byLabelSeries = Object.create(null);
    view.rows.forEach(function (r) {
      var label = String(r[xi] == null ? "NULL" : r[xi]);
      if (!grouped[label]) { grouped[label] = []; labelOrder.push(label); byLabelSeries[label] = Object.create(null); }
      grouped[label].push(r);
      if (!seriesIdx.length) return;
      var k = seriesKey(r);
      if (!bySeries[k]) { bySeries[k] = []; seriesOrder.push(k); }
      bySeries[k].push(r);
      var cell = byLabelSeries[label];
      if (!cell[k]) cell[k] = [];
      cell[k].push(r);
    });
    var activePie = view.switching ? view.displayMetrics[0] : (find(view.displayMetrics, function (m) { return m.key === stateOf(w.id).active; }) || view.displayMetrics[0]);
    var rankingMetric = type === "pie" || type === "funnel" ? activePie : view.displayMetrics[0];

    var labels;
    if (w.options.topN > 0 && (type === "bar" || type === "pie")) {
      labels = labelOrder.slice().sort(function (a, b) {
        return aggregate(grouped[b] || [], rankingMetric) - aggregate(grouped[a] || [], rankingMetric);
      }).slice(0, w.options.topN);
    } else {
      labels = labelOrder.slice();
    }
    /* 分类轴的顺序跟看板同一份实现(labelOrder.runtime.js),不在这儿另写一套比较函数 ——
       顺序这种东西两边走散了没人会立刻发现,发现了也说不清哪个对。 */
    var order = window.__DASH_ORDER__;
    if (order) {
      var spec = order.orderSpecOf(w, view.xField, view.displayMetrics.map(function (m) { return m.key; }), isTimeDimOf(bw)(view.xField));
      var orderMetric = spec.metricKey ? find(view.displayMetrics, function (m) { return m.key === spec.metricKey; }) : null;
      labels = order.orderLabels(labels, {
        dimension: spec.dimension,
        metric: orderMetric ? { dir: spec.dir, valueOf: function (l) { return aggregate(grouped[l] || [], orderMetric); } } : null,
      });
    }

    var allMetrics = view.displayMetrics.concat(view.displaySecondary);
    var maxSeriesValues = Math.max(1, Math.floor(12 / Math.max(1, allMetrics.length)));
    var seriesValues = [];
    if (view.seriesFields.length) {
      /* 每个系列的总量先各算一次,再照着数排序。原来这两句 filter 是写在比较函数里的,
         每比较一次就把整张表扫两遍 —— 两百个网点排个序就是五千多万次取值,
         一张两万行的折线图光这儿就要一秒多。 */
      var totals = {};
      seriesOrder.forEach(function (k) { totals[k] = aggregate(bySeries[k], rankingMetric); });
      seriesValues = seriesOrder.slice()
        .sort(function (a, b) { return totals[b] - totals[a]; })
        .slice(0, maxSeriesValues);
    }
    var single = view.displayMetrics.length === 1 && seriesValues.length <= 1;
    var displaySecondary = view.displaySecondary;
    // 副指标摘要:并进它所属系列那一行,避免多系列时 tooltip 撑成两倍高。
    var secondarySummary = function (rows, sv, label) {
      if (!displaySecondary.length) return "";
      var scoped = sv ? ((label != null && (byLabelSeries[label] || {})[sv]) || rows.filter(function (r) { return seriesKey(r) === sv; })) : rows;
      // 返回的是**已转义的** HTML 片段,调用方直接拼,不要再 esc 一次。
      return displaySecondary.map(function (sm) { return esc(sm.name) + " " + esc(metricValue(sm, aggregate(scoped, sm))); }).join(" · ");
    };

    if (type === "funnel") {
      /* 漏斗:默认按数值从大到小,「按环节顺序」时跟分类轴排序一致;每层标占第一层的比例。 */
      var fo = w.options.funnel || {};
      var byValue = labelOrder.slice().sort(function (a, b) { return aggregate(grouped[b] || [], activePie) - aggregate(grouped[a] || [], activePie); });
      var names = (fo.order === "category" ? labels : byValue).slice(0, w.options.topN > 0 ? w.options.topN : 20);
      var fData = names.map(function (name, i) {
        return { name: name, value: aggregate(grouped[name] || [], activePie), itemStyle: { color: colorOf(name) || palette[i % palette.length] } };
      });
      var head = fo.order === "category" ? (fData[0] ? fData[0].value : 0) : Math.max.apply(null, [0].concat(fData.map(function (d) { return d.value; })));
      var pdF = w.options.percentDecimals == null ? 1 : w.options.percentDecimals;
      var rate = function (v) { return head > 0 ? (v / head * 100).toFixed(pdF) + "%" : "--"; };
      var nfF = w.options.numberFormat;
      return {
        animation: true, animationDuration: 220, animationEasing: "linear",
        color: palette,
        tooltip: { trigger: "item", formatter: function (p) { return (p.marker || "") + " " + esc(p.name) + ": <b>" + esc(metricValue(activePie, numberValue(p.value), nfF)) + "</b> <span style=\"opacity:.6\">占第一层 " + rate(numberValue(p.value)) + "</span>"; } },
        series: [{
          name: metricLabel(activePie), type: "funnel",
          sort: fo.order === "category" ? "none" : "descending", funnelAlign: fo.align || "center",
          left: "4%", right: "4%", top: 6, bottom: 6, width: "92%", minSize: "8%", maxSize: "100%", gap: 2,
          label: { show: true, position: "inside", color: "#fff", fontSize: 12, overflow: "truncate", textShadowColor: "rgba(0,0,0,.35)", textShadowBlur: 3,
            formatter: function (p) { var v = scaled(numberValue(p.value), activePie.decimals, "", nfF, grouping); return fo.showRate === false ? p.name + "  " + v : p.name + "  " + v + " · " + rate(numberValue(p.value)); } },
          labelLine: { show: false },
          itemStyle: { borderColor: surface, borderWidth: 1 },
          data: fData,
        }],
      };
    }

    if (type === "pie") {
      /* 非正数的分组剔掉 —— 饼图表达不了负数(退款、冲账),留着 ECharts 会画出
         一块说不清的扇形。跟在线一套规则,省得导出的图和看板上不一样。 */
      var pieAll = labels.map(function (label) {
        var c = colorOf(label);
        var d = { name: label, value: aggregate(grouped[label] || [], activePie) };
        if (c) d.itemStyle = { color: c };
        return d;
      });
      var pieData = pieAll.filter(function (d) { return isFinite(d.value) && d.value > 0; });
      view.pieDropped = pieAll.length - pieData.length;
      var legendPos = co.pieLegendPosition;
      /* 半径和标签排版都走 pieGeometry.runtime.js —— 跟看板同一份实现,
         不在这儿另算。以前这儿内联抄了一份,收外圈时不管内圈,环被压成一条线。 */
      var pie = globalThis.__DASH_PIE__;
      var PL = pie.PIE_LABEL;
      var showLabels = co.pieShowLabels === true;
      var radii = pie.pieRadii(co.pieHole, co.pieOuterRadius, showLabels);
      return {
        animationDuration: 220, animationEasing: "linear", color: palette,
        tooltip: { trigger: "item", formatter: function (p) {
          var label = String(p.name == null ? "" : p.name);
          var extra = secondarySummary(grouped[label] || [], "");
          var head = (p.marker || "") + " " + esc(label) + ": <b>" + esc(metricValue(activePie, numberValue(p.value))) + "</b>"
            + (p.percent != null ? " <span style='opacity:.6'>" + esc(p.percent) + "%</span>" : "");
          return extra ? head + "<br/><span style='opacity:.6'>" + extra + "</span>" : head;
        } },
        legend: legendPos === "left" ? { show: w.options.showLegend, left: 0, top: "middle", orient: "vertical", textStyle: { color: muted } }
          : legendPos === "right" ? { show: w.options.showLegend, right: 0, top: "middle", orient: "vertical", textStyle: { color: muted } }
            : { show: w.options.showLegend, bottom: 0, textStyle: { color: muted } },
        series: [{
          name: metricLabel(activePie), type: "pie",
          radius: [radii[0] + "%", radii[1] + "%"],
          center: legendPos === "left" ? ["62%", "50%"] : legendPos === "right" ? ["40%", "50%"] : ["50%", "44%"],
          avoidLabelOverlap: true, percentPrecision: w.options.percentDecimals == null ? 1 : w.options.percentDecimals,
          label: Object.assign({ show: showLabels, color: muted, formatter: "{b}\n{d}%" }, PL.label),
          labelLine: PL.labelLine,
          labelLayout: PL.labelLayout,
          itemStyle: { borderColor: surface, borderWidth: 3, borderRadius: 4 },
          data: pieData,
        }],
      };
    }

    var buildSeries = function (metrics, yAxisIndex, isSingle, seriesType, stackId) {
      var out = [];
      metrics.forEach(function (metric) {
        var cats = seriesValues.length ? seriesValues : [""];
        cats.forEach(function (sv) {
          var custom = colorOf(sv) || colorOf(metricLabel(metric)) || colorOf(metric.name);
          var isBar = seriesType === "bar";
          var data = labels.map(function (label) {
            var rs = sv ? ((byLabelSeries[label] || {})[sv] || []) : (grouped[label] || []);
            return aggregate(rs, metric);
          });
          out.push({
            name: sv ? (metrics.length === 1 ? sv : (metricLabel(metric) + " · " + sv)) : metricLabel(metric),
            type: isBar ? "bar" : "line",
            data: data,
            smooth: w.options.smooth !== false,
            smoothMonotone: !isBar ? "x" : undefined,
            yAxisIndex: yAxisIndex,
            stack: stackId,
            barMaxWidth: 30,
            showSymbol: co.linePoints !== false,
            symbol: (labels.length > 24 || co.linePoints === false) ? "none" : "circle",
            symbolSize: 4,
            label: showValues ? { show: true, position: horizontal ? "right" : "top", color: muted, fontSize: 9, formatter: function (p) { return fmt(numberValue(p.value), metric.decimals, grouping); } } : undefined,
            itemStyle: isBar
              ? Object.assign({ borderRadius: horizontal ? [0, 4, 4, 0] : [4, 4, 0, 0] }, (custom || co.barColor) ? { color: custom || gradient(co.barColor, co.barEndColor || co.barColor, false) } : {})
              : (custom ? { color: custom } : undefined),
            lineStyle: !isBar ? Object.assign({ width: co.lineWidth || 2.4 }, custom ? { color: custom } : {}) : undefined,
            // 面积:跟在线一套 —— 没设过只给单条线淡影;「面积图」显式打开时每条都填
            areaStyle: isBar ? undefined
              : co.lineArea === true
                ? (isSingle ? { opacity: 0.32, color: gradient(custom || palette[0] || accent, "rgba(0,0,0,0)", true) } : (custom ? { opacity: 0.28, color: custom } : { opacity: 0.28 }))
                : (isSingle && co.lineArea !== false) ? { opacity: 0.18, color: gradient(custom || palette[0] || accent, "rgba(0,0,0,0)", true) } : undefined,
            tooltip: { valueFormatter: function (v) { return metricValue(metric, numberValue(v), w.options.numberFormat); } },
          });
        });
      });
      return out;
    };
    var primaryType = type === "bar" ? "bar" : "line";
    // v1:只画主指标;副指标不作为系列,仅在悬停 tooltip 中追加显示。
    var series = buildSeries(view.displayMetrics, 0, single, primaryType, co.stack ? "stack-primary" : undefined);
    var seriesCats = seriesValues.length ? seriesValues : [""];
    var seriesMetrics = [], seriesCatOf = [];
    view.displayMetrics.forEach(function (m) { seriesCats.forEach(function (sv) { seriesMetrics.push(m); seriesCatOf.push(sv); }); });
    var tooltipFormatter = function (params) {
      var arr = Array.isArray(params) ? params : [params];
      var x = String(arr[0] && (arr[0].axisValue != null ? arr[0].axisValue : arr[0].name) || "");
      var rows = grouped[x] || [];
      var lines = ["<div style='font-weight:600;margin-bottom:2px'>" + esc(x) + "</div>"];
      arr.forEach(function (p) {
        var m = seriesMetrics[p.seriesIndex];
        var val = m ? metricValue(m, numberValue(p.value)) : fmt(numberValue(p.value), 2, grouping);
        var extra = secondarySummary(rows, seriesCatOf[p.seriesIndex] || "", x);
        lines.push((p.marker || "") + " " + esc(p.seriesName || "") + ": <b>" + esc(val) + "</b>" + (extra ? " <span style='opacity:.6'>· " + extra + "</span>" : ""));
      });
      return lines.join("<br/>");
    };

    var ax = co.axis || {};
    var nf = w.options.numberFormat;
    var scaleDiv = SCALE_DIV[(nf && nf.scale) || "none"] || 1;
    var catAxis = { type: "category", data: labels, name: ax.xTitle || undefined, nameLocation: "middle", nameGap: 26, nameTextStyle: { color: muted, fontSize: 10 }, axisLabel: { color: muted, hideOverlap: true, fontSize: 10 }, axisLine: { lineStyle: { color: border } }, axisTick: { show: false } };
    var valAxis = { type: "value", name: ax.yTitle || axisUnit(view.displayMetrics), axisLabel: { color: muted, fontSize: 10, formatter: function (v) { return fmt(v / scaleDiv, nf && nf.scale && nf.scale !== "none" ? 1 : 0, grouping); } }, axisLine: { show: false }, axisTick: { show: false }, splitLine: { show: ax.splitLine === true, lineStyle: { color: border, type: "dashed", opacity: .6 } } };
    if (ax.yMin != null) valAxis.min = ax.yMin;
    if (ax.yMax != null) valAxis.max = ax.yMax;
    var marks = (co.markLine || []).filter(function (m) { return isFinite(m.value); });
    if (marks.length && series.length) {
      series[0].markLine = { silent: true, symbol: "none", data: marks.map(function (m) {
        return { yAxis: m.value, lineStyle: { color: m.color || "#ffb547", type: "dashed", width: 1.5 },
                 label: { show: !!m.label, formatter: m.label || "", color: muted, fontSize: 10, position: "insideEndTop" } };
      }) };
    }
    var dense = co.dataZoom || labels.length > 24;
    return {
      animationDuration: 220, animationDurationUpdate: 220, animationEasing: "linear", animationEasingUpdate: "linear",
      color: palette,
      // 十字线交给 freeCrosshair(跟手、不吸附刻度),这里把 ECharts 自带的隐掉,免得两条。
      tooltip: { trigger: (co.tooltip && co.tooltip.mode === "item") ? "item" : "axis", formatter: tooltipFormatter, axisPointer: { type: "cross", snap: false, lineStyle: { color: "transparent", width: 0, opacity: 0 }, crossStyle: { color: "transparent", width: 0, opacity: 0 }, label: { show: false } } },
      // 窄屏(手机)上图例换行会压进绘图区,用可滚动单行避免。
      legend: (series.length > 1 && w.options.showLegend) ? { show: true, type: "scroll", top: 0, right: 8, left: 8, textStyle: { color: muted }, itemWidth: 10, itemHeight: 6 } : undefined,
      grid: { left: 12, right: 16, top: series.length > 1 ? 34 : 18, bottom: dense ? 34 : 8, containLabel: true },
      xAxis: horizontal ? valAxis : catAxis,
      yAxis: horizontal ? catAxis : valAxis,
      dataZoom: dense ? [Object.assign({ type: "slider", start: 0, end: labels.length > 24 ? Math.max(18, Math.round((24 / labels.length) * 100)) : 100, height: 12, bottom: 4, borderColor: "transparent", fillerColor: "rgba(132,145,255,.18)", backgroundColor: "rgba(255,255,255,.03)", showDetail: false }, horizontal ? { yAxisIndex: 0, width: 10, right: 2 } : { xAxisIndex: 0 })] : undefined,
      series: series,
    };
  }

  // ---- 渲染一个图表组件(含切换器 + 面包屑) ----
  function renderChart(bw, body) {
    clearNode(body);
    var view = computeChartView(bw);
    if (!view || !view.displayMetrics.length) { body.appendChild(stateBox("暂无数据")); return; }
    var st = stateOf(bw.widget.id);

    // 面包屑
    if (st.path.length) {
      var crumbs = el("div", "dash-x-crumbs");
      crumbs.appendChild(btn("全部", function () { st.path = []; renderChart(bw, body); }));
      st.path.forEach(function (item, idx) {
        var sep = document.createElement("span"); sep.className = "sep"; sep.textContent = "›"; crumbs.appendChild(sep);
        crumbs.appendChild(btn(item.value, function () { st.path = st.path.slice(0, idx + 1); renderChart(bw, body); }));
      });
      body.appendChild(crumbs);
    }
    if (!view.rows.length) { body.appendChild(stateBox("当前筛选范围内暂无数据")); return; }
    // 切换器
    var chartOpt = bw.widget.options.chart || {};
    if (view.switching) {
      var bar = el("div", "dash-x-switch");
      if (chartOpt.metricSwitchTitle !== false) { var t = document.createElement("span"); t.textContent = "指标"; bar.appendChild(t); }
      var sel = document.createElement("select");
      view.choices.forEach(function (c) { var o = document.createElement("option"); o.value = c.id; o.textContent = c.label; if (view.activeChoice && c.id === view.activeChoice.id) o.selected = true; sel.appendChild(o); });
      sel.onchange = function () { st.active = sel.value; renderChart(bw, body); };
      bar.appendChild(sel); body.appendChild(bar);
    } else if (bw.widget.type === "pie" && bw.metrics.primary.length >= 2) {
      var bar2 = el("div", "dash-x-switch");
      var sel2 = document.createElement("select");
      view.primaryAll.forEach(function (m) { var o = document.createElement("option"); o.value = m.key; o.textContent = metricLabel(m); if (m.key === st.active) o.selected = true; sel2.appendChild(o); });
      sel2.onchange = function () { st.active = sel2.value; renderChart(bw, body); };
      bar2.appendChild(sel2); body.appendChild(bar2);
    }

    var option = buildChartOption(bw, view);
    if (bw.widget.type === "pie" || bw.widget.type === "funnel") {
      /* 一个正数都不剩就别画空饼了,说清是哪种情况 —— 跟在线一套说法。 */
      var slices = ((option.series || [])[0] || {}).data || [];
      if (!slices.length) {
        var dropped = view.pieDropped || 0;
        body.appendChild(stateBox(dropped
          ? dropped + " 个分组都不是正数,饼图表达不了 —— 换条形图看。"
          : "这个范围里没有数据。"));
        return;
      }
    }

    // 下钻深度(点击处理要用,得在 init 之前算好)
    var drillDims = bw.drillDimensions || [];
    var canDeeper = drillDims.length > 0 && st.path.length < drillDims.length;

    var holder = el("div", "dash-x-chart");
    body.appendChild(holder);
    /* **等卡片真的进了文档再初始化。**
       renderWidget 是先把整张卡片在内存里拼好、返回之后才 appendChild 进网格的,
       所以走到这儿时 holder 还是个游离节点,量出来 0×0。以前就在这儿直接 init:
       ECharts 拿到零尺寸,入场动画在一块 0×0 的画布上播完了;下一帧的 resize()
       才拿到真实尺寸,而 resize 是直接画最终状态、不重放入场动画 —— 于是导出的
       网页里图表总是「啪」一下出现,而软件里饼图是从一点展开的。
       下一帧再 init,尺寸已经对了,动画就跟软件里一样(参数本来就是同一组:
       220ms linear),那句补救的 resize 也不需要了。 */
    requestAnimationFrame(function () {
      if (!holder.isConnected) return;   // 这一帧之前就被重渲染掉了,别再建实例
      var inst = echarts.init(holder, null, { renderer: "canvas" });
      inst.setOption(option);
      if (bw.widget.type === "line" || bw.widget.type === "bar") {
        var co2 = bw.widget.options.chart || {};
        installFreeCrosshair(
          inst,
          bw.widget.type === "bar" && co2.barOrientation === "horizontal",
          bw.widget.options.numberFormat,
          bw.widget.options.decimals,
          co2.grouping === true,
        );
      }
      if (canDeeper) {
        inst.on("click", function (params) {
          if (params.name == null) return;
          st.path = st.path.concat([{ dimension: view.xField, value: params.name }]);
          renderChart(bw, body);
        });
      }
    });
    if (bw.widget.type === "pie" && view.pieDropped) {
      var note = el("div", "dash-x-note");
      note.textContent = "另有 " + view.pieDropped + " 个分组不是正数,未计入占比";
      body.appendChild(note);
    }


  }

  // ---- KPI ----
  function renderKpi(bw, body) {
    clearNode(body);
    var w = bw.widget, ko = w.options.kpi || {};
    var grouping = (w.options.chart || {}).grouping;
    var base = bw.data.base;
    if (!base) { body.appendChild(stateBox("暂无数据")); return; }
    var primary = withCi(bw.metrics.primary, base).slice(0, 6);
    var secondary = withCi(bw.metrics.secondary, base);
    if (!primary.length) { body.appendChild(stateBox("未选择指标")); return; }
    var align = ko.contentAlign || "left";
    var pd = w.options.percentDecimals == null ? 1 : w.options.percentDecimals;
    var cmp = bw.data.comparison || {};
    var period = cmp.period ? withCi(bw.metrics.primary, cmp.period) : null;
    var year = cmp.year ? withCi(bw.metrics.primary, cmp.year) : null;

    var changePct = function (m, pastTable, pastResolved) {
      if (!pastTable || m.dateScoped === false) return null;
      var pm = find(pastResolved || [], function (x) { return x.key === m.key; });
      if (!pm) return null;
      var prev = aggregate(pastTable.rows, pm);
      if (prev === 0) return null;
      return ((aggregate(base.rows, m) - prev) / prev) * 100;
    };
    var cmpText = function (v, label) { return v == null ? (label + " --") : (label + " " + (v >= 0 ? "↑" : "↓") + " " + Math.abs(v).toFixed(pd) + "%"); };

    var card = function (m) {
      var c = el("div", "dash-kpi");
      c.style.textAlign = align;
      c.style.alignItems = align === "center" ? "center" : align === "right" ? "flex-end" : "flex-start";
      var label = el("span", "dash-kpi-label"); label.textContent = m.name; label.hidden = primary.length === 1 && !(w.options.appearance || {}).hideTitle && w.title === m.name; if (ko.labelSize) label.style.fontSize = ko.labelSize + "px";
      var strong = document.createElement("strong");
      strong.textContent = scaled(aggregate(base.rows, m), m.decimals, m.unit || "", w.options.numberFormat, grouping);
      if (ko.valueColor) strong.style.color = ko.valueColor; if (ko.valueSize) strong.style.fontSize = ko.valueSize + "px";
      if (ko.labelPosition === "above") c.appendChild(label);
      c.appendChild(strong);
      if (ko.labelPosition !== "above") c.appendChild(label);
      if (ko.showComparison) {
        var box = el("div", "dash-kpi-compare layout-" + (ko.comparisonLayout || "inline"));
        box.style.fontSize = (ko.comparisonFontSize || 11) + "px";
        var p = changePct(m, cmp.period, period), y = changePct(m, cmp.year, year);
        var sp = document.createElement("small"); sp.textContent = cmpText(p, "环比"); if ((p || 0) >= 0) sp.className = "up"; box.appendChild(sp);
        var sy = document.createElement("small"); sy.textContent = cmpText(y, "同比"); if ((y || 0) >= 0) sy.className = "up"; box.appendChild(sy);
        c.appendChild(box);
      }
      if (ko.showSecondary && secondary.length) {
        var sec = el("div", "dash-kpi-secondary"); sec.style.fontSize = (ko.secondarySize || 13) + "px";
        secondary.forEach(function (sm) { var s = document.createElement("span"); s.textContent = sm.name + " "; var bold = document.createElement("b"); bold.textContent = scaled(aggregate(base.rows, sm), sm.decimals, sm.unit || "", w.options.numberFormat, grouping); s.appendChild(bold); sec.appendChild(s); });
        c.appendChild(sec);
      }
      return c;
    };

    var choices = buildMetricChoices(ko.displayMode, ko.metricGroups, primary).map(function (c) {
      return ko.displayMode === "group_switch" ? c : Object.assign({}, c, { label: (c.metrics[0] && c.metrics[0].name) || c.label });
    });
    if ((ko.displayMode === "switch" || ko.displayMode === "group_switch") && choices.length > 1) {
      var st = stateOf(w.id);
      var active = find(choices, function (c) { return c.id === st.active; }) || find(choices, function (c) { return c.id === ko.metricSwitchDefault; }) || choices[0];
      var bar = el("div", "dash-x-switch");
      if (ko.metricSwitchTitle !== false) { var tt = document.createElement("span"); tt.textContent = "指标"; bar.appendChild(tt); }
      var sel = document.createElement("select");
      choices.forEach(function (c) { var o = document.createElement("option"); o.value = c.id; o.textContent = c.label; if (c.id === active.id) o.selected = true; sel.appendChild(o); });
      sel.onchange = function () { st.active = sel.value; renderKpi(bw, body); };
      bar.appendChild(sel); body.appendChild(bar);
      var grid = el("div", "dash-kpi-grid count-" + Math.min(active.metrics.length, 6));
      active.metrics.forEach(function (m) { grid.appendChild(card(m)); }); body.appendChild(grid);
      return;
    }
    var grid2 = el("div", "dash-kpi-grid count-" + Math.min(primary.length, 6));
    primary.forEach(function (m) { grid2.appendChild(card(m)); }); body.appendChild(grid2);
  }

  var renderTable = globalThis.__DASH_TABLE__({
    clearNode: clearNode, el: el, stateBox: stateBox, stateOf: stateOf, withCi: withCi,
  });

  // ---- 散点 / 雷达 / 热力 / 矩形树 / 瀑布 / 排行榜(配置在 moreCharts.runtime.js,跟看板同一份) ----
  var MORE_TYPES = ["scatter", "radar", "heatmap", "treemap", "waterfall", "ranking"];
  function moreInput(bw, base, metrics) {
    var w = bw.widget, co = w.options.chart || {}, nf = w.options.numberFormat;
    var dims = (w.bindings.dimensions && w.bindings.dimensions.length) ? w.bindings.dimensions : (w.bindings.dimension ? [w.bindings.dimension] : []);
    return {
      rows: base.rows,
      dims: dims.map(function (d) { return colIndex(base, d); }).filter(function (i) { return i >= 0; }),
      series: w.bindings.seriesDimension ? colIndex(base, w.bindings.seriesDimension) : -1,
      measures: metrics.map(function (m) { return { name: m.name }; }),
      agg: function (rows, i) { return aggregate(rows, metrics[i]); },
      fmt: function (i, v) { return scaled(v, metrics[i].decimals, metrics[i].unit || "", nf, co.grouping); },
      palette: (co.palette && co.palette.length) ? co.palette : PALETTE,
      colorOf: function (name) { return co.dimensionColors ? co.dimensionColors[name] : undefined; },
      theme: { muted: cssVar("--text-3", "#8b96a8"), border: cssVar("--border", "rgba(140,150,170,.2)"), surface: cssVar("--surface", "#ffffff"), text: cssVar("--text", "#1c2434"), accent: cssVar("--accent", "#4d8dff") },
      opts: w.options, animation: true,
    };
  }
  function renderMore(bw, body) {
    clearNode(body);
    var w = bw.widget, base = bw.data.base;
    if (!base) { body.appendChild(stateBox("暂无数据")); return; }
    var metrics = withCi(bw.metrics.primary, base);
    if (!metrics.length) { body.appendChild(stateBox("未选择指标")); return; }
    var api = globalThis.__DASH_MORE__, input = moreInput(bw, base, metrics);
    if (w.type === "ranking") {
      var data = api.ranking(input);
      if (data.empty) { body.appendChild(stateBox(data.empty)); return; }
      var list = el("div", null);
      list.style.cssText = "height:100%;overflow:auto;display:flex;flex-direction:column;gap:9px;padding:2px";
      var medal = ["#e5a630", "#9aa4b2", "#c08457"], barColor = (w.options.ranking || {}).barColor || cssVar("--accent", "#4d8dff");
      data.items.forEach(function (it) {
        var row = el("div", null); row.style.cssText = "display:flex;gap:10px;align-items:flex-start";
        var no = el("span", null); no.textContent = it.rank;
        no.style.cssText = "flex:none;width:20px;height:20px;display:grid;place-items:center;border-radius:6px;font-size:11.5px;font-weight:600;" + (it.rank <= 3 ? "color:#fff;background:" + medal[it.rank - 1] : "background:var(--surface-3);color:var(--text-3)");
        var main = el("div", null); main.style.cssText = "flex:1;min-width:0;display:flex;flex-direction:column;gap:4px";
        var line = el("div", null); line.style.cssText = "display:flex;gap:8px;align-items:baseline;font-size:13px";
        var name = el("span", null); name.textContent = it.name; name.style.cssText = "flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap";
        var val = el("b", null); val.textContent = it.text; val.style.cssText = "flex:none;font-variant-numeric:tabular-nums";
        line.appendChild(name); line.appendChild(val);
        var track = el("div", null); track.style.cssText = "height:6px;border-radius:3px;background:var(--surface-3);overflow:hidden";
        var fill = el("i", null); fill.style.cssText = "display:block;height:100%;border-radius:3px;width:" + Math.round(it.ratio * 100) + "%;background:" + barColor;
        track.appendChild(fill);
        main.appendChild(line); main.appendChild(track);
        if (it.extra) { var ex = el("small", null); ex.textContent = it.extra; ex.style.cssText = "font-size:11px;opacity:.6"; main.appendChild(ex); }
        row.appendChild(no); row.appendChild(main); list.appendChild(row);
      });
      body.appendChild(list);
      return;
    }
    var option = api[w.type](input);
    if (option.empty) { body.appendChild(stateBox(option.empty)); return; }
    var holder = el("div", "dash-x-chart");
    body.appendChild(holder);
    requestAnimationFrame(function () {
      if (!holder.isConnected) return;
      echarts.init(holder, null, { renderer: "canvas" }).setOption(option);
    });
  }

  // ---- 图片 ----
  function renderImage(bw, body) {
    clearNode(body);
    var io = bw.widget.options.image || {};
    if (!io.src) { body.appendChild(stateBox("没有图片")); return; }
    var img = document.createElement("img");
    img.src = io.src; img.alt = io.name || bw.widget.title || "";
    img.style.cssText = "width:100%;height:100%;display:block;object-fit:" + (io.fit || "contain");
    body.appendChild(img);
  }

  // ---- 仪表盘 / 进度环(对齐 GaugeWidget) ----
  function niceMax(v) {
    if (!(v > 0)) return 100;
    var p = Math.pow(10, Math.floor(Math.log10(v))), steps = [1, 1.2, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10];
    for (var i = 0; i < steps.length; i++) if (steps[i] * p >= v * 1.1) return steps[i] * p;
    return 10 * p;
  }
  function renderGauge(bw, body) {
    clearNode(body);
    var w = bw.widget, go = w.options.gauge || {};
    var base = bw.data.base;
    if (!base) { body.appendChild(stateBox("暂无数据")); return; }
    var m = withCi(bw.metrics.primary, base)[0];
    if (!m) { body.appendChild(stateBox("未选择指标")); return; }
    var ring = go.shape === "ring";
    var value = aggregate(base.rows, m);
    var target = go.target > 0 ? go.target : null;
    var max = go.max > 0 ? go.max : (target || niceMax(value));
    var ratio = target ? value / target : value / max;
    var color = go.colorByProgress ? (ratio < 0.6 ? "#ef5d6f" : ratio < 1 ? "#f2a93b" : "#2ebf8a") : (go.color || cssVar("--accent", "#4d8dff"));
    var nf = w.options.numberFormat;
    var pct = (ratio * 100).toFixed(w.options.percentDecimals == null ? 1 : w.options.percentDecimals) + "%";
    var width = ring ? 12 : 14;
    var common = { type: "gauge", min: 0, max: max, radius: ring ? "86%" : "96%", center: ring ? ["50%", "50%"] : ["50%", "62%"],
      startAngle: ring ? 90 : 205, endAngle: ring ? -270 : -25, splitNumber: 1,
      axisTick: { show: false }, splitLine: { show: false }, axisLabel: { show: false }, anchor: { show: false }, detail: { show: false } };
    var series = [Object.assign({}, common, {
      progress: { show: true, width: width, roundCap: true, itemStyle: { color: color } },
      axisLine: { roundCap: true, lineStyle: { width: width, color: [[1, cssVar("--surface-3", "rgba(127,127,127,.15)")]] } },
      pointer: { show: false }, data: [{ value: Math.max(0, Math.min(value, max)) }],
    })];
    if (target && target < max && !ring) {
      series.push(Object.assign({}, common, { axisLine: { show: false }, progress: { show: false }, silent: true,
        pointer: { show: true, icon: "rect", length: width + 6, width: 3, offsetCenter: [0, "-89%"], itemStyle: { color: cssVar("--text-2", "#888") } },
        data: [{ value: target }] }));
    }
    var wrap = el("div", null);
    wrap.style.cssText = "position:relative;width:100%;height:100%;min-height:0";
    var holder = el("div", "dash-x-chart");
    holder.style.cssText = "position:absolute;inset:0";
    wrap.appendChild(holder);
    var center = el("div", null);
    center.style.cssText = "position:absolute;left:50%;top:" + (ring ? "50%" : "62%") + ";transform:translate(-50%,-50%);display:flex;flex-direction:column;align-items:center;gap:2px;text-align:center;pointer-events:none;max-width:" + (ring ? "62%" : "78%");
    var strong = document.createElement("strong");
    strong.textContent = scaled(value, m.decimals, m.unit || "", nf, (w.options.chart || {}).grouping);
    strong.style.cssText = "font-size:26px;font-weight:650;line-height:1.1;white-space:nowrap";
    var label = document.createElement("span");
    label.textContent = m.name;
    label.style.cssText = "font-size:12px;opacity:.6";
    center.appendChild(strong); center.appendChild(label);
    var caption = target ? "目标 " + scaled(target, m.decimals, m.unit || "", nf, (w.options.chart || {}).grouping) + " · 完成 " + pct
      : go.max ? "满刻度 " + scaled(max, m.decimals, m.unit || "", nf, (w.options.chart || {}).grouping) + " · " + pct : "";
    if (caption) { var c = document.createElement("span"); c.textContent = caption; c.style.cssText = "font-size:11.5px;opacity:.75;white-space:nowrap"; center.appendChild(c); }
    wrap.appendChild(center);
    body.appendChild(wrap);
    requestAnimationFrame(function () {
      if (!holder.isConnected) return;
      echarts.init(holder, null, { renderer: "canvas" }).setOption({ animation: true, animationDuration: 260, animationEasing: "linear", series: series });
    });
  }

  function renderText(bw, body) {
    clearNode(body);
    var tx = bw.widget.options.text || {};
    var d = el("div", "dash-x-text");
    d.textContent = bw.widget.options.content || "文本";
    d.style.fontSize = (tx.fontSize || 20) + "px";
    d.style.fontWeight = tx.fontWeight || 500;
    d.style.lineHeight = (tx.lineHeight || 150) + "%";
    d.style.textAlign = tx.align || "left";
    if (tx.color) d.style.color = tx.color;
    d.style.fontFamily = tx.fontFamily === "serif" ? "Georgia, 'Songti SC', serif" : tx.fontFamily === "mono" ? "ui-monospace, monospace" : "inherit";
    d.style.justifyContent = tx.verticalAlign === "top" ? "flex-start" : tx.verticalAlign === "bottom" ? "flex-end" : "center";
    body.appendChild(d);
  }

  // ---- 小工具 ----
  function el(tag, cls) { var e = document.createElement(tag); if (cls) e.className = cls; return e; }
  function btn(text, fn) { var b = document.createElement("button"); b.type = "button"; b.textContent = text; b.onclick = fn; return b; }
  function stateBox(text) { var e = el("div", "dash-x-state"); e.textContent = text; return e; }

  // ---- 卡片外壳 + 网格布局 ----
  /* Tab 容器。导出端原来直接把容器和它的子组件跳过了(见 mount 里的过滤),
     于是一个装着折线图和饼图的 Tab 容器导出来就是一片空白 —— 看板上有的东西,
     导出的页面里得有。这里按 tabId 分组,切页就重挂那一页的子组件。 */
  function renderContainer(bw, body) {
    var w = bw.widget;
    var cont = w.options.container || {};
    var tabs = (w.tabs || []).length ? w.tabs : [{ id: "", label: "Tab 1" }];
    var kids = (DATA.widgets || []).filter(function (x) { return x.widget.parentId === w.id && x.widget.visible; });
    var wrap = el("div", "dash-x-tabs");
    if (cont.tabPosition === "left") wrap.className += " left";

    var bar = el("div", "dash-x-tabbar");
    var pane = el("div", "dash-x-tabpane");
    var state = stateOf(w.id);
    var active = state.tab || tabs[0].id;

    function paint() {
      clearNode(pane);
      var mine = kids.filter(function (x) { return (x.widget.tabId || tabs[0].id) === active; })
        .sort(function (a, b) { return (a.widget.y - b.widget.y) || (a.widget.x - b.widget.x); });
      if (!mine.length) { pane.appendChild(stateBox("这一页还没有组件")); return; }
      var grid = el("div", "dash-x-grid");
      mine.forEach(function (x) { grid.appendChild(renderWidget(x)); });
      pane.appendChild(grid);
      // 子组件里的图是新建的,得让它们量一次自己的大小。
      setTimeout(function () { liveCharts().forEach(function (c) { try { c.resize(); } catch (e) {} }); }, 0);
    }

    if (cont.showTabBar !== false && tabs.length) {
      tabs.forEach(function (tab) {
        var b = el("button", tab.id === active ? "on" : null);
        b.textContent = tab.label || "Tab";
        b.onclick = function () {
          active = tab.id;
          state.tab = active;
          Array.prototype.forEach.call(bar.children, function (n) { n.className = ""; });
          b.className = "on";
          paint();
        };
        bar.appendChild(b);
      });
      wrap.appendChild(bar);
    }
    wrap.appendChild(pane);
    body.appendChild(wrap);
    paint();
  }

  // A tab can unmount and re-mount the same card. Keep the selected values
  // alongside its drill path, and reconstruct the controls from that state.
  var snapshots = window.__DASH_SNAPSHOT__;
  function renderFilters(bw, body, draw) {
    var w = bw.widget, base = bw.data.base, controls = window.__DASH_CONTROLS__;
    var st = stateOf(w.id);
    if (!st.filters) {
      st.filters = Object.create(null);
      st.path = bw.path || [];
    }
    var state = st.filters;
    function update() {
      st.page = 0;
      st.sort = null;
      draw(state);
    }
    if (!base || !w.filtersEnabled || !controls || bw.fixedView) { draw(state); return; }
    var labels = bw.dimensionLabels || {};
    var dateFields = bw.dateFilterFields || [];
    var bar = el("div", "dash-component-filters");
    var initial = bw.initial || {};
    var hasCalendar = false;
    var limit = bw.range || DATA.scope;
    (w.filterFields || []).forEach(function (name) {
      var isDate = dateFields.indexOf(name) >= 0;
      var field = isDate ? (bw.filterPlan ? bw.filterPlan.day : bw.dayField) : name;
      if (!isDate && bw.filterPlan && bw.filterPlan.fields.indexOf(name) < 0) return;
      if (!field || (base.columns.indexOf(field) < 0 && !isDate)) return;
      if (isDate && !bw.filterPlan && base.columns.indexOf(field) < 0) return;
      if (isDate) {
        if (hasCalendar) return;
        hasCalendar = true;
        var wrap = el("span", "dash-component-date");
        var days = limit ? [] : snapshots.choices(base, field);
        var start = limit ? limit.start : (days[0] || "").slice(0, 10);
        var end = limit ? limit.end : (days[days.length - 1] || "").slice(0, 10);
        if (!(field in state) && initial.start && initial.end) state[field] = { from: initial.start, to: initial.end };
        function paint() {
          wrap.textContent = "";
          var picked = state[field];
          wrap.appendChild(controls.dateRange({
            start: picked ? picked.from : start, end: picked ? picked.to : end,
            onChange: function (from, to) {
              state[field] = { from: from, to: to };
              paint(); update();
            },
          }));
          if (picked) {
            var reset = btn("×", function () { state[field] = null; paint(); update(); });
            reset.title = "清除组件日期筛选";
            reset.setAttribute("aria-label", reset.title);
            reset.className = "dash-x-reset";
            wrap.appendChild(reset);
          }
          if (picked && limit) {
            var lo = picked.from > start ? picked.from : start;
            var hi = picked.to < end ? picked.to : end;
            if (lo !== picked.from || hi !== picked.to) {
              var hint = el("small");
              hint.textContent = lo > hi ? "日期无交集" : "实际 " + lo + " — " + hi;
              wrap.appendChild(hint);
            }
          }
        }
        paint();
        bar.appendChild(wrap);
        return;
      }
      if (!(field in state)) {
        var saved = (initial.selections || {})[field];
        state[field] = Array.isArray(saved) ? saved : [];
      }
      var values = snapshots.choices(base, field);
      var wrapS = el("span", "dash-component-select");
      wrapS.appendChild(controls.multiSelect({
        ariaLabel: labels[field] || field, placeholder: labels[field] || field,
        options: values.map(function (v) { return { value: v, label: v }; }),
        values: state[field], searchable: values.length > 12,
        onChange: function (picked) { state[field] = picked; update(); },
      }));
      bar.appendChild(wrapS);
    });
    if (bar.children.length) body.parentNode.insertBefore(bar, body);
    draw(state);
  }


  function renderWidget(bw) {
    var w = bw.widget;
    var ap = w.options.appearance || {};
    var card = el("div", "dash-x-card");
    card.style.gridColumn = (w.x + 1) + " / span " + w.w;
    card.style.gridRow = (w.y + 1) + " / span " + w.h;
    // 选中视觉预设时,背景/边框/文字色交给 presets.css(data-visual-preset),内联不再覆盖(与在线一致)。
    var preset = ap.visualPreset && ap.visualPreset !== "none" ? ap.visualPreset : null;
    if (preset) card.setAttribute("data-visual-preset", preset);
    else {
      if (ap.background) card.style.background = ap.background;
      if (ap.borderColor) card.style.borderColor = ap.borderColor;
      if (ap.textColor) card.style.color = ap.textColor;
    }
    if (ap.borderWidth != null) card.style.borderWidth = ap.borderWidth + "px";
    if (ap.radius != null) card.style.borderRadius = ap.radius + "px";
    if (ap.shadow) card.style.boxShadow = "0 6px 20px rgba(0,0,0,.12)";

    if (!ap.hideTitle && w.type !== "text") {
      var head = el("div", "dash-x-head");
      var title = el("span", "dash-x-title"); title.textContent = w.title || "";
      if (ap.titleColor) title.style.color = ap.titleColor;
      if (ap.titleSize) title.style.fontSize = ap.titleSize + "px";
      if (ap.titleAlign) head.style.justifyContent = ap.titleAlign === "center" ? "center" : ap.titleAlign === "right" ? "flex-end" : "flex-start";
      head.appendChild(title);
      card.appendChild(head);
    }
    if (w.subtitle) { var sub = el("div", "dash-x-sub"); sub.textContent = w.subtitle; card.appendChild(sub); }
    var body = el("div", "dash-x-body");
    card.appendChild(body);

    if (w.type === "container") { renderContainer(bw, body); if (w.footnote) { var cf = el("div", "dash-x-foot"); cf.textContent = w.footnote; card.appendChild(cf); } return card; }
    if (bw.note) { body.appendChild(stateBox(bw.note)); return card; }
    var draw = function (state) {
      clearNode(body);
      try {
        var view = snapshots.view(bw, state);
        if (view.data.base && !view.data.base.rows.length && !stateOf(w.id).path.length) {
          body.appendChild(stateBox("当前筛选范围内暂无数据")); return;
        }
        if (w.type === "text") renderText(view, body);
        else if (w.type === "image") renderImage(view, body);
        else if (w.type === "gauge") renderGauge(view, body);
        else if (MORE_TYPES.indexOf(w.type) >= 0) renderMore(view, body);
        else if (w.type === "kpi") renderKpi(view, body);
        else if (w.type === "table") renderTable(view, body);
        else renderChart(view, body);
      } catch (e) { body.appendChild(stateBox("渲染出错:" + String(e))); }
    };
    if (bw.notice) {
      var note = el("div", "dash-x-note");
      note.textContent = bw.notice; card.insertBefore(note, body);
    }
    try { renderFilters(bw, body, draw); }
    catch (e) { body.appendChild(stateBox("无法还原筛选条件，请重新导出")); }
    if (w.footnote) { var foot = el("div", "dash-x-foot"); foot.textContent = w.footnote; card.appendChild(foot); }
    return card;
  }

  function mount() {
    var root = document.getElementById("dash-root");
    if (!root) return;
    // 头部
    var header = el("div", "dash-x-topbar");
    var h = el("div", "dash-x-titlewrap");
    var t1 = el("h1", null); t1.textContent = DATA.title || "看板"; h.appendChild(t1);
    if (DATA.description) { var d = el("p", null); d.textContent = DATA.description; h.appendChild(d); }
    header.appendChild(h);
    var meta = el("div", "dash-x-meta");
    meta.textContent = "数据范围 " + (DATA.scope ? (DATA.scope.start + " — " + DATA.scope.end) : "全部日期");
    meta.appendChild(document.createElement("br"));
    var generated = el("span", "gen");
    generated.textContent = "导出于 " + (DATA.generatedAt ? DATA.generatedAt.slice(0, 19).replace("T", " ") : "") + " · 离线快照";
    meta.appendChild(generated);
    header.appendChild(meta);
    root.appendChild(header);
    var applied = (DATA.filters || []).filter(function (f) { return f.defaultValue; });
    if (applied.length) {
      var bounds = el("div", "dash-x-scope");
      bounds.textContent = applied.map(function (f) {
        return (f.title || f.field) + " " + (f.kind === "text" ? "包含 " : "") + f.defaultValue.split(String.fromCharCode(1)).join("、");
      }).join(" · ");
      root.appendChild(bounds);
    }

    var grid = el("div", "dash-x-grid");
    // 按视觉位置(先上后左)排序:桌面端用的是显式 grid 定位、顺序无所谓,
    // 但手机上单列顺排时,DOM 顺序就是阅读顺序,必须和看板上看到的一致。
    var ordered = (DATA.widgets || []).slice().sort(function (a, b) {
      return (a.widget.y - b.widget.y) || (a.widget.x - b.widget.x);
    });
    ordered.forEach(function (bw) {
      var w = bw.widget;
      // 子组件由它所属的容器渲染,不再重复摆到顶层网格上;容器本身要渲染。
      if (!w.visible || w.parentId) return;
      grid.appendChild(renderWidget(bw));
    });
    root.appendChild(grid);
  }

  var resizeTimer = null;
  window.addEventListener("resize", function () {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(function () { liveCharts().forEach(function (c) { try { c.resize(); } catch (e) {} }); }, 120);
  });

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", mount);
  else mount();
})();
