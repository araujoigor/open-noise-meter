import { useState, useEffect, useRef, useCallback } from 'react';
import type {
  MeterStatus,
  MeterStats,
  PresetType,
  WeightingType,
  ResponseTime,
} from '../types';
import { PRESETS, DEFAULT_PRESET, DEFAULT_CALIBRATION_OFFSET } from '../constants/presets';
import {
  calculateSplFromFft,
  calculateCumulativeLeq,
  applyBallistics,
} from '../audio/weighting';

const CALIBRATION_STORAGE_KEY = 'open_noise_meter_calibration_offset';

export function useNoiseMeter() {
  const [status, setStatus] = useState<MeterStatus>('idle');
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const [preset, setPresetState] = useState<PresetType>(DEFAULT_PRESET);
  const [weighting, setWeighting] = useState<WeightingType>(
    PRESETS[DEFAULT_PRESET].defaultWeighting
  );
  const [responseTime, setResponseTime] = useState<ResponseTime>(
    PRESETS[DEFAULT_PRESET].defaultResponse
  );

  const [calibrationOffset, setCalibrationOffsetState] = useState<number>(() => {
    try {
      const saved = localStorage.getItem(CALIBRATION_STORAGE_KEY);
      if (saved !== null) {
        const val = Number(saved);
        if (!isNaN(val) && val >= 70 && val <= 130) {
          return val;
        }
      }
    } catch {
      // Ignore local storage error
    }
    return DEFAULT_CALIBRATION_OFFSET;
  });

  const [stats, setStats] = useState<MeterStats>({
    current: 0,
    min: 0,
    max: 0,
    avg: 0,
    sampleCount: 0,
    elapsedSeconds: 0,
    peakFrequencyHz: 0,
  });

  const [history, setHistory] = useState<number[]>([]);

  // Audio nodes and animation refs
  const audioCtxRef = useRef<AudioContext | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const sourceRef = useRef<MediaStreamAudioSourceNode | null>(null);
  const animFrameRef = useRef<number | null>(null);
  const wakeLockRef = useRef<WakeLockSentinel | null>(null);
  const isStartingRef = useRef<boolean>(false);
  const startGenerationRef = useRef<number>(0);
  const isMountedRef = useRef<boolean>(true);

  // Pre-allocated typed array buffer to eliminate GC churn across 60-120 fps frames
  const frequencyDataRef = useRef<Float32Array<ArrayBuffer> | null>(null);

  // Mutable state for RAF loop
  const smoothedSplRef = useRef<number>(30);
  const minSplRef = useRef<number>(Infinity);
  const maxSplRef = useRef<number>(-Infinity);
  const leqRef = useRef<number>(0);
  const sumLinearEnergyRef = useRef<number>(0);
  const sampleCountRef = useRef<number>(0);
  const lastTimeRef = useRef<number>(0);
  const lastHistoryPushRef = useRef<number>(0);
  const lastStatsUpdateRef = useRef<number>(0);
  const startTimeRef = useRef<number | null>(null);
  const pausedAtRef = useRef<number | null>(null);

  const weightingRef = useRef(weighting);
  const responseTimeRef = useRef(responseTime);
  const calibrationOffsetRef = useRef(calibrationOffset);
  const statusRef = useRef(status);
  const processFrameRef = useRef<() => void>(() => {});

  // Screen Wake Lock API helpers to prevent phone screen sleep during night infant monitoring
  const requestWakeLock = useCallback(async () => {
    try {
      if ('wakeLock' in navigator && !wakeLockRef.current) {
        const sentinel = await navigator.wakeLock.request('screen');
        wakeLockRef.current = sentinel;
        sentinel.addEventListener('release', () => {
          wakeLockRef.current = null;
        });
      }
    } catch {
      // Screen wake lock might fail if battery saver is on or permission is rejected
    }
  }, []);

  const releaseWakeLock = useCallback(async () => {
    if (wakeLockRef.current) {
      try {
        await wakeLockRef.current.release();
      } catch {
        // Ignore error on release
      }
      wakeLockRef.current = null;
    }
  }, []);

  // Re-acquire wake lock if tab becomes visible again while measuring
  useEffect(() => {
    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible' && statusRef.current === 'running') {
        requestWakeLock();
      }
    };
    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => {
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [requestWakeLock]);

  useEffect(() => {
    weightingRef.current = weighting;
    responseTimeRef.current = responseTime;
    calibrationOffsetRef.current = calibrationOffset;
    statusRef.current = status;
  }, [weighting, responseTime, calibrationOffset, status]);

  // Preset switch helper
  const setPreset = useCallback((newPreset: PresetType) => {
    setPresetState(newPreset);
    const config = PRESETS[newPreset];
    setWeighting(config.defaultWeighting);
    setResponseTime(config.defaultResponse);
  }, []);

  const setCalibrationOffset = useCallback((newOffset: number) => {
    setCalibrationOffsetState(newOffset);
    try {
      localStorage.setItem(CALIBRATION_STORAGE_KEY, String(newOffset));
    } catch {
      // Ignore local storage error
    }
  }, []);

  const resetCalibration = useCallback(() => {
    setCalibrationOffset(DEFAULT_CALIBRATION_OFFSET);
  }, [setCalibrationOffset]);

  const resetStats = useCallback(() => {
    minSplRef.current = Infinity;
    maxSplRef.current = -Infinity;
    leqRef.current = 0;
    sumLinearEnergyRef.current = 0;
    sampleCountRef.current = 0;
    pausedAtRef.current = null;
    startTimeRef.current = statusRef.current === 'running' ? performance.now() : null;
    lastStatsUpdateRef.current = performance.now();
    setHistory([]);
    setStats({
      current: smoothedSplRef.current > 0 ? smoothedSplRef.current : 30,
      min: smoothedSplRef.current > 0 ? smoothedSplRef.current : 30,
      max: smoothedSplRef.current > 0 ? smoothedSplRef.current : 30,
      avg: smoothedSplRef.current > 0 ? smoothedSplRef.current : 30,
      sampleCount: 0,
      elapsedSeconds: 0,
      peakFrequencyHz: 0,
    });
  }, []);

  const stopMeter = useCallback(() => {
    startGenerationRef.current++;
    isStartingRef.current = false;
    statusRef.current = 'idle';
    setStatus('idle');

    if (animFrameRef.current) {
      cancelAnimationFrame(animFrameRef.current);
      animFrameRef.current = null;
    }

    releaseWakeLock();

    if (streamRef.current) {
      streamRef.current.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
    }

    if (sourceRef.current) {
      sourceRef.current.disconnect();
      sourceRef.current = null;
    }

    if (audioCtxRef.current) {
      audioCtxRef.current.onstatechange = null;
      if (audioCtxRef.current.state !== 'closed') {
        audioCtxRef.current.close().catch(() => {});
      }
      audioCtxRef.current = null;
    }

    analyserRef.current = null;
    frequencyDataRef.current = null;
    pausedAtRef.current = null;
    startTimeRef.current = null;
  }, [releaseWakeLock]);

  const pauseMeter = useCallback(async () => {
    if (statusRef.current === 'running') {
      // Transition status to paused FIRST so audioCtx.onstatechange won't mistakenly auto-resume
      statusRef.current = 'paused';
      setStatus('paused');
      pausedAtRef.current = performance.now();

      if (animFrameRef.current) {
        cancelAnimationFrame(animFrameRef.current);
        animFrameRef.current = null;
      }

      // Disable mic tracks to power down hardware mic & clear OS privacy indicator
      if (streamRef.current) {
        streamRef.current.getAudioTracks().forEach((track) => {
          track.enabled = false;
        });
      }

      // Suspend audio context to avoid background resource drain
      if (audioCtxRef.current && audioCtxRef.current.state === 'running') {
        try {
          await audioCtxRef.current.suspend();
        } catch {
          // Ignore suspend error
        }
      }

      releaseWakeLock();

      // Flush latest stats to UI immediately upon pause
      const now = performance.now();
      const elapsedSeconds = startTimeRef.current
        ? Math.floor((now - startTimeRef.current) / 1000)
        : 0;
      setStats((prev) => ({
        ...prev,
        current: smoothedSplRef.current,
        avg: leqRef.current || smoothedSplRef.current,
        elapsedSeconds,
      }));
    }
  }, [releaseWakeLock]);

  // Main acoustic sampling frame loop
  const processFrame = useCallback(() => {
    const analyser = analyserRef.current;
    const audioCtx = audioCtxRef.current;

    if (!analyser || !audioCtx || statusRef.current !== 'running') {
      return;
    }

    const now = performance.now();
    const dtSeconds = lastTimeRef.current ? Math.min(0.1, (now - lastTimeRef.current) / 1000) : 0.033;
    lastTimeRef.current = now;

    // Reuse pre-allocated FFT buffer to eliminate GC churn across 60-120 fps frames
    const bufferLength = analyser.frequencyBinCount;
    if (!frequencyDataRef.current || frequencyDataRef.current.length !== bufferLength) {
      frequencyDataRef.current = new Float32Array(bufferLength);
    }
    const frequencyData = frequencyDataRef.current;
    analyser.getFloatFrequencyData(frequencyData);

    // Compute SPL using selected weighting filter (dBA / dBC / dBZ)
    const { spl: instantSpl, peakFrequencyHz } = calculateSplFromFft(
      frequencyData,
      audioCtx.sampleRate,
      weightingRef.current,
      calibrationOffsetRef.current
    );

    // Ballistics exponential time smoothing
    const smoothedSpl = applyBallistics(
      smoothedSplRef.current,
      instantSpl,
      dtSeconds,
      responseTimeRef.current
    );
    smoothedSplRef.current = smoothedSpl;

    // Track Min and Max
    if (smoothedSpl < minSplRef.current) {
      minSplRef.current = smoothedSpl;
    }
    if (smoothedSpl > maxSplRef.current) {
      maxSplRef.current = smoothedSpl;
    }

    // Exact ISO 1996 Leq continuous energy average
    sampleCountRef.current += 1;
    sumLinearEnergyRef.current += Math.pow(10, instantSpl / 10);
    const updatedLeq = calculateCumulativeLeq(sumLinearEnergyRef.current, sampleCountRef.current);
    leqRef.current = updatedLeq;

    // Elapsed session time
    const elapsedSeconds = startTimeRef.current
      ? Math.floor((now - startTimeRef.current) / 1000)
      : 0;

    // Push to 60-second rolling history (every 300ms)
    if (now - lastHistoryPushRef.current >= 300) {
      lastHistoryPushRef.current = now;
      setHistory((prev) => {
        const next = [...prev, smoothedSpl];
        return next.length > 60 ? next.slice(next.length - 60) : next;
      });
    }

    // Throttle React state updates to ~10 Hz (every 100ms) to eliminate re-render churn
    // while keeping audio DSP ballistics and history running at full RAF rate
    if (now - lastStatsUpdateRef.current >= 100) {
      lastStatsUpdateRef.current = now;
      setStats({
        current: smoothedSpl,
        min: minSplRef.current === Infinity ? smoothedSpl : minSplRef.current,
        max: maxSplRef.current === -Infinity ? smoothedSpl : maxSplRef.current,
        avg: updatedLeq,
        sampleCount: sampleCountRef.current,
        elapsedSeconds,
        peakFrequencyHz,
      });
    }

    animFrameRef.current = requestAnimationFrame(() => processFrameRef.current());
  }, []);

  useEffect(() => {
    processFrameRef.current = processFrame;
  }, [processFrame]);

  const resumeMeter = useCallback(async () => {
    if (statusRef.current === 'paused') {
      // Re-enable mic tracks
      if (streamRef.current) {
        streamRef.current.getAudioTracks().forEach((track) => {
          track.enabled = true;
        });
      }

      if (audioCtxRef.current && audioCtxRef.current.state === 'suspended') {
        try {
          await audioCtxRef.current.resume();
        } catch {
          // Ignore resume error
        }
      }

      // Offset startTime to exclude the paused duration from active elapsed monitoring time
      const now = performance.now();
      if (pausedAtRef.current !== null && startTimeRef.current !== null) {
        startTimeRef.current += now - pausedAtRef.current;
        pausedAtRef.current = null;
      } else if (startTimeRef.current === null) {
        startTimeRef.current = now;
      }

      await requestWakeLock();
      statusRef.current = 'running';
      setStatus('running');
      lastTimeRef.current = now;
      animFrameRef.current = requestAnimationFrame(() => processFrameRef.current());
    }
  }, [requestWakeLock]);

  const startMeter = useCallback(async () => {
    if (isStartingRef.current || statusRef.current === 'running') {
      return;
    }
    isStartingRef.current = true;
    const generation = ++startGenerationRef.current;
    setErrorMessage(null);

    try {
      // 1. Request microphone access with acoustic measurement constraints
      let stream: MediaStream;
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          audio: {
            echoCancellation: false,
            noiseSuppression: false,
            autoGainControl: false,
          },
          video: false,
        });
      } catch {
        // Fallback if browser/platform rejects raw audio constraints
        stream = await navigator.mediaDevices.getUserMedia({
          audio: true,
          video: false,
        });
      }

      // Check if aborted or unmounted while awaiting permission
      if (!isMountedRef.current || startGenerationRef.current !== generation) {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }

      streamRef.current = stream;

      // 2. Initialize AudioContext
      const AudioContextClass =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      const audioCtx = new AudioContextClass();
      if (audioCtx.state === 'suspended') {
        await audioCtx.resume();
      }

      if (!isMountedRef.current || startGenerationRef.current !== generation) {
        stream.getTracks().forEach((track) => track.stop());
        audioCtx.close().catch(() => {});
        return;
      }

      // Handle iOS Safari audio interruptions (phone calls, alarms, Siri)
      audioCtx.onstatechange = () => {
        if (audioCtx.state === 'suspended' && statusRef.current === 'running') {
          audioCtx.resume().catch(() => {});
        }
      };

      audioCtxRef.current = audioCtx;

      // 3. Create AnalyserNode (2048 FFT bins for high frequency resolution)
      const analyser = audioCtx.createAnalyser();
      analyser.fftSize = 2048;
      analyser.smoothingTimeConstant = 0.2;
      analyserRef.current = analyser;

      // 4. Connect microphone -> analyser (NOT connected to destination to avoid speaker feedback!)
      const source = audioCtx.createMediaStreamSource(stream);
      source.connect(analyser);
      sourceRef.current = source;

      // 5. Initialize timing and state
      const now = performance.now();
      startTimeRef.current = now;
      pausedAtRef.current = null;
      lastTimeRef.current = now;
      lastHistoryPushRef.current = now;
      lastStatsUpdateRef.current = now;
      minSplRef.current = Infinity;
      maxSplRef.current = -Infinity;
      leqRef.current = 0;
      sumLinearEnergyRef.current = 0;
      sampleCountRef.current = 0;
      smoothedSplRef.current = 30;

      await requestWakeLock();

      statusRef.current = 'running';
      setStatus('running');
      animFrameRef.current = requestAnimationFrame(() => processFrameRef.current());
    } catch (err: unknown) {
      if (startGenerationRef.current === generation) {
        stopMeter();
        statusRef.current = 'error';
        const message =
          err instanceof Error
            ? err.name === 'NotAllowedError' || err.name === 'PermissionDeniedError'
              ? 'Microphone permission was denied. Please allow microphone access in your browser settings to measure noise.'
              : err.message
            : 'Could not access microphone.';
        setErrorMessage(message);
        setStatus('error');
      }
    } finally {
      if (startGenerationRef.current === generation) {
        isStartingRef.current = false;
      }
    }
  }, [stopMeter, requestWakeLock]);

  // Cleanup on unmount
  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      stopMeter();
    };
  }, [stopMeter]);

  return {
    status,
    errorMessage,
    stats,
    history,
    preset,
    weighting,
    responseTime,
    calibrationOffset,
    startMeter,
    pauseMeter,
    resumeMeter,
    resetStats,
    stopMeter,
    setPreset,
    setWeighting,
    setResponseTime,
    setCalibrationOffset,
    resetCalibration,
  };
}
