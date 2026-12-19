import { setTimeout as delay } from 'node:timers/promises';

export async function finishSystemSearch({ request, id, openBrowser, turn, signal }) {
  const control = async (action, signal) => {
    const response = await request({tool:'web_browser_control',params:{action,verificationId:id}}, {signal});
    return response.json();
  };
  let opened = false, approved = false;
  try {
    for (;;) {
      signal?.throwIfAborted();
      const response = await control('result', signal);
      let status;
      try { status = JSON.parse(response.plain_text_response); } catch {
        if (turn && approved && response.error === 'The browser search was closed.') {
          turn.blocked = {error:'Google verification was closed. Continue this turn with the sources already available.'};
        }
        if (turn && response.error?.startsWith('HACCU Desktop could not connect to your default browser.')) turn.blocked = response;
        return response;
      }
      if (status.pending !== id) return response;
      if (status.open && !opened) {
        if (!/^http:\/\/127\.0\.0\.1:[1-9][0-9]{0,4}\/mira-system-search#[a-f0-9]{64}$/.test(status.open)) throw Error('Invalid browser handoff');
        opened = true;
        await openBrowser(status.open, signal);
      }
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
