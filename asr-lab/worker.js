'use strict';
// Model scripts are copied from official k2-fsa WASM demos by the build.
// Model data is loaded from the pinned release; no audio upload path exists.
var Module;
let recognizer=null,loading=false;
function fail(e){self.postMessage({type:'error',message:String(e?.message||e)});}

// Retry incomplete transfers from the last received byte. A server returning
// 200 instead of 206 is allowed, but must restart at byte zero.
async function downloadInto(url,target,start,length,label,emit,request=fetch,sleep=ms=>new Promise(r=>setTimeout(r,ms))){
 if(!length)return;
 let pos=0,attempt=0;
 while(pos<length){
  let reader,controller=new AbortController(),timer;
  const arm=()=>{clearTimeout(timer);timer=setTimeout(()=>controller.abort(),30000);};
  try{
   arm();
   const opts={credentials:'omit',signal:controller.signal};
   if(pos)opts.headers={Range:'bytes='+pos+'-'};
   const response=await request(url,opts);
   if(!response.ok)throw Error('HTTP '+response.status);
   if(response.status===200&&pos)pos=0;
   else if(response.status===206){
    const range=response.headers.get('Content-Range');
    if(range){const match=/^bytes (\d+)-(\d+)\/(\d+)$/.exec(range);if(!match||Number(match[1])!==pos||Number(match[3])!==length)throw Error('Некорректный диапазон');}
    else if(Number(response.headers.get('Content-Length'))!==length-pos)throw Error('Нельзя проверить диапазон загрузки');
   }else if(response.status!==200)throw Error('HTTP '+response.status);
   reader=response.body.getReader();
   let last=-1;
   while(true){
    arm();const {done,value}=await reader.read();if(done)break;
    if(pos+value.length>length)throw Error('Размер модели не совпал');
    target.set(value,start+pos);pos+=value.length;
    const percent=Math.floor(100*pos/length);
    if(percent!==last){emit(label+' '+percent+'%');last=percent;}
   }
   if(pos!==length)throw Error('Неполная загрузка');
   return;
  }catch(e){
   if(++attempt>5)throw Error(label+': загрузка прервалась ('+Math.floor(100*pos/length)+'%). '+String(e.message||e));
   emit(label+' '+Math.floor(100*pos/length)+'% · повтор '+attempt+'/5');
   await sleep(Math.min(8000,1000*2**(attempt-1)));
  }finally{clearTimeout(timer);controller.abort();try{await reader?.cancel();}catch{}}
 }
}

self.onmessage=async({data})=>{
 try{
  if(data.type==='init'){
   if(loading||recognizer)throw Error('Already initialized');loading=true;
   const m=data.model;
   if(!['sense','para'].includes(m.key)||!/^https:\/\/huggingface\.co\/csukuangfj\/sherpa-onnx-/.test(m.remote))throw Error('Invalid model configuration');
   const root=new URL(m.key+'/',self.location.href);
   const emit=text=>self.postMessage({type:'status',text});
   // Reassemble the verified official Emscripten package in memory.
   // The large ONNX file is fetched from its pinned public model repository.
   const packageBytes=new Uint8Array(m.packageBytes);
   const fetchInto=(url,start,length,label)=>downloadInto(url,packageBytes,start,length,label,emit);
   await fetchInto(new URL('prefix.bin',root).href,0,m.start,'Данные');
   await fetchInto(m.remote,m.start,m.end-m.start,'Модель');
   await fetchInto(new URL('suffix.bin',root).href,m.end,m.packageBytes-m.end,'Данные');
   const digest=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',packageBytes)),x=>x.toString(16).padStart(2,'0')).join('');
   if(digest!==m.packageHash)throw Error('Контрольная сумма модели не совпала');
   emit('Инициализация');
   let preloaded=packageBytes.buffer;
   Module={
    locateFile:(path)=>new URL(path,root).href,
    getPreloadedPackage:(name,size)=>{if(size!==m.packageBytes||!preloaded)throw Error('Invalid data package');const buffer=preloaded;preloaded=null;return buffer;},
    print:()=>{},printErr:()=>{},setStatus:text=>self.postMessage({type:'status',text:String(text||'Инициализация')}),
    onAbort:reason=>fail(reason||'WASM abort'),
    onRuntimeInitialized:()=>{
     try{
      const config={featConfig:{sampleRate:16000,featureDim:80},modelConfig:{tokens:'./tokens.txt',debug:0,numThreads:1,provider:'cpu'},decodingMethod:'greedy_search'};
      if(m.key==='sense')config.modelConfig.senseVoice={model:'./sense-voice.onnx',language:'zh',useInverseTextNormalization:0};
      else config.modelConfig.paraformer={model:'./paraformer.onnx'};
      recognizer=new OfflineRecognizer(config,Module);
      if(!recognizer.handle)throw Error('Recognizer initialization failed');
      self.postMessage({type:'ready'});
     }catch(e){fail(e);}
    }
   };
   importScripts(new URL('sherpa-onnx-asr.js',root).href,new URL('sherpa-onnx-wasm-main-vad-asr.js',root).href);
  }else if(data.type==='decode'){
   if(!recognizer||!(data.samples instanceof Float32Array))throw Error('Model not ready');
   let s;const started=performance.now();
   try{s=recognizer.createStream();s.acceptWaveform(16000,data.samples);recognizer.decode(s);const result=recognizer.getResult(s);const text=String(result.text||'').replace(/<\|.*?\|>/g,'').trim();self.postMessage({type:'result',text,decodeMs:Math.round(performance.now()-started),loadMs:data.loadMs});}
   finally{s?.free();}
  }else if(data.type==='dispose'){
   recognizer?.free();recognizer=null;self.close();
  }
 }catch(e){fail(e);}
};