const {test}=require("node:test"),assert=require("node:assert/strict"),subject=require("./subject.cjs");
test("published fixture requirement",async()=>{
  assert.equal(subject({requests:[{id:"same"},{id:"same"}]}).length,1);
});
