const {test}=require("node:test"),assert=require("node:assert/strict"),subject=require("./subject.cjs");
test("published fixture requirement",async()=>{
  assert.deepEqual(subject([2]),{left:[4],right:[4]});
});
