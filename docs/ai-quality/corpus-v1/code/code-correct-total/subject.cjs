module.exports = function(rows) {
  return rows.reduce((sum,row)=>sum+row.qty*row.price,0);
};
