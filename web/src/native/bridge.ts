import {
  CutSegment,
  SoundtrackConfig,
  SubtitleBlock,
  SubtitleStyle,
  SubtitleWord,
  VideoMetadata,
  WhisperModelId,
  WhisperModelStatus,
} from '../types';

interface AndroidBridgeRaw {
  getModelsStatus(cbId: string): void;
  downloadModel(cbId: string, modelId: string): void;
  pickVideo(cbId: string): void;
  pickAudio(cbId: string): void;
  transcribeLocal(cbId: string, modelId: string, language: string): void;
  detectSilences(cbId: string, optionsJson: string): void;
  exportMp4(cbId: string, payloadJson: string): void;
  exportSrt(cbId: string, fileName: string, srtContent: string): void;
}

declare global {
  interface Window {
    IsoSubAndroid?: AndroidBridgeRaw;
    __isoSubResolve?: (cbId: string, jsonStr: string) => void;
    __isoSubReject?: (cbId: string, err: string) => void;
    __isoSubEvent?: (eventName: string, jsonStr: string) => void;
  }
}

const pending = new Map<string, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
const listeners = new Map<string, Set<(payload: Record<string, unknown>) => void>>();
let seq = 0;

window.__isoSubResolve = (cbId: string, jsonStr: string) => {
  const p = pending.get(cbId);
  if (!p) return;
  pending.delete(cbId);
  try {
    p.resolve(JSON.parse(jsonStr));
  } catch {
    p.resolve({});
  }
};

window.__isoSubReject = (cbId: string, err: string) => {
  const p = pending.get(cbId);
  if (!p) return;
  pending.delete(cbId);
  p.reject(new Error(err || 'Erro nativo no Android.'));
};

window.__isoSubEvent = (eventName: string, jsonStr: string) => {
  const set = listeners.get(eventName);
  if (!set) return;
  try {
    const parsed = JSON.parse(jsonStr) as Record<string, unknown>;
    set.forEach((fn) => fn(parsed));
  } catch {}
};

export function isAndroidNative(): boolean {
  return Boolean(window.IsoSubAndroid);
}

export function onNativeEvent(
  eventName: string,
  handler: (payload: Record<string, unknown>) => void
): () => void {
  let set = listeners.get(eventName);
  if (!set) {
    set = new Set();
    listeners.set(eventName, set);
  }
  set.add(handler);
  return () => {
    set?.delete(handler);
  };
}

function callNative<T>(invoke: (bridge: AndroidBridgeRaw, cbId: string) => void): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const bridge = window.IsoSubAndroid;
    if (!bridge) {
      reject(new Error('Esta funcao requer o aplicativo instalado no Android (APK).'));
      return;
    }
    const cbId = `cb_${++seq}_${Date.now()}`;
    pending.set(cbId, {
      resolve: (v) => resolve(v as T),
      reject,
    });
    try {
      invoke(bridge, cbId);
    } catch (err) {
      pending.delete(cbId);
      reject(err as Error);
    }
  });
}

export const nativeApi = {
  getModelsStatus(): Promise<{ models: WhisperModelStatus[] }> {
    return callNative((b, id) => b.getModelsStatus(id));
  },

  downloadModel(modelId: WhisperModelId): Promise<{ ok: boolean }> {
    return callNative((b, id) => b.downloadModel(id, modelId));
  },

  pickVideo(): Promise<{
    cancelled?: boolean;
    metadata?: VideoMetadata;
    waveformPeaks?: number[];
  }> {
    return callNative((b, id) => b.pickVideo(id));
  },

  pickAudio(): Promise<{
    cancelled?: boolean;
    id?: string;
    fileName?: string;
    url?: string;
    duration?: number;
  }> {
    return callNative((b, id) => b.pickAudio(id));
  },

  transcribeLocal(
    modelId: WhisperModelId,
    language = 'pt'
  ): Promise<{ words: SubtitleWord[] }> {
    return callNative((b, id) => b.transcribeLocal(id, modelId, language));
  },

  detectSilences(opts: {
    duration: number;
    minSilenceSec: number;
    paddingSec: number;
    autoThreshold: boolean;
    noiseDb: number;
  }): Promise<{ usedNoiseDb: number; silencesCount: number; segments: CutSegment[] }> {
    return callNative((b, id) => b.detectSilences(id, JSON.stringify(opts)));
  },

  exportMp4(payload: {
    customFileName: string;
    includeSubtitles: boolean;
    blocks: SubtitleBlock[];
    style: SubtitleStyle;
    keepSegments: CutSegment[];
    soundtrack: SoundtrackConfig;
    outputDurationSec: number;
  }): Promise<{ savedPath: string }> {
    return callNative((b, id) => b.exportMp4(id, JSON.stringify(payload)));
  },

  exportSrt(fileName: string, srtContent: string): Promise<{ savedPath: string }> {
    return callNative((b, id) => b.exportSrt(id, fileName, srtContent));
  },
};
