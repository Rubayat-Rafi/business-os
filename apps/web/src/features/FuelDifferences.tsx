import { useState } from "react";
import { apiRequest, errorText } from "../api.ts";
export type Receipt = { method: string; basis: string; confirmed: boolean; source: string; notes?: string; before?: string; after?: string; sales?: string; measured?: string; bolGross?: string; bolNet?: string };
export type MeasurementLine = { deliveryId: string | null; grade: string; invoice: { number: string; gallons: string } | null; receipt?: Receipt | null; receiptComparison?: { tankRise: string | null; received: string | null; gap: string | null; percent: number | null; bolGap: string | null; status: string } };
type Load = { key: string; ticket: string | null; deliveryDate: string | null; location: { name: string }; supplier: { name: string } | null; lines: MeasurementLine[] };
const number = (v: string | number | null | undefined) => v == null ? "â€”" : Number(v).toLocaleString("en-US", { maximumFractionDigits: 4 });
export function FuelDifferences({ loads, token, onChanged }: { loads: Load[]; token: string; onChanged: () => void }) {
  const [product, setProduct] = useState(""), [vendor, setVendor] = useState("");
  const [editing, setEditing] = useState<MeasurementLine | null>(null), [error, setError] = useState(""), [busy, setBusy] = useState(false);
  const [draft, setDraft] = useState<Receipt>({ method: "tank", basis: "unknown", confirmed: false, source: "" });
  const rows = loads.flatMap(load => load.lines.map(line => ({ load, line }))).filter(({load,line}) => (!product || line.grade === product) && (!vendor || load.supplier?.name === vendor));
  function exportRows() {
    const data = [["Date","Store","Supplier","Ticket","Product","Invoice","Billed gallons","BOL gross","BOL net","Tank rise","Received","Difference gallons","Difference percent","Status"], ...rows.map(({load:l,line:r}) => [l.deliveryDate,l.location.name,l.supplier?.name,l.ticket,r.grade,r.invoice?.number,r.invoice?.gallons,r.receipt?.bolGross,r.receipt?.bolNet,r.receiptComparison?.tankRise,r.receiptComparison?.received,r.receiptComparison?.gap,r.receiptComparison?.percent,r.receiptComparison?.status])];
    const cell = (v: unknown) => { const s=String(v??""); return '"' + (/^[=+@-]/.test(s) && !/^-?\d+(\.\d+)?$/.test(s) ? "'"+s : s).replaceAll('"','""')+'"'; };
    const a=document.createElement("a"); a.href=URL.createObjectURL(new Blob(["\ufeff"+data.map(r=>r.map(cell).join(",")).join("\r\n")],{type:"text/csv;charset=utf-8"})); a.download="fuel-differences.csv";a.click();setTimeout(()=>URL.revokeObjectURL(a.href),1000);
  }
  async function save() {
    if (!editing?.deliveryId) return;
    setBusy(true);setError("");
    try { await apiRequest(`/fuel/loads/${editing.deliveryId}/receipt`,{token,method:"POST",body:Object.fromEntries(Object.entries(draft).map(([k,v])=>[k,v===""&&k!=="source"?null:v]))});setEditing(null);onChanged(); }
    catch(e){setError(errorText(e));}finally{setBusy(false);}
  }
  return <div className="card">
    <div className="row between"><div><h2>Gallons received</h2><p className="muted">Compare billing, loading tickets and measured receipts. All differences remain visible.</p></div><button className="btn" onClick={exportRows}>Export CSV</button></div>
    <div className="row"><label>Product <select value={product} onChange={e=>setProduct(e.target.value)}><option value="">All products</option>{[...new Set(loads.flatMap(l=>l.lines.map(r=>r.grade)))].map(g=><option key={g}>{g}</option>)}</select></label><label>Supplier <select value={vendor} onChange={e=>setVendor(e.target.value)}><option value="">All suppliers</option>{[...new Set(loads.map(l=>l.supplier?.name).filter(Boolean))].map(g=><option key={g}>{g}</option>)}</select></label></div>
    <div className="table-wrap"><table><thead><tr>{["Delivery / store","Product","Billed gal","BOL gross / net","Tank rise","Received gal","Gap gal","Gap %","Evidence"].map(h=><th key={h}>{h}</th>)}</tr></thead><tbody>
      {rows.map(({load:l,line:r},i)=><tr key={l.key+i}><td>{l.deliveryDate}<br/>{l.location.name}<br/><small>{l.supplier?.name} Â· {l.ticket}</small></td><td>{r.grade}<br/><small>{r.invoice?.number}</small></td><td className="num">{number(r.invoice?.gallons)}</td><td className="num">{number(r.receipt?.bolGross)} / {number(r.receipt?.bolNet)}</td><td className="num">{number(r.receiptComparison?.tankRise)}</td><td className="num">{number(r.receiptComparison?.received)}</td><td className="num">{number(r.receiptComparison?.gap)}</td><td className="num">{number(r.receiptComparison?.percent)}{r.receiptComparison?.percent!=null?"%":""}</td><td><small>{r.receiptComparison?.status ?? "Evidence needed"}</small>{r.deliveryId&&<button className="btn btn-sm" onClick={()=>{setEditing(r);setError("");setDraft(r.receipt??{method:"tank",basis:"unknown",confirmed:false,source:""});}}>Edit measurement</button>}</td></tr>)}
    </tbody></table>{rows.length===0&&<p>No deliveries in the selected period.</p>}</div>
    {editing&&<div className="card"><h3>{editing.grade} Â· Receipt measurement</h3>{error&&<p role="alert">{error}</p>}<div className="form-grid">
      <label>Evidence method<select value={draft.method} onChange={e=>setDraft({...draft,method:e.target.value,confirmed:false})}><option value="tank">Before and after readings</option><option value="direct">Measured receipt</option><option value="supplier_only">Supplier paperwork only</option></select></label>
      <label>Volume basis<select value={draft.basis} onChange={e=>setDraft({...draft,basis:e.target.value,confirmed:false})}><option value="unknown">Unconfirmed</option><option value="gross">Gross gallons</option><option value="net">Temperature adjusted net</option></select></label>
      {(draft.method==="tank"?["before","after","sales","bolGross","bolNet"]:["measured","bolGross","bolNet"]).map(k=><label key={k}>{{before:"Before gallons",after:"After gallons",sales:"Sales during drop (enter 0 if none)",measured:"Measured gallons",bolGross:"BOL gross gallons",bolNet:"BOL net gallons"}[k]}<input inputMode="decimal" value={String(draft[k as keyof Receipt]??"")} onChange={e=>setDraft({...draft,[k]:e.target.value,confirmed:false})}/></label>)}
      <label>Source and timestamps<input value={draft.source} onChange={e=>setDraft({...draft,source:e.target.value})} placeholder="Tank report, time window or document reference"/></label><label>Notes<input value={draft.notes??""} onChange={e=>setDraft({...draft,notes:e.target.value})}/></label>
    </div><label><input type="checkbox" checked={draft.confirmed} onChange={e=>setDraft({...draft,confirmed:e.target.checked})}/> I verified the volume basis, allocation, sales and other tank movements. The invoiced quantity uses the same basis.</label><div className="row"><button className="btn btn-primary" disabled={busy} onClick={()=>void save()}>Save measurement</button><button className="btn" onClick={()=>setEditing(null)}>Cancel</button></div></div>}
  </div>;
}
