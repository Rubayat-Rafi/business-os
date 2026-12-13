import { useEffect, useState } from "react";
type Item = { description?: string; quantity?: string | null; unitPrice?: string | null; amount?: string | null; productCode?: string | null; unit?: string | null; evidence?: string };
export function InvoiceLinesEditor({ value, onChange, disabled }: { value: Item[]; onChange: (items: Item[]) => void; disabled: boolean }) {
  const [items,setItems]=useState(value);
  useEffect(()=>setItems(value),[value]);
  function update(next: Item[]){setItems(next);onChange(next);}
  const total=items.reduce((s,l)=>s+(Number(l.amount)||0),0);
  return <details><summary>Edit extracted invoice lines · {items.length} rows</summary><p className="hint">Keep fees and credits as separate signed amounts. Quantities follow the supplier’s units. Product mapping for inventory appears below.</p><div className="table-wrap"><table><thead><tr>{["Description","Code","Qty","Unit","Rate","Amount",""].map((k,i)=><th key={i}>{k}</th>)}</tr></thead><tbody>{items.map((l,i)=><tr key={i}>{(["description","productCode","quantity","unit","unitPrice","amount"] as const).map(k=><td key={k}><input aria-label={`Row ${i+1} ${k}`} disabled={disabled} value={l[k]??""} onChange={e=>update(items.map((r,j)=>j===i?{...r,[k]:e.target.value}:r))}/></td>)}<td><button type="button" disabled={disabled} onClick={()=>update(items.filter((_,j)=>j!==i))}>Remove</button></td></tr>)}</tbody></table></div><p>Line amounts total {total.toLocaleString("en-US",{style:"currency",currency:"USD"})}</p><button type="button" className="btn btn-sm" disabled={disabled} onClick={()=>update([...items,{description:"",quantity:null,unitPrice:null,amount:null}])}>Add line or credit</button></details>;
}
