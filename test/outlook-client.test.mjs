import test from 'node:test';
import assert from 'node:assert/strict';
import {connectOutlook,openOutlook} from '../outlook-client.mjs';
const token='A'.repeat(43);
const id='aaaaaaaa-0000-4000-8000-aaaaaaaaaaaa';
test('only uses fixed loopback endpoints and sends the original draft with a session token',async()=>{
  const fetcher=async (url,options)=>{
    assert.equal(url,'http://127.0.0.1:32144/health');
    assert.equal(options.credentials,'omit');
    return Response.json({protocol:1,token});
  };
  assert.equal(await connectOutlook(fetcher),token);
  const draft=new Blob(['draft']);
  await openOutlook(token,draft,id,async(url,options)=>{
    assert.equal(url,'http://127.0.0.1:32144/draft');
    assert.equal(options.headers['X-PSIRT-Token'],token);
    assert.equal(options.headers['X-PSIRT-Request'],id);
    assert.equal(options.body,draft);
    assert.equal(options.credentials,'omit');
    return Response.json({protocol:1,opened:true},{status:202});
  });
});
test('does not treat an unexpected service or failed launch as success',async()=>{
  await assert.rejects(connectOutlook(async()=>Response.json({protocol:2,token})),e=>e.code==='bridge_unavailable');
  await assert.rejects(openOutlook(token,new Blob(),id,async()=>Response.json({error:'outlook_missing'},{status:503})),e=>e.code==='outlook_missing');
  await assert.rejects(openOutlook(token,new Blob(),id,async()=>{throw new Error('offline')}),e=>e.code==='bridge_response');
});
