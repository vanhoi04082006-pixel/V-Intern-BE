require('./project-storage.cjs')();
process.once('message',async message=>{try{const result=await require('./backup-offhost.cjs').executeTransfer(message.options);process.send({result},()=>process.disconnect());}catch(error){process.send({error:error.code??'OFFHOST_TRANSFER_FAILED'},()=>process.disconnect());}});
