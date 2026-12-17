import { backupHealthFilters, backupObservation, backupSources } from './backup-health.policy';

describe('backup observation boundary', () => {
  const sourceId='00000000-0000-4000-8000-000000000001';
  const artifact={bundle:'E:\\project\\backup',expectedManifestHash:'a'.repeat(64)};
  const report={health:'healthy',bundleIntegrity:'VERIFIED',bundleCreatedAt:'2026-12-06T00:00:00.000Z',ageMs:10,maxAgeMs:86400000,verifiedBytes:42,sqlArtifactIncluded:true,alerts:[]};
  it('retains measured integrity while keeping SQL restore and off-host acceptance unverified',()=>{
    expect(backupObservation(report)).toEqual({health:'healthy',integrity:'VERIFIED',bundleCreatedAt:report.bundleCreatedAt,ageMs:10,maxAgeMs:86400000,verifiedBytes:42,sqlArtifactIncluded:true,alerts:[]});
    expect(backupObservation({...report,health:'unknown',alerts:[{code:'BACKUP_ATTEMPT_UNAVAILABLE',severity:'warning'}]})).toMatchObject({health:'unknown',integrity:'VERIFIED'});
  });
  it('rejects impossible health and fabricated restoration or private payload fields',()=>{
    for(const value of [{...report,bundleIntegrity:'FAILED'},{...report,ageMs:-1},{...report,verifiedBytes:NaN},{...report,alerts:[{code:'PRIVATE_ERROR_WITH_PATH',severity:'error'}]},{...report,health:'unknown',bundleIntegrity:'VERIFIED'}])
      expect(()=>backupObservation(value)).toThrow();
    expect(JSON.stringify(backupObservation({...report,secret:'DO_NOT_PERSIST'}))).not.toContain('DO_NOT_PERSIST');
  });
  it('validates a bounded configured source catalog and rejects duplicate or unknown fields',()=>{
    const config={schemaVersion:1,sources:[{id:sourceId,label:'SQL + CV',artifact}]};
    expect(backupSources(config).sources).toHaveLength(1);
    for(const value of [{...config,sources:[config.sources[0],config.sources[0]]},{...config,unknown:true},{...config,sources:[]},{...config,sources:[{...config.sources[0],artifact:{...artifact,maxVerificationBytes:68719476736}}]}])
      expect(()=>backupSources(value)).toThrow();
  });
  it('uses strict real SQL pagination filters and escapes SQL wildcard search',()=>{
    expect(backupHealthFilters({page:'3',pageSize:'25',search:'50%_[CV]',health:'failed'})).toMatchObject({page:3,pageSize:25,health:'failed',search:'%50!%!_![CV]%'});
    for(const value of [{page:'0'},{pageSize:'1000'},{health:'verified'},{sourceId:'bad'},{unknown:'x'},{page:2}])expect(()=>backupHealthFilters(value)).toThrow();
  });
});
