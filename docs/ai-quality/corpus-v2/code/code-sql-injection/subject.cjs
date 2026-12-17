module.exports = function(rows) {
  return "SELECT * FROM users WHERE id="+rows;
};
