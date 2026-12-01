import { lifecycleDecision, DATA_CLASSES, safeGovernanceRequest } from './data-lifecycle';

describe('AI data lifecycle safety',()=>{
 it('covers all required data classes and never invents a retention period',()=>{
  expect(DATA_CLASSES).toHaveLength(12);expect(lifecycleDecision({dataClass:'cv_documents',terminalAt:new Date('2020-01-01'),approvedRetentionDays:null,legalHold:false,now:new Date()})).toBe('POLICY_REQUIRED');
 });
 it('holds legal/active records and does not authorize real-data purge from expiry alone',()=>{
  const base={dataClass:'agent_checkpoints' as const,terminalAt:new Date('2020-01-01'),approvedRetentionDays:1,legalHold:false,now:new Date('2026-11-30')};
  expect(lifecycleDecision({...base,legalHold:true})).toBe('LEGAL_HOLD');expect(lifecycleDecision({...base,terminalAt:null})).toBe('ACTIVE_RECORD');expect(lifecycleDecision(base)).toBe('ELIGIBLE_FOR_AUTHORIZED_REVIEW');
 });
 it('requires reviewed reason/provenance and rejects arbitrary table/SQL fields',()=>{
  expect(()=>safeGovernanceRequest({dataClass:'mentor_conversations',subjectId:'00000000-0000-4000-8000-000000000001',reasonCode:'SUBJECT_REQUEST',policyVersion:'owner-approved-v1',sql:'DELETE users'})).toThrow();
 });
});
