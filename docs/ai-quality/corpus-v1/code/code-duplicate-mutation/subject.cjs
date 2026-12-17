module.exports = function(rows) {
  return rows.requests.map(()=>({created:true}));
};
