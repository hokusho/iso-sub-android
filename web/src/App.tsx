import React, { useState, useRef, useEffect, useMemo, useCallback } from 'react';
import { v4 as uuidv4 } from 'uuid';
import {
  AnimationType,
  AspectRatio,
  CaseTransform,
  CutSegment,
  Preset,
  SafeZoneMode,
  SoundtrackConfig,
  SubtitleBlock,
  SubtitleStyle,
  SubtitleWord,
  VideoMetadata,
  VideoMode,
  WhisperModelId,
  WhisperModelStatus,
} from './types';
import { DEFAULT_STYLE, FONT_LIST, PRESETS } from './presets';
import {
  buildSrtContent,
  chunkWordsIntoBlocks,
  formatTime,
  getEditedDuration,
  mapOutputTimeToSource,
  remapWordsForCuts,
} from './utils/textChunker';
import { renderSubtitlesOnCanvas } from './utils/subtitleRenderer';
import { isAndroidNative, nativeApi, onNativeEvent } from './native/bridge';
import { ColorGrid6x6 } from './components/ColorGrid6x6';
import {
  Upload,
  Download,
  Cpu,
  Play,
  Pause,
  Shield,
  Scissors,
  Sliders,
  ListChecks,
  Music,
  Mic,
  Check,
  X,
  Volume2,
  VolumeX,
  RotateCcw,
  Loader2,
} from 'lucide-react';

type MobileTab = 'style' | 'words' | 'cuts' | 'music';

const DEFAULT_SOUNDTRACK: SoundtrackConfig = {
  enabled: false,
  volume: 0.15,
  voiceVolume: 1.0,
  startOffset: 0,
  loop: true,
  fadeInSec: 1.0,
  fadeOutSec: 2.0,
};

function getDims(meta: VideoMetadata | null, ar: AspectRatio) {
  if (ar === '16:9') return { width: 1280, height: 720 };
  if (ar === '1:1') return { width: 1080, height: 1080 };
  if (ar === '4:5') return { width: 1080, height: 1350 };
  if (meta && meta.displayWidth > meta.displayHeight) return { width: 1280, height: 720 };
  return { width: 720, height: 1280 };
}

export const App: React.FC = () => {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const musicAudioRef = useRef<HTMLAudioElement | null>(null);
  const highlightBoxRef = useRef<HTMLDivElement | null>(null);

  const [models, setModels] = useState<WhisperModelStatus[]>([
    { id: 'large-v3-turbo-q5_0', label: 'Large v3 Turbo Q5 (Recomendado)', sizeLabel: '574 MB', downloaded: false },
    { id: 'small-q5_1', label: 'Small Q5 (Ultra Rapido)', sizeLabel: '190 MB', downloaded: false },
  ]);
  const [selectedModel, setSelectedModel] = useState<WhisperModelId>('large-v3-turbo-q5_0');

  const [metadata, setMetadata] = useState<VideoMetadata | null>(null);
  const [waveformPeaks, setWaveformPeaks] = useState<number[]>(new Array(100).fill(0.12));
  const [videoMode, setVideoMode] = useState<VideoMode>('ready');
  const [aspectRatio, setAspectRatio] = useState<AspectRatio>('9:16');
  const [safeZoneMode, setSafeZoneMode] = useState<SafeZoneMode>('off');

  const [isPlaying, setIsPlaying] = useState(false);
  const [isMuted, setIsMuted] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [previewWithCuts, setPreviewWithCuts] = useState(true);

  const [sourceWords, setSourceWords] = useState<SubtitleWord[]>([]);
  const [blocks, setBlocks] = useState<SubtitleBlock[]>([]);
  const [syncOffsetMs, setSyncOffsetMs] = useState(0);
  const [style, setStyle] = useState<SubtitleStyle>(DEFAULT_STYLE);
  const [segments, setSegments] = useState<CutSegment[]>([]);
  const [soundtrack, setSoundtrack] = useState<SoundtrackConfig>(DEFAULT_SOUNDTRACK);

  // Silence cutter parameters
  const [autoThreshold, setAutoThreshold] = useState(true);
  const [minSilenceSec, setMinSilenceSec] = useState(0.5);
  const [paddingSec, setPaddingSec] = useState(0.14);
  const [manualNoiseDb, setManualNoiseDb] = useState(-22);

  // UI Navigation & Modals
  const [activeTab, setActiveTab] = useState<MobileTab>('style');
  const [isModeModalOpen, setIsModeModalOpen] = useState(false);
  const [isModelModalOpen, setIsModelModalOpen] = useState(false);
  const [isExportModalOpen, setIsExportModalOpen] = useState(false);
  const [isChangelogOpen, setIsChangelogOpen] = useState(false);

  // Busy & Progress States
  const [busyMessage, setBusyMessage] = useState<string | null>(null);
  const [downloadProgress, setDownloadProgress] = useState<{ pct: number; msg: string } | null>(null);
  const [exportProgress, setExportProgress] = useState<{ pct: number; msg: string } | null>(null);
  const [exportName, setExportName] = useState('iso-sub-video');
  const [exportIncludeSubs, setExportIncludeSubs] = useState(true);
  const [bannerMsg, setBannerMsg] = useState<string | null>(null);

  const showBanner = useCallback((msg: string) => {
    setBannerMsg(msg);
    setTimeout(() => setBannerMsg((curr) => (curr === msg ? null : curr)), 4500);
  }, []);

  const refreshModels = useCallback(async () => {
    if (!isAndroidNative()) return;
    try {
      const res = await nativeApi.getModelsStatus();
      setModels(res.models);
      const dl = res.models.find((m) => m.downloaded);
      if (dl) setSelectedModel(dl.id);
    } catch {}
  }, []);

  useEffect(() => {
    refreshModels();
    const unsub1 = onNativeEvent('whisperDownloadProgress', (p) => {
      setDownloadProgress({ pct: Number(p.percent || 0), msg: String(p.message || '') });
    });
    const unsub2 = onNativeEvent('exportProgress', (p) => {
      setExportProgress({ pct: Number(p.percent || 0), msg: String(p.message || '') });
    });
    const unsub3 = onNativeEvent('nativeStatus', (p) => {
      if (p.message) setBusyMessage(String(p.message));
    });
    return () => {
      unsub1();
      unsub2();
      unsub3();
    };
  }, [refreshModels]);

  // Preload active bundled offline font on Canvas
  useEffect(() => {
    if (document.fonts?.load) {
      document.fonts.load(`${style.fontWeight || 800} 48px "${style.fontFamily || 'Montserrat'}"`).catch(() => {});
    }
  }, [style.fontFamily, style.fontWeight]);

  const rebuildBlocks = useCallback(
    (
      wordsList: SubtitleWord[],
      segs: CutSegment[],
      mode: VideoMode,
      wpl: number,
      mLines: 1 | 2,
      breakPunct: boolean
    ) => {
      const hasCuts = mode === 'raw' && segs.some((s) => !s.keep);
      const effective = hasCuts ? remapWordsForCuts(wordsList, segs).mappedWords : wordsList;
      setBlocks(chunkWordsIntoBlocks(effective, wpl, mLines, breakPunct));
    },
    []
  );

  const hasCuts = videoMode === 'raw' && segments.some((s) => !s.keep);
  const keptSegments = useMemo(
    () => (hasCuts ? segments.filter((s) => s.keep && s.end > s.start + 0.02) : []),
    [hasCuts, segments]
  );

  const editedDuration = metadata
    ? hasCuts
      ? getEditedDuration(metadata.duration, segments)
      : metadata.duration
    : 10;

  const rawBlocks = useMemo(
    () =>
      chunkWordsIntoBlocks(
        sourceWords,
        style.wordsPerLine,
        style.maxLines,
        style.breakOnPunctuation
      ),
    [sourceWords, style.wordsPerLine, style.maxLines, style.breakOnPunctuation]
  );

  const shiftBlocks = useCallback((list: SubtitleBlock[], ms: number) => {
    if (!ms) return list;
    const d = ms / 1000;
    return list.map((b) => ({
      ...b,
      start: Math.max(0, Math.round((b.start + d) * 1000) / 1000),
      end: Math.max(0.05, Math.round((b.end + d) * 1000) / 1000),
      words: b.words.map((w) => ({
        ...w,
        start: Math.max(0, Math.round((w.start + d) * 1000) / 1000),
        end: Math.max(0.05, Math.round((w.end + d) * 1000) / 1000),
      })),
    }));
  }, []);

  const syncedBlocks = useMemo(() => shiftBlocks(blocks, syncOffsetMs), [blocks, syncOffsetMs, shiftBlocks]);
  const syncedRawBlocks = useMemo(() => shiftBlocks(rawBlocks, syncOffsetMs), [rawBlocks, syncOffsetMs, shiftBlocks]);

  // Stable 60 FPS Preview & Real-Time Cut Skipper via Ref
  const lastJumpRef = useRef(0);
  const lastUiRef = useRef(0);
  const lastEffTimeRef = useRef(0);

  const stateRef = useRef({
    metadata,
    aspectRatio,
    activeCutPlayback: hasCuts && previewWithCuts,
    hasCuts,
    previewWithCuts,
    keptSegments,
    syncedBlocks,
    syncedRawBlocks,
    style,
  });

  stateRef.current = {
    metadata,
    aspectRatio,
    activeCutPlayback: hasCuts && previewWithCuts,
    hasCuts,
    previewWithCuts,
    keptSegments,
    syncedBlocks,
    syncedRawBlocks,
    style,
  };

  useEffect(() => {
    let raf = 0;
    const loop = () => {
      const st = stateRef.current;
      const canvas = canvasRef.current;
      const video = videoRef.current;
      if (canvas) {
        const dims = getDims(st.metadata, st.aspectRatio);
        if (canvas.width !== dims.width || canvas.height !== dims.height) {
          canvas.width = dims.width;
          canvas.height = dims.height;
        }

        let effTime = lastEffTimeRef.current;
        if (video && st.metadata?.url) {
          const srcT = video.currentTime;
          const now = performance.now();

          if (st.activeCutPlayback && st.keptSegments.length > 0) {
            if (!video.seeking) {
              let acc = 0;
              let resolved = false;
              const canJump = now - lastJumpRef.current > 110;
              for (let i = 0; i < st.keptSegments.length; i++) {
                const seg = st.keptSegments[i];
                const segDur = seg.end - seg.start;
                if (srcT < seg.start - 0.04) {
                  if (!video.paused && canJump) {
                    lastJumpRef.current = now;
                    video.currentTime = seg.start;
                  }
                  effTime = acc;
                  resolved = true;
                  break;
                }
                if (srcT < seg.end - 0.03) {
                  effTime = acc + Math.max(0, srcT - seg.start);
                  resolved = true;
                  break;
                }
                const next = st.keptSegments[i + 1];
                if (!next) {
                  if (!video.paused) {
                    video.pause();
                    setIsPlaying(false);
                  }
                  effTime = acc + segDur;
                  resolved = true;
                  break;
                }
                if (srcT < next.start - 0.02) {
                  if (!video.paused && canJump) {
                    lastJumpRef.current = now;
                    video.currentTime = next.start;
                  }
                  effTime = acc + segDur;
                  resolved = true;
                  break;
                }
                acc += segDur;
              }
              if (!resolved) {
                if (!video.paused) {
                  video.pause();
                  setIsPlaying(false);
                }
                effTime = acc;
              }
            }
          } else {
            effTime = srcT;
          }

          lastEffTimeRef.current = effTime;
          if (!video.paused && now - lastUiRef.current >= 55) {
            lastUiRef.current = now;
            setCurrentTime(effTime);
          }
        }

        const ctx = canvas.getContext('2d');
        if (ctx) {
          const activeList = st.hasCuts && !st.previewWithCuts ? st.syncedRawBlocks : st.syncedBlocks;
          renderSubtitlesOnCanvas(ctx, canvas.width, canvas.height, effTime, activeList, st.style);
        }
      }
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, []);

  // Sync audio & soundtrack playback
  useEffect(() => {
    const v = videoRef.current;
    if (v) {
      v.muted = isMuted;
      v.volume = Math.max(0, Math.min(1, soundtrack.voiceVolume));
    }
    const a = musicAudioRef.current;
    if (!a) return;
    if (!soundtrack.enabled || !soundtrack.url) {
      a.pause();
      return;
    }
    a.volume = isMuted ? 0 : Math.max(0, Math.min(1, soundtrack.volume));
    a.loop = soundtrack.loop;
    if (isPlaying) {
      const target = (soundtrack.startOffset || 0) + lastEffTimeRef.current;
      if (a.readyState >= 1 && Math.abs(a.currentTime - target) > 0.35) {
        a.currentTime = soundtrack.duration && soundtrack.loop ? target % soundtrack.duration : target;
      }
      a.play().catch(() => {});
    } else {
      a.pause();
    }
  }, [isPlaying, isMuted, soundtrack]);

  const seekTimeline = (targetTime: number) => {
    const safe = Math.max(0, targetTime);
    lastEffTimeRef.current = safe;
    setCurrentTime(safe);
    const v = videoRef.current;
    if (v && metadata) {
      v.currentTime =
        hasCuts && previewWithCuts && keptSegments.length > 0
          ? mapOutputTimeToSource(safe, keptSegments)
          : safe;
    }
    const a = musicAudioRef.current;
    if (a && soundtrack.enabled && soundtrack.url && a.readyState >= 1) {
      const mt = (soundtrack.startOffset || 0) + safe;
      a.currentTime = soundtrack.duration && soundtrack.loop ? mt % soundtrack.duration : mt;
    }
  };

  // Actions
  const handlePickVideo = async () => {
    try {
      setBusyMessage('Abrindo galeria...');
      const res = await nativeApi.pickVideo();
      setBusyMessage(null);
      if (res.cancelled || !res.metadata) return;
      setMetadata(res.metadata);
      setWaveformPeaks(res.waveformPeaks || new Array(100).fill(0.12));
      setAspectRatio(res.metadata.detectedAspectRatio);
      setExportName(res.metadata.fileName.replace(/\.[^.]+$/, '') || 'iso-sub-video');
      setStyle((prev) => ({ ...prev, fontSize: 20, maxLines: 1 }));
      setSourceWords([]);
      setBlocks([]);
      setSegments([]);
      setSyncOffsetMs(0);
      setCurrentTime(0);
      setIsPlaying(false);
      setIsModeModalOpen(true);
    } catch (err) {
      setBusyMessage(null);
      showBanner((err as Error).message);
    }
  };

  const handleTranscribe = async (modeOverride?: VideoMode) => {
    if (!metadata) return;
    const isModelReady = models.some((m) => m.id === selectedModel && m.downloaded);
    if (!isModelReady) {
      setIsModelModalOpen(true);
      showBanner('Baixe o modelo Whisper (1 clique) para transcrever offline.');
      return;
    }
    try {
      setBusyMessage(`Transcrevendo offline com ${selectedModel} (DTW)...`);
      const res = await nativeApi.transcribeLocal(selectedModel, 'pt');
      setSourceWords(res.words);
      rebuildBlocks(
        res.words,
        segments,
        modeOverride || videoMode,
        style.wordsPerLine,
        style.maxLines,
        style.breakOnPunctuation
      );
      showBanner(`Transcricao concluida: ${res.words.length} palavras sincronizadas.`);
    } catch (err) {
      showBanner((err as Error).message);
    } finally {
      setBusyMessage(null);
    }
  };

  const handleDetectSilences = async () => {
    if (!metadata) return;
    try {
      setBusyMessage('Analisando pausas na banda de voz...');
      const res = await nativeApi.detectSilences({
        duration: metadata.duration,
        minSilenceSec,
        paddingSec,
        autoThreshold,
        noiseDb: manualNoiseDb,
      });
      setVideoMode('raw');
      setPreviewWithCuts(true);
      setSegments(res.segments);
      rebuildBlocks(
        sourceWords,
        res.segments,
        'raw',
        style.wordsPerLine,
        style.maxLines,
        style.breakOnPunctuation
      );
      seekTimeline(0);
      showBanner(`${res.silencesCount} pausa(s) cortada(s) (calibrado em ${res.usedNoiseDb} dB).`);
    } catch (err) {
      showBanner((err as Error).message);
    } finally {
      setBusyMessage(null);
    }
  };

  const handlePickAudio = async () => {
    try {
      const res = await nativeApi.pickAudio();
      if (res.cancelled || !res.url) return;
      setSoundtrack((prev) => ({
        ...prev,
        enabled: true,
        fileName: res.fileName,
        url: res.url,
        duration: res.duration,
      }));
      showBanner(`Trilha carregada: ${res.fileName}`);
    } catch (err) {
      showBanner((err as Error).message);
    }
  };

  const handleDownloadModel = async (id: WhisperModelId) => {
    try {
      setDownloadProgress({ pct: 1, msg: 'Conectando...' });
      await nativeApi.downloadModel(id);
      setDownloadProgress(null);
      setSelectedModel(id);
      await refreshModels();
      showBanner('Modelo Whisper baixado e pronto offline!');
    } catch (err) {
      setDownloadProgress(null);
      showBanner((err as Error).message);
    }
  };

  const handleSelectPreset = (preset: Preset) => {
    setStyle((prev) => ({
      ...prev,
      ...preset.style,
      fontSize: prev.fontSize,
      fontWeight: prev.fontWeight,
      caseTransform: prev.caseTransform,
      positionX: prev.positionX,
      positionY: prev.positionY,
      wordsPerLine: prev.wordsPerLine,
      maxLines: prev.maxLines,
      presetName: preset.name,
    }));
    if (preset.opensHighlightBoxMenu) {
      setTimeout(() => {
        highlightBoxRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }, 60);
    }
  };

  const handleExportMp4 = async () => {
    if (!metadata) return;
    try {
      setExportProgress({ pct: 2, msg: 'Preparando Media3 GPU...' });
      const res = await nativeApi.exportMp4({
        customFileName: exportName,
        includeSubtitles: exportIncludeSubs,
        blocks: syncedBlocks,
        style,
        keepSegments: videoMode === 'raw' ? segments : [],
        soundtrack,
        outputDurationSec: editedDuration,
      });
      setExportProgress(null);
      showBanner(`Salvo na Galeria: ${res.savedPath}`);
    } catch (err) {
      setExportProgress(null);
      showBanner((err as Error).message);
    }
  };

  const handleExportSrt = async () => {
    if (syncedBlocks.length === 0) return;
    try {
      const srt = buildSrtContent(syncedBlocks);
      const res = await nativeApi.exportSrt(exportName, srt);
      showBanner(`Legenda salva: ${res.savedPath}`);
    } catch (err) {
      showBanner((err as Error).message);
    }
  };

  const displayDur = hasCuts && !previewWithCuts && metadata ? metadata.duration : editedDuration;
  const progressPct = Math.min(100, Math.max(0, (currentTime / Math.max(0.1, displayDur)) * 100));
  const dims = getDims(metadata, aspectRatio);

  return (
    <div className="h-[100dvh] w-screen flex flex-col overflow-hidden bg-[#f4f5f7] text-neutral-900">
      {/* Clean Top Bar: "ISO SUB" only */}
      <header className="bg-white border-b-2 border-neutral-300 px-3 py-2 flex items-center justify-between gap-2 shrink-0">
        <div className="flex items-center gap-2">
          <div className="w-7 h-7 rounded-lg bg-red-800 text-white font-black text-xs flex items-center justify-center">
            IS
          </div>
          <h1 className="text-sm font-black tracking-tight text-neutral-900">ISO SUB</h1>
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={handlePickVideo}
            className="flex items-center gap-1 px-2.5 py-1.5 bg-neutral-900 text-white text-[11px] font-black rounded-lg"
          >
            <Upload className="w-3.5 h-3.5" />
            <span>Video</span>
          </button>

          {metadata && (
            <button
              type="button"
              onClick={() => handleTranscribe()}
              className="flex items-center gap-1 px-2.5 py-1.5 bg-emerald-700 text-white text-[11px] font-black rounded-lg"
            >
              <Mic className="w-3.5 h-3.5" />
              <span>Legendar</span>
            </button>
          )}

          <button
            type="button"
            onClick={() => setIsModelModalOpen(true)}
            className="p-1.5 bg-neutral-100 border border-neutral-300 text-neutral-900 rounded-lg"
            title="Modelos Whisper Offline"
          >
            <Cpu className="w-4 h-4" />
          </button>

          <button
            type="button"
            disabled={!metadata}
            onClick={() => setIsExportModalOpen(true)}
            className="flex items-center gap-1 px-2.5 py-1.5 bg-red-800 disabled:opacity-40 text-white text-[11px] font-black rounded-lg"
          >
            <Download className="w-3.5 h-3.5" />
            <span>Salvar</span>
          </button>
        </div>
      </header>

      {/* Banner Notification */}
      {bannerMsg && (
        <div className="bg-neutral-900 text-white text-[11px] font-bold px-3 py-1.5 text-center shrink-0">
          {bannerMsg}
        </div>
      )}

      {/* Video Stage (Upper Mobile Area) */}
      <div className="h-[40dvh] stage-neutral-50 relative flex items-center justify-center p-2 overflow-hidden shrink-0">
        {soundtrack.url && <audio ref={musicAudioRef} src={soundtrack.url} preload="auto" className="hidden" />}

        {!metadata ? (
          <button
            type="button"
            onClick={handlePickVideo}
            className="flex flex-col items-center gap-2 p-5 bg-white/95 rounded-2xl border-2 border-dashed border-neutral-400 shadow-lg max-w-xs text-center"
          >
            <Upload className="w-7 h-7 text-neutral-900" />
            <div className="text-sm font-black">Abrir Video da Galeria</div>
            <div className="text-[11px] text-neutral-600">
              100% offline no celular com Whisper Large v3 Turbo, cortes de pausas e trilha.
            </div>
          </button>
        ) : (
          <div
            className="relative bg-black rounded-lg overflow-hidden shadow-xl h-full max-w-full"
            style={{ aspectRatio: `${dims.width} / ${dims.height}` }}
          >
            <video
              ref={videoRef}
              src={metadata.url}
              playsInline
              onPlay={() => {
                const v = videoRef.current;
                if (v && hasCuts && previewWithCuts && keptSegments.length > 0) {
                  const st = v.currentTime;
                  const inside = keptSegments.some((s) => st >= s.start - 0.04 && st < s.end - 0.03);
                  if (!inside) {
                    const next = keptSegments.find((s) => s.start > st) || keptSegments[0];
                    if (next) {
                      lastJumpRef.current = performance.now();
                      v.currentTime = next.start;
                    }
                  }
                }
                setIsPlaying(true);
              }}
              onPause={() => setIsPlaying(false)}
              onEnded={() => setIsPlaying(false)}
              className="w-full h-full object-cover block"
            />
            <canvas ref={canvasRef} className="absolute inset-0 w-full h-full pointer-events-none" />

            {safeZoneMode === 'safe' && (
              <div className="absolute inset-0 pointer-events-none">
                <div className="absolute inset-x-[6%] top-[12%] bottom-[20%] border-2 border-dashed border-emerald-400/80 rounded" />
              </div>
            )}
          </div>
        )}

        {/* Quick Safe Zone & Mode Pills */}
        {metadata && (
          <div className="absolute top-2 right-2 flex flex-col gap-1">
            <button
              type="button"
              onClick={() => setSafeZoneMode((m) => (m === 'off' ? 'safe' : 'off'))}
              className={`flex items-center gap-1 px-2 py-1 rounded-lg text-[10px] font-black border ${
                safeZoneMode === 'safe'
                  ? 'bg-emerald-700 text-white border-emerald-700'
                  : 'bg-white/90 text-neutral-900 border-neutral-300'
              }`}
            >
              <Shield className="w-3 h-3" />
              <span>Seguro</span>
            </button>
          </div>
        )}

        {/* Busy Overlay */}
        {busyMessage && (
          <div className="absolute inset-0 bg-black/65 flex flex-col items-center justify-center gap-2 text-white p-4 text-center z-20">
            <Loader2 className="w-7 h-7 animate-spin" />
            <div className="text-xs font-black">{busyMessage}</div>
          </div>
        )}
      </div>

      {/* Compact Transport & Waveform Bar */}
      <div className="bg-white border-y-2 border-neutral-300 px-3 py-1.5 flex flex-col gap-1.5 shrink-0">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => {
                const v = videoRef.current;
                if (!v || !metadata) return;
                if (v.paused) v.play().catch(() => {});
                else v.pause();
              }}
              className="w-8 h-7 flex items-center justify-center bg-neutral-900 text-white rounded-lg"
            >
              {isPlaying ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5 ml-0.5" />}
            </button>
            <span className="text-[11px] font-mono font-black text-neutral-900">
              {formatTime(currentTime)} / {formatTime(displayDur)}
            </span>
          </div>

          <div className="flex items-center gap-1.5">
            {hasCuts && (
              <div className="flex bg-neutral-100 border border-neutral-300 rounded-lg p-0.5">
                <button
                  type="button"
                  onClick={() => {
                    setPreviewWithCuts(true);
                    seekTimeline(0);
                  }}
                  className={`px-2 py-0.5 text-[10px] font-black rounded ${
                    previewWithCuts ? 'bg-emerald-700 text-white' : 'text-neutral-700'
                  }`}
                >
                  Com Cortes
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setPreviewWithCuts(false);
                    seekTimeline(0);
                  }}
                  className={`px-2 py-0.5 text-[10px] font-black rounded ${
                    !previewWithCuts ? 'bg-neutral-900 text-white' : 'text-neutral-700'
                  }`}
                >
                  Original
                </button>
              </div>
            )}

            <button
              type="button"
              onClick={() => setIsMuted((m) => !m)}
              className="p-1 bg-neutral-100 border border-neutral-300 rounded-lg"
            >
              {isMuted ? <VolumeX className="w-3.5 h-3.5 text-red-700" /> : <Volume2 className="w-3.5 h-3.5" />}
            </button>
          </div>
        </div>

        <div
          onClick={(e) => {
            const rect = e.currentTarget.getBoundingClientRect();
            const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
            seekTimeline(ratio * Math.max(0.1, displayDur));
          }}
          className="relative h-8 bg-neutral-100 border border-neutral-300 rounded-lg overflow-hidden"
        >
          <div className="absolute inset-0 flex items-center gap-[1px] px-1 opacity-70 pointer-events-none">
            {waveformPeaks.map((p, idx) => (
              <div
                key={idx}
                className="flex-1 bg-neutral-500 rounded-full"
                style={{ height: `${Math.max(12, Math.round(p * 82))}%` }}
              />
            ))}
          </div>
          <div
            style={{ left: `${progressPct}%` }}
            className="absolute top-0 bottom-0 w-0.5 bg-red-700 pointer-events-none"
          />
        </div>
      </div>

      {/* Bottom Tab Navigation */}
      <div className="grid grid-cols-4 gap-1 p-1.5 bg-white border-b border-neutral-300 shrink-0">
        {(
          [
            { id: 'style', label: 'Estilo', icon: Sliders },
            { id: 'words', label: 'Blocos', icon: ListChecks },
            { id: 'cuts', label: 'Cortes', icon: Scissors },
            { id: 'music', label: 'Trilha', icon: Music },
          ] as const
        ).map((t) => {
          const Icon = t.icon;
          const active = activeTab === t.id;
          return (
            <button
              key={t.id}
              type="button"
              onClick={() => setActiveTab(t.id)}
              className={`flex items-center justify-center gap-1.5 py-2 rounded-xl text-xs font-black ${
                active ? 'bg-neutral-900 text-white' : 'bg-neutral-100 text-neutral-700'
              }`}
            >
              <Icon className="w-3.5 h-3.5" />
              <span>{t.label}</span>
            </button>
          );
        })}
      </div>

      {/* Scrollable Bottom Workspace */}
      <div className="flex-1 overflow-y-auto p-3 flex flex-col gap-3 bg-[#eeeeee]">
        {activeTab === 'style' && (
          <>
            {/* Presets */}
            <div className="p-3 bg-white rounded-2xl border-2 border-neutral-300 flex flex-col gap-2">
              <div className="text-xs font-black uppercase text-neutral-900">Modelos (Presets)</div>
              <div className="grid grid-cols-2 gap-1.5">
                {PRESETS.map((pr) => {
                  const active = style.presetName === pr.name;
                  return (
                    <button
                      key={pr.id}
                      type="button"
                      onClick={() => handleSelectPreset(pr)}
                      className={`p-2 rounded-xl border-2 text-left ${
                        active
                          ? 'bg-neutral-900 text-white border-neutral-900'
                          : 'bg-neutral-100 text-neutral-900 border-neutral-300'
                      }`}
                    >
                      <div className="text-xs font-black">{pr.name}</div>
                      <div className={`text-[10px] ${active ? 'text-neutral-300' : 'text-neutral-600'}`}>
                        {pr.description}
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Position & Regra do Balde */}
            <div className="p-3 bg-white rounded-2xl border-2 border-neutral-300 flex flex-col gap-2.5">
              <div className="flex items-center justify-between">
                <span className="text-xs font-black uppercase">Posicao & Linhas</span>
                <div className="flex gap-1">
                  {([1, 2] as const).map((l) => (
                    <button
                      key={l}
                      type="button"
                      onClick={() => {
                        setStyle((p) => ({ ...p, maxLines: l }));
                        rebuildBlocks(sourceWords, segments, videoMode, style.wordsPerLine, l, style.breakOnPunctuation);
                      }}
                      className={`px-2 py-0.5 text-[10px] font-black rounded border ${
                        style.maxLines === l ? 'bg-neutral-900 text-white border-neutral-900' : 'bg-white border-neutral-300'
                      }`}
                    >
                      {l} {l === 1 ? 'Linha' : 'Linhas'}
                    </button>
                  ))}
                </div>
              </div>

              <div className="flex items-center gap-2">
                <span className="text-[11px] font-bold w-24">Palavras/linha</span>
                <input
                  type="range"
                  min={1}
                  max={6}
                  step={1}
                  value={style.wordsPerLine}
                  onChange={(e) => {
                    const v = parseInt(e.target.value, 10);
                    setStyle((p) => ({ ...p, wordsPerLine: v }));
                    rebuildBlocks(sourceWords, segments, videoMode, v, style.maxLines, style.breakOnPunctuation);
                  }}
                  className="flex-1"
                />
                <span className="text-xs font-mono font-black w-6 text-right">{style.wordsPerLine}</span>
              </div>

              <div className="flex items-center gap-2">
                <span className="text-[11px] font-bold w-24">Altura (Y)</span>
                <input
                  type="range"
                  min={10}
                  max={90}
                  value={100 - style.positionY}
                  onChange={(e) => setStyle((p) => ({ ...p, positionY: 100 - parseInt(e.target.value, 10) }))}
                  className="flex-1"
                />
                <span className="text-xs font-mono font-black w-9 text-right">{style.positionY}%</span>
              </div>
            </div>

            {/* Typography, 1px +/- Size, Anti-Overlap Spacing & 6x6 Colors */}
            <div className="p-3 bg-white rounded-2xl border-2 border-neutral-300 flex flex-col gap-2.5">
              <div className="flex items-center justify-between">
                <span className="text-xs font-black uppercase">Tipografia & Cores</span>
                <div className="flex items-center gap-1 bg-neutral-100 px-1.5 py-0.5 rounded-lg border border-neutral-300">
                  <button
                    type="button"
                    onClick={() => setStyle((p) => ({ ...p, fontSize: Math.max(10, p.fontSize - 1) }))}
                    className="w-6 h-6 font-black text-sm"
                  >
                    -
                  </button>
                  <span className="text-xs font-mono font-black">{style.fontSize}px</span>
                  <button
                    type="button"
                    onClick={() => setStyle((p) => ({ ...p, fontSize: Math.min(72, p.fontSize + 1) }))}
                    className="w-6 h-6 font-black text-sm"
                  >
                    +
                  </button>
                </div>
              </div>

              {/* Offline 10-Font Selector */}
              <div className="flex flex-col gap-1">
                <span className="text-[11px] font-black text-neutral-800">Fonte (10 Opcoes Offline)</span>
                <div className="grid grid-cols-2 gap-1.5">
                  {FONT_LIST.map((f) => {
                    const active = style.fontFamily === f.name;
                    return (
                      <button
                        key={f.name}
                        type="button"
                        onClick={() => setStyle((p) => ({ ...p, fontFamily: f.name }))}
                        className={`px-2.5 py-1.5 rounded-xl border-2 text-left transition ${
                          active
                            ? 'bg-neutral-900 text-white border-neutral-900'
                            : 'bg-neutral-100 text-neutral-900 border-neutral-300'
                        }`}
                      >
                        <div
                          className="text-xs font-bold leading-tight truncate"
                          style={{ fontFamily: `"${f.name}", sans-serif` }}
                        >
                          {f.name}
                        </div>
                        <div className={`text-[9px] ${active ? 'text-neutral-300' : 'text-neutral-500'}`}>
                          {f.tagline}
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="grid grid-cols-4 gap-1">
                {(['uppercase', 'capitalize', 'lowercase', 'none'] as CaseTransform[]).map((ct) => (
                  <button
                    key={ct}
                    type="button"
                    onClick={() => setStyle((p) => ({ ...p, caseTransform: ct }))}
                    className={`py-1 text-[10px] font-black rounded-lg border ${
                      style.caseTransform === ct ? 'bg-neutral-900 text-white border-neutral-900' : 'bg-neutral-100 border-neutral-300'
                    }`}
                  >
                    {ct === 'uppercase' ? 'ABC' : ct === 'capitalize' ? 'Abc' : ct === 'lowercase' ? 'abc' : 'Original'}
                  </button>
                ))}
              </div>

              <div className="grid grid-cols-3 gap-1.5">
                <label className="bg-neutral-100 p-1.5 rounded-xl border border-neutral-300 flex flex-col gap-1">
                  <span className="text-[10px] font-black">Letras ({style.letterSpacing}px)</span>
                  <input
                    type="range"
                    min={-2}
                    max={10}
                    step={0.5}
                    value={style.letterSpacing}
                    onChange={(e) => setStyle((p) => ({ ...p, letterSpacing: parseFloat(e.target.value) }))}
                  />
                </label>
                <label className="bg-neutral-100 p-1.5 rounded-xl border border-neutral-300 flex flex-col gap-1">
                  <span className="text-[10px] font-black">Palavras ({style.wordSpacing}px)</span>
                  <input
                    type="range"
                    min={-4}
                    max={24}
                    step={1}
                    value={style.wordSpacing}
                    onChange={(e) => setStyle((p) => ({ ...p, wordSpacing: parseInt(e.target.value, 10) }))}
                  />
                </label>
                <label className="bg-neutral-100 p-1.5 rounded-xl border border-neutral-300 flex flex-col gap-1">
                  <span className="text-[10px] font-black">Linhas ({style.lineHeight.toFixed(2)})</span>
                  <input
                    type="range"
                    min={1.05}
                    max={1.85}
                    step={0.05}
                    value={style.lineHeight}
                    onChange={(e) => setStyle((p) => ({ ...p, lineHeight: parseFloat(e.target.value) }))}
                  />
                </label>
              </div>

              <ColorGrid6x6
                label="Texto Base"
                color={style.textColor}
                onChange={(c) => setStyle((p) => ({ ...p, textColor: c }))}
              />
              <ColorGrid6x6
                label="Palavra Ativa"
                color={style.highlightColor}
                onChange={(c) => setStyle((p) => ({ ...p, highlightColor: c }))}
              />
            </div>

            {/* Effects & Caixa Destaque Submenu */}
            <div
              ref={highlightBoxRef}
              className="p-3 bg-white rounded-2xl border-2 border-neutral-300 flex flex-col gap-2.5"
            >
              <div className="text-xs font-black uppercase">Efeitos & Caixa Destaque</div>

              <div className="p-2.5 bg-purple-50 rounded-xl border-2 border-purple-400 flex flex-col gap-2">
                <label className="flex items-center justify-between text-xs font-black">
                  <span>Caixa Destaque</span>
                  <input
                    type="checkbox"
                    checked={style.useWordHighlightBox}
                    onChange={(e) => setStyle((p) => ({ ...p, useWordHighlightBox: e.target.checked }))}
                    className="w-4 h-4 accent-purple-700"
                  />
                </label>
                {style.useWordHighlightBox && (
                  <ColorGrid6x6
                    label="Cor da Caixa Destaque"
                    color={style.wordHighlightBoxColor}
                    onChange={(c) => setStyle((p) => ({ ...p, wordHighlightBoxColor: c }))}
                  />
                )}
              </div>

              <div className="grid grid-cols-5 gap-1">
                {(['none', 'pop', 'bounce', 'karaoke', 'color-only'] as AnimationType[]).map((a) => (
                  <button
                    key={a}
                    type="button"
                    onClick={() => setStyle((p) => ({ ...p, animationType: a }))}
                    className={`py-1 text-[10px] font-black rounded-lg border ${
                      style.animationType === a ? 'bg-neutral-900 text-white border-neutral-900' : 'bg-neutral-100 border-neutral-300'
                    }`}
                  >
                    {a === 'none' ? 'Off' : a === 'color-only' ? 'Cor' : a}
                  </button>
                ))}
              </div>

              <div className="flex items-center gap-2">
                <span className="text-[11px] font-bold w-24">Contorno</span>
                <input
                  type="range"
                  min={0}
                  max={10}
                  step={1}
                  value={style.strokeWidth}
                  onChange={(e) => setStyle((p) => ({ ...p, strokeWidth: parseInt(e.target.value, 10) }))}
                  className="flex-1"
                />
                <span className="text-xs font-mono font-black w-8 text-right">{style.strokeWidth}px</span>
              </div>

              <div className="flex items-center gap-2">
                <span className="text-[11px] font-bold w-24">Sombra</span>
                <input
                  type="range"
                  min={0}
                  max={10}
                  step={1}
                  value={style.shadowDistance}
                  onChange={(e) => {
                    const v = parseInt(e.target.value, 10);
                    setStyle((p) => ({ ...p, shadowDistance: v, shadowBlur: v }));
                  }}
                  className="flex-1"
                />
                <span className="text-xs font-mono font-black w-8 text-right">{style.shadowDistance}px</span>
              </div>
            </div>
          </>
        )}

        {activeTab === 'words' && (
          <div className="flex flex-col gap-2.5">
            {blocks.length > 0 && (
              <div className="p-3 bg-white rounded-2xl border-2 border-neutral-300 flex flex-col gap-2">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-black">Sincronia Fina</span>
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => setSyncOffsetMs((v) => Math.max(-500, v - 50))}
                      className="px-2 py-0.5 bg-neutral-100 border border-neutral-300 rounded text-[10px] font-mono font-black"
                    >
                      -50ms
                    </button>
                    <span className="text-[11px] font-mono font-black bg-neutral-900 text-white px-2 py-0.5 rounded">
                      {syncOffsetMs > 0 ? `+${syncOffsetMs}ms` : `${syncOffsetMs}ms`}
                    </span>
                    <button
                      type="button"
                      onClick={() => setSyncOffsetMs((v) => Math.min(500, v + 50))}
                      className="px-2 py-0.5 bg-neutral-100 border border-neutral-300 rounded text-[10px] font-mono font-black"
                    >
                      +50ms
                    </button>
                  </div>
                </div>
                <input
                  type="range"
                  min={-500}
                  max={500}
                  step={10}
                  value={syncOffsetMs}
                  onChange={(e) => setSyncOffsetMs(parseInt(e.target.value, 10))}
                />
              </div>
            )}

            {blocks.length === 0 ? (
              <div className="p-5 bg-white rounded-2xl border-2 border-dashed border-neutral-300 text-center text-xs font-bold text-neutral-500">
                Toque em "Legendar" no topo para gerar legendas offline com Whisper.
              </div>
            ) : (
              blocks.map((b, idx) => (
                <div key={b.id} className="p-2.5 bg-white rounded-xl border-2 border-neutral-300 flex flex-col gap-1.5">
                  <button
                    type="button"
                    onClick={() => seekTimeline(b.start + 0.01)}
                    className="text-left text-[10px] font-mono font-black text-neutral-700"
                  >
                    #{idx + 1} | {formatTime(b.start)} - {formatTime(b.end)}
                  </button>
                  <input
                    type="text"
                    value={b.text}
                    onChange={(e) => {
                      const val = e.target.value;
                      setBlocks((prev) =>
                        prev.map((item) => {
                          if (item.id !== b.id) return item;
                          const tokens = val.trim().split(/\s+/).filter(Boolean);
                          const dur = Math.max(0.1, item.end - item.start);
                          const nextWords =
                            tokens.length === item.words.length
                              ? item.words.map((w, i) => ({ ...w, text: tokens[i] }))
                              : tokens.map((t, i) => ({
                                  id: item.words[i]?.id || uuidv4(),
                                  text: t,
                                  start: item.start + (i / Math.max(1, tokens.length)) * dur,
                                  end: item.start + ((i + 1) / Math.max(1, tokens.length)) * dur,
                                }));
                          return { ...item, text: val, words: nextWords };
                        })
                      );
                    }}
                    className="px-2.5 py-1.5 bg-neutral-100 border border-neutral-300 rounded-lg text-xs font-bold outline-none"
                  />
                </div>
              ))
            )}
          </div>
        )}

        {activeTab === 'cuts' && (
          <div className="flex flex-col gap-2.5">
            <div className="p-3 bg-white rounded-2xl border-2 border-neutral-300 flex flex-col gap-2.5">
              <div className="flex items-center justify-between">
                <span className="text-xs font-black uppercase">Corte de Pausas</span>
                <div className="flex bg-neutral-100 border border-neutral-300 rounded-lg p-0.5">
                  <button
                    type="button"
                    onClick={() => {
                      setVideoMode('ready');
                      rebuildBlocks(sourceWords, segments, 'ready', style.wordsPerLine, style.maxLines, style.breakOnPunctuation);
                    }}
                    className={`px-2 py-0.5 text-[10px] font-black rounded ${
                      videoMode === 'ready' ? 'bg-neutral-900 text-white' : 'text-neutral-700'
                    }`}
                  >
                    Video Pronto
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setVideoMode('raw');
                      rebuildBlocks(sourceWords, segments, 'raw', style.wordsPerLine, style.maxLines, style.breakOnPunctuation);
                    }}
                    className={`px-2 py-0.5 text-[10px] font-black rounded ${
                      videoMode === 'raw' ? 'bg-neutral-900 text-white' : 'text-neutral-700'
                    }`}
                  >
                    Video Bruto
                  </button>
                </div>
              </div>

              {videoMode === 'ready' ? (
                <p className="text-xs text-neutral-600">
                  Modo Video Pronto ativo: nenhum corte sera aplicado. Troque para Video Bruto para cortar pausas.
                </p>
              ) : (
                <>
                  <div className="flex items-center gap-2">
                    <span className="text-[11px] font-bold w-28">Pausa minima</span>
                    <input
                      type="range"
                      min={0.25}
                      max={1.8}
                      step={0.05}
                      value={minSilenceSec}
                      onChange={(e) => setMinSilenceSec(parseFloat(e.target.value))}
                      className="flex-1"
                    />
                    <span className="text-xs font-mono font-black w-10 text-right">{minSilenceSec.toFixed(2)}s</span>
                  </div>

                  <div className="flex items-center gap-2">
                    <span className="text-[11px] font-bold w-28">Respiro (margem)</span>
                    <input
                      type="range"
                      min={0.04}
                      max={0.35}
                      step={0.02}
                      value={paddingSec}
                      onChange={(e) => setPaddingSec(parseFloat(e.target.value))}
                      className="flex-1"
                    />
                    <span className="text-xs font-mono font-black w-10 text-right">{Math.round(paddingSec * 1000)}ms</span>
                  </div>

                  <label className="flex items-center justify-between text-xs font-bold pt-1">
                    <span>Sensibilidade Automatica (Banda de Voz)</span>
                    <input
                      type="checkbox"
                      checked={autoThreshold}
                      onChange={(e) => setAutoThreshold(e.target.checked)}
                      className="w-4 h-4 accent-neutral-900"
                    />
                  </label>

                  {!autoThreshold && (
                    <div className="flex items-center gap-2">
                      <span className="text-[11px] font-bold w-28">Manual (dB)</span>
                      <input
                        type="range"
                        min={-48}
                        max={-10}
                        step={1}
                        value={manualNoiseDb}
                        onChange={(e) => setManualNoiseDb(parseInt(e.target.value, 10))}
                        className="flex-1"
                      />
                      <span className="text-xs font-mono font-black w-12 text-right">{manualNoiseDb} dB</span>
                    </div>
                  )}

                  <div className="flex gap-2">
                    <button
                      type="button"
                      onClick={handleDetectSilences}
                      className="flex-1 py-2 bg-red-800 text-white text-xs font-black rounded-xl"
                    >
                      Cortar Pausas Agora
                    </button>
                    {segments.length > 0 && (
                      <button
                        type="button"
                        onClick={() => {
                          setSegments([]);
                          rebuildBlocks(sourceWords, [], videoMode, style.wordsPerLine, style.maxLines, style.breakOnPunctuation);
                        }}
                        className="px-3 py-2 bg-neutral-200 text-neutral-900 text-xs font-black rounded-xl"
                      >
                        <RotateCcw className="w-4 h-4" />
                      </button>
                    )}
                  </div>
                </>
              )}
            </div>

            {videoMode === 'raw' && segments.length > 0 && (
              <div className="flex flex-col gap-1.5">
                {segments.map((seg) => (
                  <div
                    key={seg.id}
                    className={`p-2.5 rounded-xl border-2 flex items-center justify-between gap-2 ${
                      seg.keep ? 'bg-white border-neutral-300' : 'bg-red-50 border-red-300'
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => {
                        setPreviewWithCuts(false);
                        seekTimeline(seg.start + 0.02);
                      }}
                      className="text-left min-w-0"
                    >
                      <div className="text-[11px] font-mono font-black">
                        {formatTime(seg.start)} - {formatTime(seg.end)}{' '}
                        <span className={seg.keep ? 'text-emerald-700' : 'text-red-700'}>
                          ({seg.keep ? 'MANTIDO' : seg.reason || 'PAUSA'})
                        </span>
                      </div>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        const next = segments.map((s) => (s.id === seg.id ? { ...s, keep: !s.keep } : s));
                        setSegments(next);
                        rebuildBlocks(sourceWords, next, videoMode, style.wordsPerLine, style.maxLines, style.breakOnPunctuation);
                      }}
                      className="px-2.5 py-1 bg-white border border-neutral-300 rounded-lg text-[10px] font-black"
                    >
                      {seg.keep ? 'Cortar' : 'Manter'}
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {activeTab === 'music' && (
          <div className="p-3 bg-white rounded-2xl border-2 border-neutral-300 flex flex-col gap-3">
            <div className="flex items-center justify-between">
              <span className="text-xs font-black uppercase">Trilha Sonora</span>
              <input
                type="checkbox"
                checked={soundtrack.enabled}
                onChange={(e) => setSoundtrack((p) => ({ ...p, enabled: e.target.checked }))}
                className="w-4 h-4 accent-neutral-900"
              />
            </div>

            <button
              type="button"
              onClick={handlePickAudio}
              className="w-full py-2.5 bg-neutral-900 text-white text-xs font-black rounded-xl"
            >
              {soundtrack.fileName ? `Trocar Musica (${soundtrack.fileName})` : 'Escolher Musica (MP3 / WAV)'}
            </button>

            <div className="flex flex-col gap-2 bg-neutral-100 p-2.5 rounded-xl border border-neutral-300">
              <div className="flex justify-between text-xs font-black">
                <span>Volume da Trilha</span>
                <span>{Math.round(soundtrack.volume * 100)}%</span>
              </div>
              <input
                type="range"
                min={0}
                max={1}
                step={0.01}
                value={soundtrack.volume}
                onChange={(e) => setSoundtrack((p) => ({ ...p, volume: parseFloat(e.target.value) }))}
              />

              <div className="flex justify-between text-xs font-black pt-1">
                <span>Volume da Voz</span>
                <span>{Math.round(soundtrack.voiceVolume * 100)}%</span>
              </div>
              <input
                type="range"
                min={0}
                max={1.5}
                step={0.05}
                value={soundtrack.voiceVolume}
                onChange={(e) => setSoundtrack((p) => ({ ...p, voiceVolume: parseFloat(e.target.value) }))}
              />

              <div className="grid grid-cols-3 gap-2 pt-2">
                <label className="flex flex-col text-[10px] font-black">
                  <span>Inicio (s)</span>
                  <input
                    type="number"
                    min={0}
                    value={soundtrack.startOffset}
                    onChange={(e) => setSoundtrack((p) => ({ ...p, startOffset: Math.max(0, Number(e.target.value) || 0) }))}
                    className="px-2 py-1 bg-white border border-neutral-300 rounded-lg text-xs font-mono"
                  />
                </label>
                <label className="flex flex-col text-[10px] font-black">
                  <span>Fade In (s)</span>
                  <input
                    type="number"
                    min={0}
                    max={10}
                    step={0.5}
                    value={soundtrack.fadeInSec}
                    onChange={(e) => setSoundtrack((p) => ({ ...p, fadeInSec: Math.max(0, Number(e.target.value) || 0) }))}
                    className="px-2 py-1 bg-white border border-neutral-300 rounded-lg text-xs font-mono"
                  />
                </label>
                <label className="flex flex-col text-[10px] font-black">
                  <span>Fade Out (s)</span>
                  <input
                    type="number"
                    min={0}
                    max={10}
                    step={0.5}
                    value={soundtrack.fadeOutSec}
                    onChange={(e) => setSoundtrack((p) => ({ ...p, fadeOutSec: Math.max(0, Number(e.target.value) || 0) }))}
                    className="px-2 py-1 bg-white border border-neutral-300 rounded-lg text-xs font-mono"
                  />
                </label>
              </div>

              <label className="flex items-center justify-between text-xs font-bold pt-1">
                <span>Repetir musica (Loop)</span>
                <input
                  type="checkbox"
                  checked={soundtrack.loop}
                  onChange={(e) => setSoundtrack((p) => ({ ...p, loop: e.target.checked }))}
                  className="w-4 h-4 accent-neutral-900"
                />
              </label>
            </div>
          </div>
        )}
      </div>

      {/* Footer with Clickable Version */}
      <footer className="h-6 bg-white border-t border-neutral-300 px-3 flex items-center justify-between text-[10px] font-bold text-neutral-600 shrink-0">
        <span>Android ARM64 | Media3 GPU + Whisper DTW</span>
        <button type="button" onClick={() => setIsChangelogOpen(true)} className="font-mono font-black underline">
          v2.0.0
        </button>
      </footer>

      {/* Modal 1: Video Pronto vs Video Bruto */}
      {isModeModalOpen && metadata && (
        <div className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl border-2 border-neutral-900 max-w-sm w-full p-4 flex flex-col gap-3">
            <div className="text-sm font-black uppercase">Modo do Video</div>
            <div className="text-[11px] font-mono bg-neutral-100 p-2 rounded-lg border border-neutral-300">
              {metadata.displayWidth}x{metadata.displayHeight} ({metadata.detectedAspectRatio}) | {formatTime(metadata.duration)}
            </div>
            <button
              type="button"
              onClick={() => {
                setVideoMode('ready');
                setIsModeModalOpen(false);
                setActiveTab('style');
                handleTranscribe('ready');
              }}
              className="p-3 bg-neutral-900 text-white rounded-xl text-left"
            >
              <div className="text-xs font-black">VIDEO PRONTO (Apenas Legendar)</div>
              <div className="text-[10px] text-neutral-300 mt-0.5">Mantem o video intacto sem cortar nada.</div>
            </button>
            <button
              type="button"
              onClick={() => {
                setVideoMode('raw');
                setIsModeModalOpen(false);
                setActiveTab('cuts');
                handleTranscribe('raw');
              }}
              className="p-3 bg-red-800 text-white rounded-xl text-left"
            >
              <div className="text-xs font-black">VIDEO BRUTO (Cortar Pausas + Legendar)</div>
              <div className="text-[10px] text-red-100 mt-0.5">Libera corte automatico de pausas + trilha.</div>
            </button>
          </div>
        </div>
      )}

      {/* Modal 2: Offline Whisper Model Downloader */}
      {isModelModalOpen && (
        <div className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl border-2 border-neutral-900 max-w-sm w-full p-4 flex flex-col gap-3">
            <div className="flex items-center justify-between">
              <span className="text-xs font-black uppercase">Modelos Whisper Offline</span>
              <button type="button" onClick={() => setIsModelModalOpen(false)}>
                <X className="w-4 h-4" />
              </button>
            </div>
            {downloadProgress && (
              <div className="p-2.5 bg-neutral-100 rounded-xl border border-neutral-300 flex flex-col gap-1">
                <div className="text-[11px] font-bold">{downloadProgress.msg}</div>
                <div className="h-2 bg-neutral-300 rounded-full overflow-hidden">
                  <div className="h-full bg-red-800" style={{ width: `${downloadProgress.pct}%` }} />
                </div>
              </div>
            )}
            {models.map((m) => (
              <div key={m.id} className="p-2.5 bg-neutral-100 rounded-xl border border-neutral-300 flex items-center justify-between gap-2">
                <div>
                  <div className="text-xs font-black">{m.label}</div>
                  <div className="text-[10px] font-mono text-neutral-600">{m.sizeLabel} | DTW Real</div>
                </div>
                {m.downloaded ? (
                  <button
                    type="button"
                    onClick={() => setSelectedModel(m.id)}
                    className={`px-2.5 py-1.5 rounded-lg text-xs font-black flex items-center gap-1 ${
                      selectedModel === m.id ? 'bg-emerald-700 text-white' : 'bg-white border border-neutral-300'
                    }`}
                  >
                    <Check className="w-3.5 h-3.5" />
                    <span>{selectedModel === m.id ? 'Ativo' : 'Usar'}</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    disabled={Boolean(downloadProgress)}
                    onClick={() => handleDownloadModel(m.id)}
                    className="px-3 py-1.5 bg-neutral-900 text-white rounded-lg text-xs font-black"
                  >
                    Baixar
                  </button>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Modal 3: Export GPU MP4 to Gallery & SRT */}
      {isExportModalOpen && metadata && (
        <div className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl border-2 border-neutral-900 max-w-sm w-full p-4 flex flex-col gap-3">
            <div className="flex items-center justify-between">
              <span className="text-xs font-black uppercase">Exportar na GPU do Celular</span>
              <button type="button" disabled={Boolean(exportProgress)} onClick={() => setIsExportModalOpen(false)}>
                <X className="w-4 h-4" />
              </button>
            </div>

            <input
              type="text"
              value={exportName}
              onChange={(e) => setExportName(e.target.value)}
              className="px-3 py-2 bg-neutral-100 border-2 border-neutral-300 rounded-xl text-xs font-bold"
              placeholder="Nome do arquivo"
            />

            <label className="flex items-center justify-between text-xs font-bold">
              <span>Queimar legendas 1:1 no video</span>
              <input
                type="checkbox"
                checked={exportIncludeSubs}
                onChange={(e) => setExportIncludeSubs(e.target.checked)}
                className="w-4 h-4 accent-neutral-900"
              />
            </label>

            {exportProgress && (
              <div className="p-2.5 bg-neutral-100 rounded-xl border border-neutral-300 flex flex-col gap-1">
                <div className="text-[11px] font-bold">{exportProgress.msg}</div>
                <div className="h-2 bg-neutral-300 rounded-full overflow-hidden">
                  <div className="h-full bg-red-800" style={{ width: `${exportProgress.pct}%` }} />
                </div>
              </div>
            )}

            <button
              type="button"
              disabled={Boolean(exportProgress)}
              onClick={handleExportMp4}
              className="w-full py-2.5 bg-red-800 disabled:opacity-40 text-white text-xs font-black rounded-xl"
            >
              Exportar MP4 para Galeria (Movies/ISO-SUB)
            </button>

            <button
              type="button"
              disabled={syncedBlocks.length === 0}
              onClick={handleExportSrt}
              className="w-full py-2 bg-neutral-100 border-2 border-neutral-300 disabled:opacity-40 text-neutral-900 text-xs font-black rounded-xl"
            >
              Salvar Legenda (.SRT)
            </button>
          </div>
        </div>
      )}

      {/* Modal 4: Changelog */}
      {isChangelogOpen && (
        <div className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl border-2 border-neutral-900 max-w-sm w-full p-4 flex flex-col gap-2">
            <div className="flex items-center justify-between">
              <span className="text-xs font-black uppercase">ISO SUB Android v2.0.0</span>
              <button type="button" onClick={() => setIsChangelogOpen(false)}>
                <X className="w-4 h-4" />
              </button>
            </div>
            <ul className="list-disc pl-4 text-xs text-neutral-700 space-y-1">
              <li>Whisper Large v3 Turbo Q5 + DTW nativo em ARM64 (100% offline).</li>
              <li>Corte automatico de pausas na banda de voz + preview Com Cortes | Original.</li>
              <li>Trilha sonora com volume independente, loop e fade in/out.</li>
              <li>Exportacao GPU via Media3 Transformer + CanvasOverlay direto para Galeria.</li>
            </ul>
          </div>
        </div>
      )}
    </div>
  );
};
