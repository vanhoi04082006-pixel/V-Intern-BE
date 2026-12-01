import { z } from 'zod';
export const DATA_CLASSES=['cv_documents','interview_conversations','recruitment_results','agent_checkpoints','tool_receipts','mentor_conversations','student_code_evidence','ai_outputs','evaluation_data','telemetry','billing_data','backups'] as const;
export type DataClass=typeof DATA_CLASSES[number];
export function lifecycleDecision(x:{dataClass:DataClass;terminalAt:Date|null;approvedRetentionDays:number|null;legalHold:boolean;now:Date}){
 if(!DATA_CLASSES.includes(x.dataClass))throw Error('Unknown governed data class');
 if(x.legalHold)return 'LEGAL_HOLD';if(!x.terminalAt)return 'ACTIVE_RECORD';
 if(x.approvedRetentionDays===null)return 'POLICY_REQUIRED';
 if(!Number.isInteger(x.approvedRetentionDays)||x.approvedRetentionDays<1||x.approvedRetentionDays>36500)throw Error('Approved retention configuration invalid');
 return x.now.getTime()-x.terminalAt.getTime()>=x.approvedRetentionDays*86400000?'ELIGIBLE_FOR_AUTHORIZED_REVIEW':'RETAIN';
}
const request=z.object({dataClass:z.enum(DATA_CLASSES),subjectId:z.string().uuid(),reasonCode:z.enum(['SUBJECT_REQUEST','POLICY_EXPIRY','CORRECTION','RESTORE_REDACTION']),policyVersion:z.string().regex(/^[a-zA-Z0-9._-]{1,100}$/)}).strict();
export const safeGovernanceRequest=(input:unknown)=>request.parse(input);
export function redactSyntheticRecords<T extends {subjectId:string;dataClass:DataClass;content:string|null;active:boolean;legalHold:boolean}>(rows:readonly T[],input:unknown){
 const r=safeGovernanceRequest(input);return rows.map(row=>row.subjectId===r.subjectId&&row.dataClass===r.dataClass&&!row.active&&!row.legalHold?{...row,content:null,redacted:true,reasonCode:r.reasonCode,policyVersion:r.policyVersion}:{...row});
}
