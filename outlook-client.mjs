// The connector runs in the signed-in Windows session and only opens drafts.
const bridge = 'http://127.0.0.1:32144';
export class OutlookBridgeError extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}

export async function connectOutlook(fetcher = fetch) {
  let response;
  try {
    response = await fetcher(bridge+'/health',{
      cache:'no-store',credentials:'omit',signal:AbortSignal.timeout(7000)
    });
    if (!response.ok) throw new Error();
    const health = await response.json();
    if (health.protocol!==1 || !/^[A-Za-z0-9_-]{40,64}$/.test(health.token)) throw new Error();
    return health.token;
  } catch {
    throw new OutlookBridgeError('bridge_unavailable');
  }
}

export async function openOutlook(token, draft, requestId, fetcher = fetch) {
  let response;
  try {
    response = await fetcher(bridge+'/draft',{
      method:'POST',cache:'no-store',credentials:'omit',
      headers:{'Content-Type':'message/rfc822','X-PSIRT-Token':token,'X-PSIRT-Request':requestId},
      body:draft,signal:AbortSignal.timeout(15000)
    });
  } catch {
    throw new OutlookBridgeError('bridge_response');
  }
  const result = await response.json().catch(()=>({}));
  if (response.status===202 && result.opened===true && result.protocol===1) return;
  throw new OutlookBridgeError(['outlook_missing','outlook_launch','invalid_draft','size'].includes(result.error)
    ?result.error:'bridge_response');
}
