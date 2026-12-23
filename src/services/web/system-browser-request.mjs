import { setTimeout as delay } from 'node:timers/promises';

export async function finishSystemSearch({ request, id, turn, signal }) {
  const control = async (action, signal) => {
    const response = await request({tool:'web_browser_control',params:{action,verificationId:id}}, {signal});
    return response.json();
  };
  let approved = false;
  try {
    for (;;) {
      signal?.throwIfAborted();
      const response = await control('result', signal);
      let status;
      try { status = JSON.parse(response.plain_text_response); } catch {
        if (turn && approved && response.error === 'The browser search was closed.') {
          turn.blocked = {error:'Google verification was closed. Continue this turn with the sources already available.'};
        }
        return response;
      }
      if (status.pending !== id) return response;
      if (status.challenge && !approved) {
        approved = true;
        await control('show', signal);
      }
      await delay(250, undefined, {signal});
    }
  } catch (cause) {
    const cleanup = AbortSignal.timeout(5000);
    await control('cancel', cleanup);
    await control('result', cleanup);
    throw cause;
  }
}
