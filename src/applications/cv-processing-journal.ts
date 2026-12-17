import { EntityManager } from 'typeorm';

/** Invoke in the domain transaction. No CV text, addresses, prompts or provider messages. */
export async function recordCvProcessing(em:Pick<EntityManager,'query'>,id:string,kind:string,stage?:string,actor?:string){
 await em.query(`UPDATE cv_applications SET
 processingStartedAt=CASE WHEN status='analyzing' THEN COALESCE(processingStartedAt,SYSUTCDATETIME()) ELSE processingStartedAt END,
 processingCompletedAt=CASE WHEN status NOT IN('unverified','queued','analyzing') THEN COALESCE(processingCompletedAt,SYSUTCDATETIME()) ELSE processingCompletedAt END,
 processingStage=COALESCE(@2,CASE WHEN status='queued' AND lastCode='WAITING_FOR_AI' THEN 'waiting_for_ai' WHEN status='analyzing' THEN processingStage ELSE status END)
 WHERE id=@0;
 INSERT INTO cv_processing_history(applicationId,revision,processingAttempt,workerAttempts,status,stage,errorCode,kind,actorId,processingPriority)
 SELECT id,revision,processingAttempt,workerAttempts,status,processingStage,lastCode,@1,@3,processingPriority FROM cv_applications WHERE id=@0`,[id,kind,stage??null,actor??null]);
}
