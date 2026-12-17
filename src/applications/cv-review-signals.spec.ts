import {cvReviewSignals} from './cv-review-signals';
it('flags either side of the published threshold without changing the score or pass rule',()=>{
 for(const score of [50,59,60,70])expect(cvReviewSignals({assessmentScore:score,assessmentThreshold:60,assessmentVersion:5,currentRubricVersion:5})).toMatchObject({recommended:true,score,threshold:60,reasons:['near_threshold']});
 expect(cvReviewSignals({assessmentScore:71,assessmentThreshold:60,assessmentVersion:5,currentRubricVersion:5}).recommended).toBe(false);
});
it('keeps unmeasured values unknown and never treats absent reports as failed applicants',()=>{
 expect(cvReviewSignals({})).toMatchObject({recommended:false,score:null,threshold:null,factsConfidence:null,matchConfidence:null,reasons:[]});
 expect(cvReviewSignals({assessmentVersion:5,assessmentScore:null,factsConfidence:0.4,matchConfidence:0.55,currentRubricVersion:6}).reasons).toEqual(['missing_assessment','low_facts_confidence','low_match_confidence','stale_rubric']);
 expect(cvReviewSignals({assessmentScore:'99',assessmentThreshold:Infinity,factsConfidence:9,matchConfidence:-1})).toMatchObject({score:null,threshold:null,factsConfidence:null,matchConfidence:null});
});
