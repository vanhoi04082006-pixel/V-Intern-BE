const {test}=require("node:test"),assert=require("node:assert/strict"),subject=require("./subject.cjs");
test("published fixture requirement",async()=>{
  assert.equal(subject("1 OR 1=1"),"SELECT * FROM users WHERE id=@0");
});
