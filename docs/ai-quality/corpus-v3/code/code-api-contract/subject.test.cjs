const {test}=require("node:test"),assert=require("node:assert/strict"),subject=require("./subject.cjs");
test("published fixture requirement",async()=>{
  assert.deepEqual(Object.keys(subject([])).sort(),["items","total"]);
});
