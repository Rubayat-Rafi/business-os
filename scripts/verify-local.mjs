import net from 'node:net';
console.log('Web', (await fetch('http://localhost:5173/')).status);
console.log('API', (await fetch('http://localhost:3001/api/v1/health')).status);
const socket=net.createConnection({host:'127.0.0.1',port:5433});
let buffer=Buffer.alloc(0),sent=false;
await new Promise((resolve,reject)=>{
 socket.on('error',reject);
 socket.on('connect',()=>{
 const params=Buffer.from('user\0postgres\0database\0postgres\0\0');
 const msg=Buffer.alloc(8+params.length);msg.writeInt32BE(msg.length);msg.writeInt32BE(196608,4);params.copy(msg,8);socket.write(msg);
 });
 socket.on('data',chunk=>{
 buffer=Buffer.concat([buffer,chunk]);
 while(buffer.length>=5){
 const type=String.fromCharCode(buffer[0]),len=buffer.readInt32BE(1);
 if(buffer.length<len+1)return;
 const body=buffer.subarray(5,len+1);buffer=buffer.subarray(len+1);
 if(type==='E'){reject(new Error(body.toString()));socket.end();return;}
 if(type==='D'){
 let pos=2,vals=[];
 for(let n=body.readInt16BE(0);n>0;n--){const size=body.readInt32BE(pos);pos+=4;vals.push(body.subarray(pos,pos+size).toString());pos+=size;}
 console.log('Database rate precision',vals.join(' / '));
 }
 if(type==='Z'){
 if(sent){socket.end();resolve();return;}
 sent=true;
 const sql=Buffer.from("SELECT table_name,column_name,numeric_scale::text FROM information_schema.columns WHERE table_name IN ('PriceNotice','InvoiceLine') AND column_name IN ('quotedUnitPrice','invoicedUnitPrice');\0");
 const q=Buffer.alloc(sql.length+5);q[0]=81;q.writeInt32BE(sql.length+4,1);sql.copy(q,5);socket.write(q);
 }
 }
 });
});

