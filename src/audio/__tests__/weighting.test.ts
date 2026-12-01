import { describe, it, expect } from 'vitest';
import {
  calculateAWeighting,
  calculateCWeighting,
  calculateRms,
  rmsToDbfs,
  updateLeq,
  calculateCumulativeLeq,
  applyBallistics,
  calculateSplFromFft,
  getWeightTable,
} from '../weighting';

describe('Acoustic Weighting Calculations (IEC 61672-1)', () => {
  it('A-weighting matches standard reference values', () => {
    // Standard IEC 61672-1 tolerance points
    expect(calculateAWeighting(1000)).toBeCloseTo(0.0, 1);
    expect(calculateAWeighting(100)).toBeCloseTo(-19.1, 1);
    expect(calculateAWeighting(2500)).toBeCloseTo(1.3, 1);
    expect(calculateAWeighting(10000)).toBeCloseTo(-2.5, 1);
  });

  it('C-weighting is flat at mid frequencies and retains low bass', () => {
    expect(calculateCWeighting(1000)).toBeCloseTo(0.0, 1);
    expect(calculateCWeighting(100)).toBeCloseTo(-0.3, 1);
  });

  it('calculates RMS correctly for silent and sine wave signals', () => {
    const silence = new Float32Array(1000).fill(0);
    expect(calculateRms(silence)).toBe(0);

    // Sine wave with amplitude 1.0 has theoretical RMS = 1 / sqrt(2) ≈ 0.7071
    const sine = new Float32Array(1000);
    for (let i = 0; i < 1000; i++) {
      sine[i] = Math.sin((2 * Math.PI * i) / 100);
    }
    expect(calculateRms(sine)).toBeCloseTo(1 / Math.SQRT2, 2);
  });

  it('converts RMS to dBFS accurately', () => {
    expect(rmsToDbfs(0)).toBe(-100);
    expect(rmsToDbfs(1.0)).toBeCloseTo(0, 1);
    expect(rmsToDbfs(0.5)).toBeCloseTo(-6.02, 1);
  });

  it('computes Leq continuous energy average according to ISO 1996', () => {
    // Equal levels average to the same level
    expect(updateLeq(50, 10, 50)).toBe(50);

    // 50 dB and 60 dB energy average:
    // (10^5 + 10^6) / 2 = 550,000 -> 10 * log10(550,000) ≈ 57.4 dB
    expect(updateLeq(50, 1, 60)).toBeCloseTo(57.4, 1);
  });

  it('applies ballistics smoothing with fast vs slow time constants', () => {
    // Fast response should jump faster toward the target than slow response
    const fastSmoothed = applyBallistics(40, 80, 0.1, 'fast');
    const slowSmoothed = applyBallistics(40, 80, 0.1, 'slow');

    expect(fastSmoothed).toBeGreaterThan(slowSmoothed);
    expect(fastSmoothed).toBeGreaterThan(40);
    expect(slowSmoothed).toBeGreaterThan(40);
  });

  it('computes exact cumulative Leq without rounding drift', () => {
    // 50 dB linear energy: 10^(50/10) = 100,000
    // 60 dB linear energy: 10^(60/10) = 1,000,000
    const sumEnergy = Math.pow(10, 50 / 10) + Math.pow(10, 60 / 10);
    const leq = calculateCumulativeLeq(sumEnergy, 2);
    expect(leq).toBeCloseTo(57.4, 1);

    // Handles zero/invalid gracefully
    expect(calculateCumulativeLeq(0, 0)).toBe(30);
  });

  it('calculates SPL and peak frequency from FFT data', () => {
    const binCount = 1024;
    const sampleRate = 48000;
    const bins = new Float32Array(binCount).fill(-100);

    // Set a pure tone at ~1000 Hz:
    // binIndex = 1000 / (24000 / 1024) ≈ 42.66 -> bin 43 (1007.8 Hz)
    const hzPerBin = (sampleRate / 2) / binCount;
    const targetBin = Math.round(1000 / hzPerBin);
    bins[targetBin] = -20; // -20 dBFS

    const resultA = calculateSplFromFft(bins, sampleRate, 'A', 100);
    expect(resultA.peakFrequencyHz).toBeCloseTo(1008, -1);
    // With -20 dBFS input and +100 dB offset, SPL should be approx 80 dB
    expect(resultA.spl).toBeCloseTo(80, 0);

    // Empty bins fallback
    const empty = new Float32Array(0);
    expect(calculateSplFromFft(empty, sampleRate, 'A', 100).spl).toBe(30);
  });

  it('precomputes and caches weighting lookup tables', () => {
    const table1 = getWeightTable(1024, 48000, 'A');
    const table2 = getWeightTable(1024, 48000, 'A');

    // Must return the exact same cached reference
    expect(table1).toBe(table2);
    expect(table1.length).toBe(1024);

    // Bin for 1000 Hz: (48000 / 2) / 1024 = 23.4375 Hz/bin -> bin 43 ≈ 1007.8 Hz
    const hzPerBin = 24000 / 1024;
    const bin1000 = Math.round(1000 / hzPerBin);
    expect(table1[bin1000]).toBeCloseTo(0.0, 1);

    // Z weighting table should be all zeroes
    const tableZ = getWeightTable(1024, 48000, 'Z');
    expect(tableZ[bin1000]).toBe(0);
  });
});
