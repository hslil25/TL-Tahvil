'use strict';

const API_URL = 'data.json';
let chartInstance = null;

// ── Helpers ────────────────────────────────────────────────────────────────

function fmt(val, decimals = 2, suffix = '') {
  if (val == null) return '—';
  return Number(val).toFixed(decimals) + suffix;
}

function monthsLabel(years) {
  if (years == null) return '—';
  const m = Math.round(years * 12);
  if (m < 12) return `${m} ay`;
  const y = Math.floor(years);
  const rem = Math.round((years - y) * 12);
  return rem > 0 ? `${y}y ${rem}a` : `${y} yıl`;
}

function stripTp(code) {
  return code ? code.replace(/^TP\./, '') : code;
}

// ── Date helpers — no Date objects, no timezone shift ──────────────────────

function parseIsoDate(str) {
  if (!str) return null;
  const [y, m, d] = str.split('-').map(Number);
  return { y, m, d };
}

function fmtDate(str) {
  // "YYYY-MM-DD" → "DD.MM.YYYY"  (no Date object = no UTC→local shift)
  const p = parseIsoDate(str);
  if (!p) return str ?? '—';
  return `${String(p.d).padStart(2,'0')}.${String(p.m).padStart(2,'0')}.${p.y}`;
}

function toJulian({ y, m, d }) {
  const a = Math.floor((14 - m) / 12);
  const y2 = y + 4800 - a;
  const m2 = m + 12 * a - 3;
  return d + Math.floor((153 * m2 + 2) / 5) + 365 * y2 + Math.floor(y2 / 4) - Math.floor(y2 / 100) + Math.floor(y2 / 400) - 32045;
}

function daysBetween(isoA, isoB) {
  // Returns isoB - isoA in days, purely arithmetic
  const a = parseIsoDate(isoA);
  const b = parseIsoDate(isoB);
  if (!a || !b) return null;
  return toJulian(b) - toJulian(a);
}

// ── Status bar ─────────────────────────────────────────────────────────────

function showStatus(msg, isError = false) {
  const bar = document.getElementById('status-bar');
  const msgEl = document.getElementById('status-msg');
  bar.classList.remove('hidden', 'error');
  if (isError) bar.classList.add('error');
  msgEl.textContent = msg;
}

function hideStatus() {
  document.getElementById('status-bar').classList.add('hidden');
}

// ── Sort state ─────────────────────────────────────────────────────────────

const sortState = {};

function getSortIcon(tableId, col) {
  const s = sortState[tableId];
  if (!s || s.col !== col) return '<span class="sort-icon">⇅</span>';
  return s.asc ? '<span class="sort-icon active">↑</span>' : '<span class="sort-icon active">↓</span>';
}

function applySort(arr, col, asc) {
  return [...arr].sort((a, b) => {
    const va = a[col] ?? '';
    const vb = b[col] ?? '';
    if (typeof va === 'number' && typeof vb === 'number') return asc ? va - vb : vb - va;
    return asc ? String(va).localeCompare(String(vb)) : String(vb).localeCompare(String(va));
  });
}

// ── Bond detail table ──────────────────────────────────────────────────────

function renderTable(data) {
  const cols = [
    { label: 'Seri',         key: 'series_code' },
    { label: 'Vade Tarihi',  key: 'maturity_date' },
    { label: 'Kalan Süre',   key: 'maturity_years' },
    { label: 'Fiyat',        key: 'price' },
    { label: 'Bileşik Faiz', key: 'compound_yield' },
  ];

  const thead = document.querySelector('#bond-table thead tr');
  if (thead) {
    thead.innerHTML = cols.map(c => `
      <th class="sortable" data-col="${c.key}">
        ${c.label} ${getSortIcon('bond', c.key)}
      </th>`).join('');
    thead.querySelectorAll('th.sortable').forEach(th => {
      th.addEventListener('click', () => {
        const col = th.dataset.col;
        const s = sortState['bond'];
        sortState['bond'] = { col, asc: s && s.col === col ? !s.asc : true };
        renderTable(data);
      });
    });
  }

  const tbody = document.getElementById('bond-table-body');
  tbody.innerHTML = '';

  const s = sortState['bond'];
  const sorted = s ? applySort(data.bonds, s.col, s.asc) : data.bonds;

  sorted.forEach(bond => {
    const tr = document.createElement('tr');
    tr.innerHTML = `
      <td>
        <div style="display:flex;align-items:center;gap:8px">
          <span style="display:inline-block;width:8px;height:8px;border-radius:50%;background:${bond.color}"></span>
          <span class="series-cell">${stripTp(bond.series_code)}</span>
          ${bond.bond_type === 'floating' ? '<span class="k-badge">K</span>' : ''}
        </div>
      </td>
      <td>${fmtDate(bond.maturity_date)}</td>
      <td>${monthsLabel(bond.maturity_years)}</td>
      <td class="value-cell">${fmt(bond.price)}</td>
      <td class="yield-cell">${fmt(bond.compound_yield, 2, '%')}</td>
    `;
    tbody.appendChild(tr);
  });
}

// ── Yield curve chart ──────────────────────────────────────────────────────

function buildChartData(data) {
  const pts = data.yield_curve_points;
  if (!pts || pts.length === 0) return null;

  const sorted = [...pts].sort((a, b) => a.maturity_years - b.maturity_years);
  const labels         = sorted.map(p => monthsLabel(p.maturity_years));
  const compoundValues = sorted.map(p => p.zero_rate != null ? parseFloat(p.zero_rate.toFixed(2)) : null);
  const pointColors    = sorted.map(p => p.color || '#94A3B8');
  const pointSizes     = sorted.map(() => 4);

  return { labels, compoundValues, pointColors, pointSizes, sorted };
}

function renderChart(data) {
  const canvas  = document.getElementById('yield-curve-chart');
  const ctx     = canvas.getContext('2d');
  const overlay = document.getElementById('chart-overlay');

  const cd = buildChartData(data);
  if (!cd) { showStatus('Grafik için yeterli veri yok.', true); return; }

  overlay.classList.add('hidden');
  if (chartInstance) { chartInstance.destroy(); chartInstance = null; }

  const gradient = ctx.createLinearGradient(0, 0, 0, 360);
  gradient.addColorStop(0, 'rgba(99,102,241,0.18)');
  gradient.addColorStop(1, 'rgba(99,102,241,0.01)');

  chartInstance = new Chart(ctx, {
    type: 'line',
    data: {
      labels: cd.labels,
      datasets: [{
        label: 'Bileşik Faiz',
        data: cd.compoundValues,
        borderColor: '#6366F1',
        backgroundColor: gradient,
        fill: true,
        tension: 0.2,
        spanGaps: true,
        pointBackgroundColor: cd.pointColors,
        pointBorderColor: '#0B0F1A',
        pointBorderWidth: 1.5,
        pointRadius: cd.pointSizes,
        pointHoverRadius: 7,
        borderWidth: 2,
      }],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      interaction: { mode: 'index', intersect: false },
      plugins: {
        legend: { display: false },
        tooltip: {
          backgroundColor: '#1C2333',
          borderColor: '#2D3F5C',
          borderWidth: 1,
          titleColor: '#94A3B8',
          bodyColor: '#E2E8F0',
          padding: 12,
          callbacks: {
            title: (items) => {
              const pt = cd.sorted[items[0].dataIndex];
              const isin = pt.series_code ? stripTp(pt.series_code) : '';
              return `${isin}  ·  ${monthsLabel(pt.maturity_years)}`;
            },
            label: (item) => `  Bileşik: ${item.formattedValue}%`,
          },
        },
      },
      scales: {
        x: {
          grid: { color: 'rgba(31,42,60,0.8)', drawBorder: false },
          ticks: { color: '#64748B', font: { size: 11 } },
          title: { display: true, text: 'Vade', color: '#64748B', font: { size: 11 } },
        },
        y: {
          grid: { color: 'rgba(31,42,60,0.8)', drawBorder: false },
          ticks: { color: '#64748B', font: { size: 11 }, callback: v => v + '%' },
          title: { display: true, text: 'Getiri (%)', color: '#64748B', font: { size: 11 } },
        },
      },
    },
  });

  document.getElementById('chart-legend').innerHTML = `
    <div class="legend-item">
      <div class="legend-line" style="background:#6366F1"></div>
      Bileşik Faiz
    </div>
  `;
}

// ── Main load ──────────────────────────────────────────────────────────────

async function loadData() {
  const btn = document.getElementById('refresh-btn');
  btn.classList.add('loading');
  btn.disabled = true;
  hideStatus();
  document.getElementById('chart-overlay').classList.remove('hidden');

  try {
    const res = await fetch(`${API_URL}?t=${Date.now()}`);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);

    const data = await res.json();

    // Display as_of_date as-is — never convert through Date object
    document.getElementById('last-updated').textContent = data.as_of_date
      ? `Son veri: ${data.as_of_date}`
      : '—';

    renderChart(data);
    renderTable(data);

  } catch (err) {
    showStatus(`Hata: ${err.message}`, true);
    document.getElementById('chart-overlay').classList.remove('hidden');
    console.error(err);
  } finally {
    btn.classList.remove('loading');
    btn.disabled = false;
  }
}

// ── Init ───────────────────────────────────────────────────────────────────

document.addEventListener('DOMContentLoaded', loadData);
