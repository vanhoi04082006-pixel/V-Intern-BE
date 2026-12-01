import { mayResume,recoveryRequirement } from './recovery-policy';
describe('per-feature recovery contract',()=>{
 it('never auto resumes reviewer/mentor/approval workflows',()=>{for(const feature of ['code_review','ai-mentor','replacement-advice','evaluation-assistance'])expect(recoveryRequirement(feature).automatic).toBe(false);});
 it('rejects unknown billing, stale versions and expired roots',()=>{
  const base={feature:'agent.knowledge-assistant',cancelled:false,deadline:'2026-12-01T00:00:00Z',now:new Date('2026-11-30'),previousVersions:{promptVersion:'p',policyVersion:'q',graphVersion:'g'},currentVersions:{promptVersion:'p',policyVersion:'q',graphVersion:'g'},remainingAttempts:3,unknownDispatchedOutcome:false};
  expect(mayResume(base).allowed).toBe(true);expect(mayResume({...base,unknownDispatchedOutcome:true}).allowed).toBe(false);expect(mayResume({...base,currentVersions:{...base.currentVersions,graphVersion:'new'}}).allowed).toBe(false);
 });
});
