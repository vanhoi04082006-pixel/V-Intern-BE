import { repositoryCreationResolution } from './repository-creation.policy';
const input={requestId:'00000000-0000-4000-8000-000000000001',version:'0x0000000000000001',action:'authorize_new_attempt',reason:'Đã đối soát repository trên tài khoản chủ sở hữu.',acknowledgeUnknownOutcome:true};
it('requires explicit acknowledged Admin intent, current rowversion and bounded reason rather than arbitrary replay',()=>{
 expect(repositoryCreationResolution(input)).toEqual(input);
 for(const change of [{acknowledgeUnknownOutcome:false},{action:'replay'},{version:'0x01'},{reason:'short'},{requestId:'invalid'},{payload:{repo:'anything'}}])expect(()=>repositoryCreationResolution({...input,...change})).toThrow();
});
