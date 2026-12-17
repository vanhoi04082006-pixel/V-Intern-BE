module.exports = function(rows) {
  const left=rows.map(x=>x*2);const right=rows.map(x=>x*2);return {left,right};
};
