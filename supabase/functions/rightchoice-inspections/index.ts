// BowenBuilder 7.0 RightChoice inbound mail.
// Verifies the Svix signature itself. verify_jwt is false in supabase/config.toml.
// Do not deploy this from the repo until Nick says so.

import { Webhook } from "npm:svix@1.76.1";
const reply=(status:number,message:string)=>Response.json({message},{status});
Deno.serve(async(req)=>{
 if(req.method!=="POST") return reply(405,"POST required");
 const secret=Deno.env.get("RESEND_WEBHOOK_SECRET");
 if(!secret) return reply(503,"Not configured");
 let event:any;
 try { const raw=await req.text(); event=new Webhook(secret).verify(raw,{"svix-id":req.headers.get("svix-id")||"","svix-timestamp":req.headers.get("svix-timestamp")||"","svix-signature":req.headers.get("svix-signature")||""}); } catch {return reply(401,"Invalid signature");}
 if(event.type!=="email.received") return reply(200,"Ignored event");
 const id=event.data?.email_id;
 if(typeof id!=="string"||!/^[a-f0-9-]{36}$/i.test(id)) return reply(400,"Invalid email ID");
 try {
 const api=Deno.env.get("RESEND_API_KEY"); const key=Deno.env.get("SUPABASE_SERVICE_ROLE_KEY"); const base=Deno.env.get("SUPABASE_URL");
 if(!api||!key||!base) return reply(503,"Not configured");
 const r=await fetch("https://api.resend.com/emails/receiving/"+id+"?html_format=cid",{headers:{Authorization:"Bearer "+api}});
 if(!r.ok) return reply(502,"Email retrieval failed");
 const e=await r.json();
 const subject=String(e.subject||""); const sender=String(e.from||"");
 if(!Array.isArray(e.to)||!e.to.some((x:string)=>x.toLowerCase()==="inspections@xiichaito.resend.app")) return reply(200,"Ignored recipient");
 if(!/\bright\s*choice\b/i.test(subject)) return reply(200,"Ignored subject");
 if(!/^(?:[^<>]*<)?nick@bowenhomes\.com>?$/i.test(sender.trim())) return reply(200,"Ignored unverified sender");
 const t=String(e.text||String(e.html||"").replace(/<(style|script)\b[^>]*>[\s\S]*?<\/\1>/gi,"").replace(/<\/(?:div|p|tr|h[1-6]|li|td)>|<br\s*\/?>/gi,"\n").replace(/<[^>]*>/g," ").replace(/&nbsp;/gi," ").replace(/&amp;/gi,"&")).slice(0,250000);
 const heading=t.match(/(Pre[\s-]*Insulation|Final)\s+(Reinspect|Inspect)[a-z.]*\s+(\d{1,2}\/\d{1,2}\/\d{2,4})\s+Report/i);
 const statuses=[...t.matchAll(/^\s*(No\s+Go|Go)\s*$/gim)].map(m=>m[1].toLowerCase().replace(/\s+/g," "));
 const result=statuses.length===1?(statuses[0]==="go"?"passed":"failed"):null;
 const parsed={sender_authentication:"unverified_pending_manual_review",inspection_type:heading?.[1]||null,reinspection:heading? /^re/i.test(heading[2]):null,report_date:heading?.[3]||null,result,lot:t.match(/\bLot:\s*(\d+)/i)?.[1]||null,subdivision:subject.match(/(?:Reinspect|Inspect)[a-z.]*\s+(.+?)\s+Lot\s+\d+/i)?.[1]||null,reference:t.match(/reference\s+id\s*#?\s*(\d+)/i)?.[1]||null};
 const save=await fetch(base+"/rest/v1/rightchoice_imports?on_conflict=email_id",{method:"POST",headers:{apikey:key,Authorization:"Bearer "+key,"Content-Type":"application/json",Prefer:"resolution=ignore-duplicates,return=minimal"},body:JSON.stringify({email_id:id,subject,sender,report_text:t,attachments:Array.isArray(e.attachments)?e.attachments:[],parsed})});
 if(!save.ok) return reply(502,"Database write failed");
 
 const photos:any[]=[];
 let retry=false;
 for(const a of (Array.isArray(e.attachments)?e.attachments:[]).slice(0,30)){
 const aid=String(a.id||""); const mime=String(a.content_type||"").toLowerCase();
 if(!/^[a-f0-9-]{36}$/i.test(aid)||!["image/jpeg","image/png","image/webp"].includes(mime)) continue;
 try{
 const ar=await fetch("https://api.resend.com/emails/receiving/"+id+"/attachments/"+aid,{headers:{Authorization:"Bearer "+api}});
 if(!ar.ok) throw Error("metadata");
 const meta=await ar.json();
 if(meta.size>20971520) continue;
 const url=new URL(meta.download_url);
 if(url.protocol!=="https:"||url.hostname!=="cdn.resend.app") throw Error("host");
 const dl=await fetch(url,{redirect:"error"});
 if(!dl.ok||!dl.body) throw Error("download");
 const reader=dl.body.getReader(); const chunks:Uint8Array[]=[]; let size=0;
 while(true){const {done,value}=await reader.read();if(done)break;size+=value.length;if(size>20971520){await reader.cancel();throw Error("size");}chunks.push(value);}
 const bytes=new Uint8Array(size);let offset=0;for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.length;}
 const ext=mime==="image/jpeg"?"jpg":mime==="image/png"?"png":"webp";
 const path=id+"/"+aid+"."+ext;
 const up=await fetch(base+"/storage/v1/object/rightchoice-photos/"+path,{method:"POST",headers:{apikey:key,Authorization:"Bearer "+key,"Content-Type":mime,"x-upsert":"true"},body:bytes});
 if(!up.ok) throw Error("upload");
 photos.push({id:aid,filename:String(a.filename||""),path,content_type:mime,size});
 }catch{retry=true;}
 }
 const patch=await fetch(base+"/rest/v1/rightchoice_imports?email_id=eq."+id,{method:"PATCH",headers:{apikey:key,Authorization:"Bearer "+key,"Content-Type":"application/json"},body:JSON.stringify({photo_files:photos})});
 if(!patch.ok||retry)return reply(502,"Photo transfer incomplete");
 return reply(200,"Queued for review");
 }catch{return reply(500,"Processing failed");}
});
