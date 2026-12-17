const {test}=require("node:test"),assert=require("node:assert/strict"),subject=require("./subject.cjs");
test("published fixture requirement",async()=>{
  assert.equal(subject("<script>x</script>"),"<p>&lt;script&gt;x&lt;/script&gt;</p>");
});
