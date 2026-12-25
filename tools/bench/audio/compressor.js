/**
 * The compressor of the browsers, as a worklet. Chrome, Safari and Firefox share one algorithm; the DynamicsCompressorNode of
 * node-web-audio-api follows the text of the specification, which leaves the release and the detector open, so it lets
 * other peaks through and pumps differently.
 * After third_party/blink/renderer/platform/audio/dynamics_compressor.cc of Chromium, whose terms are:
 *
 * Copyright (C) 2011 Google Inc. All rights reserved.
 *
 * Redistribution and use in source and binary forms, with or without
 * modification, are permitted provided that the following conditions
 * are met:
 *
 * 1.  Redistributions of source code must retain the above copyright
 *     notice, this list of conditions and the following disclaimer.
 * 2.  Redistributions in binary form must reproduce the above copyright
 *     notice, this list of conditions and the following disclaimer in the
 *     documentation and/or other materials provided with the distribution.
 * 3.  Neither the name of Apple Computer, Inc. ("Apple") nor the names of
 *     its contributors may be used to endorse or promote products derived
 *     from this software without specific prior written permission.
 *
 * THIS SOFTWARE IS PROVIDED BY APPLE AND ITS CONTRIBUTORS "AS IS" AND ANY
 * EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE IMPLIED
 * WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE
 * DISCLAIMED. IN NO EVENT SHALL APPLE OR ITS CONTRIBUTORS BE LIABLE FOR ANY
 * DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES
 * (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES;
 * LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND
 * ON ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT
 * (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE OF
 * THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
 */
const PRE_DELAY = 0.006, DIVISION = 32, SAT_RELEASE = 0.0025, DB_SPACING = 5;
const ZONES = [0.09, 0.16, 0.42, 0.98];
/** Fourth-order polynomial through the four release zones at x = 0, 1, 2, 3. */
const FIT = [
  [0.9999999999999998, 1.8432219684323923e-16, -1.9373394351676423e-16, 8.824516011816245e-18],
  [-1.5788320352845888, 2.3305837032074286, -0.9141194204840429, 0.1623677525612032],
  [0.5334142869106424, -1.272736789213631, 0.9258856042207512, -0.18656310191776226],
  [0.08783463138207234, -0.1694162967925622, 0.08588057951595272, -0.00429891410546283],
  [-0.042416883008123074, 0.1115693827987602, -0.09764676325265872, 0.028494263462021576],
].map((row) => row.reduce((sum, k, i) => sum + k * ZONES[i], 0));

const toLinear = (db) => 10 ** (db / 20);
const toDb = (x) => 20 * Math.log10(x);

class BrowserCompressor extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    const param = (name, defaultValue, minValue, maxValue) => ({ name, defaultValue, minValue, maxValue, automationRate: 'k-rate' });
    return [param('threshold', -24, -100, 0), param('knee', 30, 0, 40), param('ratio', 12, 1, 20), param('attack', 0.003, 0, 1), param('release', 0.25, 0, 1)];
  }

  detector = 0;
  gain = 1;
  maxAttackDiff = -1;
  delay = [new Float32Array(1024), new Float32Array(1024)];
  read = 0;
  write = Math.floor(PRE_DELAY * sampleRate);
  curve = { key: '' };

  knee(x, k) {
    const t = this.curve.threshold;
    return x < t ? x : t + (1 - Math.exp(-k * (x - t))) / k;
  }

  /** The steepness of the knee whose slope at its end is 1 / ratio, by bisection as the browsers do it. */
  setCurve(threshold, knee, ratio) {
    const key = `${threshold} ${knee} ${ratio}`;
    if (key === this.curve.key) return;
    const c = (this.curve = { key, threshold: toLinear(threshold), slope: 1 / ratio, endDb: threshold + knee, end: toLinear(threshold + knee) });
    const x = c.end, x2 = x * 1.001;
    let min = 0.1, max = 10000, k = 5;
    for (let i = 0; i < 15; i++) {
      const slope = (toDb(this.knee(x2, k)) - toDb(this.knee(x, k))) / (toDb(x2) - toDb(x));
      if (slope < c.slope) max = k;
      else min = k;
      k = Math.sqrt(min * max);
    }
    c.k = k;
    c.endYDb = toDb(this.knee(c.end, k));
    c.makeup = (1 / this.saturate(1)) ** 0.6;
  }

  saturate(x) {
    const c = this.curve;
    return x < c.end ? this.knee(x, c.k) : toLinear(c.endYDb + c.slope * (toDb(x) - c.endDb));
  }

  process([input], [output], params) {
    this.setCurve(params.threshold[0], params.knee[0], params.ratio[0]);
    const attackFrames = Math.max(0.001, params.attack[0]) * sampleRate;
    const releaseFrames = params.release[0] * sampleRate;
    const satReleaseFrames = SAT_RELEASE * sampleRate;
    const left = input[0], right = input[1] ?? left;
    const [delayL, delayR] = this.delay;
    for (let i = 0; i < output[0].length;) {
      // the rate at which the gain moves, once for 32 frames
      const wanted = Math.asin(Math.min(1, this.detector)) / (Math.PI / 2);
      const releasing = wanted > this.gain;
      let diff = wanted === 0 ? (releasing ? -1 : 1) : toDb(this.gain / wanted);
      let rate;
      if (releasing) {
        this.maxAttackDiff = -1;
        const x = 0.25 * (Math.max(-12, Math.min(0, Number.isFinite(diff) ? diff : -1)) + 12);
        rate = toLinear(DB_SPACING / (releaseFrames * (FIT[0] + x * (FIT[1] + x * (FIT[2] + x * (FIT[3] + x * FIT[4]))))));
      } else {
        if (!Number.isFinite(diff)) diff = 1;
        if (this.maxAttackDiff === -1 || this.maxAttackDiff < diff) this.maxAttackDiff = diff;
        rate = 1 - (0.25 / Math.max(0.5, this.maxAttackDiff)) ** (1 / attackFrames);
      }
      for (const end = Math.min(output[0].length, i + DIVISION); i < end; i++) {
        const l = left ? left[i] : 0, r = right ? right[i] : 0;
        delayL[this.write] = l;
        delayR[this.write] = r;
        const level = Math.max(Math.abs(l), Math.abs(r));
        const attenuation = level <= 0.0001 ? 1 : this.saturate(level) / level;
        const step = attenuation > this.detector ? toLinear(Math.max(2, -toDb(attenuation)) / satReleaseFrames) - 1 : 1;
        this.detector = Math.min(1, this.detector + (attenuation - this.detector) * step);
        this.gain = rate < 1 ? this.gain + (wanted - this.gain) * rate : Math.min(1, this.gain * rate);
        const total = this.curve.makeup * Math.sin((Math.PI / 2) * this.gain);
        output[0][i] = delayL[this.read] * total;
        output[1][i] = delayR[this.read] * total;
        this.read = (this.read + 1) & 1023;
        this.write = (this.write + 1) & 1023;
      }
    }
    return true;
  }
}

registerProcessor('browser-compressor', BrowserCompressor);
