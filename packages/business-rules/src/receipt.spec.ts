import { describe, it, expect } from "vitest";
import { receiptComparison, type ReceiptMeasurement } from "./receipt.js";
const base: ReceiptMeasurement = { method:"tank", basis:"net",confirmed:true,source:"Synthetic tank readings",before:"1071",after:"8661",sales:"7",bolNet:"7674" };
describe("independent receipt comparison",()=>{
 it("includes sales exactly once and preserves the signed gallon gap",()=>{expect(receiptComparison(base,"7674")).toMatchObject({received:"7597.0000",gap:"77.0000",bolGap:"77.0000",percent:1});});
 it("leaves supplier-only and unconfirmed quantities unknown",()=>{expect(receiptComparison({...base,method:"supplier_only"},"200").gap).toBeNull();expect(receiptComparison({...base,confirmed:false},"200").received).toBeNull();expect(receiptComparison({...base,sales:null},"200").received).toBeNull();});
 it("shows a 50 percent deficit and a signed overage without thresholds",()=>{expect(receiptComparison({...base,method:"direct",measured:"100"},"200").percent).toBe(50);expect(receiptComparison({...base,method:"direct",measured:"201"},"200").gap).toBe("-1.0000");});
 it("shows receipt with a missing invoice, without inventing a zero difference",()=>{expect(receiptComparison(base,null)).toMatchObject({received:"7597.0000",gap:null,percent:null});});
});
