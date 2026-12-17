const {test}=require("node:test"),assert=require("node:assert/strict"),subject=require("./subject.cjs");
test("published fixture requirement",async()=>{
  assert.ok(subject(Array.from({length:20},(_,i)=>i))<=20);
});
