// Voice relay capture: hands the processed mic signal to the main thread in
// fixed blocks (20 ms at the context's rate) for encoding (voice.js).
class VoiceCapture extends AudioWorkletProcessor {
  constructor(opts) {
    super();
    this.n = opts.processorOptions?.frames || 960;
    this.buf = new Float32Array(this.n);
    this.i = 0;
  }

  process(inputs) {
    const ch = inputs[0]?.[0];
    if (ch) {
      for (let k = 0; k < ch.length; k++) {
        this.buf[this.i++] = ch[k];
        if (this.i === this.n) {
          this.port.postMessage(this.buf, [this.buf.buffer]);
          this.buf = new Float32Array(this.n);
          this.i = 0;
        }
      }
    }
    return true;
  }
}
registerProcessor('voice-capture', VoiceCapture);
