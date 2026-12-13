const base='http://localhost:3001/api/v1';
async function api(path,body,token){const res=await fetch(base+path,{method:body?'POST':'GET',headers:{'Content-Type':'application/json',...(token?{Authorization:'Bearer '+token}:{})},body:body?JSON.stringify(body):undefined});const data=await res.json();if(!res.ok)throw new Error(path+' '+JSON.stringify(data));return data;}
const auth=await api('/auth/login',{email:'owner@starmike-synth.local',password:'BusinessOS-Dev-2026!'});
const token=auth.accessToken,me=await api('/me',null,token),store=me.accessibleLocations[0].id;
const board=await api('/fuel/board',null,token);
if(!board.loads.some(l=>l.ticket==='LOCAL-EXAMPLE-200')){
 const logged=await api('/fuel/loads',{locationId:store,supplierName:'Local walkthrough (synthetic)',ticket:'LOCAL-EXAMPLE-200',deliveredAt:new Date().toISOString(),lines:[{grade:'Regular',gallons:'200',dayPrice:'2.50'}],note:'Synthetic example created only to demonstrate the local gallons comparison table.'},token);
 await api('/fuel/loads/'+logged.deliveryIds[0]+'/receipt',{method:'direct',basis:'net',confirmed:true,measured:'100',bolGross:'202',bolNet:'200',source:'Synthetic walkthrough measurement. Demonstration values only.'},token);
 await api('/fuel/invoices/enter',{locationId:store,supplierName:'Local walkthrough (synthetic)',invoiceNumber:'LOCAL-EXAMPLE-INVOICE-200',invoiceDate:new Date().toISOString().slice(0,10),ticket:'LOCAL-EXAMPLE-200',lines:[{grade:'Regular',gallons:'200',unitPrice:'2.50'}]},token);
}
const sample='LOCAL WALKTHROUGH SUPPLIER (SYNTHETIC)\nINVOICE\nInvoice #: LOCAL-RECEIPT-1001\nDate: 12/13/2026\n049000028911 Cola 20oz 24pk  5 cs  $18.50  $92.50\n012000161155 Lemon Lime 12oz 12pk  3 cs  $9.75  $29.25\nSubtotal: $121.75\nTotal Due: $121.75';
const uploaded=await api('/intake/queue',{locationId:store,fileName:'local-walkthrough-receipt.txt',mimeType:'text/plain',contentBase64:Buffer.from(sample).toString('base64'),targetHint:'inventory'},token);
console.log(JSON.stringify({store,exampleTicket:'LOCAL-EXAMPLE-200',receiptJob:uploaded.jobId}));
