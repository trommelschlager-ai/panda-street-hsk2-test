'use strict';
// Model scripts are copied from official k2-fsa WASM demos by the build.
// Model data is loaded from the pinned release; no audio upload path exists.
var Module;
let recognizer=null,loading=false;
function fail(e){self.postMessage({type:'error',message:String(e?.message||e)});}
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
   const fetchInto=async(url,start,length,label)=>{
    if(length===0)return;
    const response=await fetch(url,{credentials:'omit'});
    if(!response.ok)throw Error(label+' HTTP '+response.status);
    let pos=0;const reader=response.body.getReader();
    while(true){const {done,value}=await reader.read();if(done)break;if(pos+value.length>length)throw Error(label+' size mismatch');packageBytes.set(value,start+pos);pos+=value.length;emit(label+' '+Math.floor(100*pos/length)+'%');}
    if(pos!==length)throw Error(label+' incomplete');
   };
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
   finally{s?.free();recognizer.free();recognizer=null;}
  }
 }catch(e){fail(e);}
};