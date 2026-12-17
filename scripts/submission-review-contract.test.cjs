require('./project-storage.cjs')();
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const be=path.resolve(__dirname,'..'),fe=path.resolve(be,'../V-INTERN FE'),ts=require('typescript');
function load(file,dependencies){
  const source=fs.readFileSync(file,'utf8'),result=ts.transpileModule(source,{fileName:file,compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.ReactJSX,experimentalDecorators:true},reportDiagnostics:true});
  assert.equal(result.diagnostics?.filter(row=>row.category===ts.DiagnosticCategory.Error).length,0,'Source must parse');
  const module={exports:{}};
  vm.runInNewContext('(function(require,module,exports){'+result.outputText+'\n})',{},{filename:file})((name)=>{if(!Object.hasOwn(dependencies,name))throw Error('Unexpected dependency '+name);return dependencies[name];},module,module.exports);
  return module.exports;
}
const {assertAcceptedCodeReview}=load(path.join(be,'src/submissions/submission-review-gate.ts'),{'@nestjs/common':require('@nestjs/common')});
for(const status of ['queued','waiting_ai','running','failed','cancelled','needs_changes','inconclusive'])test('persisted gate rejects '+status,()=>{
  assert.throws(()=>assertAcceptedCodeReview('a'.repeat(40),{status,headSha:'a'.repeat(40)}),error=>error.getStatus()===409&&error.getResponse().code==='AI_REVIEW_REQUIRED');
});
test('persisted gate rejects absent review, absent SHA and another commit',()=>{
  for(const [sha,review] of [['a'.repeat(40),undefined],[null,{status:'awaiting_instructor',headSha:''}],['',{status:'awaiting_instructor',headSha:''}],['a'.repeat(40),{status:'awaiting_instructor',headSha:'b'.repeat(40)}]])assert.throws(()=>assertAcceptedCodeReview(sha,review));
});
test('persisted gate permits the accepted immutable commit',()=>assert.doesNotThrow(()=>assertAcceptedCodeReview('a'.repeat(40),{status:'awaiting_instructor',headSha:'a'.repeat(40)})));
const react=require(path.join(fe,'node_modules/react')),render=require(path.join(fe,'node_modules/react-dom/server')).renderToStaticMarkup;
const jsx=require(path.join(fe,'node_modules/react/jsx-runtime'));
const {CodeReviewReport,SubmissionFeedback}=load(path.join(fe,'src/components/product/code-review-result.tsx'),{'react/jsx-runtime':jsx});
const {notificationOutcome}=load(path.join(fe,'src/lib/notification-presentation.ts'),{});
test('notification severity uses server outcome, not title or score guesses',()=>{
  assert.equal(notificationOutcome('task.ai_review.needs_changes'),'needs_changes');assert.equal(notificationOutcome('task.reviewed.rework'),'needs_changes');
  assert.equal(notificationOutcome('task.reviewed.approved'),'approved');
  for(const type of [undefined,'task.ai_review.failed','task.ai_review.waiting_ai','task.ai_review','unknown'])assert.equal(notificationOutcome(type),null);
});
const result={score:45,summary:'<script>alert(1)</script>\nCần kiểm tra quyền.',findings:[{severity:'major',file:'src/task.ts',line:12,message:'Kiểm tra quyền trước khi ghi.'}],limitations:[]};
test('rendered rejection separates score, findings, trusted checks and next action safely',()=>{
  const html=render(react.createElement(CodeReviewReport,{review:{status:'needs_changes',result,evidence:{tests:{status:'completed',passed:1,failed:1,summary:'Một lỗi.',checks:[{name:'Ownership',passed:false,log:'Expected 403'}]}}}}));
  for(const text of ['data-outcome="needs_changes"','role="alert"','var(--danger)','45/100','Nhận xét tổng quan','Vấn đề cần sửa','Kết quả kiểm thử','Bước tiếp theo','src/task.ts:12','Nghiêm trọng','Expected 403','&lt;script&gt;'])assert.ok(html.includes(text),text);
  assert.ok(!html.includes('<script>'));
});
test('technical and inconclusive outcomes do not render a rejected task',()=>{
  for(const status of ['failed','inconclusive','waiting_ai']){
    const html=render(react.createElement(CodeReviewReport,{review:{status,result:null,evidence:null}}));
    assert.ok(!html.includes('data-outcome="needs_changes"'));
    assert.ok(!html.includes('Bài nộp chưa đạt'));
  }
});
test('official feedback is structured and escaped, with no pending approval after confirmation',()=>{
  const html=render(react.createElement(SubmissionFeedback,{entry:{status:'approved',score:85,feedback:'Đã kiểm tra.\n<img src=x onerror=alert(1)>'}}));
  for(const text of ['data-outcome="approved"','Giảng viên đã duyệt bài','Điểm chính thức','85/100','Nhận xét của giảng viên','Bước tiếp theo','whitespace-pre-wrap','&lt;img'])assert.ok(html.includes(text),text);
  assert.ok(!html.includes('<img'));
  const report=render(react.createElement(CodeReviewReport,{officialStatus:'approved',review:{status:'awaiting_instructor',result,evidence:null}}));
  assert.ok(!report.includes('Chờ giảng viên'));
});
