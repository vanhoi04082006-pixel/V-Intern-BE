import { DataSource } from 'typeorm';
import { AiService } from '../ai/ai.service';
import { AiProviderTimeoutError, AiRunInterruptedError } from '../ai/ai-errors';
import { InterviewConversationService } from './interview-conversation.service';
import { InterviewService, SanitizedSessionView } from './interview.service';
import { InterviewFollowUpService } from './interview-follow-up.service';

function harness(error: Error) {
  const current: SanitizedSessionView = { id:'session', status:'in_progress', expiresAt:new Date(Date.now()+600000), roleCode:'frontend', questionCount:10, startedAt:new Date(),submittedAt:null,attemptNumber:1,serverNow:new Date().toISOString(),secondsRemaining:600 };
  let delivered: string | null = null;
  let failed = false;
  const query = jest.fn(async (sql:string, args:unknown[] = []) => {
    if (sql.startsWith('SELECT status,expiresAt')) return [current];
    if (sql.includes('SELECT TOP(1) q.id')) return [{id:'q1'}];
    if (sql.includes('SELECT id,category,rubricSnapshot')) return [{id:'q1',category:'soft',rubricSnapshot:JSON.stringify({phase:'introduction'})}];
    if (sql.includes("SET status='ready'")) delivered = args[2] as string;
    if (sql.includes("SET status='failed'")) failed = true;
    return [];
  });
  const db = {query, transaction:async (work:(em:unknown)=>unknown)=>work({query})};
  const ai = {generateStructuredWithRun:jest.fn().mockRejectedValue(error)};
  const interviews = {getQuestions:jest.fn().mockResolvedValue({session:current,questions:[{id:'q1',position:1,prompt:'Bạn muốn học điều gì trong kỳ thực tập?',answered:false}]})};
  const service = new InterviewConversationService(interviews as unknown as InterviewService, db as unknown as DataSource, ai as unknown as AiService, {prepare:jest.fn().mockResolvedValue(false)} as unknown as InterviewFollowUpService);
  jest.spyOn(service,'view').mockImplementation(async()=>({session:current,messages:[],answeredCount:0,currentQuestion:{id:'q1',position:1,phase:'introduction',kind:'main',status:delivered?'ready':failed?'failed':'generating',errorCode:null}}));
  return {service,query,ai,current,delivered:()=>delivered};
}

it('delivers the approved planned question when the provider times out without making another AI call',async()=>{
  const h=harness(new AiProviderTimeoutError(45000));
  const result=await h.service.next('intern','session');
  expect(result.currentQuestion?.status).toBe('ready');
  expect(h.delivered()).toContain('Bạn muốn học điều gì trong kỳ thực tập?');
  expect(h.delivered()).toMatch(/^Xin chào!/);
  expect(h.ai.generateStructuredWithRun).toHaveBeenCalledTimes(1);
});

it('does not convert cancellation or lost ownership into successful delivery',async()=>{
  const h=harness(new AiRunInterruptedError());
  await h.service.next('intern','session'); expect(h.delivered()).toBeNull();
});

it('does not publish a fallback after the session closes while waiting for AI',async()=>{
  const h=harness(new AiProviderTimeoutError(45000));
  h.ai.generateStructuredWithRun.mockImplementation(async()=>{h.current.status='submitted';throw new AiProviderTimeoutError(45000);});
  await h.service.next('intern','session'); expect(h.delivered()).toBeNull();
});
