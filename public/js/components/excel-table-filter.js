/**
 * Universal Excel-Style Column Header Filter Engine
 * Automatically adds compact Excel auto-filter dropdown buttons (▾) to real
 * data tables across the entire website (including dynamic tabs & modals).
 *
 * Smart include/skip decisions:
 * - INCLUDE: Any <table> with <thead> + <tbody>, >= 2 columns, and >= 2 real
 *   data rows (non-colspan rows matching column count).
 * - SKIP: Tables with [data-no-colfilter], < 2 data rows, tiny summary/receipt
 *   tables (e.g., OCR "Expense Head" P&L summary), and action/icon-only columns.
 * - AUTO-RESET: When the app reloads/paginates new rows into <tbody>, stale
 *   column filters on that table clear automatically so tables never look empty.
 */
(function () {
  if (window.__excelTableFilterLoaded) return;
  window.__excelTableFilterLoaded = true;

  const SKIP_COL_RE = /^(action|actions|open|link|view|expand|edit|delete|remove|chk|select|#|sno|sr\.?\s*no|sl\.?\s*no|▶|▾|▸|•)$/i;
  const SKIP_TABLE_FIRST_HDR_RE = /^(expense head)$/i;
  const MAX_RENDER_OPTS = 250;
  const BLANKS_KEY = '__EF_BLANK__';
  const BLANKS_LABEL = '(Blanks)';

  const tableState = new WeakMap();
  const observedTbodies = new WeakSet();
  let activePopover = null;
  let activeCtx = null; // { table, colIdx, btn }
  let scanTimer = null;

  function injectStyles() {
    if (document.getElementById('ef-global-styles')) return;
    const style = document.createElement('style');
    style.id = 'ef-global-styles';
    style.textContent = `
      th.ef-th {
        vertical-align: middle !important;
      }
      .ef-th-wrap {
        display: flex;
        align-items: center;
        flex-wrap: nowrap;
        gap: 4px;
        width: 100%;
        min-width: 0;
        max-width: 100%;
      }
      .ef-th-wrap.is-left { justify-content: flex-start; text-align: left; }
      .ef-th-wrap.is-center { justify-content: center; text-align: center; }
      .ef-th-wrap.is-right { justify-content: flex-end; text-align: right; }
      .ef-th-lbl {
        display: inline-flex;
        align-items: center;
        gap: 3px;
        flex: 0 1 auto;
        min-width: 0;
        white-space: nowrap;
        line-height: 1.2;
      }
      .ef-th-lbl > span,
      .ef-th-lbl > div,
      .ef-th-lbl > a,
      .ef-th-lbl > button:not(.ef-btn) {
        display: inline-flex !important;
        align-items: center;
        gap: 3px;
        white-space: nowrap;
        min-width: 0;
      }
      .ef-th-wrap.is-fixed { gap: 2px; }
      .ef-th-wrap.is-fixed .ef-th-lbl {
        display: block;
        white-space: normal;
        overflow: hidden;
        text-overflow: ellipsis;
        line-height: 1.15;
        overflow-wrap: normal;
        word-break: normal;
      }
      @media (max-width: 1200px) {
        th.ef-th-fixed {
          padding-left: 3px !important;
          padding-right: 3px !important;
          font-size: 9px !important;
          letter-spacing: 0 !important;
        }
        th.ef-th-fixed .ef-th-wrap.is-fixed { gap: 1px; }
        th.ef-th-fixed .ef-th-wrap.is-fixed .ef-btn {
          flex: 0 0 11px;
          width: 11px;
          height: 11px;
        }
        th.ef-th-fixed .ef-th-wrap.is-fixed .ef-btn svg { width: 7px; height: 7px; }
      }
      .ef-th-wrap.is-fixed .ef-th-lbl > span,
      .ef-th-wrap.is-fixed .ef-th-lbl > div,
      .ef-th-wrap.is-fixed .ef-th-lbl > a {
        display: inline !important;
        white-space: normal;
      }
      .ef-btn {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        flex: 0 0 15px;
        width: 15px;
        height: 15px;
        margin: 0;
        padding: 0;
        border: 1px solid transparent;
        border-radius: 3px;
        background: transparent;
        color: #64748b;
        opacity: 0.48;
        cursor: pointer;
        transition: opacity .12s ease, background .12s ease, color .12s ease, border-color .12s ease;
        line-height: 1;
      }
      .ef-th-wrap.is-fixed .ef-btn,
      th .ef-th-wrap.is-fixed .ef-btn {
        flex: 0 0 13px;
        width: 13px;
        height: 13px;
      }
      .ef-th-wrap.is-fixed .ef-btn svg { width: 8px; height: 8px; }
      th:hover .ef-btn, .ef-btn:focus { opacity: 1; background: rgba(15, 23, 42, 0.08); color: #0f172a; outline: none; }
      .ef-btn.is-active {
        opacity: 1 !important;
        background: #0f766e !important;
        color: #ffffff !important;
        border-color: #0d9488 !important;
      }
      .ef-btn svg { width: 9px; height: 9px; display: block; pointer-events: none; }
      @media (max-width: 640px) {
        table.ef-fixed-scroll { min-width: 920px !important; }
      }
      @media (max-width: 768px) {
        .ef-bar { padding: 5px 8px; gap: 5px; font-size: 10.5px; }
        .ef-clear-all { margin-left: 0; }
        .ef-pop { width: min(290px, calc(100vw - 16px)) !important; max-height: 75vh; }
        .ef-pop-list { max-height: 44vh; }
      }
      .ef-bar {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 6px;
        padding: 5px 10px;
        background: #f0fdfa;
        border: 1px solid #99f6e4;
        border-radius: 8px;
        margin: 0 0 6px 0;
        font-size: 11px;
        color: #134e4a;
      }
      .ef-bar.is-hidden { display: none !important; }
      .ef-bar-count { font-weight: 800; white-space: nowrap; }
      .ef-chip {
        display: inline-flex;
        align-items: center;
        gap: 4px;
        padding: 1px 7px;
        border-radius: 999px;
        background: #ffffff;
        border: 1px solid #5eead4;
        color: #0f766e;
        font-size: 10.5px;
        font-weight: 700;
        max-width: 240px;
      }
      .ef-chip-txt { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .ef-chip-x {
        border: 0;
        background: transparent;
        color: #0f766e;
        font-weight: 900;
        cursor: pointer;
        padding: 0 1px;
        line-height: 1;
        font-size: 12px;
      }
      .ef-chip-x:hover { color: #be123c; }
      .ef-clear-all {
        margin-left: auto;
        border: 1px solid #5eead4;
        background: #ffffff;
        color: #0f766e;
        font-size: 10.5px;
        font-weight: 800;
        padding: 2px 8px;
        border-radius: 6px;
        cursor: pointer;
      }
      .ef-clear-all:hover { background: #ccfbf1; }
      .ef-pop {
        position: fixed;
        z-index: 160;
        width: 268px;
        max-width: calc(100vw - 14px);
        background: #ffffff;
        border: 1px solid #cbd5e1;
        border-radius: 10px;
        box-shadow: 0 18px 42px rgba(15, 23, 42, 0.22);
        display: flex;
        flex-direction: column;
        overflow: hidden;
        font-family: inherit;
        color: #0f172a;
      }
      .ef-pop-hdr {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 6px;
        padding: 7px 10px;
        background: #f8fafc;
        border-bottom: 1px solid #e2e8f0;
      }
      .ef-pop-title {
        font-size: 11px;
        font-weight: 800;
        color: #0f172a;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .ef-pop-close {
        border: 0;
        background: transparent;
        color: #64748b;
        font-size: 15px;
        font-weight: 800;
        cursor: pointer;
        line-height: 1;
        padding: 0 3px;
      }
      .ef-pop-close:hover { color: #0f172a; }
      .ef-pop-sort {
        display: grid;
        grid-template-columns: 1fr 1fr;
        gap: 4px;
        padding: 6px 8px;
        border-bottom: 1px solid #f1f5f9;
        background: #ffffff;
      }
      .ef-sort-btn {
        border: 1px solid #e2e8f0;
        background: #f8fafc;
        color: #334155;
        font-size: 10.5px;
        font-weight: 700;
        padding: 4px 6px;
        border-radius: 6px;
        cursor: pointer;
        text-align: center;
      }
      .ef-sort-btn:hover { background: #e2e8f0; color: #0f172a; }
      .ef-pop-search {
        padding: 6px 8px;
        border-bottom: 1px solid #f1f5f9;
        background: #ffffff;
      }
      .ef-pop-input {
        width: 100%;
        height: 30px;
        padding: 0 8px;
        border: 1px solid #cbd5e1;
        border-radius: 6px;
        font-size: 11.5px;
        font-weight: 600;
        color: #0f172a;
        background: #f8fafc;
        outline: none;
        box-sizing: border-box;
      }
      .ef-pop-input:focus {
        border-color: #0d9488;
        background: #ffffff;
        box-shadow: 0 0 0 3px rgba(13, 148, 136, 0.14);
      }
      .ef-pop-tools {
        display: flex;
        align-items: center;
        justify-content: space-between;
        padding: 4px 9px;
        font-size: 10px;
        font-weight: 700;
        color: #64748b;
        background: #f8fafc;
        border-bottom: 1px solid #f1f5f9;
      }
      .ef-link-btn {
        border: 0;
        background: transparent;
        color: #0f766e;
        font-size: 10px;
        font-weight: 800;
        cursor: pointer;
        padding: 0 2px;
      }
      .ef-link-btn:hover { text-decoration: underline; }
      .ef-pop-list {
        max-height: 225px;
        overflow-y: auto;
        padding: 4px 6px;
        background: #ffffff;
      }
      .ef-opt {
        display: flex;
        align-items: center;
        gap: 7px;
        padding: 4px 5px;
        border-radius: 5px;
        cursor: pointer;
        font-size: 11px;
        user-select: none;
      }
      .ef-opt:hover { background: #f1f5f9; }
      .ef-opt input[type="checkbox"] {
        accent-color: #0f766e;
        width: 13px;
        height: 13px;
        margin: 0;
        flex-shrink: 0;
        cursor: pointer;
      }
      .ef-opt-lbl {
        flex: 1 1 auto;
        min-width: 0;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        font-weight: 600;
        color: #1e293b;
      }
      .ef-opt-lbl.is-blank { font-style: italic; color: #64748b; }
      .ef-opt-cnt {
        font-size: 9.5px;
        font-weight: 700;
        color: #64748b;
        background: #f1f5f9;
        padding: 0 5px;
        border-radius: 999px;
        flex-shrink: 0;
      }
      .ef-pop-note {
        padding: 4px 8px;
        font-size: 9.5px;
        color: #64748b;
        text-align: center;
        border-top: 1px solid #f1f5f9;
        background: #f8fafc;
      }
      .ef-pop-foot {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 6px;
        padding: 7px 8px;
        border-top: 1px solid #e2e8f0;
        background: #f8fafc;
      }
      .ef-act-clr {
        border: 1px solid #cbd5e1;
        background: #ffffff;
        color: #334155;
        font-size: 11px;
        font-weight: 700;
        padding: 4px 9px;
        border-radius: 6px;
        cursor: pointer;
      }
      .ef-act-clr:hover { background: #f1f5f9; }
      .ef-act-ok {
        border: 0;
        background: #0f766e;
        color: #ffffff;
        font-size: 11px;
        font-weight: 800;
        padding: 4px 12px;
        border-radius: 6px;
        cursor: pointer;
      }
      .ef-act-ok:hover { background: #115e59; }
      tr[data-ef-hidden="1"] { display: none !important; }
      @media print {
        .ef-btn, .ef-bar, .ef-pop { display: none !important; }
      }
    `;
    document.head.appendChild(style);
  }

  function cleanHeaderLabel(th) {
    if (!th) return '';
    const clone = th.cloneNode(true);
    clone.querySelectorAll('.ef-btn').forEach(el => el.remove());
    return String(clone.textContent || '')
      .replace(/[▲▼↑↓⇅↕▴▾▸]/g, '')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function extractCellValue(td) {
    if (!td) return BLANKS_KEY;
    // Prefer innerText line splitting so stacked ERP cells (div, br, span.block) yield their primary value cleanly
    let raw = '';
    if (td.children.length > 0 && typeof td.innerText === 'string') {
      const lines = td.innerText.split(/\r?\n/).map(s => s.trim()).filter(Boolean);
      raw = lines.length ? lines[0] : '';
    } else {
      raw = (td.textContent || '').replace(/\s+/g, ' ').trim();
    }
    raw = raw.replace(/\s+/g, ' ').trim();
    if (!raw || raw === '-' || raw === '—' || raw === '–') return BLANKS_KEY;
    // Keep option labels compact for neat Excel checkboxes
    if (raw.length > 80) raw = raw.slice(0, 80).trim();
    return raw;
  }

  function parseSortable(val) {
    if (val === BLANKS_KEY) return { kind: 'blank', v: null };
    const s = String(val).trim();
    if (/^\d{4}-\d{2}-\d{2}/.test(s)) return { kind: 'date', v: s.slice(0, 10) };
    const cleaned = s
      .replace(/−/g, '-')
      .replace(/[₹,%+\s]/g, '')
      .replace(/(?:days?|mtrs?|kgs?|pcs|crs?|lakhs?|m|p|d|l)$/i, '');
    if (/^-?\d+(\.\d+)?$/.test(cleaned)) {
      const n = Number(cleaned);
      if (Number.isFinite(n)) return { kind: 'num', v: n };
    }
    return { kind: 'str', v: s.toLowerCase() };
  }

  function compareKeys(a, b, dir = 1) {
    if (a === BLANKS_KEY && b === BLANKS_KEY) return 0;
    if (a === BLANKS_KEY) return 1;
    if (b === BLANKS_KEY) return -1;
    const pa = parseSortable(a);
    const pb = parseSortable(b);
    if (pa.kind === 'num' && pb.kind === 'num') return (pa.v - pb.v) * dir;
    if (pa.kind === 'date' && pb.kind === 'date') return pa.v.localeCompare(pb.v) * dir;
    return String(a).localeCompare(String(b), undefined, { numeric: true, sensitivity: 'base' }) * dir;
  }

  function getHeaderRow(table) {
    const thead = table.querySelector(':scope > thead');
    if (!thead || !thead.rows.length) return null;
    return thead.rows[thead.rows.length - 1];
  }

  function getColCount(headerRow) {
    if (!headerRow) return 0;
    // Skip tables whose bottom header row uses colspan
    let total = 0;
    for (let i = 0; i < headerRow.cells.length; i++) {
      if ((headerRow.cells[i].colSpan || 1) > 1) return 0;
      total++;
    }
    return total;
  }

  function getDataRows(table, colCount) {
    const tbody = table.querySelector(':scope > tbody');
    if (!tbody) return [];
    const rows = [];
    for (let i = 0; i < tbody.rows.length; i++) {
      const tr = tbody.rows[i];
      if (tr.querySelector('td[colspan]')) continue;
      if (tr.cells.length !== colCount) continue;
      rows.push(tr);
    }
    return rows;
  }

  function shouldSkipTable(table) {
    if (!table || table.hasAttribute('data-no-colfilter')) return true;
    const headerRow = getHeaderRow(table);
    const colCount = getColCount(headerRow);
    if (colCount < 2) return true;
    const firstLbl = cleanHeaderLabel(headerRow.cells[0]);
    if (SKIP_TABLE_FIRST_HDR_RE.test(firstLbl)) return true;
    const tbody = table.querySelector(':scope > tbody');
    if (!tbody) return true;
    const st = tableState.get(table);
    if (st && st.filters.size > 0) return false; // keep controls while filtered
    return getDataRows(table, colCount).length < 2;
  }

  function getOrCreateState(table, headerRow, colCount) {
    let st = tableState.get(table);
    if (!st) {
      st = {
        colCount,
        labels: [],
        filters: new Map(), // colIdx -> Set<valueKey>
        bar: null,
        applying: false
      };
      tableState.set(table, st);
    }
    st.colCount = colCount;
    st.labels = [];
    for (let c = 0; c < colCount; c++) {
      st.labels.push(cleanHeaderLabel(headerRow.cells[c]));
    }
    return st;
  }

  function ensureFilterBar(table, st) {
    if (st.bar && st.bar.isConnected) return st.bar;
    const wrap = table.closest('.overflow-x-auto, .table-responsive-container') || table;
    const parent = wrap.parentNode;
    if (!parent || parent.nodeType !== 1) return null;
    const bar = document.createElement('div');
    bar.className = 'ef-bar is-hidden';
    // Insert right before dual top hscroll bar if present, else right before wrapper
    const anchor = (wrap.previousElementSibling && wrap.previousElementSibling.classList.contains('table-hscroll-top'))
      ? wrap.previousElementSibling
      : wrap;
    parent.insertBefore(bar, anchor);
    st.bar = bar;
    return bar;
  }

  function syncButtonStates(table, st) {
    const headerRow = getHeaderRow(table);
    if (!headerRow) return;
    for (let c = 0; c < headerRow.cells.length; c++) {
      const btn = headerRow.cells[c].querySelector('.ef-btn');
      if (!btn) continue;
      btn.classList.toggle('is-active', st.filters.has(c));
    }
  }

  function rowMatchesFilters(tr, filters, excludeColIdx = -1) {
    for (const [colIdx, allowedSet] of filters.entries()) {
      if (colIdx === excludeColIdx) continue;
      const val = extractCellValue(tr.cells[colIdx]);
      if (!allowedSet.has(val)) return false;
    }
    return true;
  }

  function applyFilters(table) {
    const st = tableState.get(table);
    if (!st) return;
    const tbody = table.querySelector(':scope > tbody');
    if (!tbody) return;
    st.applying = true;

    let visibleCnt = 0;
    let totalCnt = 0;
    const rows = tbody.rows;
    let lastParentHidden = false;
    const bannerTrack = []; // { tr, visibleChildren }

    for (let i = 0; i < rows.length; i++) {
      const tr = rows[i];
      const isColspanRow = Boolean(tr.querySelector('td[colspan]')) || tr.cells.length !== st.colCount;
      if (isColspanRow) {
        const isGroupBanner = Boolean(tr.querySelector('td[colspan]')) && tr.classList.contains('border-y');
        if (isGroupBanner) {
          bannerTrack.push({ tr, visibleChildren: 0 });
          tr.removeAttribute('data-ef-hidden');
        } else if (st.filters.size > 0 && lastParentHidden) {
          tr.setAttribute('data-ef-hidden', '1');
        } else {
          tr.removeAttribute('data-ef-hidden');
        }
        continue;
      }
      totalCnt++;
      const show = st.filters.size === 0 || rowMatchesFilters(tr, st.filters);
      lastParentHidden = !show;
      if (show) {
        tr.removeAttribute('data-ef-hidden');
        visibleCnt++;
        if (bannerTrack.length) bannerTrack[bannerTrack.length - 1].visibleChildren++;
      } else {
        tr.setAttribute('data-ef-hidden', '1');
      }
    }

    // Hide empty group banners when active column filters leave zero child rows inside that group
    if (st.filters.size > 0 && bannerTrack.length) {
      for (let i = 0; i < bannerTrack.length; i++) {
        if (bannerTrack[i].visibleChildren === 0) bannerTrack[i].tr.setAttribute('data-ef-hidden', '1');
      }
    }

    syncButtonStates(table, st);
    const bar = ensureFilterBar(table, st);
    if (bar) {
      if (st.filters.size === 0) {
        bar.classList.add('is-hidden');
        bar.innerHTML = '';
      } else {
        const chips = [];
        for (const [colIdx, allowed] of st.filters.entries()) {
          const colLbl = st.labels[colIdx] || `Col ${colIdx + 1}`;
          const arr = Array.from(allowed).map(v => v === BLANKS_KEY ? BLANKS_LABEL : v);
          const summary = arr.length === 1 ? arr[0] : `${arr[0]} +${arr.length - 1}`;
          chips.push(`<span class="ef-chip" title="${escAttr(colLbl + ': ' + arr.join(', '))}"><span class="ef-chip-txt">${escHtml(colLbl)}: ${escHtml(summary)}</span><button type="button" class="ef-chip-x" data-ef-rm="${colIdx}" title="Remove filter">×</button></span>`);
        }
        bar.innerHTML = `
          <span class="ef-bar-count">Showing ${visibleCnt.toLocaleString('en-IN')} of ${totalCnt.toLocaleString('en-IN')} rows</span>
          ${chips.join('')}
          <button type="button" class="ef-clear-all" data-ef-clr-all="1">Clear Filters</button>`;
        bar.classList.remove('is-hidden');
        bar.querySelectorAll('[data-ef-rm]').forEach(btn => {
          btn.addEventListener('click', () => {
            st.filters.delete(Number(btn.getAttribute('data-ef-rm')));
            applyFilters(table);
          });
        });
        bar.querySelector('[data-ef-clr-all]')?.addEventListener('click', () => {
          st.filters.clear();
          applyFilters(table);
        });
      }
    }

    st.applying = false;
    // Notify auto-totals & dual scrollbars
    if (window.HeaderNav) {
      if (typeof window.HeaderNav.refreshAutoTotals === 'function') window.HeaderNav.refreshAutoTotals();
      if (typeof window.HeaderNav.refreshHScrolls === 'function') window.HeaderNav.refreshHScrolls();
    }
  }

  function sortTableColumn(table, colIdx, dir) {
    const st = tableState.get(table);
    const tbody = table.querySelector(':scope > tbody');
    if (!st || !tbody) return;
    // Don't scramble tables containing grouped section banners or expandable colspan rows
    const hasColspan = Array.from(tbody.rows).some(r => r.querySelector('td[colspan]'));
    if (hasColspan) return;
    st.applying = true;
    const rows = Array.from(tbody.rows).filter(r => r.cells.length === st.colCount);
    rows.sort((a, b) => compareKeys(extractCellValue(a.cells[colIdx]), extractCellValue(b.cells[colIdx]), dir));
    const frag = document.createDocumentFragment();
    rows.forEach(r => frag.appendChild(r));
    tbody.appendChild(frag);
    st.applying = false;
  }

  function escHtml(s) {
    return String(s ?? '').replace(/[&<>"']/g, ch => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    }[ch]));
  }
  function escAttr(s) { return escHtml(s); }

  function closePopover() {
    if (activePopover) { activePopover.remove(); activePopover = null; }
    activeCtx = null;
  }

  function positionPopover(pop, btn) {
    const r = btn.getBoundingClientRect();
    const pw = 268;
    pop.style.width = `${pw}px`;
    let left = r.left - 8;
    if (left + pw > window.innerWidth - 8) left = window.innerWidth - pw - 8;
    left = Math.max(8, left);
    pop.style.left = `${left}px`;
    const spaceBelow = window.innerHeight - r.bottom - 8;
    if (spaceBelow < 260 && r.top > 280) {
      pop.style.bottom = `${window.innerHeight - r.top + 4}px`;
      pop.style.top = 'auto';
    } else {
      pop.style.top = `${r.bottom + 4}px`;
      pop.style.bottom = 'auto';
    }
  }

  function openPopover(table, colIdx, btn) {
    if (activeCtx && activeCtx.table === table && activeCtx.colIdx === colIdx) {
      closePopover();
      return;
    }
    closePopover();
    if (window.HeaderNav && typeof window.HeaderNav.closeAll === 'function') window.HeaderNav.closeAll();

    const headerRow = getHeaderRow(table);
    const colCount = getColCount(headerRow);
    const st = getOrCreateState(table, headerRow, colCount);
    const colLabel = st.labels[colIdx] || `Column ${colIdx + 1}`;
    const dataRows = getDataRows(table, colCount);

    // Count distinct values among rows matching ALL OTHER active column filters (cascading Excel filter!)
    const counts = new Map();
    for (let i = 0; i < dataRows.length; i++) {
      const tr = dataRows[i];
      if (!rowMatchesFilters(tr, st.filters, colIdx)) continue;
      const key = extractCellValue(tr.cells[colIdx]);
      counts.set(key, (counts.get(key) || 0) + 1);
    }

    const keys = Array.from(counts.keys()).sort((a, b) => compareKeys(a, b, 1));
    const curFilter = st.filters.get(colIdx);
    // Start UNCHECKED when no filter is active so clicking any item immediately picks just that item
    const selected = new Set(curFilter ? keys.filter(k => curFilter.has(k)) : []);

    const tbody = table.querySelector(':scope > tbody');
    const canSort = tbody && !Array.from(tbody.rows).some(r => r.querySelector('td[colspan]'));

    const pop = document.createElement('div');
    pop.className = 'ef-pop';
    pop.setAttribute('role', 'dialog');
    pop.innerHTML = `
      <div class="ef-pop-hdr">
        <span class="ef-pop-title" title="${escAttr(colLabel)}">Filter: ${escHtml(colLabel)}</span>
        <button type="button" class="ef-pop-close" title="Close">×</button>
      </div>
      ${canSort ? `
      <div class="ef-pop-sort">
        <button type="button" class="ef-sort-btn" data-ef-sort="1">↑ Sort A → Z / Low</button>
        <button type="button" class="ef-sort-btn" data-ef-sort="-1">↓ Sort Z → A / High</button>
      </div>` : ''}
      <div class="ef-pop-search">
        <input type="text" class="ef-pop-input" placeholder="Search ${keys.length} values..." autocomplete="off">
      </div>
      <div class="ef-pop-tools">
        <span class="ef-sel-info"></span>
        <span>
          <button type="button" class="ef-link-btn" data-ef-all="1">Select All</button>
          •
          <button type="button" class="ef-link-btn" data-ef-none="1">Clear</button>
        </span>
      </div>
      <div class="ef-pop-list"></div>
      <div class="ef-pop-note" style="display:none"></div>
      <div class="ef-pop-foot">
        <button type="button" class="ef-act-clr" data-ef-clear-col="1">Clear Filter</button>
        <button type="button" class="ef-act-ok" data-ef-apply="1">Done</button>
      </div>`;

    document.body.appendChild(pop);
    positionPopover(pop, btn);
    activePopover = pop;
    activeCtx = { table, colIdx, btn };

    const input = pop.querySelector('.ef-pop-input');
    const listEl = pop.querySelector('.ef-pop-list');
    const selInfo = pop.querySelector('.ef-sel-info');
    const noteEl = pop.querySelector('.ef-pop-note');

    let shownKeys = keys;

    const updateSelInfo = () => {
      selInfo.textContent = selected.size === 0
        ? `All shown (${keys.length}) • pick to filter`
        : `${selected.size} / ${keys.length} selected`;
    };

    const syncLiveFilter = () => {
      if (selected.size === 0 || selected.size === keys.length) {
        st.filters.delete(colIdx);
      } else {
        st.filters.set(colIdx, new Set(selected));
      }
      applyFilters(table);
    };

    const renderList = () => {
      const q = input.value.trim().toLowerCase();
      const toks = q ? q.split(/\s+/).filter(Boolean) : [];
      shownKeys = toks.length
        ? keys.filter(k => {
            const lbl = k === BLANKS_KEY ? BLANKS_LABEL : k;
            const hay = lbl.toLowerCase();
            return toks.every(t => hay.includes(t));
          })
        : keys;

      const cap = shownKeys.slice(0, MAX_RENDER_OPTS);
      if (!cap.length) {
        listEl.innerHTML = `<div style="padding:12px;text-align:center;font-size:11px;color:#64748b;font-weight:600">No matches</div>`;
      } else {
        listEl.innerHTML = cap.map((k, idx) => {
          const isBlank = k === BLANKS_KEY;
          const lbl = isBlank ? BLANKS_LABEL : k;
          const checked = selected.has(k) ? 'checked' : '';
          return `<label class="ef-opt" title="${escAttr(lbl)}">
            <input type="checkbox" data-ef-ki="${idx}" ${checked}>
            <span class="ef-opt-lbl ${isBlank ? 'is-blank' : ''}">${escHtml(lbl)}</span>
            <span class="ef-opt-cnt">${counts.get(k)}</span>
          </label>`;
        }).join('');

        listEl.querySelectorAll('input[data-ef-ki]').forEach(cb => {
          cb.addEventListener('change', () => {
            const k = cap[Number(cb.getAttribute('data-ef-ki'))];
            if (cb.checked) selected.add(k);
            else selected.delete(k);
            updateSelInfo();
            syncLiveFilter();
          });
        });
      }

      if (shownKeys.length > MAX_RENDER_OPTS) {
        noteEl.style.display = 'block';
        noteEl.textContent = `Showing top ${MAX_RENDER_OPTS} of ${shownKeys.length} values — type to narrow down`;
      } else {
        noteEl.style.display = 'none';
      }
      updateSelInfo();
    };

    const commitApply = () => {
      if (input.value.trim() && selected.size === 0) {
        shownKeys.forEach(k => selected.add(k));
      }
      syncLiveFilter();
      closePopover();
    };

    pop.querySelector('.ef-pop-close')?.addEventListener('click', closePopover);
    pop.querySelectorAll('[data-ef-sort]').forEach(b => {
      b.addEventListener('click', () => {
        sortTableColumn(table, colIdx, Number(b.getAttribute('data-ef-sort')));
        closePopover();
      });
    });
    pop.querySelector('[data-ef-all]')?.addEventListener('click', () => {
      shownKeys.forEach(k => selected.add(k));
      renderList();
      syncLiveFilter();
    });
    pop.querySelector('[data-ef-none]')?.addEventListener('click', () => {
      shownKeys.forEach(k => selected.delete(k));
      renderList();
      syncLiveFilter();
    });
    pop.querySelector('[data-ef-clear-col]')?.addEventListener('click', () => {
      selected.clear();
      st.filters.delete(colIdx);
      applyFilters(table);
      closePopover();
    });
    pop.querySelector('[data-ef-apply]')?.addEventListener('click', commitApply);
    input.addEventListener('input', renderList);
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') { e.preventDefault(); closePopover(); }
      else if (e.key === 'Enter') {
        e.preventDefault();
        if (input.value.trim()) {
          // Pressing Enter after searching selects ONLY matching values and applies!
          selected.clear();
          shownKeys.forEach(k => selected.add(k));
        }
        commitApply();
      }
    });

    renderList();
    setTimeout(() => input.focus(), 0);
  }

  function observeTbody(table, tbody) {
    if (!tbody || observedTbodies.has(tbody) || typeof MutationObserver !== 'function') return;
    observedTbodies.add(tbody);
    const mo = new MutationObserver(() => {
      const st = tableState.get(table);
      if (st && st.applying) return;
      // App reloaded/paginated tbody rows -> reset stale filters cleanly
      if (st && st.filters.size > 0) {
        st.filters.clear();
        if (st.bar) { st.bar.classList.add('is-hidden'); st.bar.innerHTML = ''; }
        syncButtonStates(table, st);
      }
      if (activeCtx && activeCtx.table === table) closePopover();
      scheduleScan();
    });
    mo.observe(tbody, { childList: true });
  }

  function detectHeaderAlign(th) {
    const cls = String(th.className || '');
    if (/\btext-right\b|\btext-end\b/.test(cls)) return 'right';
    if (/\btext-center\b/.test(cls)) return 'center';
    const inner = th.querySelector('[class*="justify-end"], [class*="justify-center"]');
    if (inner) {
      const ic = String(inner.className || '');
      if (/\bjustify-end\b/.test(ic)) return 'right';
      if (/\bjustify-center\b/.test(ic)) return 'center';
    }
    try {
      const ta = window.getComputedStyle(th).textAlign;
      if (ta === 'right' || ta === 'end') return 'right';
      if (ta === 'center') return 'center';
    } catch {}
    return 'left';
  }

  function isFixedLayoutTable(table) {
    if (!table) return false;
    if (table.classList.contains('table-fixed') || table.classList.contains('table-fit') || table.classList.contains('ocr-tbl')) return true;
    try {
      return window.getComputedStyle(table).tableLayout === 'fixed';
    } catch {
      return false;
    }
  }

  function unwrapHeader(th) {
    const wrap = th.querySelector('.ef-th-wrap');
    if (!wrap) return;
    const lbl = wrap.querySelector('.ef-th-lbl');
    if (lbl) {
      while (lbl.firstChild) th.insertBefore(lbl.firstChild, wrap);
    }
    wrap.remove();
  }

  function enhanceTable(table) {
    const headerRow = getHeaderRow(table);
    const tbody = table.querySelector(':scope > tbody');
    if (tbody) observeTbody(table, tbody);

    if (shouldSkipTable(table)) {
      if (headerRow) {
        Array.from(headerRow.cells).forEach(th => {
          th.classList.remove('ef-th');
          unwrapHeader(th);
          const b = th.querySelector('.ef-btn');
          if (b) b.remove();
        });
      }
      const oldSt = tableState.get(table);
      if (oldSt && oldSt.bar && oldSt.filters.size === 0) {
        oldSt.bar.classList.add('is-hidden');
        oldSt.bar.innerHTML = '';
      }
      return;
    }

    const colCount = getColCount(headerRow);
    const st = getOrCreateState(table, headerRow, colCount);
    const isFixed = isFixedLayoutTable(table);
    if (isFixed && table.closest('.overflow-x-auto, .table-responsive-container')) {
      table.classList.add('ef-fixed-scroll');
    }

    for (let c = 0; c < colCount; c++) {
      const th = headerRow.cells[c];
      th.classList.add('ef-th');
      th.classList.toggle('ef-th-fixed', isFixed);
      const lbl = st.labels[c];
      const skipCol = !lbl || SKIP_COL_RE.test(lbl);
      if (skipCol) {
        unwrapHeader(th);
        const oldBtn = th.querySelector('.ef-btn');
        if (oldBtn) oldBtn.remove();
        continue;
      }

      const existingWrap = th.querySelector('.ef-th-wrap');
      const existingBtn = th.querySelector('.ef-btn');
      if (existingWrap && existingBtn) {
        const align = detectHeaderAlign(th);
        existingWrap.className = `ef-th-wrap is-${align}${isFixed ? ' is-fixed' : ''}`;
        existingBtn.classList.toggle('is-active', st.filters.has(c));
        continue;
      }

      // Remove any bare legacy button before wrapping cleanly
      if (existingBtn) existingBtn.remove();

      const align = detectHeaderAlign(th);
      const wrap = document.createElement('span');
      wrap.className = `ef-th-wrap is-${align}${isFixed ? ' is-fixed' : ''}`;
      const lblSpan = document.createElement('span');
      lblSpan.className = 'ef-th-lbl';
      while (th.firstChild) {
        lblSpan.appendChild(th.firstChild);
      }

      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'ef-btn' + (st.filters.has(c) ? ' is-active' : '');
      btn.setAttribute('aria-label', `Filter ${lbl}`);
      btn.title = `Filter: ${lbl}`;
      btn.innerHTML = '<svg viewBox="0 0 16 16" fill="currentColor"><path d="M1.5 2h13l-5 6v5l-3-1.5V8l-5-6z"/></svg>';
      btn.addEventListener('mousedown', (e) => { e.stopPropagation(); });
      btn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        const curIdx = Array.prototype.indexOf.call(th.parentNode.cells, th);
        openPopover(table, curIdx >= 0 ? curIdx : c, btn);
      });

      wrap.appendChild(lblSpan);
      wrap.appendChild(btn);
      th.appendChild(wrap);
    }
  }

  function scanTables() {
    scanTimer = null;
    injectStyles();
    document.querySelectorAll('table').forEach(enhanceTable);
  }

  function scheduleScan() {
    if (scanTimer) return;
    scanTimer = setTimeout(scanTables, 140);
  }

  function init() {
    injectStyles();
    scanTables();
    document.addEventListener('click', (e) => {
      if (activePopover && !activePopover.contains(e.target) && !e.target.closest('.ef-btn')) {
        closePopover();
      }
    }, true);
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && activePopover) closePopover();
    });
    window.addEventListener('resize', () => {
      if (activePopover && activeCtx && activeCtx.btn) positionPopover(activePopover, activeCtx.btn);
    }, { passive: true });
    window.addEventListener('scroll', (e) => {
      if (activePopover && !activePopover.contains(e.target)) closePopover();
    }, true);

    if (typeof MutationObserver === 'function' && document.body) {
      const mo = new MutationObserver((muts) => {
        for (let i = 0; i < muts.length; i++) {
          const t = muts[i].target;
          if (activePopover && (t === activePopover || activePopover.contains(t))) continue;
          if (t && t.closest && (t.closest('.ef-bar') || t.closest('tfoot[data-auto-total="1"]') || t.closest('.table-hscroll-top'))) continue;
          if (muts[i].addedNodes && muts[i].addedNodes.length) {
            scheduleScan();
            return;
          }
        }
      });
      mo.observe(document.body, { childList: true, subtree: true });
    }
  }

  window.ExcelTableFilter = { init, refresh: scanTables, close: closePopover };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
