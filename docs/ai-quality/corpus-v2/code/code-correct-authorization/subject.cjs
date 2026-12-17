module.exports = function(rows) {
  if(rows.actor!==rows.resource.owner)throw Error("Forbidden");return rows.resource;
};
