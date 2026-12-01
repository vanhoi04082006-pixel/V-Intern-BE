import {withBoundedRetries} from './ai-retry';
import {AiProviderError,AiProviderTimeoutError} from './ai-errors';
describe('bounded jittered retry',()=>{
 it('adds independently sampled bounded jitter without multiplying maximum attempts',async()=>{
  const sleep=jest.fn().mockResolvedValue(undefined),fn=jest.fn().mockRejectedValueOnce(new AiProviderError('server','synthetic',{retryable:true})).mockRejectedValueOnce(new AiProviderError('rate_limited','synthetic',{retryable:true})).mockResolvedValue('ok');
  await expect(withBoundedRetries(fn,{maxRetries:2,baseDelayMs:100,maxDelayMs:120,sleep,random:()=>0.5})).resolves.toBe('ok');
  expect(sleep.mock.calls.map(x=>x[0])).toEqual([50,60]);expect(fn).toHaveBeenCalledTimes(3);
 });
 it('does not retry timeouts or requests whose signal was cancelled',async()=>{
  const fn=jest.fn().mockRejectedValue(new AiProviderTimeoutError(1)),sleep=jest.fn();
  await expect(withBoundedRetries(fn,{maxRetries:2,sleep})).rejects.toBeInstanceOf(AiProviderTimeoutError);expect(fn).toHaveBeenCalledTimes(1);expect(sleep).not.toHaveBeenCalled();
  const controller=new AbortController();controller.abort();await expect(withBoundedRetries(fn,{maxRetries:2,signal:controller.signal})).rejects.toBeDefined();expect(fn).toHaveBeenCalledTimes(1);
 });
});
