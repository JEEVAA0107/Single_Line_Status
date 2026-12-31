/**
 * Cloth Inspection Report — Today-First, Grey/Unwash/Finished,
 * Table vs Roll Machine split, Hourly (Time-to-Time) output & Checker drill-down + 7-Sheet Excel Export.
 * Zero DB/table identifiers displayed.
 */
(function () {
  'use strict';

  const state = {
    viewMode: 'grouped',     // grouped | hourly | checker | machines | lots | design | vendor | defect
    checkerView: 'summary',  // summary | matrix
    preset: 'today',
    fromDate: '',
    toDate: '',
    fromTime: '',
    toTime: '',
    timeChip: 'full',
    chkHour: '',             // '' or '0'..'23'
    checkerScope: 'ALL',     // ALL | INHOUSE | DIRECT
    group: 'ALL',            // ALL | GREY | UNWASH | FINISHED
    machineType: 'ALL',      // ALL | TABLE | ROLL | UNASSIGNED
    stationGroup: 'ALL',     // ALL | FFI_ROLL | FFI_TABLE | YDW_ROLL | YDW_TABLE | YDUW_ROLL | YDUW_TABLE | GR_ROLL | GR_TABLE | FLOOR_TABLE | UNASSIGNED
    statusFilter: 'ALL',
    division: 'ALL',
    yearId: 'ALL',
    inwType: 'ALL',
    vendor: 'ALL',
    checker: 'ALL',
    defect: 'ALL',
    buyer: 'ALL',
    merchandiser: 'ALL',
    dateBasis: 'chk',
    search: '',
    sortBy: 'chk_desc',
    page: 1,
    limit: 150,
    optionsLoaded: false,
    chartsVisible: false,
    filtersOpen: false,
    collapsedGroups: { GREY: false, UNWASH: false, FINISHED: false },
    lastData: null,
    modalData: null,
    modalFilter: 'ALL',
    charts: { groups: null, vendors: null, hourly: null },
    abortCtrl: null
  };

  const GROUP_STYLE = {
    GREY: { label: 'Grey', badge: 'vi-bg-grey', hdr: 'vi-sec-grey', color: '#475569' },
    UNWASH: { label: 'Unwash', badge: 'vi-bg-unwash', hdr: 'vi-sec-unwash', color: '#d97706' },
    FINISHED: { label: 'Finished', badge: 'vi-bg-fin', hdr: 'vi-sec-fin', color: '#059669' }
  };

  const MACH_STYLE = {
    TABLE: { label: 'Table', badge: 'vi-bm-tbl' },
    ROLL: { label: 'Roll MC', badge: 'vi-bm-rol' },
    UNASSIGNED: { label: 'Not Assigned', badge: 'vi-bm-una' }
  };

  const $ = (id) => document.getElementById(id);

  function esc(val) {
    return String(val ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function fmtNum(v, dec = 0) {
    const n = Number(v);
    if (!Number.isFinite(n)) return '0';
    return n.toLocaleString('en-IN', { minimumFractionDigits: dec, maximumFractionDigits: dec });
  }

  function fmtMtr(v) {
    const n = Number(v);
    if (!Number.isFinite(n) || Math.abs(n) < 0.005) return '0 m';
    const hasDec = Math.abs(n - Math.round(n)) >= 0.005;
    return `${n.toLocaleString('en-IN', { minimumFractionDigits: hasDec ? 1 : 0, maximumFractionDigits: 2 })} m`;
  }

  function fmtPct(v) {
    const n = Number(v);
    return Number.isFinite(n) ? `${n.toFixed(1)}%` : '0%';
  }

  function pad2(n) { return String(n).padStart(2, '0'); }

  function setLoading(on) {
    const bar = $('vi-loading-bar');
    if (bar) bar.classList.toggle('hidden', !on);
  }

  function buildQueryParams(overrides = {}) {
    const p = new URLSearchParams();
    const s = { ...state, ...overrides };
    p.set('viewMode', s.viewMode);
    p.set('group', s.group || 'ALL');
    p.set('machineType', s.machineType || 'ALL');
    p.set('stationGroup', s.stationGroup || 'ALL');
    p.set('checkerScope', s.checkerScope || 'ALL');
    p.set('statusFilter', s.statusFilter || 'ALL');
    p.set('division', s.division || 'ALL');
    p.set('yearId', s.yearId || 'ALL');
    p.set('inwType', s.inwType || 'ALL');
    p.set('vendor', s.vendor || 'ALL');
    p.set('checker', s.checker || 'ALL');
    p.set('defect', s.defect || 'ALL');
    p.set('buyer', s.buyer || 'ALL');
    p.set('merchandiser', s.merchandiser || 'ALL');
    p.set('dateBasis', s.dateBasis || 'chk');
    if (s.preset && s.preset !== 'custom') p.set('preset', s.preset);
    else {
      if (s.fromDate) p.set('fromDate', s.fromDate);
      if (s.toDate) p.set('toDate', s.toDate);
    }
    if (s.fromTime) p.set('fromTime', s.fromTime);
    if (s.toTime) p.set('toTime', s.toTime);
    if (s.chkHour !== '' && s.chkHour !== null && s.chkHour !== undefined) p.set('chkHour', String(s.chkHour));
    if (s.search) p.set('search', s.search);
    p.set('sortBy', s.sortBy || 'chk_desc');
    p.set('page', String(s.page || 1));
    p.set('limit', String(s.limit || 150));
    return p;
  }

  function syncDualScroll(topId, bodyId, innerId) {
    const top = $(topId), body = $(bodyId), inner = $(innerId);
    if (!top || !body || !inner) return;
    const updateWidth = () => {
      const w = body.scrollWidth;
      inner.style.width = `${w}px`;
      top.style.display = w > body.clientWidth + 4 ? 'block' : 'none';
    };
    if (!top.dataset.viBound) {
      top.dataset.viBound = '1';
      let lock = false;
      top.addEventListener('scroll', () => { if (lock) return; lock = true; body.scrollLeft = top.scrollLeft; lock = false; });
      body.addEventListener('scroll', () => { if (lock) return; lock = true; top.scrollLeft = body.scrollLeft; lock = false; });
      window.addEventListener('resize', updateWidth);
    }
    requestAnimationFrame(updateWidth);
  }

  function countActiveExtraFilters() {
    let n = 0;
    if (state.division !== 'ALL') n++;
    if (state.yearId !== 'ALL') n++;
    if (state.inwType !== 'ALL') n++;
    if (state.vendor !== 'ALL') n++;
    if (state.checker !== 'ALL') n++;
    if (state.defect !== 'ALL') n++;
    if (state.buyer !== 'ALL') n++;
    if (state.merchandiser !== 'ALL') n++;
    if (state.dateBasis !== 'chk') n++;
    return n;
  }

  function updateControlsUi() {
    document.querySelectorAll('[data-vi-preset]').forEach(b => b.classList.toggle('is-active', b.dataset.viPreset === state.preset));
    document.querySelectorAll('[data-vi-tab]').forEach(b => b.classList.toggle('is-active', b.dataset.viTab === state.viewMode));
    document.querySelectorAll('[data-vi-page]').forEach(b => b.classList.toggle('is-active', b.dataset.viPage === state.group));
    document.querySelectorAll('[data-vi-tchip]').forEach(b => b.classList.toggle('is-active', b.dataset.viTchip === state.timeChip));
    document.querySelectorAll('[data-vi-cscope]').forEach(b => b.classList.toggle('is-active', b.dataset.viCscope === state.checkerScope));
    document.querySelectorAll('[data-vi-cmode]').forEach(b => b.classList.toggle('is-active', b.dataset.viCmode === state.checkerView));

    // Toggle All-Page group cards vs Single-Page colored banner (like Inward/Outward pages)
    const isSinglePage = state.group !== 'ALL';
    $('vi-all-group-cards')?.classList.toggle('vi-hidden', isSinglePage);
    $('vi-page-banner')?.classList.toggle('vi-hidden', !isSinglePage);
    $('vi-vpill-grouped')?.classList.toggle('vi-hidden', isSinglePage);

    ['GREY', 'UNWASH', 'FINISHED'].forEach(g => $(`vi-gcard-${g}`)?.classList.toggle('is-active', state.group === g));
    ['TABLE', 'ROLL', 'UNASSIGNED'].forEach(m => $(`vi-mcard-${m}`)?.classList.toggle('is-active', state.machineType === m));

    const hasSplit = state.machineType !== 'ALL' || state.stationGroup !== 'ALL' || state.chkHour !== '';
    $('vi-btn-clear-focus')?.classList.toggle('vi-hidden', !hasSplit);

    const fc = countActiveExtraFilters();
    const fcEl = $('vi-filter-count');
    if (fcEl) { fcEl.textContent = String(fc); fcEl.classList.toggle('vi-hidden', fc === 0); }
    $('vi-btn-more-filters')?.classList.toggle('has-active', fc > 0 || state.filtersOpen);
  }

  function renderPageCountsAndBanner(gs) {
    if (!gs) return;
    ['ALL', 'GREY', 'UNWASH', 'FINISHED'].forEach(k => {
      const el = $(`vi-pc-${k}`);
      if (el) el.textContent = fmtNum(gs[k]?.lots || 0);
    });
    const banner = $('vi-page-banner');
    if (!banner || state.group === 'ALL') return;
    const s = gs[state.group] || {};
    const cls = state.group === 'GREY' ? 'vi-pb-grey' : state.group === 'UNWASH' ? 'vi-pb-unwash' : 'vi-pb-fin';
    const title = state.group === 'GREY' ? 'GREY CLOTH INSPECTION' : state.group === 'UNWASH' ? 'UNWASH CLOTH INSPECTION' : 'FINISHED CLOTH INSPECTION';
    banner.className = `vi-page-banner ${cls}`;
    banner.innerHTML = `
      <div>
        <div class="vi-pb-title">${title}</div>
        <div style="font-size:11px;opacity:.88;font-weight:600;margin-top:2px">${fmtNum(s.lots || 0)} lots • ${fmtNum(s.chkPcs || 0)} pcs • ${fmtNum(s.uniqueDesigns || 0)} designs</div>
      </div>
      <div class="vi-pb-chips">
        <span class="vi-pb-chip">Checked: ${fmtMtr(s.chkMtr || 0)}</span>
        <span class="vi-pb-chip">Table: ${fmtMtr(s.tableMtr || 0)}</span>
        <span class="vi-pb-chip">Roll MC: ${fmtMtr(s.rollMtr || 0)}</span>
        <span class="vi-pb-chip">OK: ${fmtMtr(s.okMtr || 0)} (${s.chkMtr > 0 ? fmtPct(s.passPct) : '—'})</span>
        <span class="vi-pb-chip">Rtn/Bit: ${fmtMtr(s.rejMtr || 0)}</span>
        <span class="vi-pb-chip">Lot Bal: ${fmtMtr(s.unchkMtr || 0)}</span>
      </div>`;
  }

  function renderStationGroupsBar(list, totalUnits) {
    const bar = $('vi-station-groups-bar');
    if (!bar) return;
    const arr = list || [];
    const pills = [
      `<button type="button" class="vi-sg-pill ${state.stationGroup === 'ALL' ? 'is-active' : ''}" onclick="VendorInsp.setStationGroup('ALL')">
        <span>All Stations</span><span class="vi-sg-cnt">${fmtNum(totalUnits || 0)}</span>
      </button>`
    ];
    arr.forEach(sg => {
      const act = state.stationGroup === sg.key ? 'is-active' : '';
      pills.push(`<button type="button" class="vi-sg-pill ${act}" onclick="VendorInsp.setStationGroup('${esc(sg.key)}')" title="${fmtNum(sg.pcs)} pcs • ${fmtMtr(sg.chkMtr)} • Pass ${fmtPct(sg.passPct)}">
        <span>${esc(sg.label)}</span><span class="vi-sg-cnt">${fmtNum(sg.units)}</span>
      </button>`);
    });
    bar.innerHTML = `<span class="vi-groups-lbl">GROUPS:</span>${pills.join('')}`;
  }

  function populateSelect(id, items, defaultLabel, currentVal, formatter) {
    const sel = $(id);
    if (!sel) return;
    const opts = [`<option value="ALL">${esc(defaultLabel)}</option>`];
    (items || []).forEach(it => {
      const val = typeof it === 'object' ? it.tag : it;
      opts.push(`<option value="${esc(val)}">${esc(formatter ? formatter(it) : val)}</option>`);
    });
    sel.innerHTML = opts.join('');
    sel.value = currentVal || 'ALL';
    if (sel.value !== (currentVal || 'ALL')) sel.value = 'ALL';
  }

  function renderFilterOptions(opts) {
    if (!opts) return;
    if (!state.optionsLoaded) {
      state.optionsLoaded = true;
      populateSelect('vi-div', opts.divisions, 'All Divisions', state.division);
      populateSelect('vi-year', opts.years, 'All Years', state.yearId);
      populateSelect('vi-inw-type', opts.inwTypes, 'All Types', state.inwType);
      populateSelect('vi-vendor', opts.vendors, 'All Vendors', state.vendor);
      populateSelect('vi-buyer', opts.buyers, 'All Buyers', state.buyer);
      populateSelect('vi-merch', opts.merchandisers, 'All Merchandisers', state.merchandiser);
      populateSelect('vi-defect', opts.defects, 'All Defects', state.defect, d => `${d.tag} (${d.count})`);
    }
    const chkList = (opts.periodCheckers && opts.periodCheckers.length) ? opts.periodCheckers : opts.checkers;
    populateSelect('vi-checker', chkList, 'All Checkers', state.checker);
  }

  function renderGroupCards(gs) {
    [{ key: 'GREY', prefix: 'grey' }, { key: 'UNWASH', prefix: 'unwash' }, { key: 'FINISHED', prefix: 'fin' }].forEach(({ key, prefix }) => {
      const s = (gs && gs[key]) || {};
      const lots = Number(s.lots) || 0;
      $(`gc-${prefix}-lots`).textContent = `${fmtNum(lots)} lot${lots === 1 ? '' : 's'} • ${fmtNum(s.chkPcs || 0)} pcs`;
      $(`gc-${prefix}-chk`).textContent = fmtMtr(s.chkMtr || 0);
      $(`gc-${prefix}-split`).textContent = `Table: ${fmtMtr(s.tableMtr || 0)}  •  Roll MC: ${fmtMtr(s.rollMtr || 0)}${s.unassignedMtr > 0.01 ? `  •  N/A: ${fmtMtr(s.unassignedMtr)}` : ''}`;
      $(`gc-${prefix}-ok`).textContent = fmtMtr(s.okMtr || 0);
      const pe = $(`gc-${prefix}-pass`);
      pe.textContent = s.chkMtr > 0 ? fmtPct(s.passPct || 0) : '—';
      pe.style.color = s.chkMtr > 0 ? (s.passPct >= 98 ? '#047857' : s.passPct >= 95 ? '#b45309' : '#be123c') : '#64748b';
      $(`gc-${prefix}-rej`).textContent = fmtMtr(s.rejMtr || 0);
      $(`gc-${prefix}-bal`).textContent = fmtMtr(s.unchkMtr || 0);
    });
  }

  function renderMachineCards(ms) {
    [{ key: 'TABLE', p: 'tbl' }, { key: 'ROLL', p: 'rol' }, { key: 'UNASSIGNED', p: 'una' }].forEach(({ key, p }) => {
      const m = (ms && ms[key]) || {};
      $(`mc-${p}-val`).textContent = fmtMtr(m.chkMtr || 0);
      $(`mc-${p}-sub`).textContent = `${fmtNum(m.pcs || 0)} pcs • ${fmtNum(m.lots || 0)} lots • Pass ${m.chkMtr > 0 ? fmtPct(m.passPct) : '—'}`;
      $(`mc-${p}-pct`).textContent = `${fmtPct(m.sharePct || 0)}`;
      $(`mc-${p}-meta`).textContent = m.machinesCount ? `${fmtNum(m.machinesCount)} unit${m.machinesCount === 1 ? '' : 's'} • ${fmtNum(m.checkersCount || 0)} chkrs` : `${fmtNum(m.checkersCount || 0)} chkrs`;
    });
  }

  function renderKpis(k) {
    if (!k) return;
    $('kpi-vi-chk').textContent = fmtMtr(k.totalChkMtr);
    $('kpi-vi-chk-sub').textContent = `${fmtNum(k.totalLots)} lots • ${fmtNum(k.totalChkPcs)} pcs • ${fmtNum(k.uniqueDesigns)} designs`;
    $('kpi-vi-ok').textContent = fmtMtr(k.totalOkMtr);
    $('kpi-vi-ok-sub').textContent = `${fmtPct(k.passPct)} pass • ${fmtNum(k.uniqueVendors)} vendors`;
    $('kpi-vi-rej').textContent = fmtMtr(k.totalRejMtr);
    $('kpi-vi-rej-sub').textContent = `Rtn: ${fmtMtr(k.totalRtnMtr)} • Bit: ${fmtMtr(k.totalBitMtr)} (${fmtPct(k.rejPct)})`;
    const net = Number(k.totalShortMtr || 0) - Number(k.totalExcessMtr || 0);
    $('kpi-vi-sh').textContent = `${net > 0 ? '+' : ''}${fmtMtr(net)}`;
    $('kpi-vi-sh-sub').textContent = `Short: ${fmtMtr(k.totalShortMtr)} • Ex: ${fmtMtr(k.totalExcessMtr)}`;
    $('kpi-vi-unchk').textContent = fmtMtr(k.totalUnchkMtr);
    $('kpi-vi-unchk-sub').textContent = `${fmtNum(k.partialLots)} partial • ${fmtNum(k.totalDefectPcs)} defect pcs`;
  }

  function renderStatusPills(pc, isPeriodMode) {
    const el = $('vi-status-pills');
    if (!el || !pc) return;
    const pills = [
      { id: 'ALL', lbl: 'All', cnt: pc.ALL, cls: '' },
      { id: 'HAS_RETURN', lbl: 'Return', cnt: pc.HAS_RETURN, cls: 'vi-pill-rose' },
      { id: 'HAS_BIT', lbl: 'Bit', cnt: pc.HAS_BIT, cls: 'vi-pill-amber' },
      { id: 'HAS_SHORT', lbl: 'Shortage', cnt: pc.HAS_SHORT, cls: '' },
      { id: 'HAS_EXCESS', lbl: 'Excess', cnt: pc.HAS_EXCESS, cls: 'vi-pill-green' },
      { id: 'HAS_DEFECT', lbl: 'Defects', cnt: pc.HAS_DEFECT, cls: 'vi-pill-rose' },
      { id: 'PARTIAL', lbl: 'Has Pending Bal', cnt: pc.PARTIAL, cls: 'vi-pill-amber' },
      { id: 'UNCHECKED', lbl: isPeriodMode ? 'Inw Unchecked' : 'Unchecked', cnt: pc.UNCHECKED, cls: 'vi-pill-rose' },
      { id: 'IN_STOCK', lbl: 'In Stock', cnt: pc.IN_STOCK, cls: '' },
      { id: 'DELIVERED', lbl: 'Delivered', cnt: pc.DELIVERED, cls: 'vi-pill-green' }
    ];
    el.innerHTML = pills.map(p => `<button type="button" class="vi-pill ${p.cls} ${state.statusFilter === p.id ? 'is-active' : ''}" onclick="VendorInsp.setStatus('${p.id}')">${esc(p.lbl)} <span style="opacity:.78;font-weight:800">(${fmtNum(p.cnt)})</span></button>`).join('');
  }

  function groupBadge(grp) {
    const m = GROUP_STYLE[grp] || GROUP_STYLE.GREY;
    return `<span class="vi-badge ${m.badge}">${esc(m.label)}</span>`;
  }

  function machBadge(mt) {
    const m = MACH_STYLE[mt] || MACH_STYLE.UNASSIGNED;
    return `<span class="vi-badge ${m.badge}">${esc(m.label)}</span>`;
  }

  function statusBadge(r) {
    if (r.statusCode === 'CHECKED') return '<span class="vi-badge vi-b-ok">Checked</span>';
    if (r.statusCode === 'PARTIAL') return '<span class="vi-badge vi-b-part">Partial</span>';
    return '<span class="vi-badge vi-b-pend">Unchecked</span>';
  }

  function renderCharts(data) {
    if (!state.chartsVisible || typeof Chart === 'undefined') return;
    const gs = data.groupSummary || {};
    const grpKeys = ['GREY', 'UNWASH', 'FINISHED'];
    const ctxG = $('vi-chart-groups');
    if (ctxG) {
      if (state.charts.groups) state.charts.groups.destroy();
      state.charts.groups = new Chart(ctxG.getContext('2d'), {
        type: 'doughnut',
        data: {
          labels: ['Grey', 'Unwash', 'Finished'],
          datasets: [{ data: grpKeys.map(k => Number(gs[k]?.chkMtr || 0)), backgroundColor: ['#475569', '#d97706', '#059669'], borderWidth: 2, borderColor: '#fff' }]
        },
        options: {
          responsive: true, maintainAspectRatio: false, cutout: '58%',
          onClick: (_e, els) => { if (els?.length) VendorInsp.toggleGroup(grpKeys[els[0].index]); },
          plugins: { legend: { position: 'bottom', labels: { font: { size: 11, weight: 'bold' } } }, tooltip: { callbacks: { label: c => `${c.label}: ${fmtMtr(c.raw)}` } } }
        }
      });
    }
    const tv = (data.charts && data.charts.topVendors) || [];
    const ctxV = $('vi-chart-vendors');
    if (ctxV) {
      if (state.charts.vendors) state.charts.vendors.destroy();
      state.charts.vendors = new Chart(ctxV.getContext('2d'), {
        type: 'bar',
        data: {
          labels: tv.map(v => v.label.length > 22 ? `${v.label.slice(0, 20)}…` : v.label),
          datasets: [
            { label: 'Table Mtr', data: tv.map(v => v.tableMtr || 0), backgroundColor: '#0284c7', borderRadius: 4 },
            { label: 'Roll MC Mtr', data: tv.map(v => v.rollMtr || 0), backgroundColor: '#7c3aed', borderRadius: 4 },
            { label: 'Not Assigned', data: tv.map(v => v.unassignedMtr || 0), backgroundColor: '#94a3b8', borderRadius: 4 }
          ]
        },
        options: {
          responsive: true, maintainAspectRatio: false, indexAxis: 'y',
          onClick: (_e, els) => {
            if (els?.length && tv[els[0].index]) {
              const name = tv[els[0].index].key;
              state.vendor = state.vendor === name ? 'ALL' : name;
              if ($('vi-vendor')) $('vi-vendor').value = state.vendor;
              loadReport(1);
            }
          },
          scales: { x: { stacked: true, ticks: { font: { size: 10 } } }, y: { stacked: true, ticks: { font: { size: 10, weight: 'bold' } } } },
          plugins: { legend: { position: 'bottom', labels: { font: { size: 10, weight: 'bold' } } }, tooltip: { callbacks: { label: c => `${c.dataset.label}: ${fmtMtr(c.raw)}` } } }
        }
      });
    }
  }

  function lotRowHtml(r, showGroupCol) {
    const passColor = r.chkMtr > 0 ? (r.passPct >= 98 ? '#047857' : r.passPct >= 95 ? '#b45309' : '#be123c') : '#64748b';
    const tags = (r.defectTags || []).slice(0, 2).map(t => `<span class="vi-tag">${esc(t)}</span>`).join('');
    const more = (r.defectTags || []).length > 2 ? `<span class="text-[10px] font-bold text-slate-500">+${r.defectTags.length - 2}</span>` : '';
    const firstChecker = (r.checkerList && r.checkerList[0]) || r.checkerName;
    return `<tr>
      ${showGroupCol ? `<td>${groupBadge(r.group)}</td>` : ''}
      <td>${machBadge(r.machineType)}</td>
      <td class="whitespace-nowrap text-slate-600 font-semibold">${esc(r.lastChkDate || r.inwDate || '—')}${r.timeSpan ? `<div class="text-[9.5px] text-slate-400 font-bold">${esc(r.timeSpan)}</div>` : ''}</td>
      <td class="whitespace-nowrap">
        <button type="button" class="vi-btn-link" onclick="VendorInsp.openModal('${esc(r.lotNo)}','${esc(r.designNo)}','${esc(r.src)}','${esc(r.group)}')">${esc(r.lotNo || '—')}</button>
        <span class="vi-badge vi-b-div ml-1">${esc(r.orgSh)}</span>
      </td>
      <td class="whitespace-nowrap font-bold text-slate-800">${esc(r.designNo || '—')}</td>
      <td><span class="vi-trunc font-semibold text-slate-800" title="${esc(r.vendorName)}">${esc(r.vendorName)}</span></td>
      <td><span class="vi-trunc text-slate-600" style="max-width:150px" title="${esc(r.tableNo || '—')}">${esc(r.tableNo || '—')}</span></td>
      <td>${firstChecker && firstChecker !== 'Unassigned'
        ? `<button type="button" class="vi-btn-link" style="color:#4f46e5" onclick="VendorInsp.openCheckerModal('${esc(firstChecker)}')" title="View ${esc(firstChecker)} hour-by-hour"><span class="vi-trunc" style="max-width:130px">${esc(r.checkerName || '—')}</span></button>`
        : `<span class="text-slate-400">—</span>`}</td>
      <td class="vi-num font-semibold text-slate-700">${fmtNum(r.chkPcs)}</td>
      <td class="vi-num font-bold text-slate-900">${fmtMtr(r.chkMtr)}</td>
      <td class="vi-num font-bold" style="color:#047857">${fmtMtr(r.okMtr)}</td>
      <td class="vi-num font-extrabold" style="color:${passColor}">${r.chkMtr > 0 ? fmtPct(r.passPct) : '—'}</td>
      <td class="vi-num" style="color:${r.rtnMtr > 0.01 ? '#be123c' : '#94a3b8'}">${r.rtnMtr > 0.01 ? fmtMtr(r.rtnMtr) : '—'}</td>
      <td class="vi-num" style="color:${r.bitMtr > 0.01 ? '#b45309' : '#94a3b8'}">${r.bitMtr > 0.01 ? fmtMtr(r.bitMtr) : '—'}</td>
      <td class="vi-num" style="color:${r.unchkMtr > 2 ? '#b45309' : '#94a3b8'}">${r.unchkMtr > 2 ? fmtMtr(r.unchkMtr) : '—'}</td>
      <td>${tags}${more || (tags ? '' : '<span class="text-slate-300">—</span>')}</td>
      <td class="vi-center">${statusBadge(r)}</td>
    </tr>`;
  }

  function hideAllViewContainers() {
    ['vi-grouped-container', 'vi-hourly-container', 'vi-machines-container', 'vi-flat-container'].forEach(id => $(id)?.classList.add('vi-hidden'));
  }

  function renderGroupedView(data) {
    hideAllViewContainers();
    const host = $('vi-grouped-container');
    host.classList.remove('vi-hidden');
    const sections = data.groupedSections || [];
    const totalLots = sections.reduce((acc, s) => acc + s.totalRows, 0);
    if (totalLots === 0) {
      host.innerHTML = `<div class="vi-card vi-empty">
        <div class="text-base font-black text-slate-700 mb-1">No inspection records for ${esc(data.periodLabel)}${data.timeLabel ? ` (${esc(data.timeLabel)})` : ''}</div>
        <div class="text-xs font-semibold text-slate-500 mb-4">Switch date/time range or reset active filters.</div>
        <div class="flex flex-wrap items-center justify-center gap-2">
          <button type="button" class="vi-preset-btn is-active" onclick="VendorInsp.setTimeWindow('','','full')">Full Day</button>
          <button type="button" class="vi-btn-csv" onclick="VendorInsp.setPreset('yesterday')">Yesterday</button>
          <button type="button" class="vi-btn-csv" onclick="VendorInsp.resetFilters()">Reset All</button>
        </div>
      </div>`;
      return;
    }

    host.innerHTML = sections.map(sec => {
      const m = GROUP_STYLE[sec.key] || GROUP_STYLE.GREY;
      const sum = sec.summary || {};
      const collapsed = Boolean(state.collapsedGroups[sec.key]);
      const bodyHtml = sec.rows.length === 0
        ? `<div class="p-4 text-center text-xs font-semibold text-slate-400">No ${esc(sec.label)} entries for this selection.</div>`
        : `<div id="vi-gt-${sec.key}" class="vi-scroll-top"><div id="vi-gti-${sec.key}" class="vi-scroll-top-inner"></div></div>
           <div id="vi-gb-${sec.key}" class="vi-scroll-body">
             <table class="vi-table">
               <thead><tr>
                 <th>Type</th><th>Date / Time</th><th>Lot No</th><th>Design No</th><th>Vendor / Mill</th>
                 <th>Table / Roll MC</th><th>Checker</th><th class="vi-num">Pcs</th><th class="vi-num">Checked</th>
                 <th class="vi-num">OK Mtr</th><th class="vi-num">Pass %</th><th class="vi-num">Return</th>
                 <th class="vi-num">Bit</th><th class="vi-num">Lot Bal</th><th>Defects</th><th class="vi-center">Status</th>
               </tr></thead>
               <tbody>${sec.rows.map(r => lotRowHtml(r, false)).join('')}</tbody>
               <tfoot><tr>
                 <td colspan="7">${esc(sec.label.toUpperCase())} TOTAL (${fmtNum(sec.totalRows)} lots) • Table: ${fmtMtr(sum.tableMtr)} • Roll MC: ${fmtMtr(sum.rollMtr)}</td>
                 <td class="vi-num">${fmtNum(sum.chkPcs)}</td>
                 <td class="vi-num">${fmtMtr(sum.chkMtr)}</td>
                 <td class="vi-num" style="color:#047857">${fmtMtr(sum.okMtr)}</td>
                 <td class="vi-num">${sum.chkMtr > 0 ? fmtPct(sum.passPct) : '—'}</td>
                 <td class="vi-num" style="color:#be123c">${fmtMtr(sum.rtnMtr)}</td>
                 <td class="vi-num" style="color:#b45309">${fmtMtr(sum.bitMtr)}</td>
                 <td class="vi-num" style="color:#b45309">${fmtMtr(sum.unchkMtr)}</td>
                 <td colspan="2"></td>
               </tr></tfoot>
             </table>
           </div>`;
      return `<div class="vi-sec-box">
        <div class="vi-sec-hdr ${m.hdr}" onclick="VendorInsp.toggleSection('${sec.key}')">
          <div class="vi-sec-title"><span>${collapsed ? '▸' : '▾'}</span> ${esc(sec.label.toUpperCase())} <span class="vi-sec-chip">${fmtNum(sec.totalRows)} lots • ${fmtNum(sum.chkPcs)} pcs</span></div>
          <div class="vi-sec-chips">
            <span class="vi-sec-chip">Table: ${fmtMtr(sum.tableMtr)}</span>
            <span class="vi-sec-chip">Roll MC: ${fmtMtr(sum.rollMtr)}</span>
            <span class="vi-sec-chip">OK: ${fmtMtr(sum.okMtr)} (${sum.chkMtr > 0 ? fmtPct(sum.passPct) : '—'})</span>
            <span class="vi-sec-chip">Rtn/Bit: ${fmtMtr(sum.rejMtr)}</span>
          </div>
        </div>
        <div class="${collapsed ? 'vi-hidden' : ''}">${bodyHtml}</div>
      </div>`;
    }).join('');

    sections.forEach(sec => {
      if (!state.collapsedGroups[sec.key] && sec.rows.length > 0) syncDualScroll(`vi-gt-${sec.key}`, `vi-gb-${sec.key}`, `vi-gti-${sec.key}`);
    });
  }

  function renderHourlyView(data) {
    hideAllViewContainers();
    const host = $('vi-hourly-container');
    host.classList.remove('vi-hidden');

    if (!data.hasHourlySupport) {
      host.innerHTML = `<div class="vi-card vi-empty">
        <div class="text-sm font-black text-slate-700 mb-1">Hourly breakdown is available for ranges up to 62 days</div>
        <div class="text-xs font-semibold text-slate-500 mb-3">Choose Today, Yesterday, 7 Days, or This Month to view exact hour-by-hour inspection output.</div>
        <div class="flex justify-center gap-2">
          <button type="button" class="vi-preset-btn is-active" onclick="VendorInsp.setPreset('today')">Today</button>
          <button type="button" class="vi-btn-csv" onclick="VendorInsp.setPreset('month')">This Month</button>
        </div>
      </div>`;
      return;
    }

    const hrs = data.hourlyBreakdown || [];
    if (!hrs.length) {
      host.innerHTML = `<div class="vi-card vi-empty">No hourly activity found for ${esc(data.periodLabel)}${data.timeLabel ? ` (${esc(data.timeLabel)})` : ''}.</div>`;
      return;
    }

    let tot = { pcs: 0, chk: 0, ok: 0, rtn: 0, bit: 0, tbl: 0, rol: 0, una: 0, g: 0, u: 0, f: 0 };
    hrs.forEach(h => {
      tot.pcs += h.pcs; tot.chk += h.chkMtr; tot.ok += h.okMtr; tot.rtn += h.rtnMtr; tot.bit += h.bitMtr;
      tot.tbl += h.tableMtr; tot.rol += h.rollMtr; tot.una += h.unassignedMtr;
      tot.g += h.greyMtr; tot.u += h.unwashMtr; tot.f += h.finishedMtr;
    });
    const peak = [...hrs].sort((a, b) => b.chkMtr - a.chkMtr)[0];

    host.innerHTML = `
      <div class="vi-card">
        <div class="flex flex-wrap items-center justify-between gap-2 mb-2">
          <div>
            <h2 class="text-xs font-black uppercase tracking-wide text-slate-800">Hour-by-Hour Output (Table vs Roll Machine vs Not Assigned)</h2>
            <p class="text-[11px] font-semibold text-slate-500">Peak Hour: <strong class="text-sky-700">${esc(peak.label)}</strong> (${fmtMtr(peak.chkMtr)} • ${fmtNum(peak.checkersCount)} checkers) • Click any bar or row to filter to that hour</p>
          </div>
          ${state.chkHour !== '' ? `<button type="button" class="vi-btn-csv" onclick="VendorInsp.selectHour('')">Show All Hours</button>` : ''}
        </div>
        <div class="vi-chart-box" style="height:260px"><canvas id="vi-chart-hourly"></canvas></div>
      </div>

      <div class="vi-card" style="padding:0; overflow:hidden">
        <div id="vi-ht" class="vi-scroll-top"><div id="vi-hti" class="vi-scroll-top-inner"></div></div>
        <div id="vi-hb" class="vi-scroll-body">
          <table class="vi-table">
            <thead><tr>
              <th>Hour Slot</th><th class="vi-num">Lots</th><th class="vi-num">Checkers</th><th class="vi-num">Units</th>
              <th class="vi-num">Pcs</th><th class="vi-num">Total Mtr</th>
              <th class="vi-num" style="color:#0369a1">Table Mtr</th>
              <th class="vi-num" style="color:#6d28d9">Roll MC Mtr</th>
              <th class="vi-num">Not Assigned</th>
              <th class="vi-num">Grey</th><th class="vi-num" style="color:#b45309">Unwash</th><th class="vi-num" style="color:#047857">Finished</th>
              <th class="vi-num">OK Mtr</th><th class="vi-num">Pass %</th><th class="vi-num">Rtn + Bit</th>
            </tr></thead>
            <tbody>
              ${hrs.map(h => `<tr class="${String(state.chkHour) === String(h.hour) ? 'is-hr-selected' : ''}" style="cursor:pointer" onclick="VendorInsp.selectHour(${h.hour})">
                <td class="whitespace-nowrap font-black text-slate-800">${esc(h.label)}</td>
                <td class="vi-num">${fmtNum(h.lotsCount)}</td>
                <td class="vi-num font-bold text-indigo-700">${fmtNum(h.checkersCount)}</td>
                <td class="vi-num">${fmtNum(h.tablesCount)}</td>
                <td class="vi-num font-semibold">${fmtNum(h.pcs)}</td>
                <td class="vi-num font-black text-slate-900">${fmtMtr(h.chkMtr)}</td>
                <td class="vi-num font-bold" style="color:#0369a1">${h.tableMtr > 0.01 ? fmtMtr(h.tableMtr) : '—'}</td>
                <td class="vi-num font-bold" style="color:#6d28d9">${h.rollMtr > 0.01 ? fmtMtr(h.rollMtr) : '—'}</td>
                <td class="vi-num text-slate-500">${h.unassignedMtr > 0.01 ? fmtMtr(h.unassignedMtr) : '—'}</td>
                <td class="vi-num">${h.greyMtr > 0.01 ? fmtMtr(h.greyMtr) : '—'}</td>
                <td class="vi-num" style="color:#b45309">${h.unwashMtr > 0.01 ? fmtMtr(h.unwashMtr) : '—'}</td>
                <td class="vi-num" style="color:#047857">${h.finishedMtr > 0.01 ? fmtMtr(h.finishedMtr) : '—'}</td>
                <td class="vi-num font-bold" style="color:#047857">${fmtMtr(h.okMtr)}</td>
                <td class="vi-num font-extrabold" style="color:${h.passPct >= 98 ? '#047857' : h.passPct >= 95 ? '#b45309' : '#be123c'}">${fmtPct(h.passPct)}</td>
                <td class="vi-num" style="color:${h.rejMtr > 0.01 ? '#be123c' : '#94a3b8'}">${h.rejMtr > 0.01 ? fmtMtr(h.rejMtr) : '—'}</td>
              </tr>`).join('')}
            </tbody>
            <tfoot><tr>
              <td colspan="4">TOTAL (${hrs.length} active hrs)</td>
              <td class="vi-num">${fmtNum(tot.pcs)}</td>
              <td class="vi-num">${fmtMtr(tot.chk)}</td>
              <td class="vi-num" style="color:#0369a1">${fmtMtr(tot.tbl)}</td>
              <td class="vi-num" style="color:#6d28d9">${fmtMtr(tot.rol)}</td>
              <td class="vi-num">${fmtMtr(tot.una)}</td>
              <td class="vi-num">${fmtMtr(tot.g)}</td>
              <td class="vi-num" style="color:#b45309">${fmtMtr(tot.u)}</td>
              <td class="vi-num" style="color:#047857">${fmtMtr(tot.f)}</td>
              <td class="vi-num" style="color:#047857">${fmtMtr(tot.ok)}</td>
              <td class="vi-num">${tot.chk > 0 ? fmtPct((tot.ok / tot.chk) * 100) : '—'}</td>
              <td class="vi-num" style="color:#be123c">${fmtMtr(tot.rtn + tot.bit)}</td>
            </tr></tfoot>
          </table>
        </div>
      </div>`;

    syncDualScroll('vi-ht', 'vi-hb', 'vi-hti');

    if (typeof Chart !== 'undefined') {
      const ctx = $('vi-chart-hourly');
      if (ctx) {
        if (state.charts.hourly) state.charts.hourly.destroy();
        state.charts.hourly = new Chart(ctx.getContext('2d'), {
          type: 'bar',
          data: {
            labels: hrs.map(h => `${pad2(h.hour)}:00`),
            datasets: [
              { label: 'Table Mtr', data: hrs.map(h => h.tableMtr), backgroundColor: '#0284c7', borderRadius: 4 },
              { label: 'Roll Machine Mtr', data: hrs.map(h => h.rollMtr), backgroundColor: '#7c3aed', borderRadius: 4 },
              { label: 'Not Assigned', data: hrs.map(h => h.unassignedMtr), backgroundColor: '#94a3b8', borderRadius: 4 }
            ]
          },
          options: {
            responsive: true, maintainAspectRatio: false,
            onClick: (_e, els) => { if (els?.length && hrs[els[0].index]) VendorInsp.selectHour(hrs[els[0].index].hour); },
            scales: {
              x: { stacked: true, ticks: { font: { size: 11, weight: 'bold' } }, grid: { display: false } },
              y: { stacked: true, ticks: { font: { size: 10 } }, grid: { color: '#f1f5f9' } }
            },
            plugins: {
              legend: { position: 'bottom', labels: { font: { size: 11, weight: 'bold' } } },
              tooltip: { callbacks: { label: c => `${c.dataset.label}: ${fmtMtr(c.raw)}` } }
            }
          }
        });
      }
    }
  }

  function renderMachinesView(data) {
    hideAllViewContainers();
    const host = $('vi-machines-container');
    host.classList.remove('vi-hidden');
    const all = data.rows || [];
    const tables = all.filter(m => m.machineType === 'TABLE');
    const rolls = all.filter(m => m.machineType === 'ROLL');
    const unas = all.filter(m => m.machineType === 'UNASSIGNED');

    const renderBlock = (title, hdrCls, list) => {
      let totPcs = 0, totM = 0, totOk = 0, totRej = 0;
      list.forEach(m => { totPcs += m.chkPcs; totM += m.chkMtr; totOk += m.okMtr; totRej += m.rejMtr; });
      return `<div class="vi-sec-box">
        <div class="vi-sec-hdr ${hdrCls}" style="cursor:default">
          <div class="vi-sec-title">${esc(title)} <span class="vi-sec-chip">${fmtNum(list.length)} units</span></div>
          <div class="vi-sec-chips">
            <span class="vi-sec-chip">${fmtNum(totPcs)} pcs</span>
            <span class="vi-sec-chip">${fmtMtr(totM)}</span>
          </div>
        </div>
        <div class="vi-scroll-body">
          <table class="vi-table">
            <thead><tr>
              <th>Machine / Table</th><th>Group</th><th class="vi-num">Chkrs</th><th class="vi-num">Hrs</th>
              <th class="vi-num">Pcs</th><th class="vi-num">Checked</th><th class="vi-num">Mtr/Hr</th>
              <th class="vi-num">OK</th><th class="vi-num">Pass %</th><th class="vi-num">Rtn+Bit</th>
            </tr></thead>
            <tbody>
              ${list.length ? list.map(m => `<tr>
                <td><button type="button" class="vi-btn-link" onclick="VendorInsp.searchMachine('${esc(m.label)}')">${esc(m.label)}</button>
                  <div class="text-[9.5px] text-slate-400 font-semibold">${esc(m.firstTime || '')}${m.lastTime && m.lastTime !== m.firstTime ? ` – ${esc(m.lastTime)}` : ''}</div></td>
                <td>${(m.groups || []).map(groupBadge).join(' ')}</td>
                <td class="vi-num">${fmtNum(m.checkersCount)}</td>
                <td class="vi-num">${fmtNum(m.activeHours)}</td>
                <td class="vi-num">${fmtNum(m.chkPcs)}</td>
                <td class="vi-num font-black text-slate-900">${fmtMtr(m.chkMtr)}</td>
                <td class="vi-num font-semibold text-sky-700">${m.avgMtrPerHr ? fmtNum(m.avgMtrPerHr, 0) : '—'}</td>
                <td class="vi-num font-bold" style="color:#047857">${fmtMtr(m.okMtr)}</td>
                <td class="vi-num font-extrabold" style="color:${m.passPct >= 98 ? '#047857' : m.passPct >= 95 ? '#b45309' : '#be123c'}">${m.chkMtr > 0 ? fmtPct(m.passPct) : '—'}</td>
                <td class="vi-num" style="color:${m.rejMtr > 0.01 ? '#be123c' : '#94a3b8'}">${m.rejMtr > 0.01 ? fmtMtr(m.rejMtr) : '—'}</td>
              </tr>`).join('') : `<tr><td colspan="10" class="vi-empty">No entries in this category.</td></tr>`}
            </tbody>
            <tfoot><tr>
              <td colspan="4">TOTAL</td>
              <td class="vi-num">${fmtNum(totPcs)}</td>
              <td class="vi-num">${fmtMtr(totM)}</td>
              <td></td>
              <td class="vi-num" style="color:#047857">${fmtMtr(totOk)}</td>
              <td class="vi-num">${totM > 0 ? fmtPct((totOk / totM) * 100) : '—'}</td>
              <td class="vi-num" style="color:#be123c">${fmtMtr(totRej)}</td>
            </tr></tfoot>
          </table>
        </div>
      </div>`;
    };

    host.innerHTML = `<div class="vi-two-col">
      ${renderBlock('TABLE CHECKING', 'vi-sec-tbl', tables)}
      ${renderBlock('ROLL MACHINES', 'vi-sec-rol', rolls)}
    </div>${unas.length ? renderBlock('NOT ASSIGNED (NO TABLE / ROLL MC TAG)', 'vi-sec-grey', unas) : ''}`;
  }

  function renderFlatView(data) {
    hideAllViewContainers();
    $('vi-flat-container').classList.remove('vi-hidden');
    $('vi-checker-mode-wrap').classList.toggle('vi-hidden', state.viewMode !== 'checker');

    const titles = {
      lots: 'All Inspection Lots', checker: 'Checker-Wise Output',
      design: 'Design-Wise Summary', vendor: 'Vendor / Mill Summary', defect: 'Defect Analysis'
    };
    $('vi-table-title').textContent = titles[state.viewMode] || 'Inspection Data';
    $('vi-table-meta').textContent = `${fmtNum(data.totalMatched)} records • ${data.periodLabel}${data.timeLabel ? ` • ${data.timeLabel}` : ''}`;
    $('vi-page-info').textContent = `Page ${data.page} / ${data.totalPages}`;
    $('vi-prev-btn').disabled = data.page <= 1;
    $('vi-next-btn').disabled = data.page >= data.totalPages;

    const thead = $('vi-thead'), tbody = $('vi-tbody'), tfoot = $('vi-tfoot');
    tfoot.innerHTML = '';
    const rows = data.rows || [];

    if (state.viewMode === 'lots') {
      thead.innerHTML = `<tr>
        <th>Group</th><th>Type</th><th>Date / Time</th><th>Lot No</th><th>Design No</th><th>Vendor / Mill</th>
        <th>Table / Roll MC</th><th>Checker</th><th class="vi-num">Pcs</th><th class="vi-num">Checked</th>
        <th class="vi-num">OK Mtr</th><th class="vi-num">Pass %</th><th class="vi-num">Return</th>
        <th class="vi-num">Bit</th><th class="vi-num">Lot Bal</th><th>Defects</th><th class="vi-center">Status</th>
      </tr>`;
      tbody.innerHTML = rows.length ? rows.map(r => lotRowHtml(r, true)).join('') : '<tr><td colspan="17" class="vi-empty">No matching lots found.</td></tr>';
    } else if (state.viewMode === 'checker') {
      if (state.checkerView === 'matrix' && data.hasHourlySupport) {
        const hrs = data.activeHoursList || [];
        thead.innerHTML = `<tr>
          <th>Checker</th><th>Scope</th><th>Type</th>
          ${hrs.map(h => `<th class="vi-num">${pad2(h)}:00</th>`).join('')}
          <th class="vi-num">Total Mtr</th><th class="vi-num">Pcs</th><th class="vi-num">Pass %</th>
        </tr>`;
        tbody.innerHTML = rows.length ? rows.map(c => {
          const hm = c.hourlyMap || {};
          return `<tr>
            <td><button type="button" class="vi-btn-link" onclick="VendorInsp.openCheckerModal('${esc(c.key)}')"><span class="vi-trunc" title="${esc(c.label)}">${esc(c.label)}</span></button></td>
            <td><span class="vi-badge ${c.isDirect ? 'vi-b-violet' : 'vi-b-info'}">${c.isDirect ? 'Direct' : 'In-House'}</span></td>
            <td>${(c.machineTypes || []).map(machBadge).join(' ')}</td>
            ${hrs.map(h => {
              const cell = hm[String(h)];
              if (!cell || cell.chkMtr <= 0.01) return `<td class="vi-num text-slate-300">—</td>`;
              const cls = cell.chkMtr >= 800 ? 'vi-mx-hi' : 'vi-mx-hit';
              return `<td class="vi-num ${cls}" title="${fmtNum(cell.pcs)} pcs • ${fmtMtr(cell.chkMtr)}">${fmtNum(cell.chkMtr, 0)}</td>`;
            }).join('')}
            <td class="vi-num font-black text-slate-900">${fmtMtr(c.chkMtr)}</td>
            <td class="vi-num">${fmtNum(c.chkPcs)}</td>
            <td class="vi-num font-bold" style="color:${c.passPct >= 98 ? '#047857' : c.passPct >= 95 ? '#b45309' : '#be123c'}">${fmtPct(c.passPct)}</td>
          </tr>`;
        }).join('') : `<tr><td colspan="${6 + hrs.length}" class="vi-empty">No checker records found.</td></tr>`;
      } else {
        thead.innerHTML = `<tr>
          <th>Checker (Click for Hourly)</th><th>Scope</th><th>Group(s)</th><th>Unit(s)</th>
          <th>Time Span</th><th class="vi-num">Hrs</th><th class="vi-num">Lots</th><th class="vi-num">Pcs</th>
          <th class="vi-num">Checked Mtr</th><th class="vi-num">Avg Mtr/Hr</th>
          <th class="vi-num" style="color:#0369a1">Table Mtr</th><th class="vi-num" style="color:#6d28d9">Roll MC Mtr</th>
          <th class="vi-num">OK Mtr</th><th class="vi-num">Pass %</th><th class="vi-num">Rtn + Bit</th>
        </tr>`;
        let totPcs = 0, totM = 0, totTbl = 0, totRol = 0, totOk = 0, totRej = 0;
        rows.forEach(c => { totPcs += c.chkPcs; totM += c.chkMtr; totTbl += c.tableMtr || 0; totRol += c.rollMtr || 0; totOk += c.okMtr; totRej += c.rejMtr; });
        tbody.innerHTML = rows.length ? rows.map(c => `<tr>
          <td><button type="button" class="vi-btn-link" onclick="VendorInsp.openCheckerModal('${esc(c.key)}')"><span class="vi-trunc" title="${esc(c.label)}">${esc(c.label)}</span></button>
            ${(c.tables || []).length ? `<div class="text-[9.5px] text-slate-400 font-semibold vi-trunc" style="max-width:190px" title="${esc(c.tables.join(', '))}">${esc(c.tables.join(', '))}</div>` : ''}</td>
          <td><span class="vi-badge ${c.isDirect ? 'vi-b-violet' : 'vi-b-info'}">${c.isDirect ? 'Direct' : 'In-House'}</span></td>
          <td>${(c.groups || []).map(groupBadge).join(' ')}</td>
          <td>${(c.machineTypes || []).map(machBadge).join(' ')}</td>
          <td class="whitespace-nowrap text-[11px] font-semibold text-slate-600">${c.firstTime && c.firstTime !== '-' ? `${esc(c.firstTime)} – ${esc(c.lastTime)}` : '—'}</td>
          <td class="vi-num font-semibold">${fmtNum(c.activeHours || 0)}</td>
          <td class="vi-num">${fmtNum(c.lots)}</td>
          <td class="vi-num font-semibold">${fmtNum(c.chkPcs)}</td>
          <td class="vi-num font-black text-slate-900">${fmtMtr(c.chkMtr)}</td>
          <td class="vi-num font-bold text-sky-700">${c.avgMtrPerHr ? `${fmtNum(c.avgMtrPerHr, 0)} m` : '—'}</td>
          <td class="vi-num font-bold" style="color:#0369a1">${c.tableMtr > 0.01 ? fmtMtr(c.tableMtr) : '—'}</td>
          <td class="vi-num font-bold" style="color:#6d28d9">${c.rollMtr > 0.01 ? fmtMtr(c.rollMtr) : '—'}</td>
          <td class="vi-num font-bold" style="color:#047857">${fmtMtr(c.okMtr)}</td>
          <td class="vi-num font-extrabold" style="color:${c.passPct >= 98 ? '#047857' : c.passPct >= 95 ? '#b45309' : '#be123c'}">${c.chkMtr > 0 ? fmtPct(c.passPct) : '—'}</td>
          <td class="vi-num" style="color:${c.rejMtr > 0.01 ? '#be123c' : '#94a3b8'}">${c.rejMtr > 0.01 ? fmtMtr(c.rejMtr) : '—'}</td>
        </tr>`).join('') : '<tr><td colspan="15" class="vi-empty">No checker records found.</td></tr>';
        if (rows.length) {
          tfoot.innerHTML = `<tr><td colspan="7">PAGE TOTAL (${rows.length} checkers)</td>
            <td class="vi-num">${fmtNum(totPcs)}</td><td class="vi-num">${fmtMtr(totM)}</td><td></td>
            <td class="vi-num" style="color:#0369a1">${fmtMtr(totTbl)}</td><td class="vi-num" style="color:#6d28d9">${fmtMtr(totRol)}</td>
            <td class="vi-num" style="color:#047857">${fmtMtr(totOk)}</td>
            <td class="vi-num">${totM > 0 ? fmtPct((totOk / totM) * 100) : '—'}</td>
            <td class="vi-num" style="color:#be123c">${fmtMtr(totRej)}</td></tr>`;
        }
      }
    } else if (state.viewMode === 'defect') {
      thead.innerHTML = `<tr>
        <th>Defect / Damage</th><th>Group(s)</th><th class="vi-num">Lots</th><th class="vi-num">Defect Pcs</th>
        <th class="vi-num">Bad Mtr</th><th class="vi-num">Checked Mtr</th><th class="vi-num">Vendors</th><th class="vi-num">Designs</th>
      </tr>`;
      tbody.innerHTML = rows.length ? rows.map(d => `<tr>
        <td><button type="button" class="vi-btn-link" onclick="VendorInsp.filterByDefect('${esc(d.key)}')">${esc(d.label)}</button></td>
        <td>${(d.groups || []).map(groupBadge).join(' ')}</td>
        <td class="vi-num">${fmtNum(d.lots)}</td>
        <td class="vi-num font-bold" style="color:#be123c">${fmtNum(d.pcs)}</td>
        <td class="vi-num font-bold" style="color:#be123c">${fmtMtr(d.badMtr)}</td>
        <td class="vi-num">${fmtMtr(d.chkMtr)}</td>
        <td class="vi-num">${fmtNum(d.vendorCount)}</td>
        <td class="vi-num">${fmtNum(d.designCount)}</td>
      </tr>`).join('') : '<tr><td colspan="8" class="vi-empty">No defects recorded.</td></tr>';
    } else {
      const entityLbl = state.viewMode === 'design' ? 'Design No' : 'Vendor / Mill';
      thead.innerHTML = `<tr>
        <th>${entityLbl}</th><th>Group(s)</th><th class="vi-num">Lots</th><th class="vi-num">Designs</th>
        <th class="vi-num">Pcs</th><th class="vi-num">Checked Mtr</th>
        <th class="vi-num" style="color:#0369a1">Table</th><th class="vi-num" style="color:#6d28d9">Roll MC</th>
        <th class="vi-num">OK Mtr</th><th class="vi-num">Pass %</th><th class="vi-num">Return</th>
        <th class="vi-num">Bit</th><th class="vi-num">Lot Bal</th><th class="vi-center">Last Date</th>
      </tr>`;
      tbody.innerHTML = rows.length ? rows.map(g => {
        const clickFn = state.viewMode === 'vendor'
          ? `VendorInsp.filterByVendor('${esc(g.key)}')`
          : `VendorInsp.filterByDesign('${esc(g.key)}')`;
        return `<tr>
          <td><button type="button" class="vi-btn-link" onclick="${clickFn}"><span class="vi-trunc" title="${esc(g.label)}">${esc(g.label)}</span></button></td>
          <td>${(g.groups || [g.group]).filter(x => x && x !== 'MIXED').map(groupBadge).join(' ')}</td>
          <td class="vi-num font-bold">${fmtNum(g.lots)}</td>
          <td class="vi-num">${fmtNum(g.designCount)}</td>
          <td class="vi-num">${fmtNum(g.chkPcs)}</td>
          <td class="vi-num font-bold text-slate-900">${fmtMtr(g.chkMtr)}</td>
          <td class="vi-num font-semibold" style="color:#0369a1">${g.tableMtr > 0.01 ? fmtMtr(g.tableMtr) : '—'}</td>
          <td class="vi-num font-semibold" style="color:#6d28d9">${g.rollMtr > 0.01 ? fmtMtr(g.rollMtr) : '—'}</td>
          <td class="vi-num font-bold" style="color:#047857">${fmtMtr(g.okMtr)}</td>
          <td class="vi-num font-extrabold" style="color:${g.passPct >= 98 ? '#047857' : g.passPct >= 95 ? '#b45309' : '#be123c'}">${g.chkMtr > 0 ? fmtPct(g.passPct) : '—'}</td>
          <td class="vi-num" style="color:${g.rtnMtr > 0.01 ? '#be123c' : '#94a3b8'}">${g.rtnMtr > 0.01 ? fmtMtr(g.rtnMtr) : '—'}</td>
          <td class="vi-num" style="color:${g.bitMtr > 0.01 ? '#b45309' : '#94a3b8'}">${g.bitMtr > 0.01 ? fmtMtr(g.bitMtr) : '—'}</td>
          <td class="vi-num" style="color:${g.unchkMtr > 2 ? '#b45309' : '#94a3b8'}">${g.unchkMtr > 2 ? fmtMtr(g.unchkMtr) : '—'}</td>
          <td class="vi-center text-slate-500 font-semibold">${esc(g.lastDate)}</td>
        </tr>`;
      }).join('') : `<tr><td colspan="14" class="vi-empty">No records for this period.</td></tr>`;
    }
    syncDualScroll('vi-flat-scroll-top', 'vi-flat-scroll-body', 'vi-flat-scroll-top-inner');
  }

  async function loadReport(page = 1, forceRefresh = false) {
    state.page = page;
    updateControlsUi();
    if (state.abortCtrl) state.abortCtrl.abort();
    const ctrl = new AbortController();
    state.abortCtrl = ctrl;
    setLoading(true);
    try {
      const p = buildQueryParams();
      if (forceRefresh) p.set('refresh', '1');
      const res = await fetch(`/api/vendor-inspection?${p.toString()}`, { signal: ctrl.signal });
      const data = await res.json();
      if (!data.success) throw new Error(data.error || 'Failed to load inspection data');

      state.lastData = data;
      if ($('vi-from')) $('vi-from').value = data.fromDate || '';
      if ($('vi-to')) $('vi-to').value = data.toDate || '';
      $('vi-period-badge').textContent = `${data.periodLabel}${data.timeLabel ? ` • ${data.timeLabel}` : ''}`;
      const ta = $('vi-time-active');
      if (ta) {
        ta.textContent = data.timeLabel ? `Active Hour: ${data.timeLabel} ×` : '';
        ta.classList.toggle('vi-hidden', !data.timeLabel);
        ta.style.cursor = 'pointer';
        ta.onclick = () => { state.chkHour = ''; state.fromTime = ''; state.toTime = ''; state.timeChip = 'full'; if ($('vi-from-time')) $('vi-from-time').value = ''; if ($('vi-to-time')) $('vi-to-time').value = ''; loadReport(1); };
      }
      $('vi-perf-pill').textContent = `${fmtNum(data.totalMatched)} rows • ${data.queryTimeMs} ms`;
      $('vi-footer-meta').textContent = `Cloth Inspection Report • ${data.periodLabel} • Strict Read-Only`;

      renderFilterOptions(data.filterOptions);
      renderPageCountsAndBanner(data.groupSummary);
      renderGroupCards(data.groupSummary);
      renderStationGroupsBar(data.stationSummary, data.totalStationUnits);
      renderMachineCards(data.machineSummary);
      renderKpis(data.kpis);
      renderStatusPills(data.pillCounts, data.isPeriodMode);
      renderCharts(data);

      const hint = $('vi-view-hint');
      if (hint) {
        const sgLabel = state.stationGroup !== 'ALL' ? (data.stationSummary || []).find(x => x.key === state.stationGroup)?.label || '' : '';
        hint.textContent = sgLabel ? `Filtered Station Group: ${sgLabel}` : '';
      }

      if (state.viewMode === 'grouped') renderGroupedView(data);
      else if (state.viewMode === 'hourly') renderHourlyView(data);
      else if (state.viewMode === 'machines') renderMachinesView(data);
      else renderFlatView(data);
    } catch (err) {
      if (err.name === 'AbortError') return;
      console.error('Inspection load error:', err);
      hideAllViewContainers();
      $('vi-grouped-container').classList.remove('vi-hidden');
      $('vi-grouped-container').innerHTML = `<div class="vi-card vi-empty" style="color:#be123c">Could not load inspection report: ${esc(err.message)}</div>`;
    } finally {
      if (state.abortCtrl === ctrl) setLoading(false);
    }
  }

  async function openCheckerModal(checkerName) {
    if (!checkerName) return;
    $('vi-cmodal').classList.remove('hidden');
    $('vi-cm-title').textContent = checkerName;
    $('vi-cm-period').textContent = state.lastData?.periodLabel || state.preset;
    $('vi-cm-sub').textContent = 'Loading hour-by-hour activity...';
    $('vi-cm-kpis').innerHTML = '';
    $('vi-cm-body').innerHTML = '<div class="vi-empty">Loading...</div>';

    try {
      const p = new URLSearchParams({
        checker: checkerName,
        group: state.group,
        machineType: state.machineType,
        stationGroup: state.stationGroup,
        fromTime: state.fromTime,
        toTime: state.toTime
      });
      if (state.preset !== 'custom') p.set('preset', state.preset);
      else { if (state.fromDate) p.set('fromDate', state.fromDate); if (state.toDate) p.set('toDate', state.toDate); }
      const res = await fetch(`/api/vendor-inspection/checker-detail?${p.toString()}`);
      const json = await res.json();
      if (!json.success || !json.data) throw new Error(json.error || 'No checker data');
      const d = json.data;
      if (d.error) { $('vi-cm-body').innerHTML = `<div class="vi-empty">${esc(d.error)}</div>`; return; }
      const t = d.totals || {};
      $('vi-cm-sub').textContent = `Time Span: ${t.firstTime} – ${t.lastTime}  •  ${d.timeLabel}  •  Table: ${fmtMtr(t.tableMtr)}  •  Roll MC: ${fmtMtr(t.rollMtr)}`;
      $('vi-cm-kpis').innerHTML = [
        { l: 'Checked Mtr', v: fmtMtr(t.chkMtr), s: `${fmtNum(t.pcs)} pcs • ${fmtNum(t.lotsCount)} lots`, c: '#0f172a' },
        { l: 'Avg Mtr / Hr', v: `${fmtNum(t.avgMtrPerHr, 0)} m`, s: `${fmtNum(t.activeHours)} active hrs`, c: '#0284c7' },
        { l: 'Table Mtr', v: fmtMtr(t.tableMtr), s: 'Manual table', c: '#0369a1' },
        { l: 'Roll MC Mtr', v: fmtMtr(t.rollMtr), s: 'Roll machine', c: '#6d28d9' },
        { l: 'OK Mtr', v: fmtMtr(t.okMtr), s: `${fmtPct(t.passPct)} pass`, c: '#047857' },
        { l: 'Rtn + Bit', v: fmtMtr((t.rtnMtr || 0) + (t.bitMtr || 0)), s: `Rtn: ${fmtMtr(t.rtnMtr)} • Bit: ${fmtMtr(t.bitMtr)}`, c: '#be123c' }
      ].map(k => `<div class="vi-card" style="padding:8px 10px"><div class="vi-kpi-lbl">${esc(k.l)}</div><div style="font-size:15px;font-weight:900;color:${k.c};font-variant-numeric:tabular-nums">${esc(k.v)}</div><div class="vi-kpi-sub">${esc(k.s)}</div></div>`).join('');

      const hrHtml = `<div class="vi-sec-box">
        <div class="vi-sec-hdr vi-sec-tbl" style="cursor:default"><div class="vi-sec-title">HOUR-BY-HOUR OUTPUT</div><div class="vi-sec-chips"><span class="vi-sec-chip">${(d.hourly || []).length} hrs</span></div></div>
        <div class="vi-scroll-body"><table class="vi-table"><thead><tr>
          <th>Hour Slot</th><th class="vi-num">Pcs</th><th class="vi-num">Checked Mtr</th>
          <th class="vi-num">Table Mtr</th><th class="vi-num">Roll MC Mtr</th>
          <th class="vi-num">Grey</th><th class="vi-num">Unwash</th><th class="vi-num">Finished</th>
          <th class="vi-num">OK Mtr</th><th class="vi-num">Pass %</th><th class="vi-num">Rtn+Bit</th>
        </tr></thead><tbody>${(d.hourly || []).map(h => `<tr>
          <td class="font-bold whitespace-nowrap">${esc(h.label)}</td>
          <td class="vi-num">${fmtNum(h.pcs)}</td>
          <td class="vi-num font-black">${fmtMtr(h.chkMtr)}</td>
          <td class="vi-num" style="color:#0369a1">${h.tableMtr > 0.01 ? fmtMtr(h.tableMtr) : '—'}</td>
          <td class="vi-num" style="color:#6d28d9">${h.rollMtr > 0.01 ? fmtMtr(h.rollMtr) : '—'}</td>
          <td class="vi-num">${h.greyMtr > 0.01 ? fmtMtr(h.greyMtr) : '—'}</td>
          <td class="vi-num" style="color:#b45309">${h.unwashMtr > 0.01 ? fmtMtr(h.unwashMtr) : '—'}</td>
          <td class="vi-num" style="color:#047857">${h.finishedMtr > 0.01 ? fmtMtr(h.finishedMtr) : '—'}</td>
          <td class="vi-num font-bold" style="color:#047857">${fmtMtr(h.okMtr)}</td>
          <td class="vi-num font-bold">${fmtPct(h.passPct)}</td>
          <td class="vi-num" style="color:${h.rejMtr > 0.01 ? '#be123c' : '#94a3b8'}">${h.rejMtr > 0.01 ? fmtMtr(h.rejMtr) : '—'}</td>
        </tr>`).join('')}</tbody></table></div></div>`;

      const machHtml = `<div class="vi-sec-box">
        <div class="vi-sec-hdr vi-sec-rol" style="cursor:default"><div class="vi-sec-title">TABLES / ROLL MACHINES USED</div></div>
        <div class="vi-scroll-body"><table class="vi-table"><thead><tr>
          <th>Machine / Table</th><th>Type</th><th>Group</th><th>Time Span</th><th class="vi-num">Pcs</th><th class="vi-num">Checked Mtr</th><th class="vi-num">OK Mtr</th><th class="vi-num">Pass %</th>
        </tr></thead><tbody>${(d.machines || []).map(m => `<tr>
          <td class="font-bold">${esc(m.label)}</td>
          <td>${machBadge(m.machineType)}</td>
          <td>${(m.groups || []).map(groupBadge).join(' ')}</td>
          <td class="whitespace-nowrap">${esc(m.firstTime)} – ${esc(m.lastTime)}</td>
          <td class="vi-num">${fmtNum(m.chkPcs)}</td>
          <td class="vi-num font-bold">${fmtMtr(m.chkMtr)}</td>
          <td class="vi-num" style="color:#047857">${fmtMtr(m.okMtr)}</td>
          <td class="vi-num font-bold">${fmtPct(m.passPct)}</td>
        </tr>`).join('')}</tbody></table></div></div>`;

      const lotHtml = `<div class="vi-sec-box">
        <div class="vi-sec-hdr vi-sec-grey" style="cursor:default"><div class="vi-sec-title">LOTS CHECKED (${(d.lots || []).length})</div></div>
        <div class="vi-scroll-body"><table class="vi-table"><thead><tr>
          <th>Group</th><th>Lot No</th><th>Design No</th><th>Vendor</th><th>Table / Machine</th><th class="vi-num">Pcs</th><th class="vi-num">Checked Mtr</th><th class="vi-num">OK</th><th class="vi-num">Rtn+Bit</th>
        </tr></thead><tbody>${(d.lots || []).map(l => `<tr>
          <td>${groupBadge(l.group)}</td>
          <td><button type="button" class="vi-btn-link" onclick="VendorInsp.closeCheckerModal();VendorInsp.openModal('${esc(l.lotNo)}','${esc(l.designNo)}','${esc(l.src)}','${esc(l.group)}')">${esc(l.lotNo)}</button></td>
          <td class="font-bold">${esc(l.designNo)}</td>
          <td>${esc(l.vendorName)}</td>
          <td>${esc(l.tableNo || '—')}</td>
          <td class="vi-num">${fmtNum(l.chkPcs)}</td>
          <td class="vi-num font-bold">${fmtMtr(l.chkMtr)}</td>
          <td class="vi-num" style="color:#047857">${fmtMtr(l.okMtr)}</td>
          <td class="vi-num" style="color:${l.rejMtr > 0.01 ? '#be123c' : '#94a3b8'}">${l.rejMtr > 0.01 ? fmtMtr(l.rejMtr) : '—'}</td>
        </tr>`).join('')}</tbody></table></div></div>`;

      $('vi-cm-body').innerHTML = hrHtml + machHtml + lotHtml;
    } catch (err) {
      $('vi-cm-body').innerHTML = `<div class="vi-empty" style="color:#be123c">${esc(err.message)}</div>`;
    }
  }

  async function exportExcel() {
    const btn = $('vi-btn-xlsx');
    if (btn) { btn.disabled = true; btn.querySelector('span').textContent = 'Preparing Excel…'; }
    try {
      const p = buildQueryParams({ page: 1 });
      const res = await fetch(`/api/vendor-inspection/export-xlsx?${p.toString()}`);
      if (!res.ok) throw new Error(`Export failed (${res.status})`);
      const blob = await res.blob();
      const cd = res.headers.get('Content-Disposition') || '';
      const m = cd.match(/filename="?([^"]+)"?/i);
      const filename = m ? m[1] : `Inspection_Daily_Report_${state.fromDate || 'today'}.xlsx`;
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a'); a.href = url; a.download = filename;
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1500);
    } catch (err) {
      alert(`Excel export failed: ${err.message}`);
    } finally {
      if (btn) { btn.disabled = false; btn.querySelector('span').textContent = 'Download Excel Report'; }
    }
  }

  async function exportCsv() {
    try {
      const vm = ['grouped', 'machines'].includes(state.viewMode) ? 'lots' : state.viewMode;
      const p = buildQueryParams({ viewMode: vm, page: 1, limit: 50000 });
      p.set('export', '1');
      const res = await fetch(`/api/vendor-inspection?${p.toString()}`);
      const data = await res.json();
      if (!data.success) throw new Error(data.error || 'CSV export failed');
      const rows = data.rows || [];
      if (!rows.length) { alert('No rows to export.'); return; }
      const q = v => `"${String(v ?? '').replace(/"/g, '""')}"`;
      const keys = Object.keys(rows[0]).filter(k => typeof rows[0][k] !== 'object' || Array.isArray(rows[0][k]));
      const lines = [keys.map(q).join(',')];
      rows.forEach(r => lines.push(keys.map(k => q(Array.isArray(r[k]) ? r[k].join(' | ') : r[k])).join(',')));
      const blob = new Blob([`\uFEFF${lines.join('\r\n')}`], { type: 'text/csv;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a'); a.href = url; a.download = `Inspection_${vm}_${data.fromDate || 'all'}.csv`;
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1500);
    } catch (err) { alert(`CSV export failed: ${err.message}`); }
  }

  function renderModalPieces() {
    const d = state.modalData;
    if (!d) return;
    const all = d.pieces || [];
    const pills = [
      { id: 'ALL', lbl: 'All Rolls', c: all.length },
      { id: 'CHK', lbl: 'Checked', c: all.filter(p => !p.isUnchecked).length },
      { id: 'UNCHK', lbl: 'Unchecked', c: all.filter(p => p.isUnchecked).length },
      { id: 'BAD', lbl: 'Return / Bit', c: all.filter(p => p.rtnMtr > 0.01 || p.bitMtr > 0.01).length },
      { id: 'DMG', lbl: 'With Defects', c: all.filter(p => Boolean(p.damage)).length }
    ];
    $('vi-m-filters').innerHTML = pills.map(p => `<button type="button" class="vi-pill ${state.modalFilter === p.id ? 'is-active' : ''}" onclick="VendorInsp.setModalFilter('${p.id}')">${esc(p.lbl)} (${fmtNum(p.c)})</button>`).join('');
    const filtered = all.filter(p => {
      if (state.modalFilter === 'CHK') return !p.isUnchecked;
      if (state.modalFilter === 'UNCHK') return p.isUnchecked;
      if (state.modalFilter === 'BAD') return p.rtnMtr > 0.01 || p.bitMtr > 0.01;
      if (state.modalFilter === 'DMG') return Boolean(p.damage);
      return true;
    });
    $('vi-m-meta').textContent = `Showing ${fmtNum(filtered.length)} of ${fmtNum(all.length)} roll rows`;
    $('vi-m-tbody').innerHTML = filtered.length ? filtered.map(p => {
      const cls = p.isUnchecked ? 'vi-row-unchk' : ((p.rtnMtr > 0.01 || p.bitMtr > 0.01) ? 'vi-row-bad' : (p.isSplit ? 'vi-row-split' : ''));
      const stCls = p.status === 'Unchecked' ? 'vi-b-part' : (p.status === 'Return' || p.status === 'Bit') ? 'vi-b-pend' : p.status === 'Delivered' ? 'vi-b-ok' : 'vi-b-info';
      return `<tr class="${cls}">
        <td>${groupBadge(p.group || d.group)}</td>
        <td>${machBadge(p.machineType || 'UNASSIGNED')}</td>
        <td class="whitespace-nowrap">${esc(p.inwDate || '—')}</td>
        <td class="whitespace-nowrap">${esc(p.chkDate || '—')}</td>
        <td class="whitespace-nowrap font-semibold text-slate-500">${esc(p.chkTime || '—')}</td>
        <td class="whitespace-nowrap font-bold">${esc(p.apcNo || '—')}</td>
        <td class="whitespace-nowrap">${esc(p.pcNo || '—')}</td>
        <td class="whitespace-nowrap text-slate-600">${esc(p.tableNo || '—')}</td>
        <td class="vi-num">${p.isSplit ? '<span class="text-slate-400">↳</span>' : fmtMtr(p.rollMtr)}</td>
        <td class="vi-num font-semibold">${p.isUnchecked ? '—' : fmtMtr(p.chkMtr)}</td>
        <td class="vi-num font-bold" style="color:#047857">${p.okMtr > 0.01 ? fmtMtr(p.okMtr) : '—'}</td>
        <td class="vi-num font-bold" style="color:#be123c">${p.rtnMtr > 0.01 ? fmtMtr(p.rtnMtr) : '—'}</td>
        <td class="vi-num font-bold" style="color:#b45309">${p.bitMtr > 0.01 ? fmtMtr(p.bitMtr) : '—'}</td>
        <td class="vi-num">${p.shEx ? fmtNum(p.shEx, 2) : '—'}</td>
        <td class="whitespace-nowrap">${esc(p.checkerName || '—')}</td>
        <td>${p.damage ? `<span class="vi-tag">${esc(p.damage)}</span>` : '—'}</td>
        <td class="vi-center"><span class="vi-badge ${stCls}">${esc(p.status)}</span></td>
      </tr>`;
    }).join('') : '<tr><td colspan="17" class="vi-empty">No rolls match this filter.</td></tr>';
    syncDualScroll('vi-m-scroll-top', 'vi-m-scroll-body', 'vi-m-scroll-top-inner');
  }

  async function openModal(lotNo, designNo, src, group) {
    $('vi-modal').classList.remove('hidden');
    $('vi-m-title').textContent = `${lotNo || ''} • ${designNo || ''}`;
    $('vi-m-sub').textContent = 'Loading roll details...';
    $('vi-m-tbody').innerHTML = '<tr><td colspan="17" class="vi-empty">Loading...</td></tr>';
    state.modalFilter = 'ALL';
    try {
      const p = new URLSearchParams({ lotNo: lotNo || '', designNo: designNo || '', src: src || '', group: group || '' });
      const res = await fetch(`/api/vendor-inspection/detail?${p.toString()}`);
      const json = await res.json();
      if (!json.success || !json.data) throw new Error(json.error || 'No records found');
      const d = json.data;
      state.modalData = d;
      const t = d.totals || {};
      const gm = GROUP_STYLE[d.group] || GROUP_STYLE.GREY;
      const ge = $('vi-m-group'); ge.className = `vi-badge ${gm.badge}`; ge.textContent = gm.label;
      $('vi-m-badge').textContent = d.inwType || '';
      $('vi-m-sub').textContent = `${d.vendorName || '—'} • PO: ${d.vOrder || '—'} • DC: ${d.dcNo || '—'}`;
      $('vi-m-kpis').innerHTML = [
        { l: 'Total Rolls', v: fmtNum(t.totalRollCount), s: fmtMtr(t.inwMtr), c: '#334155' },
        { l: 'Checked Pcs', v: fmtNum(t.checkedPieceCount), s: fmtMtr(t.chkMtr), c: '#0284c7' },
        { l: 'Unchecked', v: fmtNum(t.uncheckedRollCount), s: fmtMtr(t.unchkMtr), c: '#b45309' },
        { l: 'OK Mtr', v: fmtMtr(t.okMtr), s: `Stk: ${fmtMtr(t.stkOkMtr)} • Dly: ${fmtMtr(t.dlyOkMtr)}`, c: '#047857' },
        { l: 'Return + Bit', v: fmtMtr((t.rtnMtr || 0) + (t.bitMtr || 0)), s: `Rtn: ${fmtMtr(t.rtnMtr)} • Bit: ${fmtMtr(t.bitMtr)}`, c: '#be123c' },
        { l: 'Short / Excess', v: fmtMtr((t.shortMtr || 0) - (t.excessMtr || 0)), s: `Pts: ${fmtNum(t.totalPoints, 1)}`, c: '#475569' }
      ].map(k => `<div class="vi-card" style="padding:8px 10px"><div class="vi-kpi-lbl">${esc(k.l)}</div><div style="font-size:15px;font-weight:900;color:${k.c};font-variant-numeric:tabular-nums">${esc(k.v)}</div><div class="vi-kpi-sub">${esc(k.s)}</div></div>`).join('');
      renderModalPieces();
    } catch (err) {
      $('vi-m-tbody').innerHTML = `<tr><td colspan="17" class="vi-empty" style="color:#be123c">${esc(err.message)}</td></tr>`;
    }
  }

  window.VendorInsp = {
    setPreset(preset) { state.preset = preset; state.fromDate = ''; state.toDate = ''; state.chkHour = ''; loadReport(1); },
    onCustomDate() {
      const f = $('vi-from')?.value || '', t = $('vi-to')?.value || '';
      if (!f && !t) return;
      state.preset = 'custom'; state.fromDate = f; state.toDate = t; state.chkHour = ''; loadReport(1);
    },
    onTimeChange() {
      state.fromTime = $('vi-from-time')?.value || '';
      state.toTime = $('vi-to-time')?.value || '';
      state.timeChip = (!state.fromTime && !state.toTime) ? 'full' : '';
      state.chkHour = '';
      loadReport(1);
    },
    setTimeWindow(ft, tt, chip) {
      state.fromTime = ft; state.toTime = tt; state.timeChip = chip; state.chkHour = '';
      if ($('vi-from-time')) $('vi-from-time').value = ft;
      if ($('vi-to-time')) $('vi-to-time').value = tt;
      loadReport(1);
    },
    selectHour(hr) {
      if (hr === '' || String(state.chkHour) === String(hr)) state.chkHour = '';
      else state.chkHour = String(hr);
      loadReport(1);
    },
    setCheckerScope(sc) { state.checkerScope = sc; loadReport(1); },
    setCheckerView(cv) { state.checkerView = cv; updateControlsUi(); if (state.lastData) renderFlatView(state.lastData); },
    switchPage(pageKey) {
      const next = ['GREY', 'UNWASH', 'FINISHED'].includes(pageKey) ? pageKey : 'ALL';
      state.group = next;
      state.stationGroup = 'ALL';
      state.machineType = 'ALL';
      state.chkHour = '';
      if (next !== 'ALL' && state.viewMode === 'grouped') state.viewMode = 'lots';
      else if (next === 'ALL' && state.viewMode === 'lots') state.viewMode = 'grouped';
      try {
        const hash = next === 'ALL' ? '' : `#${next.toLowerCase()}`;
        if (window.location.hash !== hash) history.replaceState(null, '', window.location.pathname + window.location.search + hash);
      } catch {}
      loadReport(1);
    },
    setStationGroup(sk) {
      state.stationGroup = (!sk || sk === 'ALL' || state.stationGroup === sk) ? 'ALL' : sk;
      loadReport(1);
    },
    toggleGroup(grp) { window.VendorInsp.switchPage(grp === 'ALL' || state.group === grp ? 'ALL' : grp); },
    toggleMachine(mt) { state.machineType = (mt === 'ALL' || state.machineType === mt) ? 'ALL' : mt; loadReport(1); },
    clearQuickSplits() { state.machineType = 'ALL'; state.stationGroup = 'ALL'; state.chkHour = ''; loadReport(1); },
    toggleSection(grp) { state.collapsedGroups[grp] = !state.collapsedGroups[grp]; if (state.lastData && state.viewMode === 'grouped') renderGroupedView(state.lastData); },
    setViewMode(mode) { state.viewMode = mode; loadReport(1); },
    setStatus(st) { state.statusFilter = st; loadReport(1); },
    onSearch(evt) { if (evt) evt.preventDefault(); state.search = ($('vi-search')?.value || '').trim(); loadReport(1); },
    clearSearch() { state.search = ''; if ($('vi-search')) $('vi-search').value = ''; loadReport(1); },
    searchMachine(name) { state.search = name; if ($('vi-search')) $('vi-search').value = name; state.viewMode = 'grouped'; loadReport(1); },
    onFilterChange() {
      state.division = $('vi-div')?.value || 'ALL'; state.yearId = $('vi-year')?.value || 'ALL';
      state.inwType = $('vi-inw-type')?.value || 'ALL'; state.vendor = $('vi-vendor')?.value || 'ALL';
      state.checker = $('vi-checker')?.value || 'ALL'; state.defect = $('vi-defect')?.value || 'ALL';
      state.buyer = $('vi-buyer')?.value || 'ALL'; state.merchandiser = $('vi-merch')?.value || 'ALL';
      state.dateBasis = $('vi-date-basis')?.value || 'chk'; state.sortBy = $('vi-sort')?.value || 'chk_desc';
      state.limit = Number($('vi-limit')?.value || 150);
      loadReport(1);
    },
    resetFilters() {
      Object.assign(state, {
        machineType: 'ALL', stationGroup: 'ALL', checkerScope: 'ALL', statusFilter: 'ALL',
        fromTime: '', toTime: '', timeChip: 'full', chkHour: '',
        division: 'ALL', yearId: 'ALL', inwType: 'ALL', vendor: 'ALL', checker: 'ALL',
        defect: 'ALL', buyer: 'ALL', merchandiser: 'ALL', dateBasis: 'chk', search: '', sortBy: 'chk_desc', limit: 150
      });
      if ($('vi-search')) $('vi-search').value = '';
      if ($('vi-from-time')) $('vi-from-time').value = '';
      if ($('vi-to-time')) $('vi-to-time').value = '';
      ['vi-div', 'vi-year', 'vi-inw-type', 'vi-vendor', 'vi-checker', 'vi-defect', 'vi-buyer', 'vi-merch'].forEach(id => { if ($(id)) $(id).value = 'ALL'; });
      if ($('vi-date-basis')) $('vi-date-basis').value = 'chk';
      if ($('vi-sort')) $('vi-sort').value = 'chk_desc';
      if ($('vi-limit')) $('vi-limit').value = '150';
      loadReport(1);
    },
    toggleFilters() { state.filtersOpen = !state.filtersOpen; $('vi-filters-drawer')?.classList.toggle('vi-hidden', !state.filtersOpen); updateControlsUi(); },
    toggleCharts() {
      state.chartsVisible = !state.chartsVisible;
      $('vi-charts-panel')?.classList.toggle('vi-hidden', !state.chartsVisible);
      $('vi-btn-charts')?.classList.toggle('has-active', state.chartsVisible);
      if (state.chartsVisible && state.lastData) requestAnimationFrame(() => renderCharts(state.lastData));
    },
    changePage(d) { const n = state.page + d; if (n >= 1 && (!state.lastData || n <= state.lastData.totalPages)) loadReport(n); },
    filterByVendor(name) { state.vendor = name; if ($('vi-vendor')) $('vi-vendor').value = name; state.viewMode = 'grouped'; loadReport(1); },
    filterByDesign(dn) { state.search = dn; if ($('vi-search')) $('vi-search').value = dn; state.viewMode = 'grouped'; loadReport(1); },
    filterByDefect(tg) { state.defect = tg; if ($('vi-defect')) $('vi-defect').value = tg; state.viewMode = 'grouped'; loadReport(1); },
    openModal, closeModal() { $('vi-modal')?.classList.add('hidden'); }, setModalFilter(f) { state.modalFilter = f; renderModalPieces(); },
    openCheckerModal, closeCheckerModal() { $('vi-cmodal')?.classList.add('hidden'); },
    loadReport, exportExcel, exportCsv
  };

  function detectInitialPage() {
    const p = (window.location.pathname || '').toLowerCase();
    const h = (window.location.hash || '').replace(/^#/, '').toLowerCase();
    const q = new URLSearchParams(window.location.search).get('group')?.toLowerCase() || '';
    const pick = h || q || (p.includes('grey-inspection') || p.includes('gray-inspection') ? 'grey' : p.includes('unwash-inspection') ? 'unwash' : p.includes('finished-inspection') ? 'finished' : '');
    if (pick === 'grey') { state.group = 'GREY'; state.viewMode = 'lots'; }
    else if (pick === 'unwash') { state.group = 'UNWASH'; state.viewMode = 'lots'; }
    else if (pick === 'finished') { state.group = 'FINISHED'; state.viewMode = 'lots'; }
  }

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { window.VendorInsp.closeModal(); window.VendorInsp.closeCheckerModal(); }
  });
  document.addEventListener('DOMContentLoaded', () => { detectInitialPage(); loadReport(1); });
})();
