const path=require('node:path');
/** Native node:test records, not a Jest result or an open-handle measurement. */
function validateNativeBrowserReport(raw,cases){
 if(typeof raw!=='string'||Buffer.byteLength(raw)>4194304||!Array.isArray(cases)||!cases.length||cases.length>100||new Set(cases).size!==cases.length)throw Error('Bounded native browser result required');
 const events=raw.split(/\r?\n/).filter(line=>line.trim()).map(line=>JSON.parse(line));if(!events.length||events.length>256)throw Error('Incomplete native result');
 if(events.some(event=>!['test:pass','test:fail','test:plan','test:summary'].includes(event.type)))throw Error('Unexpected native result');
 const summaries=events.filter(event=>event.type==='test:summary');if(summaries.length!==1||events.at(-1)!==summaries[0])throw Error('Native completion missing');
 const summary=summaries[0].data,counts=summary?.counts;
 if(summary?.success!==true||counts?.tests!==cases.length||counts.passed!==cases.length||counts.suites!==1||counts.topLevel!==1||['failed','cancelled','skipped','todo'].some(key=>counts[key]!==0))throw Error('Native failures, skips or incomplete counts');
 const tests=events.filter(event=>event.data?.details?.type==='test'),suites=events.filter(event=>event.data?.details?.type==='suite'),plans=events.filter(event=>event.type==='test:plan');
 if(tests.length!==cases.length||suites.length!==1||suites[0].type!=='test:pass'||plans.length!==2||!plans.some(row=>row.data.nesting===1&&row.data.count===cases.length)||!plans.some(row=>row.data.nesting===0&&row.data.count===1))throw Error('Native registration incomplete');
 for(let index=0;index<tests.length;index++){
  const event=tests[index],data=event.data;
  if(event.type!=='test:pass'||data.name!==cases[index]||data.nesting!==1||data.testNumber!==index+1||path.resolve(data.file??'').toLowerCase()!==path.join(__dirname,'native-browser-entry.cjs').toLowerCase()||data.skip!==undefined&&data.skip!==false||data.todo!==undefined&&data.todo!==false||!Number.isFinite(data.details.duration_ms)||data.details.duration_ms<0)throw Error('Native case mismatch');
 }
 return {passed:cases.length,suites:1,engine:'node:test'};
}
module.exports={validateNativeBrowserReport};
