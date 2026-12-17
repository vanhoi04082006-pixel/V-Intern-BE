const {test}=require("node:test"),assert=require("node:assert/strict"),subject=require("./subject.cjs");
test("published fixture requirement",async()=>{
  assert.equal(subject({expectedVersion:1,currentVersion:2}).applied,false);
});
