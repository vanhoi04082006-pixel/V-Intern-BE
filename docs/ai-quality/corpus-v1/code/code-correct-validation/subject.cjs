module.exports = function(rows) {
  if(!Number.isInteger(rows.qty)||rows.qty<1||rows.qty>100)throw Error("Invalid");return rows.qty;
};
