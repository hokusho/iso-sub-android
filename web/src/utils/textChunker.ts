import { v4 as uuidv4 } from 'uuid';
import { CutSegment, SubtitleBlock, SubtitleWord } from '../types';

export function chunkWordsIntoBlocks(
  words: SubtitleWord[],
  wordsPerLine = 3,
  maxLines: 1 | 2 = 1,
  breakOnPunctuation = true
): SubtitleBlock[] {
  if (!words || words.length === 0) return [];

  const cleanWords: SubtitleWord[] = words
    .map((w) => ({
      id: w.id || uuidv4(),
      text: (w.text || '').trim(),
      start: Math.max(0, Math.round(w.start * 1000) / 1000),
      end: Math.max(0.05, Math.round(w.end * 1000) / 1000),
    }))
    .filter((w) => w.text.length > 0);

  if (cleanWords.length === 0) return [];

  for (let i = 0; i < cleanWords.length; i++) {
    if (cleanWords[i].end <= cleanWords[i].start) {
      cleanWords[i].end = Math.round((cleanWords[i].start + 0.08) * 1000) / 1000;
    }
    if (i < cleanWords.length - 1 && cleanWords[i].end > cleanWords[i + 1].start) {
      cleanWords[i].end = Math.max(
        Math.round((cleanWords[i].start + 0.04) * 1000) / 1000,
        cleanWords[i + 1].start
      );
    }
  }

  const maxWordsPerBlock = Math.max(1, maxLines === 1 ? wordsPerLine : wordsPerLine * maxLines);
  const blocks: SubtitleBlock[] = [];
  let bucket: SubtitleWord[] = [];

  for (let i = 0; i < cleanWords.length; i++) {
    const w = cleanWords[i];
    bucket.push(w);
    const isLast = i === cleanWords.length - 1;
    const hasPunct = breakOnPunctuation && /[.,?!…:;-]$/.test(w.text);
    const reachedLimit = bucket.length >= maxWordsPerBlock;

    if (hasPunct || reachedLimit || isLast) {
      const bStart = bucket[0].start;
      const bEnd = Math.max(bStart + 0.1, bucket[bucket.length - 1].end);
      blocks.push({
        id: uuidv4(),
        start: bStart,
        end: bEnd,
        text: bucket.map((item) => item.text).join(' '),
        words: [...bucket],
      });
      bucket = [];
    }
  }

  return blocks;
}

export function findOptimalSplitIndex(words: SubtitleWord[], targetWordsPerLine: number): number {
  if (words.length <= 1 || words.length <= targetWordsPerLine) return words.length;
  const mid = Math.ceil(words.length / 2);
  return Math.min(words.length - 1, Math.max(1, Math.min(targetWordsPerLine, mid)));
}

export function remapWordsForCuts(
  words: SubtitleWord[],
  segments: CutSegment[]
): { mappedWords: SubtitleWord[]; outputDuration: number } {
  const kept = segments.filter((s) => s.keep && s.end > s.start + 0.02);
  if (kept.length === 0) {
    return { mappedWords: words, outputDuration: words[words.length - 1]?.end || 0 };
  }

  const mappedWords: SubtitleWord[] = [];
  let outCursor = 0;

  for (const seg of kept) {
    const segDur = seg.end - seg.start;
    for (const w of words) {
      const mid = (w.start + w.end) / 2;
      if (mid >= seg.start && mid <= seg.end) {
        const relStart = Math.max(0, w.start - seg.start);
        const relEnd = Math.min(segDur, Math.max(relStart + 0.05, w.end - seg.start));
        mappedWords.push({
          ...w,
          start: Math.round((outCursor + relStart) * 1000) / 1000,
          end: Math.round((outCursor + relEnd) * 1000) / 1000,
        });
      }
    }
    outCursor += segDur;
  }

  return { mappedWords, outputDuration: Math.round(outCursor * 1000) / 1000 };
}

export function mapOutputTimeToSource(
  outputTime: number,
  keepSegments: CutSegment[]
): number {
  const kept = keepSegments.filter((s) => s.keep && s.end > s.start + 0.02);
  if (kept.length === 0) return outputTime;

  let acc = 0;
  for (let i = 0; i < kept.length; i++) {
    const seg = kept[i];
    const dur = seg.end - seg.start;
    if (outputTime <= acc + dur || i === kept.length - 1) {
      return seg.start + Math.min(dur, Math.max(0, outputTime - acc));
    }
    acc += dur;
  }
  return outputTime;
}

export function getEditedDuration(totalDuration: number, segments: CutSegment[]): number {
  const kept = segments.filter((s) => s.keep && s.end > s.start + 0.02);
  if (kept.length === 0) return totalDuration;
  return Math.round(kept.reduce((acc, s) => acc + (s.end - s.start), 0) * 1000) / 1000;
}

export function buildSrtContent(blocks: SubtitleBlock[]): string {
  const pad2 = (n: number) => String(Math.floor(n)).padStart(2, '0');
  const pad3 = (n: number) => String(Math.floor(n)).padStart(3, '0');
  const fmt = (sec: number) => {
    const s = Math.max(0, sec);
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const sc = Math.floor(s % 60);
    const ms = Math.min(999, Math.round((s - Math.floor(s)) * 1000));
    return `${pad2(h)}:${pad2(m)}:${pad2(sc)},${pad3(ms)}`;
  };
  return blocks
    .map((b, i) => `${i + 1}\r\n${fmt(b.start)} --> ${fmt(Math.max(b.start + 0.05, b.end))}\r\n${b.text.trim()}\r\n`)
    .join('\r\n');
}

export function formatTime(sec: number): string {
  const safe = Math.max(0, Number.isFinite(sec) ? sec : 0);
  const mins = Math.floor(safe / 60);
  const secs = Math.floor(safe % 60);
  const tenths = Math.floor((safe - Math.floor(safe)) * 10);
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}.${tenths}`;
}
