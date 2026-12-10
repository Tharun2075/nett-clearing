import { fmt, type NettData } from "@/lib/nett";

/** Three businesses in a circle; arrows run debtor -> creditor. Draws itself once on load (the one signature effect). */
export function InvoiceGraph({ data }: { data: NettData }) {
  const pos: Record<string, { x: number; y: number }> = {};
  const biz = data.businesses.slice(0, 3);
  const spots = [{ x: 90, y: 70 }, { x: 450, y: 70 }, { x: 270, y: 250 }];
  biz.forEach((b, i) => (pos[b.key] = spots[i]));
  // Order so that the chain reads clockwise: debtor -> creditor.
  const R = 34;
  const edges = data.run.invoices
    .filter((i) => pos[i.debtor] && pos[i.creditor])
    .map((i, n) => {
      const a = pos[i.debtor], b = pos[i.creditor];
      const dx = b.x - a.x, dy = b.y - a.y, len = Math.hypot(dx, dy);
      const ux = dx / len, uy = dy / len;
      const x1 = a.x + ux * (R + 4), y1 = a.y + uy * (R + 4), x2 = b.x - ux * (R + 12), y2 = b.y - uy * (R + 12);
      // push label off the line, away from the centre of the triangle
      const mx = (x1 + x2) / 2, my = (y1 + y2) / 2;
      const cx = 270, cy = 130;
      const ox = mx - cx, oy = my - cy, ol = Math.hypot(ox, oy) || 1;
      return { i, n, x1, y1, x2, y2, lx: mx + (ox / ol) * 22, ly: my + (oy / ol) * 22 };
    });
  const nameOf = (k: string) => biz.find((b) => b.key === k)?.name ?? k;
  const desc = edges.map((e) => `${nameOf(e.i.debtor)} owes ${nameOf(e.i.creditor)} ${fmt(e.i.amount)}`).join(". ");
  return (
    <svg viewBox="0 0 540 320" className="graph" role="img" aria-label={`Invoice circle. ${desc}.`}>
      <defs>
        <marker id="arrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="8" markerHeight="8" orient="auto-start-reverse">
          <path d="M0 0 L10 5 L0 10 z" fill="var(--accent)" />
        </marker>
      </defs>
      {edges.map((e) => (
        <g key={e.i.id || e.n}>
          <line className="edge" pathLength={1} style={{ animationDelay: `${0.5 + e.n * 0.45}s` }} x1={e.x1} y1={e.y1} x2={e.x2} y2={e.y2} stroke="var(--accent)" strokeWidth="2.5" markerEnd="url(#arrow)" />
          <text className="edge-label" style={{ animationDelay: `${0.9 + e.n * 0.45}s` }} x={e.lx} y={e.ly} textAnchor="middle" dominantBaseline="middle">{fmt(e.i.amount)}</text>
        </g>
      ))}
      {biz.map((b, i) => {
        const net = data.run.nets[b.key] ?? 0;
        const p = pos[b.key];
        return (
          <g key={b.key} className="node" style={{ animationDelay: `${i * 0.15}s` }}>
            <circle cx={p.x} cy={p.y} r={R} fill="var(--surface)" stroke="var(--line)" strokeWidth="2" />
            <text x={p.x} y={p.y + 1} textAnchor="middle" dominantBaseline="middle" className="node-initial">{b.name[0]}</text>
            <text x={p.x} y={p.y + R + 18} textAnchor="middle" className="node-name">{b.name}</text>
            <text x={p.x} y={p.y + R + 34} textAnchor="middle" className="node-net" fill={net < 0 ? "var(--error)" : "var(--success)"}>net {fmt(net, true)}</text>
          </g>
        );
      })}
    </svg>
  );
}
