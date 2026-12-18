import { useState } from "react";
export function PriceNoticePaste({ onRead }: { onRead: (date: string, entries: Array<{grade: string; price: string}>) => void }) {
  const [text,setText]=useState(""),[message,setMessage]=useState("");
  function read() {
    const match=text.match(/(?:effective date[:\s]*|from\s+)(\d{1,2})\/(\d{1,2})\/(\d{2,4})/i);
    const date=match ? `${match[3]!.length===2?"20":""}${match[3]}-${match[1]!.padStart(2,"0")}-${match[2]!.padStart(2,"0")}` : "";
    const entries: Array<{grade:string;price:string}>=[];
    for (const line of text.split(/\r?\n/)) {
      const grade=line.match(/\b(reg(?:ular)?|prem(?:ium)?|diesel|e10 87 gas|e10 premium gas|clear diesel)\b/i)?.[1];
      const prices=[...line.matchAll(/\b\d{1,2}\.\d{2,6}\b/g)].map(m=>m[0]);
      if(!grade||!prices.length)continue;
      const canonical=/prem/i.test(grade)?"Premium":/diesel/i.test(grade)?"Diesel":"Regular";
      entries.push({grade:canonical+(/non[ -]?ethanol/i.test(line)?" non-ethanol":""),price:prices[prices.length-1]!});
    }
    onRead(date,entries);setMessage(entries.length ? "Prices filled below. Confirm supplier, store, effective dates, tax and freight before saving." : "No prices found. Enter them below.");
  }
  return <details className="inline-edit-box" style={{ marginTop: 0 }}><summary>Paste a supplier price notification</summary><div className="stack" style={{ gap: "0.65rem", marginTop: "0.65rem" }}><label>Notification text<textarea rows={7} value={text} onChange={e=>setText(e.target.value)} /></label><div className="row"><button className="btn btn-sm" type="button" onClick={read}>Fill price form</button>{message && <span className="small muted" role="status">{message}</span>}</div></div></details>;
}
