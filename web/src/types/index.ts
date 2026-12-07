export type AspectRatio = '9:16' | '16:9' | '1:1' | '4:5';
export type VideoMode = 'ready' | 'raw';
export type SafeZoneMode = 'off' | 'safe';
export type CaseTransform = 'uppercase' | 'lowercase' | 'capitalize' | 'none';
export type AnimationType = 'none' | 'pop' | 'bounce' | 'karaoke' | 'color-only';
export type WhisperModelId = 'large-v3-turbo-q5_0' | 'small-q5_1';

export interface VideoMetadata {
  fileId: string;
  fileName: string;
  url: string;
  width: number;
  height: number;
  displayWidth: number;
  displayHeight: number;
  rotation: number;
  duration: number;
  fps: number;
  hasAudio: boolean;
  detectedAspectRatio: AspectRatio;
  sizeBytes: number;
}

export interface SubtitleWord {
  id: string;
  text: string;
  start: number;
  end: number;
}

export interface SubtitleBlock {
  id: string;
  start: number;
  end: number;
  text: string;
  words: SubtitleWord[];
}

export interface SubtitleStyle {
  presetName: string;
  fontFamily: string;
  fontWeight: number;
  fontSize: number;
  lineHeight: number;
  letterSpacing: number;
  wordSpacing: number;
  caseTransform: CaseTransform;
  textColor: string;
  highlightColor: string;
  useHighlight: boolean;
  strokeColor: string;
  strokeWidth: number;
  shadowColor: string;
  shadowBlur: number;
  shadowDistance: number;
  useBackgroundBox: boolean;
  boxColor: string;
  boxOpacity: number;
  boxPaddingX: number;
  boxPaddingY: number;
  boxRadius: number;
  useWordHighlightBox: boolean;
  wordHighlightBoxColor: string;
  wordHighlightBoxRadius: number;
  wordHighlightBoxPaddingX: number;
  wordHighlightBoxPaddingY: number;
  positionY: number;
  positionX: number;
  maxWidthPercent: number;
  animationType: AnimationType;
  animationScale: number;
  animationDurationMs: number;
  wordsPerLine: number;
  maxLines: 1 | 2;
  breakOnPunctuation: boolean;
}

export interface Preset {
  id: string;
  name: string;
  description: string;
  badge: string;
  opensHighlightBoxMenu?: boolean;
  style: Partial<SubtitleStyle>;
}

export interface CutSegment {
  id: string;
  start: number;
  end: number;
  kind: 'keep' | 'silence';
  keep: boolean;
  reason?: string;
}

export interface SoundtrackConfig {
  enabled: boolean;
  fileName?: string;
  url?: string;
  duration?: number;
  volume: number;
  voiceVolume: number;
  startOffset: number;
  loop: boolean;
  fadeInSec: number;
  fadeOutSec: number;
}

export interface WhisperModelStatus {
  id: WhisperModelId;
  label: string;
  sizeLabel: string;
  downloaded: boolean;
}
