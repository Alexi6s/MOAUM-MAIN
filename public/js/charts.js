// Dependency-free SVG area/line charts with hover tooltips. Null values create gaps.
import { esc } from './ui.js';

const NS = 'http://www.w3.org/2000/svg';

export function niceChartMax(values = [], explicitMax = null) {
  if (Number.isFinite(explicitMax) && explicitMax > 0) return explicitMax;
  const observed = values.filter((value) => Number.isFinite(value) && value >= 0);
  const raw = observed.length ? Math.max(...observed) : 0;
  if (raw === 0) return 1;
  const padded = raw * 1.15;
  const magnitude = 10 ** Math.floor(Math.log10(padded));
  const normalized = padded / magnitude;
  const step = [1, 2, 2.5, 5, 10].find((candidate) => candidate >= normalized) || 10;
  return step * magnitude;
}

export function chartAxisDecimals(max) {
  return max < 10 ? Math.min(3, Math.max(1, Math.ceil(-Math.log10(max / 4)))) : 0;
}
const el = (tag, attrs = {}, parent) => { const n = document.createElementNS(NS, tag); for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v); parent?.appendChild(n); return n; };

export function areaChart(container, { data, series, yMax = null, yMin = 0, unit = '', xFormat, decimals = 1 }) {
  container.classList.add('chart');
  container.textContent = '';
  const hasData = data.some((d) => series.some((s) => d[s.key] != null));
  if (!hasData) { container.innerHTML = '<div class="chart-empty">No samples in this time range yet</div>'; return () => {}; }

  const tip = document.createElement('div'); tip.className = 'chart-tip'; tip.style.display = 'none';
  const draw = () => {
    container.querySelector('svg')?.remove();
    const W = Math.max(280, container.clientWidth); const H = container.clientHeight || 260;
    const m = { l: 40, r: 12, t: 10, b: 24 };
    const iw = W - m.l - m.r; const ih = H - m.t - m.b;
    const vals = data.flatMap((d) => series.map((s) => d[s.key])).filter((v) => v != null);
    const max = niceChartMax(vals, yMax);
    const axisDecimals = chartAxisDecimals(max);
    const min = yMin;
    const X = (i) => m.l + (data.length === 1 ? iw / 2 : (i / (data.length - 1)) * iw);
    const Y = (v) => m.t + ih - ((v - min) / (max - min || 1)) * ih;
    const svg = el('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': series.map((s) => s.label).join(', ') + ' chart' });
    for (let g = 0; g <= 4; g++) {
      const v = min + ((max - min) * g) / 4; const y = Y(v);
      el('line', { x1: m.l, x2: W - m.r, y1: y, y2: y, class: 'grid-line' }, svg);
      const t = el('text', { x: m.l - 6, y: y + 4, 'text-anchor': 'end', class: 'axis' }, svg); t.textContent = Number(v).toFixed(axisDecimals);
    }
    const ticks = Math.min(6, data.length);
    for (let k = 0; k < ticks; k++) {
      const i = ticks === 1 ? 0 : Math.round((k / (ticks - 1)) * (data.length - 1));
      const t = el('text', { x: X(i), y: H - 6, 'text-anchor': k === 0 ? 'start' : k === ticks - 1 ? 'end' : 'middle', class: 'axis' }, svg);
      t.textContent = xFormat ? xFormat(data[i].t) : '';
    }
    series.forEach((s, si) => {
      let seg = [];
      const flush = () => {
        if (!seg.length) return;
        const pts = seg.map(([i, v]) => `${X(i).toFixed(1)},${Y(v).toFixed(1)}`);
        if (seg.length > 1) {
          el('path', { d: `M${X(seg[0][0]).toFixed(1)},${Y(min)} L${pts.join(' L')} L${X(seg[seg.length - 1][0]).toFixed(1)},${Y(min)} Z`, class: `area s${si}`, stroke: 'none' }, svg);
          el('path', { d: `M${pts.join(' L')}`, class: `line s${si}`, fill: 'none' }, svg);
        } else el('circle', { cx: X(seg[0][0]), cy: Y(seg[0][1]), r: 3, class: `s${si}` }, svg);
        seg = [];
      };
      // Bridge short gaps (sparse sampling vs. bucket size); only long gaps (>3 buckets) break the line.
      let gap = 0;
      data.forEach((d, i) => {
        if (d[s.key] == null) { gap++; if (gap > 3) flush(); } else { if (gap > 3) flush(); gap = 0; seg.push([i, d[s.key]]); }
      });
      flush();
    });
    const cursor = el('line', { y1: m.t, y2: m.t + ih, class: 'cursor' }, svg);
    cursor.style.display = 'none';
    const dots = series.map((s, si) => el('circle', { r: 4, class: `pt s${si}` }, svg));
    dots.forEach((d) => { d.style.display = 'none'; });
    const hit = el('rect', { x: m.l, y: m.t, width: iw, height: ih, fill: 'transparent' }, svg);
    const move = (clientX) => {
      const r = svg.getBoundingClientRect();
      const x = ((clientX - r.left) / r.width) * W;
      const i = Math.max(0, Math.min(data.length - 1, Math.round(((x - m.l) / iw) * (data.length - 1))));
      const d = data[i];
      cursor.setAttribute('x1', X(i)); cursor.setAttribute('x2', X(i)); cursor.style.display = '';
      series.forEach((s, si) => { if (d[s.key] != null) { dots[si].setAttribute('cx', X(i)); dots[si].setAttribute('cy', Y(d[s.key])); dots[si].style.display = ''; } else dots[si].style.display = 'none'; });
      tip.innerHTML = `<b>${esc(xFormat ? xFormat(d.t, true) : '')}</b>${series.map((s, si) => `<div><span><i class="legend-dot i${si}"></i>${esc(s.label)}</span><strong>${d[s.key] == null ? '-' : esc(Number(d[s.key]).toFixed(decimals)) + esc(unit)}</strong></div>`).join('')}`;
      tip.style.display = '';
      const left = (X(i) / W) * r.width + 12;
      tip.style.left = `${Math.min(left, r.width - tip.offsetWidth - 4)}px`; tip.style.top = '8px';
    };
    hit.addEventListener('mousemove', (e) => move(e.clientX));
    hit.addEventListener('touchmove', (e) => move(e.touches[0].clientX), { passive: true });
    hit.addEventListener('mouseleave', () => { cursor.style.display = 'none'; dots.forEach((d) => { d.style.display = 'none'; }); tip.style.display = 'none'; });
    container.prepend(svg);
  };
  container.appendChild(tip);
  draw();
  const ro = new ResizeObserver(() => { if (container.isConnected) draw(); });
  ro.observe(container);
  return () => ro.disconnect();
}

export const legend = (series) => `<div class="legend">${series.map((s, i) => `<span><i class="i${i}"></i>${esc(s.label)}</span>`).join('')}</div>`;

/** Circular score gauge as SVG markup. */
export function ring(value, color = 'var(--ok)', size = 64) {
  const r = (size - 8) / 2; const c = 2 * Math.PI * r; const off = c * (1 - Math.max(0, Math.min(100, value)) / 100);
  return `<svg width="${size}" height="${size}" viewBox="0 0 ${size} ${size}" role="img" aria-label="Score ${value} percent"><circle cx="${size / 2}" cy="${size / 2}" r="${r}" fill="none" stroke="var(--surface-3)" stroke-width="7"/><circle cx="${size / 2}" cy="${size / 2}" r="${r}" fill="none" stroke="${color}" stroke-width="7" stroke-linecap="round" stroke-dasharray="${c.toFixed(1)}" stroke-dashoffset="${off.toFixed(1)}" transform="rotate(-90 ${size / 2} ${size / 2})"/></svg>`;
}
