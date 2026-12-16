/**
 * Charts Engine for Textile On-Time Delivery Dashboard
 * Powered by Chart.js
 */

if (typeof Chart !== 'undefined') {
  Chart.defaults.animation = false;
}

const Charts = {
  donutInstance: null,
  orderTakenByInstance: null,
  stageInstance: null,
  monthlyInstance: null,
  partyInstance: null,
  merchandiserInstance: null,

  // Consistent Status Colors
  COLORS: {
    early: '#10b981',      // Emerald Green
    earlyLight: '#a7f3d0',
    onTime: '#0284c7',     // Sky Blue
    onTimeLight: '#bae6fd',
    delayed: '#ef4444',    // Bright Red
    delayedLight: '#fecaca',
    pending: '#f59e0b',    // Amber / Warning
    pendingLight: '#fde68a',
    overdue: '#e11d48'     // Rose Red
  },

  /**
   * 1. Delivery Performance Donut Chart
   */
  renderDeliveryDonut(canvasId, dist) {
    if (this.donutInstance) {
      this.donutInstance.destroy();
    }

    const ctx = document.getElementById(canvasId);
    if (!ctx) return;

    const dataValues = [dist.early || 0, dist.onTime || 0, dist.delayed || 0, dist.pending || 0];
    const total = dataValues.reduce((a, b) => a + b, 0);

    this.donutInstance = new Chart(ctx, {
      type: 'doughnut',
      data: {
        labels: ['Early', 'On-Time', 'Delayed', 'Pending'],
        datasets: [{
          data: dataValues,
          backgroundColor: [
            this.COLORS.early,
            this.COLORS.onTime,
            this.COLORS.delayed,
            this.COLORS.pending
          ],
          borderWidth: 2,
          borderColor: '#ffffff',
          hoverOffset: 6
        }]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        layout: { padding: 4 },
        cutout: '66%',
        plugins: {
          legend: {
            position: 'right',
            labels: {
              boxWidth: 10,
              font: { family: 'Inter, sans-serif', size: 10, weight: '600' },
              padding: 7
            }
          },
          tooltip: {
            callbacks: {
              label: function (context) {
                const val = context.raw || 0;
                const pct = total > 0 ? ((val / total) * 100).toFixed(1) : 0;
                return ` ${context.label}: ${val.toLocaleString()} (${pct}%)`;
              }
            }
          }
        }
      }
    });
  },

  /**
   * 1B. Order Taken By & Bulk (>200m) / Sample (<=200m) Distribution Pie Chart
   * Supports 3 modes: 'taker' | 'size' | 'split'
   */
  renderOrderTakenByPie(canvasId, takers, sizeDist = null, mode = 'taker') {
    if (this.orderTakenByInstance) {
      this.orderTakenByInstance.destroy();
      this.orderTakenByInstance = null;
    }

    const ctx = document.getElementById(canvasId);
    if (!ctx) return;

    const list = Array.isArray(takers) ? takers : [];
    const sDist = sizeDist || { bulkCount: 0, sample1Count: 0, sample2Count: 0, sampleCount: 0, bulkMeters: 0, sample1Meters: 0, sample2Meters: 0, sampleMeters: 0 };

    let labels = [];
    let dataValues = [];
    let colors = [];
    let sliceMeta = [];

    if (mode === 'size') {
      const bulkCnt = sDist.bulkCount || 0;
      const sample1Cnt = sDist.sample1Count || 0;
      const sample2Cnt = sDist.sample2Count || 0;
      if (bulkCnt === 0 && sample1Cnt === 0 && sample2Cnt === 0) return;

      labels = ['Bulk (>500m)', 'Sample 1 (0-100m)', 'Sample 2 (101-500m)'];
      dataValues = [bulkCnt, sample1Cnt, sample2Cnt];
      colors = ['#4f46e5', '#f59e0b', '#10b981'];
      sliceMeta = [
        { type: 'SIZE', size: 'BULK', meters: sDist.bulkMeters || 0 },
        { type: 'SIZE', size: 'SAMPLE1', meters: sDist.sample1Meters || 0 },
        { type: 'SIZE', size: 'SAMPLE2', meters: sDist.sample2Meters || 0 }
      ];
    } else if (mode === 'split') {
      const entries = [];
      for (const t of list) {
        if ((t.bulkCount || 0) > 0) {
          entries.push({
            label: `${t.name} - Bulk`,
            count: t.bulkCount,
            meters: Math.round(t.bulkQty || 0),
            taker: t.name,
            size: 'BULK'
          });
        }
        if ((t.sample1Count || 0) > 0) {
          entries.push({
            label: `${t.name} - Sample 1`,
            count: t.sample1Count,
            meters: Math.round(t.sample1Qty || 0),
            taker: t.name,
            size: 'SAMPLE1'
          });
        }
        if ((t.sample2Count || 0) > 0) {
          entries.push({
            label: `${t.name} - Sample 2`,
            count: t.sample2Count,
            meters: Math.round(t.sample2Qty || 0),
            taker: t.name,
            size: 'SAMPLE2'
          });
        }
      }
      entries.sort((a, b) => b.count - a.count);
      if (entries.length === 0) return;

      const topEntries = entries.slice(0, 9);
      const otherEntries = entries.slice(9);
      const otherCount = otherEntries.reduce((s, e) => s + e.count, 0);

      const bulkPalette = ['#4f46e5', '#0284c7', '#7c3aed', '#2563eb', '#4338ca'];
      const sample1Palette = ['#f59e0b', '#fb7185', '#f97316', '#ec4899', '#eab308'];
      const sample2Palette = ['#10b981', '#14b8a6', '#059669', '#06b6d4', '#22c55e'];
      let bIdx = 0;
      let s1Idx = 0;
      let s2Idx = 0;

      topEntries.forEach(e => {
        labels.push(e.label);
        dataValues.push(e.count);
        if (e.size === 'BULK') colors.push(bulkPalette[bIdx++ % bulkPalette.length]);
        else if (e.size === 'SAMPLE1') colors.push(sample1Palette[s1Idx++ % sample1Palette.length]);
        else colors.push(sample2Palette[s2Idx++ % sample2Palette.length]);
        sliceMeta.push({ type: 'SPLIT', taker: e.taker, size: e.size, meters: e.meters });
      });

      if (otherCount > 0) {
        labels.push(`Others (${otherEntries.length})`);
        dataValues.push(otherCount);
        colors.push('#94a3b8');
        sliceMeta.push({ type: 'OTHER' });
      }
    } else {
      if (list.length === 0) return;
      const topTakers = list.slice(0, 6);
      const otherTakers = list.slice(6);
      const otherCount = otherTakers.reduce((sum, t) => sum + (t.totalOrders || 0), 0);

      labels = topTakers.map(t => t.name);
      dataValues = topTakers.map(t => t.totalOrders);
      sliceMeta = topTakers.map(t => ({
        type: 'TAKER',
        taker: t.name,
        bulkCount: t.bulkCount || 0,
        sample1Count: t.sample1Count || 0,
        sample2Count: t.sample2Count || 0
      }));

      if (otherCount > 0) {
        labels.push(`Others (${otherTakers.length})`);
        dataValues.push(otherCount);
        sliceMeta.push({ type: 'OTHER' });
      }

      const palette = ['#6366f1', '#06b6d4', '#10b981', '#f59e0b', '#8b5cf6', '#ec4899', '#94a3b8'];
      colors = palette.slice(0, labels.length);
    }

    const total = dataValues.reduce((a, b) => a + b, 0);

    this.orderTakenByInstance = new Chart(ctx, {
      type: 'pie',
      data: {
        labels: labels,
        datasets: [{
          data: dataValues,
          backgroundColor: colors,
          borderWidth: 2,
          borderColor: '#ffffff',
          hoverOffset: 8
        }]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        layout: { padding: 4 },
        plugins: {
          legend: {
            position: 'right',
            labels: {
              boxWidth: 10,
              font: { family: 'Inter, sans-serif', size: 10, weight: '600' },
              padding: 7
            }
          },
          tooltip: {
            callbacks: {
              label: function (context) {
                const val = context.raw || 0;
                const pct = total > 0 ? ((val / total) * 100).toFixed(1) : 0;
                const meta = sliceMeta[context.dataIndex] || {};
                if (meta.type === 'TAKER') {
                  return ` ${context.label}: ${val.toLocaleString()} (${pct}%) [Bulk: ${meta.bulkCount} | S1: ${meta.sample1Count} | S2: ${meta.sample2Count}]`;
                }
                if (meta.type === 'SIZE' || meta.type === 'SPLIT') {
                  return ` ${context.label}: ${val.toLocaleString()} orders (${pct}%) • ${(meta.meters || 0).toLocaleString()} m`;
                }
                return ` ${context.label}: ${val.toLocaleString()} orders (${pct}%)`;
              }
            }
          }
        },
        onClick: (evt, elements) => {
          if (elements && elements.length > 0 && window.App) {
            const meta = sliceMeta[elements[0].index];
            if (!meta) return;
            if (meta.type === 'SIZE' && typeof App.toggleOrderSize === 'function') {
              App.toggleOrderSize(meta.size);
            } else if (meta.type === 'SPLIT' && typeof App.filterByTakerAndSize === 'function') {
              App.filterByTakerAndSize(meta.taker, meta.size);
            } else if (meta.type === 'TAKER' && typeof App.filterByOrderTakenBy === 'function') {
              App.filterByOrderTakenBy(meta.taker);
            }
          }
        }
      }
    });
  },

  /**
   * 2. Stage-Wise Average Delay Days Horizontal Bar Chart
   */
  renderStageDelayBar(canvasId, stages) {
    if (this.stageInstance) {
      this.stageInstance.destroy();
    }

    const ctx = document.getElementById(canvasId);
    if (!ctx) return;

    // Filter stages that have delay data
    const labels = stages.map(s => s.shortName || s.stageName);
    const delays = stages.map(s => s.avgDelayDays || 0);

    // Color gradient based on delay severity
    const bgColors = delays.map(d => {
      if (d > 40) return '#ef4444'; // severe delay
      if (d > 25) return '#f97316'; // moderate
      if (d > 10) return '#f59e0b'; // mild
      if (d > 0) return '#3b82f6';
      return '#10b981'; // on-time/early
    });

    this.stageInstance = new Chart(ctx, {
      type: 'bar',
      data: {
        labels: labels,
        datasets: [{
          label: 'Avg Delay (Days)',
          data: delays,
          backgroundColor: bgColors,
          borderRadius: 6,
          maxBarThickness: 24
        }]
      },
      options: {
        indexAxis: 'y',
        responsive: true,
        maintainAspectRatio: false,
        scales: {
          x: {
            beginAtZero: true,
            title: {
              display: true,
              text: 'Average Delay (Days)',
              font: { size: 11, weight: '600' }
            },
            grid: { color: '#f1f5f9' }
          },
          y: {
            grid: { display: false },
            ticks: { font: { weight: '600', size: 11 } }
          }
        },
        plugins: {
          legend: { display: false },
          tooltip: {
            callbacks: {
              label: (ctx) => ` +${ctx.raw} avg delay days`
            }
          }
        }
      }
    });
  },

  /**
   * 3. Monthly / Date Delivery Trend (Stacked Bar)
   */
  renderMonthlyTrend(canvasId, trendData) {
    if (this.monthlyInstance) {
      this.monthlyInstance.destroy();
    }

    const ctx = document.getElementById(canvasId);
    if (!ctx) return;

    const labels = trendData.map(t => t.month);
    const earlyData = trendData.map(t => t.early);
    const onTimeData = trendData.map(t => t.onTime);
    const delayedData = trendData.map(t => t.delayed);

    this.monthlyInstance = new Chart(ctx, {
      type: 'bar',
      data: {
        labels: labels,
        datasets: [
          {
            label: 'Early',
            data: earlyData,
            backgroundColor: this.COLORS.early,
            borderRadius: 4
          },
          {
            label: 'On-Time',
            data: onTimeData,
            backgroundColor: this.COLORS.onTime,
            borderRadius: 4
          },
          {
            label: 'Delayed',
            data: delayedData,
            backgroundColor: this.COLORS.delayed,
            borderRadius: 4
          }
        ]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        scales: {
          x: {
            stacked: true,
            grid: { display: false },
            ticks: { font: { size: 10 } }
          },
          y: {
            stacked: true,
            grid: { color: '#f1f5f9' },
            title: { display: true, text: 'Order Count', font: { size: 11 } }
          }
        },
        plugins: {
          legend: {
            position: 'top',
            labels: { boxWidth: 12, font: { size: 11 } }
          }
        }
      }
    });
  },

  /**
   * 4. Party-Wise Top Volume & Status Breakdown (Horizontal Stacked Bar)
   * Names are displayed horizontally on the Y-axis for crystal-clear readability
   */
  renderPartyChart(canvasId, parties) {
    if (this.partyInstance) {
      this.partyInstance.destroy();
    }

    const ctx = document.getElementById(canvasId);
    if (!ctx) return;

    if (!parties || parties.length === 0) return;

    // Top 6 parties by total volume for optimal readability without crowding
    const topParties = parties.slice(0, 6);
    const labels = topParties.map(p => {
      const name = p.partyName || 'Unspecified';
      return name.length > 22 ? name.substring(0, 20) + '..' : name;
    });

    const earlyData = topParties.map(p => p.early || 0);
    const onTimeData = topParties.map(p => p.onTime || 0);
    const delayedData = topParties.map(p => p.delayed || 0);
    const pendingData = topParties.map(p => p.pending || 0);

    this.partyInstance = new Chart(ctx, {
      type: 'bar',
      data: {
        labels: labels,
        datasets: [
          {
            label: 'Early',
            data: earlyData,
            backgroundColor: this.COLORS.early,
            borderRadius: 3
          },
          {
            label: 'On-Time',
            data: onTimeData,
            backgroundColor: this.COLORS.onTime,
            borderRadius: 3
          },
          {
            label: 'Delayed',
            data: delayedData,
            backgroundColor: this.COLORS.delayed,
            borderRadius: 3
          },
          {
            label: 'Pending',
            data: pendingData,
            backgroundColor: this.COLORS.pending,
            borderRadius: 3
          }
        ]
      },
      options: {
        indexAxis: 'y',
        responsive: true,
        maintainAspectRatio: false,
        scales: {
          x: {
            stacked: true,
            grid: { color: '#f1f5f9' },
            title: { display: true, text: 'Order Volume', font: { size: 10, weight: '600' } },
            ticks: { font: { size: 10 } }
          },
          y: {
            stacked: true,
            grid: { display: false },
            ticks: {
              font: { family: 'Inter, sans-serif', size: 10.5, weight: '600' },
              color: '#1e293b'
            }
          }
        },
        plugins: {
          legend: {
            position: 'top',
            labels: {
              boxWidth: 10,
              font: { family: 'Inter, sans-serif', size: 10, weight: '600' },
              padding: 8
            }
          },
          tooltip: {
            callbacks: {
              label: (context) => ` ${context.dataset.label}: ${context.raw || 0} orders`,
              afterBody: (tooltipItems) => {
                const item = tooltipItems[0];
                const p = topParties[item.dataIndex];
                if (!p) return '';
                return `Total Orders: ${(p.totalOrders || 0).toLocaleString()} | On-Time Rate: ${p.onTimePct}%`;
              }
            }
          }
        },
        onClick: (evt, elements) => {
          if (elements && elements.length > 0) {
            const index = elements[0].index;
            const clickedParty = topParties[index];
            if (clickedParty && clickedParty.partyName && window.App && typeof App.filterByParty === 'function') {
              App.filterByParty(clickedParty.partyName);
            }
          }
        }
      }
    });
  },

  /**
   * 5. Merchandiser-Wise Top Volume & Status Breakdown (Horizontal Stacked Bar)
   * Names are displayed horizontally on the Y-axis for crystal-clear readability
   */
  renderMerchandiserChart(canvasId, merchandisers) {
    if (this.merchandiserInstance) {
      this.merchandiserInstance.destroy();
    }

    const ctx = document.getElementById(canvasId);
    if (!ctx) return;

    if (!merchandisers || merchandisers.length === 0) return;

    // Top 6 merchandisers by total volume for optimal readability without crowding
    const topMerch = merchandisers.slice(0, 6);
    const labels = topMerch.map(m => {
      const name = m.merchandiser || 'Unassigned';
      return name.length > 18 ? name.substring(0, 16) + '..' : name;
    });

    const earlyData = topMerch.map(m => m.early || 0);
    const onTimeData = topMerch.map(m => m.onTime || 0);
    const delayedData = topMerch.map(m => m.delayed || 0);
    const pendingData = topMerch.map(m => m.pending || 0);

    this.merchandiserInstance = new Chart(ctx, {
      type: 'bar',
      data: {
        labels: labels,
        datasets: [
          {
            label: 'Early',
            data: earlyData,
            backgroundColor: this.COLORS.early,
            borderRadius: 3
          },
          {
            label: 'On-Time',
            data: onTimeData,
            backgroundColor: this.COLORS.onTime,
            borderRadius: 3
          },
          {
            label: 'Delayed',
            data: delayedData,
            backgroundColor: this.COLORS.delayed,
            borderRadius: 3
          },
          {
            label: 'Pending',
            data: pendingData,
            backgroundColor: this.COLORS.pending,
            borderRadius: 3
          }
        ]
      },
      options: {
        indexAxis: 'y',
        responsive: true,
        maintainAspectRatio: false,
        scales: {
          x: {
            stacked: true,
            grid: { color: '#f1f5f9' },
            title: { display: true, text: 'Order Volume', font: { size: 10, weight: '600' } },
            ticks: { font: { size: 10 } }
          },
          y: {
            stacked: true,
            grid: { display: false },
            ticks: {
              font: { family: 'Inter, sans-serif', size: 10.5, weight: '600' },
              color: '#1e293b'
            }
          }
        },
        plugins: {
          legend: {
            position: 'top',
            labels: {
              boxWidth: 10,
              font: { family: 'Inter, sans-serif', size: 10, weight: '600' },
              padding: 8
            }
          },
          tooltip: {
            callbacks: {
              label: (context) => ` ${context.dataset.label}: ${context.raw || 0} orders`,
              afterBody: (tooltipItems) => {
                const item = tooltipItems[0];
                const m = topMerch[item.dataIndex];
                if (!m) return '';
                return `Total Orders: ${(m.totalOrders || 0).toLocaleString()} | On-Time Rate: ${m.onTimePct}%`;
              }
            }
          }
        },
        onClick: (evt, elements) => {
          if (elements && elements.length > 0) {
            const index = elements[0].index;
            const clickedMerch = topMerch[index];
            if (clickedMerch && clickedMerch.merchandiser && window.App && typeof App.filterByMerchandiser === 'function') {
              App.filterByMerchandiser(clickedMerch.merchandiser);
            }
          }
        }
      }
    });
  }
};
