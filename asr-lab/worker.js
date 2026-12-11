'use strict';
// Model scripts are copied from official k2-fsa WASM demos by the build.
// Model data is loaded from the pinned release; no audio upload path exists.
var Module;
let recognizer=null,loading=false;
function fail(e){self.postMessage({type:'error',message:String(e?.message||e)});}
self.onmessage=({data})=>{
 try{
  if(data.type==='init'){
   if(loading||recognizer)throw Error('Already initialized');loading=true;
   const m=data.model;
   if(!['sense','para'].includes(m.key)||!/^https:\/\/huggingface\.co\/spaces\/k2-fsa\//.test(m.remote))throw Error('Invalid model configuration');
   const root=new URL(m.key+'/',self.location.href);
   Module={
    locateFile:(path)=>path.endsWith('.data')?new URL(path,m.remote).href:new URL(path,root).href,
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