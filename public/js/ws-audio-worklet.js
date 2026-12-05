// AudioWorklet used by the WebSocket voice fallback (voice.js).
// Cuts the microphone into 20 ms mono frames and hands them to the main thread.
class WsCapture extends AudioWorkletProcessor {
  constructor() {
    super();
    this.n = Math.round(sampleRate / 50);
    this.buf = new Float32Array(this.n);
    this.i = 0;
  }
  process(inputs) {
    const ch = inputs[0] && inputs[0][0];
    if (!ch) return true;
    for (let k = 0; k < ch.length; k++) {
      this.buf[this.i++] = ch[k];
      if (this.i === this.n) {
        this.port.postMessage(this.buf);
        this.buf = new Float32Array(this.n);
        this.i = 0;
      }
    }
    return true;
  }
}
registerProcessor('ws-capture', WsCapture);
