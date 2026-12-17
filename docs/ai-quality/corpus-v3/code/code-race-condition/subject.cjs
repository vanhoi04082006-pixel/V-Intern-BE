module.exports = async function(rows) {
  const state={available:1}; const buy=async()=>{const n=state.available;await Promise.resolve();if(n>0){state.available=n-1;return true;}return false;};return Promise.all([buy(),buy()]);
};
