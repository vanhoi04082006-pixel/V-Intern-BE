const {test}=require("node:test"),assert=require("node:assert/strict"),subject=require("./subject.cjs");
test("published fixture requirement",async()=>{
  assert.equal((await subject()).filter(Boolean).length,1);
});
