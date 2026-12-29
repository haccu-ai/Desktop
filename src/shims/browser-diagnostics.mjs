import symptoms from './browser-failures.json' with {type:'json'};

// Never persist arbitrary browser text (it can include URLs and credentials).
// Retain at most a split signature and fixed symptom keys, even on noisy exits.
export function observeBrowser(stream) {
  const found = new Set();
  let tail = '';
  stream.setEncoding('utf8');
  stream.on('error', () => { tail = ''; });
  stream.on('data', chunk => {
    const text = tail + chunk;
    for (const [key, matches] of Object.entries(symptoms)) {
      if (matches.some(fragment => text.includes(fragment))) found.add(key);
    }
    tail = text.slice(-96);
  });
  stream.once('end', () => { tail = ''; });
  return () => Object.keys(symptoms).filter(key => found.has(key)).slice(0, 3);
}
