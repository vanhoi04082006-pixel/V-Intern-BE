import {ConfigService} from '@nestjs/config';
import {DataSource} from 'typeorm';
import {PermissionsService} from '../../rbac/permissions.service';
import {SqlAiLedger} from '../execution/sql-ai-ledger';
import {AiAccountingService} from './ai-accounting.service';
describe('operator-only AI billing reconciliation',()=>{
 const actor='00000000-0000-4000-8000-000000000001',id='00000000-0000-4000-8000-000000000002';
 function fixture(admin=true,enabled=true){const query=jest.fn().mockResolvedValue([{id,reservationId:id,executionId:id,generation:1,quoteInput:'1',quoteOutput:'2',quoteMicros:'5',unit:'operator_credit',rateCardVersion:'fixture-v1'}]);const reconcile=jest.fn();return {query,reconcile,service:new AiAccountingService({query}as unknown as DataSource,{hasRole:async()=>admin}as unknown as PermissionsService,new ConfigService({AI_EXECUTION_RECONCILIATION_ENABLED:enabled?'true':'false',AI_EXECUTION_MODE:'enforce'}),{reconcile}as unknown as SqlAiLedger)};}
 it('fails closed before reading data for disabled or non-admin callers',async()=>{for(const f of [fixture(false),fixture(true,false)]){await expect(f.service.unknown(actor)).rejects.toThrow();expect(f.query).not.toHaveBeenCalled();expect(f.reconcile).not.toHaveBeenCalled();}});
 it('rejects arbitrary billing arguments and never accepts a caller-selected reservation',async()=>{const f=fixture();await expect(f.service.reconcile(actor,{attemptId:id,actualMicros:'1',evidenceHash:'a'.repeat(64),reasonCode:'REVIEWED_PROVIDER_EVIDENCE',reservationId:id})).rejects.toThrow();expect(f.query).not.toHaveBeenCalled();});
 it('binds settlement to the persisted quote, operator and evidence without fetching an invoice URL',async()=>{const f=fixture();await expect(f.service.reconcile(actor,{attemptId:id,actualMicros:'7',evidenceHash:'a'.repeat(64),reasonCode:'REVIEWED_PROVIDER_EVIDENCE'})).resolves.toMatchObject({status:'reconciled',actualMicros:'7'});expect(f.reconcile).toHaveBeenCalledWith(expect.objectContaining({attemptId:id,quote:expect.objectContaining({costMicros:'5',creditUnit:'operator_credit'})}),'7','a'.repeat(64),actor);});
});
