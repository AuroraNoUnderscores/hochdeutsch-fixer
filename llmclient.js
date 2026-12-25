// llm.js's functions, run in its worker (llmworker.js), started when first asked.
let worker = null, seq = 0, onProgress = () => {};
const waiting = new Map();   // id -> { resolve, reject }

function start() {
  const w = new Worker(new URL('./llmworker.js', import.meta.url), { type: 'module' });
  w.onmessage = ({ data }) => {
    if (data.progress) { onProgress(data.progress); return; }
    const asked = waiting.get(data.id);
    waiting.delete(data.id);
    if ('error' in data) asked?.reject(new Error(data.error)); else asked?.resolve(data.result);
  };
  // the worker itself failed: every question is answered (the rules' text
  // stands), and the next one starts it anew
  w.onerror = e => {
    w.terminate();
    worker = null;
    const all = [...waiting.values()];
    waiting.clear();
    for (const { reject } of all) reject(new Error(e.message || 'the model\'s worker failed'));
  };
  return w;
}

const ask = (call, ...args) => new Promise((resolve, reject) => {
  worker ??= start();
  const id = ++seq;
  waiting.set(id, { resolve, reject });
  worker.postMessage({ id, call, args });
});

export const load = progress => { if (progress) onProgress = progress; return ask('load'); };
export const score = texts => ask('score', texts);
export const eszett = (text, offsets, spans) => ask('eszett', text, offsets, spans);
