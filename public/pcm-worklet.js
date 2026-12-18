// Converts microphone audio to 16 kHz 16-bit PCM in 100 ms chunks.
class Pcm16 extends AudioWorkletProcessor {
  constructor() { super(); this.ratio = sampleRate / 16000; this.pos = 0; this.acc = 0; this.count = 0; this.out = new Int16Array(1600); this.n = 0; this.energy = 0; }
  process(inputs) {
    const input = inputs[0] && inputs[0][0];
    if (!input) return true;
    for (let i = 0; i < input.length; i++) {
      this.acc += input[i]; this.count++; this.pos++;
      if (this.pos >= this.ratio) {
        this.pos -= this.ratio;
        const s = Math.max(-1, Math.min(1, this.acc / this.count)); this.acc = 0; this.count = 0;
        this.out[this.n++] = s < 0 ? s * 0x8000 : s * 0x7fff; this.energy += s * s;
        if (this.n === this.out.length) {
          const chunk = this.out.slice(0);
          this.port.postMessage({ pcm: chunk.buffer, rms: Math.sqrt(this.energy / this.n) }, [chunk.buffer]);
          this.n = 0; this.energy = 0;
        }
      }
    }
    return true;
  }
}
registerProcessor('pcm16', Pcm16);
