module.exports = function(rows) {
  return {version:rows.expectedVersion+1,applied:true};
};
