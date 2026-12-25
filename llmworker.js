// The baby models on a thread of their own, for llmclient.js: loading and asking
// them takes up to a second at a time, during which the background would hand
// no PDF its bytes, and a PDF from this computer (same thread) could not draw.
import { load, score, eszett } from './llm.js';
import { env } from './vendor/transformers.min.js';

// In a worker its engine would be loaded from a blob: address, which the
// extension's rules forbid; it is one of the extension's own files anyway.
env.useWasmCache = false;

const progress = p => postMessage({ progress: { status: p.status, file: p.file, progress: p.progress } });
const CALLS = { load: async () => { await load(progress); }, score, eszett };

onmessage = async ({ data: { id, call, args } }) => {
  try { postMessage({ id, result: await CALLS[call](...args) }); }
  catch (err) { postMessage({ id, error: String(err?.message || err) }); }
};
