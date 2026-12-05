import { useEffect, useMemo, useRef, useState } from "react";
import { fmtDate, fmtDayMonth, fmtWhole } from "../lib/petroWallet";

const H = 250;
const PAD = { top: 18, right: 18, bottom: 30, left: 58 };

// Neat round steps for the money axis.
function niceTicks(min, max, count = 4) {
  const span = Math.max(max - min, 1);
  const raw = span / count;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map(x => x * mag).find(x => x >= raw) || raw;
  const lo = Math.floor(min / step) * step;
  const hi = Math.ceil(max / step) * step;
  const ticks = [];
  for (let v = lo; v <= hi + step / 2; v += step) ticks.push(v);
  return { lo, hi, ticks };
}
const short = (v) => (Math.abs(v) >= 1000 ? `${Math.round(v / 100) / 10}k` : String(Math.round(v)));

// Running balance over the period: a line with a soft fill, a dot per recharge and a
// dashed line at the alert level.  Time runs left to right in both languages.
export default function PetroBalanceChart({ points, recharges, threshold, thresholdLabel, rechargeLabel, lang, emptyText }) {
  const wrap = useRef(null);
  const [w, setW] = useState(720);
  const [hover, setHover] = useState(null);
  useEffect(() => {
    if (!wrap.current) return undefined;
    const ro = new ResizeObserver(([e]) => setW(Math.max(280, Math.round(e.contentRect.width))));
    ro.observe(wrap.current);
    return () => ro.disconnect();
  }, []);

  const geo = useMemo(() => {
    if (!points.length) return null;
    const vals = points.map(p => p.balance);
    const { lo, hi, ticks } = niceTicks(Math.min(0, ...vals, threshold ?? Infinity), Math.max(...vals, threshold ?? -Infinity) * 1.05);
    const iw = w - PAD.left - PAD.right; const ih = H - PAD.top - PAD.bottom;
    const x = (i) => PAD.left + (points.length === 1 ? iw / 2 : (i / (points.length - 1)) * iw);
    const y = (v) => PAD.top + ih - ((v - lo) / (hi - lo || 1)) * ih;
    const line = points.map((p, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(p.balance).toFixed(1)}`).join(" ");
    const area = `${line} L${x(points.length - 1).toFixed(1)},${y(lo).toFixed(1)} L${x(0).toFixed(1)},${y(lo).toFixed(1)} Z`;
    const every = Math.max(1, Math.ceil(points.length / Math.max(2, Math.floor(iw / 90))));
    const idx = [];
    for (let i = 0; i < points.length; i += every) idx.push(i);
    if (idx.length > 1 && points.length - 1 - idx[idx.length - 1] < every / 2) idx.pop();
    if (idx[idx.length - 1] !== points.length - 1) idx.push(points.length - 1);
    const labels = idx.map(i => ({ i, p: points[i] }));
    const index = new Map(points.map((p, i) => [p.date, i]));
    const dots = recharges.filter(r => index.has(r.date)).map(r => ({ ...r, i: index.get(r.date) }));
    return { lo, hi, ticks, x, y, line, area, labels, dots, iw, ih };
  }, [points, recharges, threshold, w]);

  if (!geo) return <div ref={wrap} className="pw-chart pw-chart-empty">{emptyText}</div>;

  function onMove(e) {
    const r = e.currentTarget.getBoundingClientRect();
    const px = ((e.clientX - r.left) / r.width) * w;
    const i = Math.round(((px - PAD.left) / geo.iw) * (points.length - 1));
    setHover(Math.min(points.length - 1, Math.max(0, i)));
  }
  const hp = hover == null ? null : points[hover];
  const hr = hp ? recharges.find(r => r.date === hp.date) : null;

  return (
    <div ref={wrap} className="pw-chart" dir="ltr">
      <svg width={w} height={H} viewBox={`0 0 ${w} ${H}`} role="img" aria-label={emptyText ? undefined : "balance chart"}
        onMouseMove={onMove} onMouseLeave={() => setHover(null)}>
        <defs>
          <linearGradient id="pw-area" x1="0" x2="0" y1="0" y2="1">
            <stop offset="0%" className="pw-area-top" />
            <stop offset="100%" className="pw-area-bottom" />
          </linearGradient>
        </defs>
        {geo.ticks.map(v => (
          <g key={v}>
            <line className="pw-grid" x1={PAD.left} x2={w - PAD.right} y1={geo.y(v)} y2={geo.y(v)} />
            <text className="pw-axis" x={PAD.left - 8} y={geo.y(v) + 4} textAnchor="end">{short(v)}</text>
          </g>
        ))}
        {geo.labels.map(({ i, p }) => (
          <text key={p.date} className="pw-axis" x={geo.x(i)} y={H - 8} textAnchor={i === 0 ? "start" : i === points.length - 1 ? "end" : "middle"}>{fmtDayMonth(p.date, lang)}</text>
        ))}
        <path d={geo.area} fill="url(#pw-area)" />
        <path d={geo.line} className="pw-line" />
        {threshold != null && threshold > geo.lo && threshold < geo.hi && (
          <g>
            <line className="pw-threshold" x1={PAD.left} x2={w - PAD.right} y1={geo.y(threshold)} y2={geo.y(threshold)} />
            <text className="pw-threshold-label" x={w - PAD.right - 4} y={geo.y(threshold) - 6} textAnchor="end">{thresholdLabel}</text>
          </g>
        )}
        {geo.dots.map(d => (
          <g key={`${d.date}-${d.request}`}>
            <circle className="pw-dot-ring" cx={geo.x(d.i)} cy={geo.y(points[d.i].balance)} r={9} />
            <circle className="pw-dot" cx={geo.x(d.i)} cy={geo.y(points[d.i].balance)} r={4.5} />
          </g>
        ))}
        {hp && (
          <g>
            <line className="pw-hover-line" x1={geo.x(hover)} x2={geo.x(hover)} y1={PAD.top} y2={H - PAD.bottom} />
            <circle className="pw-hover-dot" cx={geo.x(hover)} cy={geo.y(hp.balance)} r={4} />
          </g>
        )}
      </svg>
      {hp && (
        <div className="pw-tip" style={{ left: `${Math.min(Math.max(geo.x(hover), 80), w - 80)}px` }}>
          <div className="pw-tip-date">{fmtDate(hp.date, lang)}</div>
          <div className="pw-tip-val">{fmtWhole(hp.balance)}</div>
          {hr && <div className="pw-tip-recharge">{rechargeLabel(fmtWhole(hr.amount))}</div>}
        </div>
      )}
    </div>
  );
}
