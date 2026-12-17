const {test}=require("node:test"),assert=require("node:assert/strict"),subject=require("./subject.cjs");
test("published fixture requirement",async()=>{
  assert.throws(()=>subject({qty:-1}));assert.equal(subject({qty:1}),1);
});
