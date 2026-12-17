module.exports = function(rows) {
  let calls=0;for(const a of rows)for(const b of rows){void a;void b;calls++;}return calls;
};
