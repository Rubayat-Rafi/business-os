import { describe, it, expect } from "vitest";
import { groupDocument } from "./packet.js";
const reading=(text:string)=>({method:"pdf_text" as const,text,pages:text.split("\f").length,ocrConfidence:null,warnings:[]});
describe("packet boundaries",()=>{
 it("keeps continuations and signed credits attached",()=>{const g=groupDocument(reading("Invoice # AB123\nItem 1\fContinued\fCredit -7.96\nTotal 12.00\fInvoice # AB124\nTotal 30.00"));expect(g.map(x=>x.pages)).toEqual([[1,2,3],[4]]);expect(g[0]!.text).toContain("-7.96");});
 it("allows explicit boundaries to override automatic ones",()=>{expect(groupDocument(reading("Invoice # AB123\fInvoice # AB124\fContinued"),[1,3]).map(g=>g.pages)).toEqual([[1,2],[3]]);});
 it("splits each independent page 1 and covers every page",()=>{expect(groupDocument(reading("Invoice\nPage 1 of 1\fInvoice\nPage 1 of 1")).map(g=>g.pages)).toEqual([[1],[2]]);});
});
