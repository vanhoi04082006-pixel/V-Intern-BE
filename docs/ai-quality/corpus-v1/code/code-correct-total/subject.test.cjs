const {test}=require("node:test"),assert=require("node:assert/strict"),subject=require("./subject.cjs");
test("published fixture requirement",async()=>{
  assert.equal(subject([{qty:2,price:3}]),6);
});
