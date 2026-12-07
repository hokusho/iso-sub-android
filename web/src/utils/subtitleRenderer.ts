import { SubtitleBlock, SubtitleStyle, SubtitleWord } from '../types';
import { findOptimalSplitIndex } from './textChunker';

function easeOutCubic(t: number): number {
  const c = Math.max(0, Math.min(1, t));
  return 1 - Math.pow(1 - c, 3);
}

function easeOutBack(t: number): number {
  const c = Math.max(0, Math.min(1, t));
  const c1 = 1.70158;
  const c3 = c1 + 1;
  return 1 + c3 * Math.pow(c - 1, 3) + c1 * Math.pow(c - 1, 2);
}

function formatWordCase(text: string, caseTransform: SubtitleStyle['caseTransform']): string {
  const clean = (text || '').trim();
  if (caseTransform === 'uppercase') return clean.toUpperCase();
  if (caseTransform === 'lowercase') return clean.toLowerCase();
  if (caseTransform === 'capitalize') {
    return clean.toLowerCase().replace(/(^|\s|\p{P})\p{L}/gu, (m) => m.toUpperCase());
  }
  return clean;
}

/**
 * 1:1 Anti-Overlap Layered Subtitle Renderer matching Android's SubtitleCanvasOverlay.kt.
 */
export function renderSubtitlesOnCanvas(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  time: number,
  blocks: SubtitleBlock[],
  style: SubtitleStyle
): void {
  ctx.clearRect(0, 0, width, height);

  const activeBlock = blocks.find((b) => time >= b.start && time <= b.end);
  if (!activeBlock) return;

  const rawTokens = (activeBlock.text || '').trim().split(/\s+/).filter(Boolean);
  let words: SubtitleWord[] = activeBlock.words?.length ? activeBlock.words : [];

  if (rawTokens.length > 0) {
    if (rawTokens.length === words.length) {
      words = words.map((w, i) => ({ ...w, text: rawTokens[i] }));
    } else {
      const dur = Math.max(0.1, activeBlock.end - activeBlock.start);
      const step = dur / rawTokens.length;
      words = rawTokens.map((t, i) => ({
        id: words[i]?.id || `w_${i}`,
        text: t,
        start: activeBlock.start + i * step,
        end: activeBlock.start + (i + 1) * step,
      }));
    }
  } else {
    words = [{ id: 'single', text: activeBlock.text, start: activeBlock.start, end: activeBlock.end }];
  }

  const refSide = Math.min(width, height);
  const scaleFactor = (refSide / 1080) * 3.1;
  const fontSize = Math.max(14, (style.fontSize || 20) * scaleFactor);
  const fontWeight = style.fontWeight || 800;
  const fontFamily = style.fontFamily || 'Montserrat';

  ctx.save();
  ctx.font = `${fontWeight} ${fontSize}px "${fontFamily}", -apple-system, BlinkMacSystemFont, Roboto, sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.lineJoin = 'round';
  ctx.miterLimit = 2;

  const letterSpacingPx = (style.letterSpacing || 0) * (refSide / 1080) * 2.2;
  if ('letterSpacing' in ctx) {
    ctx.letterSpacing = `${letterSpacingPx.toFixed(2)}px`;
  }

  const isHighlightEnabled = style.useHighlight !== false;
  const isKaraoke = style.animationType === 'karaoke';

  let activeIdx = -1;
  if (isHighlightEnabled && !isKaraoke) {
    activeIdx = words.findIndex((w) => time >= w.start && time < w.end);
    if (activeIdx === -1) {
      activeIdx = words.findIndex((w, i) => {
        const next = words[i + 1];
        return time >= w.start && (next ? time < next.start : time <= w.end);
      });
    }
  }

  const formatted = words.map((w, i) => ({
    ...w,
    display: formatWordCase(w.text, style.caseTransform),
    isActive: isHighlightEnabled && (isKaraoke ? time >= w.start : i === activeIdx),
    wordElapsedMs: Math.max(0, (time - w.start) * 1000),
  }));

  const targetPerLine = style.wordsPerLine || 3;
  const splitIdx = style.maxLines === 2 ? findOptimalSplitIndex(words, targetPerLine) : words.length;
  const isMultiline = style.maxLines === 2 && splitIdx < words.length;
  const lines = isMultiline ? [formatted.slice(0, splitIdx), formatted.slice(splitIdx)] : [formatted];

  const hasStroke = (style.strokeWidth ?? 0) > 0;
  const strokePx = hasStroke ? (style.strokeWidth || 3) * (refSide / 1080) * 4.2 : 0;
  const hasShadow = (style.shadowBlur ?? 0) > 0 || (style.shadowDistance ?? 0) > 0;
  const shadowBlurPx = (style.shadowBlur ?? 0) * (refSide / 1080) * 2.2;
  const shadowDistPx = (style.shadowDistance ?? 0) * (refSide / 1080) * 2.2;

  const baseSpaceW = Math.max(ctx.measureText(' ').width, fontSize * 0.28);
  const strokeExtraGap = hasStroke ? strokePx * 0.55 : 0;
  const animExtraGap =
    style.animationType === 'pop' || style.animationType === 'bounce'
      ? fontSize * Math.max(0, (style.animationScale || 1.18) - 1) * 0.48
      : 0;
  const hlPadX = (style.wordHighlightBoxPaddingX ?? 8) * (refSide / 1080) * 1.8;
  const hlPadY = (style.wordHighlightBoxPaddingY ?? 4) * (refSide / 1080) * 1.6;
  const hlExtraGap = style.useWordHighlightBox ? hlPadX * 0.95 : 0;
  const userWordGap = (style.wordSpacing || 0) * (refSide / 1080) * 2.4;
  const effectiveWordGap = Math.max(
    fontSize * 0.14,
    baseSpaceW + strokeExtraGap + animExtraGap + hlExtraGap + userWordGap
  );

  const lineMetrics = lines.map((lineWords) => {
    const widths = lineWords.map((w) => ctx.measureText(w.display).width);
    const totalWidth =
      widths.reduce((a, b) => a + b, 0) + Math.max(0, lineWords.length - 1) * effectiveWordGap;
    return { lineWords, widths, totalWidth };
  });

  const maxAllowedW = width * ((style.maxWidthPercent || 85) / 100);
  const widestLine = Math.max(...lineMetrics.map((m) => m.totalWidth), 1);
  const fitScale = widestLine > maxAllowedW ? maxAllowedW / widestLine : 1;

  const posX = width * ((style.positionX ?? 50) / 100);
  const posY = height * ((style.positionY ?? 74) / 100);
  const lineSpacing =
    fontSize * (style.lineHeight || 1.3) +
    (hasStroke ? strokePx * 0.65 : 0) +
    (style.useWordHighlightBox ? hlPadY * 2.2 : 0);

  ctx.translate(posX, posY);
  if (fitScale < 1) ctx.scale(fitScale, fitScale);

  if (style.useBackgroundBox) {
    const padX = (style.boxPaddingX || 16) * (refSide / 1080) * 1.4;
    const padY = (style.boxPaddingY || 8) * (refSide / 1080) * 1.4;
    const boxW = widestLine + padX * 2;
    const totalH = (lines.length === 2 ? lineSpacing + fontSize : fontSize) + padY * 2;
    const radius = (style.boxRadius || 12) * (refSide / 1080) * 1.4;
    ctx.save();
    ctx.globalAlpha = style.boxOpacity ?? 0.8;
    ctx.fillStyle = style.boxColor || '#000000';
    ctx.beginPath();
    ctx.roundRect(-boxW / 2, -totalH / 2, boxW, totalH, radius);
    ctx.fill();
    ctx.restore();
  }

  interface PositionedWord {
    display: string;
    isActive: boolean;
    x: number;
    y: number;
    width: number;
    scale: number;
  }
  const positioned: PositionedWord[] = [];

  lineMetrics.forEach((lm, lineIndex) => {
    const yOffset = lines.length === 2 ? (lineIndex === 0 ? -lineSpacing / 2 : lineSpacing / 2) : 0;
    let cursorX = -lm.totalWidth / 2;

    lm.lineWords.forEach((w, wIdx) => {
      const wWidth = lm.widths[wIdx];
      const cx = cursorX + wWidth / 2;
      cursorX += wWidth + effectiveWordGap;

      let wScale = 1;
      let wOffY = 0;
      if (w.isActive && style.animationType !== 'none' && style.animationType !== 'color-only') {
        const animDur = Math.max(60, style.animationDurationMs || 120);
        const t = Math.min(1, w.wordElapsedMs / animDur);
        const targetScale = style.animationScale || 1.18;
        if (style.animationType === 'pop') {
          wScale = 1 + (targetScale - 1) * easeOutBack(t);
        } else if (style.animationType === 'bounce') {
          wScale = 1 + (targetScale - 1) * easeOutCubic(t);
          wOffY = -Math.sin(t * Math.PI) * fontSize * 0.16;
        }
      }

      positioned.push({
        display: w.display,
        isActive: w.isActive,
        x: cx,
        y: yOffset + wOffY,
        width: wWidth,
        scale: wScale,
      });
    });
  });

  // Layer 1: Caixa Destaque boxes
  if (style.useWordHighlightBox) {
    const rad = (style.wordHighlightBoxRadius ?? 8) * (refSide / 1080) * 1.6;
    for (const pw of positioned) {
      if (!pw.isActive) continue;
      ctx.save();
      ctx.translate(pw.x, pw.y);
      if (pw.scale !== 1) ctx.scale(pw.scale, pw.scale);
      const boxW = pw.width + hlPadX * 2;
      const boxH = fontSize * 1.12 + hlPadY * 2;
      ctx.fillStyle = style.wordHighlightBoxColor || '#A855F7';
      ctx.beginPath();
      ctx.roundRect(-boxW / 2, -boxH / 2, boxW, boxH, rad);
      ctx.fill();
      ctx.restore();
    }
  }

  const drawGlyphs = (pw: PositionedWord) => {
    ctx.save();
    ctx.translate(pw.x, pw.y);
    if (pw.scale !== 1) ctx.scale(pw.scale, pw.scale);

    if (hasShadow) {
      ctx.shadowColor = style.shadowColor || '#000000';
      ctx.shadowBlur = shadowBlurPx;
      ctx.shadowOffsetX = shadowDistPx;
      ctx.shadowOffsetY = shadowDistPx;
    }

    if (hasStroke && strokePx > 0) {
      ctx.strokeStyle = style.strokeColor || '#000000';
      ctx.lineWidth = strokePx;
      ctx.strokeText(pw.display, 0, 0);
    }

    ctx.shadowColor = 'transparent';
    ctx.shadowBlur = 0;
    ctx.shadowOffsetX = 0;
    ctx.shadowOffsetY = 0;

    ctx.fillStyle = pw.isActive ? style.highlightColor || '#FFE600' : style.textColor || '#FFFFFF';
    ctx.fillText(pw.display, 0, 0);
    ctx.restore();
  };

  // Layer 2: Inactive words
  for (const pw of positioned) {
    if (!pw.isActive) drawGlyphs(pw);
  }
  // Layer 3: Active words on top
  for (const pw of positioned) {
    if (pw.isActive) drawGlyphs(pw);
  }

  ctx.restore();
}
