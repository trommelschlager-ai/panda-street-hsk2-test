'use strict';
const $=id=>document.getElementById(id);
let recorder=null,stream=null,recordTimer=0,clip=null,pcm=null,objectUrl=null,busy=false,epoch=0,worker=null,abortRun=null,report=[],warmModel=null;
function buttons(){const recording=!!recorder;$('record').disabled=recording||busy;$('stop').disabled=!recording;$('file').disabled=recording||busy;$('run').disabled=recording||busy||!pcm;$('cancel').disabled=!busy;$('copy').disabled=!report.length||busy;$('save').disabled=!clip;$('engines').disabled=busy;$('phrase').disabled=busy;$('whole').disabled=busy;$('release').disabled=busy||!warmModel;}
function status(s){$('status').textContent=s;}
$('phrase').onchange=()=>{$('target').textContent=$('phrase').value||'Свободная речь';};
async function accept(blob){
 const id=++epoch;pcm=null;clip=null;report=[];buttons();status('Декодирую запись…');let ctx;
 try{
  if(blob.size>30*1024*1024)throw Error('Файл больше 30 МБ');
  ctx=new (window.AudioContext||window.webkitAudioContext)();
  const decoded=await ctx.decodeAudioData(await blob.arrayBuffer());
  if(decoded.duration<.25||decoded.duration>20)throw Error('Нужна одна фраза длительностью 0,25–20 с');
  const offline=new OfflineAudioContext(1,Math.ceil(decoded.duration*16000),16000);
  const src=offline.createBufferSource();src.buffer=decoded;src.connect(offline.destination);src.start();
  const rendered=await offline.startRendering();if(id!==epoch)return;
  pcm=Float32Array.from(rendered.getChannelData(0));let sum=0;for(const x of pcm)sum+=x*x;
  const db=20*Math.log10(Math.max(1e-9,Math.sqrt(sum/pcm.length)));
  if(objectUrl)URL.revokeObjectURL(objectUrl);objectUrl=URL.createObjectURL(blob);
  $('player').src=objectUrl;$('player').hidden=false;clip=blob;
  $('info').textContent=(pcm.length/16000).toFixed(2)+' с · RMS '+db.toFixed(1)+' дБFS · 16 кГц';
  for(const k of ['sense','para']){$(k+'-text').textContent='—';$(k+'-meta').textContent='Готов к проверке';}
  status('Запись готова. Нажми «Сравнить модели».');
 }catch(e){if(id===epoch)status('Не удалось прочитать аудио: '+e.message);}
 finally{if(ctx)await ctx.close().catch(()=>{});buttons();}
}
$('file').onchange=()=>{const f=$('file').files[0];if(f)accept(f);};
$('record').onclick=async()=>{
 if(busy||recorder)return;
 $('record').disabled=true;
 try{
  stream=await navigator.mediaDevices.getUserMedia({audio:{channelCount:{ideal:1},echoCancellation:true,noiseSuppression:false,autoGainControl:false}});
  const r=new MediaRecorder(stream),parts=[];recorder=r;
  r.ondataavailable=e=>{if(e.data.size)parts.push(e.data);};
  r.onstop=()=>{clearTimeout(recordTimer);stream?.getTracks().forEach(t=>t.stop());stream=null;recorder=null;buttons();accept(new Blob(parts,{type:r.mimeType}));};
  r.onerror=()=>{clearTimeout(recordTimer);stream?.getTracks().forEach(t=>t.stop());stream=null;recorder=null;buttons();status('Ошибка записи микрофона');};
  r.start();recordTimer=setTimeout(()=>$('stop').click(),12000);status('Запись… произнеси одну фразу.');buttons();
 }catch(e){stream?.getTracks().forEach(t=>t.stop());stream=null;recorder=null;buttons();status('Микрофон недоступен: '+e.message);}
};
$('stop').onclick=()=>{if(recorder?.state==='recording')recorder.stop();};
function normalize(s){return s.normalize('NFKC').replace(/[\p{P}\s]/gu,'');}
// Constant gain only, no clipping or invented speech. Both engines get identical PCM.
function amplified(samples){
 let sum=0,peak=0;for(const x of samples){sum+=x*x;peak=Math.max(peak,Math.abs(x));}
 const rms=Math.sqrt(sum/samples.length);
 const gain=rms>0&&peak>0?Math.max(1,Math.min(4,10**(-20/20)/rms,.95/peak)):1;
 return {samples:Float32Array.from(samples,x=>x*gain),gainDb:20*Math.log10(gain)};
}
// Energy gate: conservative pauses only. No phonetic guesses, no target input.
function segmentSpeech(samples){
 const frame=320,pause=22,pad=3200,levels=[];
 for(let i=0;i<samples.length;i+=frame){let sum=0;const end=Math.min(i+frame,samples.length);for(let j=i;j<end;j++)sum+=samples[j]*samples[j];levels.push(Math.sqrt(sum/(end-i)));}
 const sorted=levels.slice().sort((a,b)=>a-b);
 const floor=sorted[Math.floor(sorted.length*.2)]||0,peak=sorted[sorted.length-1]||0;
 const threshold=Math.max(.002,Math.min(.04,peak*.16,Math.max(floor*2.8,peak*.055)));
 let first=-1,last=-1;const ranges=[];
 const push=()=>{if(first>=0&&last-first>=4)ranges.push({start:Math.max(0,first*frame-pad),end:Math.min(samples.length,(last+1)*frame+pad)});};
 for(let i=0;i<levels.length;i++){
  if(levels[i]<threshold)continue;
  if(first>=0&&i-last>pause){push();first=-1;}
  if(first<0)first=i;last=i;
 }
 push();
 // Preserve all input when evidence for safe segmentation is insufficient.
 if(!ranges.length||ranges.length>12)return [{start:0,end:samples.length}];
 return ranges;
}
function releaseModel(){
 const current=worker;worker=null;warmModel=null;
 current?.terminate();buttons();
}
$('release').onclick=()=>{releaseModel();status('Модель выгружена из оперативной памяти. Локальный кэш не удалён.');};
async function decode(key,model,samples,id,compareWhole){
 return new Promise((resolve,reject)=>{
  let done=false,deadline=0,loadMs=0,cacheHit=false,cacheSaved=false,cursor=0,whole=null,phase='segments';
  const started=performance.now(),ranges=segmentSpeech(samples),parts=[];
  const identity=key+':'+model.packageHash;
  const warmHit=!!worker&&warmModel?.identity===identity;
  if(!warmHit)releaseModel();
  const w=warmHit?worker:new Worker('worker.js?v=6');worker=w;
  const finish=(err,value)=>{
   if(done)return;done=true;clearTimeout(deadline);abortRun=null;
   if(err){if(worker===w)releaseModel();reject(err);return;}
   w.onmessage=null;
   w.onerror=()=>{if(worker===w){releaseModel();status('Модель выгружена после ошибки. Следующая проверка восстановит её из кэша.');}};
   resolve(value);
  };
  abortRun=()=>finish(Error('Отменено'));
  const arm=ms=>{clearTimeout(deadline);deadline=setTimeout(()=>finish(Error('Превышено время загрузки/обработки')),ms);};
  const send=copy=>{arm(phase==='whole'?300000:90000);w.postMessage({type:'decode',samples:copy,loadMs},[copy.buffer]);};
  const next=()=>{
   if(cursor<ranges.length){const range=ranges[cursor++];status(model.label+': фрагмент '+cursor+' / '+ranges.length);send(samples.slice(range.start,range.end));return;}
   if(compareWhole&&phase==='segments'){phase='whole';status(model.label+': дополнительная проверка целиком');send(Float32Array.from(samples));return;}
   const segmented={text:parts.map(p=>p.text).join(' '),decodeMs:parts.reduce((n,p)=>n+p.decodeMs,0),parts};
   finish(null,{text:segmented.text,decodeMs:segmented.decodeMs,loadMs,cacheHit,cacheSaved,warmHit,segmented,whole});
  };
  w.onerror=e=>finish(Error(e.message||'Ошибка worker'));
  w.onmessage=e=>{
   if(id!==epoch){finish(Error('Отменено'));return;}
   const m=e.data;
   if(m.type==='status'){status(model.label+': '+m.text);return;}
   if(m.type==='ready'){
    loadMs=Math.round(performance.now()-started);cacheHit=!!m.cacheHit;cacheSaved=!!m.cacheSaved;
    warmModel={identity,cacheHit,cacheSaved};next();return;
   }
   if(m.type==='result'){
    if(phase==='whole')whole={text:m.text,decodeMs:m.decodeMs};
    else{const range=ranges[cursor-1];parts.push({start:range.start/16000,end:range.end/16000,text:m.text,decodeMs:m.decodeMs});}
    next();return;
   }
   if(m.type==='error')finish(Error(m.message));
  };
  if(warmHit){cacheHit=warmModel.cacheHit;cacheSaved=warmModel.cacheSaved;loadMs=0;next();}
  else{arm(600000);w.postMessage({type:'init',model});}
 });
}
$('run').onclick=async()=>{
 if(!pcm||busy)return;
 const id=++epoch,expected=$('phrase').value,samples=pcm,compareWhole=$('whole').checked;busy=true;report=[];buttons();$('report').hidden=true;
 try{
  const res=await fetch('models.json',{cache:'no-store'});if(!res.ok)throw Error('Конфигурация моделей не опубликована');const models=await res.json();
  for(const key of ($('engines').value==='both'?['sense','para']:[$('engines').value])){
   if(id!==epoch)break;
   const model=models[key];$(key+'-text').textContent='…';$(key+'-meta').textContent=warmModel?.identity===key+':'+model.packageHash?'Модель в памяти':'Загрузка модели';
   try{
    const result=await decode(key,model,samples,id,compareWhole);if(id!==epoch)break;
    const exact=expected?normalize(result.text)===normalize(expected):null;
    $(key+'-text').textContent='По паузам: '+(result.text||'∅')+(result.whole?'\nЦеликом: '+(result.whole.text||'∅'):'');
    const source=result.warmHit?'в оперативной памяти':result.cacheHit?'из кэша':result.cacheSaved?'кэш сохранён':'без кэша';
    $(key+'-meta').textContent='По паузам '+result.decodeMs+' мс ('+result.segmented.parts.length+' фрагм.) · загрузка '+(result.loadMs/1000).toFixed(1)+' с · '+source+(exact===null?'':exact?' · текст совпал':' · текст отличается')+(result.whole?' · целиком '+result.whole.decodeMs+' мс':'')+'\n'+result.segmented.parts.map((p,i)=>(i+1)+'. '+p.start.toFixed(2)+'–'+p.end.toFixed(2)+' с: '+p.text+' ('+p.decodeMs+' мс)').join('\n');
    report.push({engine:model.label,modelRevision:model.revision,expected,text:result.text,loadMs:result.loadMs,decodeMs:result.decodeMs,exact,cacheHit:result.cacheHit,cacheSaved:result.cacheSaved,warmHit:result.warmHit,segmented:{...result.segmented,exact},whole:result.whole});
   }catch(e){if(id!==epoch)break;$(key+'-text').textContent='Ошибка';$(key+'-meta').textContent=e.message;report.push({engine:model.label,error:e.message});}
  }
  if(id===epoch)status('Сравнение закончено. Проверь текст, а не только скорость.');
 }catch(e){status(e.message);}
 finally{if(id===epoch){busy=false;buttons();$('report').textContent=JSON.stringify(report,null,2);}}
};
$('cancel').onclick=()=>{epoch++;abortRun?.();releaseModel();busy=false;buttons();status('Отменено');};
$('save').onclick=()=>{if(!clip)return;const a=document.createElement('a');a.href=objectUrl;a.download='panda-recording.'+(clip.type.includes('mp4')?'m4a':clip.type.includes('webm')?'webm':clip.type.includes('wav')?'wav':'audio');a.click();};
$('copy').onclick=async()=>{try{await navigator.clipboard.writeText(JSON.stringify(report,null,2));status('Результаты скопированы');}catch{$('report').hidden=false;}};
window.addEventListener('pagehide',()=>{epoch++;releaseModel();stream?.getTracks().forEach(t=>t.stop());clearTimeout(recordTimer);if(objectUrl)URL.revokeObjectURL(objectUrl);});
buttons();