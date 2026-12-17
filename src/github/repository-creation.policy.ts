import { BadRequestException } from '@nestjs/common';
export function repositoryCreationResolution(raw:unknown){
 if(!raw||typeof raw!=='object'||Array.isArray(raw))throw new BadRequestException('Invalid repository creation resolution.');
 const input=raw as Record<string,unknown>;
 if(Object.keys(input).some(key=>!['requestId','version','action','reason','acknowledgeUnknownOutcome'].includes(key))||
  typeof input.requestId!=='string'||!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(input.requestId)||
  typeof input.version!=='string'||!/^0x[0-9a-f]{16}$/i.test(input.version)||input.action!=='authorize_new_attempt'||input.acknowledgeUnknownOutcome!==true||
  typeof input.reason!=='string'||input.reason.trim().length<10||input.reason.trim().length>1000)throw new BadRequestException('Explicit acknowledgment, reason, command UUID and current repository version are required.');
 return {requestId:input.requestId.toLowerCase(),version:input.version.toLowerCase(),action:'authorize_new_attempt' as const,reason:input.reason.trim(),acknowledgeUnknownOutcome:true};
}
