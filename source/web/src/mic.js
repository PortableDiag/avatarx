// The microphone the owner talks into. The browser's default can be one that gives only silence: on a PC with a
// headset, Brave took "Bigscreen Audio Stream" and the voice heard nothing (2026-12-03). The one that is heard is kept.
const KEY = 'avatarx.mic';

export function openMic(id = localStorage.getItem(KEY) || '') {
  // The voice's own speech coming back through a headset's mic set it talking over itself (122 turns heard in one
  // call, 2026-12-03): the browser's echo cancelling and noise suppression asked for by name, whichever mic.
  const clean = { echoCancellation: true, noiseSuppression: true, autoGainControl: true };
  return navigator.mediaDevices.getUserMedia({ audio: id ? { deviceId: { ideal: id }, ...clean } : clean });
}

export function keepMic(id) { if (id) localStorage.setItem(KEY, id); else localStorage.removeItem(KEY); }

// Every microphone, the real ones (not the browser's "default" and "communications" aliases), labelled once the
// page has the microphone.
export async function mics() {
  const all = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'audioinput');
  return all.filter((d) => d.deviceId && d.deviceId !== 'default' && d.deviceId !== 'communications');
}

// How loud a stream gets over `ms`: 0 is silence.
export function loudest(stream, ms) {
  return new Promise((resolve) => {
    let ctx;
    try { ctx = new AudioContext(); } catch { resolve(-1); return; }
    const an = ctx.createAnalyser(); an.fftSize = 512;
    ctx.createMediaStreamSource(stream).connect(an);
    const buf = new Uint8Array(an.fftSize);
    let peak = 0;
    const t = setInterval(() => { an.getByteTimeDomainData(buf); for (const v of buf) peak = Math.max(peak, Math.abs(v - 128)); }, 50);
    setTimeout(() => { clearInterval(t); ctx.close(); resolve(peak); }, ms);
  });
}
