/** Read-only triage cues. These never change the published threshold or domain decision. */
export function cvReviewSignals(row:Record<string,unknown>){
 const bounded=(value:unknown,min:number,max:number)=>typeof value==='number'&&Number.isFinite(value)&&value>=min&&value<=max?value:null;
 const score=bounded(row.assessmentScore,0,100),threshold=bounded(row.assessmentThreshold,1,100),factsConfidence=bounded(row.factsConfidence,0,1),matchConfidence=bounded(row.matchConfidence,0,1);
 const version=bounded(row.assessmentVersion,1,2147483647),currentVersion=bounded(row.currentRubricVersion,1,2147483647);
 const reasons:string[]=[];
 if(version!==null&&score===null)reasons.push('missing_assessment');
 if(score!==null&&threshold!==null&&Math.abs(score-threshold)<=10)reasons.push('near_threshold');
 if(factsConfidence!==null&&factsConfidence<0.6)reasons.push('low_facts_confidence');
 if(matchConfidence!==null&&matchConfidence<0.6)reasons.push('low_match_confidence');
 if(version!==null&&currentVersion!==null&&version!==currentVersion)reasons.push('stale_rubric');
 return {recommended:reasons.length>0,reasons,score,threshold,rubricVersion:version,currentRubricVersion:currentVersion,factsConfidence,matchConfidence,scope:'Read-only review recommendation from current-revision SQL evidence. No hiring/score override or human approval is implied.'};
}
