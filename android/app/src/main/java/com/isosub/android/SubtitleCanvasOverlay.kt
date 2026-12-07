package com.isosub.android

import android.content.Context
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.PorterDuff
import android.graphics.RectF
import android.graphics.Typeface
import androidx.media3.common.util.Size
import androidx.media3.common.util.UnstableApi
import androidx.media3.effect.BitmapOverlay
import org.json.JSONArray
import org.json.JSONObject
import kotlin.math.PI
import kotlin.math.ceil
import kotlin.math.max
import kotlin.math.min
import kotlin.math.pow
import kotlin.math.sin

/**
 * Native Media3 GPU BitmapOverlay replicating ISO SUB's 1:1 anti-overlap layered subtitle engine
 * directly on top of every hardware-decoded video frame.
 */
@UnstableApi
class SubtitleCanvasOverlay(
    private val context: Context,
    private val blocksJson: JSONArray,
    private val styleJson: JSONObject,
    private val timeOffsetSec: Double = 0.0,
    private val isClipped: Boolean = false
) : BitmapOverlay() {

    // Double-buffered ping-pong bitmaps guarantee Media3 uploads fresh OpenGL texture every frame (zero stale cache, zero GC)
    private var bmpA: Bitmap? = null
    private var cvsA: Canvas? = null
    private var bmpB: Bitmap? = null
    private var cvsB: Canvas? = null
    private var useA: Boolean = true
    private var firstPtsUs: Long = -1L

    override fun configure(videoSize: Size) {
        super.configure(videoSize)
        val w = max(2, videoSize.width)
        val h = max(2, videoSize.height)
        bmpA?.recycle()
        bmpB?.recycle()
        bmpA = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888)
        cvsA = Canvas(bmpA!!)
        bmpB = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888)
        cvsB = Canvas(bmpB!!)
        firstPtsUs = -1L
    }

    override fun getBitmap(presentationTimeUs: Long): Bitmap {
        if (bmpA == null || bmpB == null || cvsA == null || cvsB == null) {
            bmpA = Bitmap.createBitmap(1080, 1920, Bitmap.Config.ARGB_8888)
            cvsA = Canvas(bmpA!!)
            bmpB = Bitmap.createBitmap(1080, 1920, Bitmap.Config.ARGB_8888)
            cvsB = Canvas(bmpB!!)
        }
        val targetBmp = if (useA) bmpA!! else bmpB!!
        val targetCvs = if (useA) cvsA!! else cvsB!!
        useA = !useA

        drawSubtitles(targetCvs, presentationTimeUs)
        return targetBmp
    }

    override fun release() {
        super.release()
        bmpA?.recycle()
        bmpB?.recycle()
        bmpA = null
        bmpB = null
        cvsA = null
        cvsB = null
    }

    private data class WordItem(val text: String, val start: Double, val end: Double)
    private data class BlockItem(val start: Double, val end: Double, val text: String, val words: List<WordItem>)

    private val blocks: List<BlockItem> = buildList {
        for (i in 0 until blocksJson.length()) {
            val b = blocksJson.getJSONObject(i)
            val wArr = b.optJSONArray("words") ?: JSONArray()
            val words = buildList {
                for (j in 0 until wArr.length()) {
                    val w = wArr.getJSONObject(j)
                    add(
                        WordItem(
                            text = w.optString("text", "").trim(),
                            start = w.optDouble("start", b.optDouble("start", 0.0)),
                            end = w.optDouble("end", b.optDouble("end", 0.1))
                        )
                    )
                }
            }
            add(
                BlockItem(
                    start = b.optDouble("start", 0.0),
                    end = b.optDouble("end", 0.1),
                    text = b.optString("text", ""),
                    words = words
                )
            )
        }
    }

    private val fontFamilyName = styleJson.optString("fontFamily", "Montserrat")
    private val fontSizeBase = styleJson.optDouble("fontSize", 20.0).toFloat()
    private val fontWeight = styleJson.optInt("fontWeight", 800)
    private val lineHeightMult = styleJson.optDouble("lineHeight", 1.3).toFloat()
    private val letterSpacingBase = styleJson.optDouble("letterSpacing", 0.0).toFloat()
    private val wordSpacingBase = styleJson.optDouble("wordSpacing", 0.0).toFloat()
    private val caseTransform = styleJson.optString("caseTransform", "uppercase")
    private val textColor = parseColorSafe(styleJson.optString("textColor", "#FFFFFF"), Color.WHITE)
    private val highlightColor = parseColorSafe(styleJson.optString("highlightColor", "#FFE600"), Color.YELLOW)
    private val useHighlight = styleJson.optBoolean("useHighlight", true)
    private val strokeColor = parseColorSafe(styleJson.optString("strokeColor", "#000000"), Color.BLACK)
    private val strokeWidthBase = styleJson.optDouble("strokeWidth", 3.0).toFloat()
    private val shadowColor = parseColorSafe(styleJson.optString("shadowColor", "#000000"), Color.BLACK)
    private val shadowBlurBase = styleJson.optDouble("shadowBlur", 0.0).toFloat()
    private val shadowDistBase = styleJson.optDouble("shadowDistance", 0.0).toFloat()
    private val useBackgroundBox = styleJson.optBoolean("useBackgroundBox", false)
    private val boxColor = parseColorSafe(styleJson.optString("boxColor", "#000000"), Color.BLACK)
    private val boxOpacity = styleJson.optDouble("boxOpacity", 0.8).toFloat().coerceIn(0f, 1f)
    private val boxPaddingXBase = styleJson.optDouble("boxPaddingX", 16.0).toFloat()
    private val boxPaddingYBase = styleJson.optDouble("boxPaddingY", 8.0).toFloat()
    private val boxRadiusBase = styleJson.optDouble("boxRadius", 12.0).toFloat()
    private val useWordHighlightBox = styleJson.optBoolean("useWordHighlightBox", false)
    private val wordHighlightBoxColor = parseColorSafe(styleJson.optString("wordHighlightBoxColor", "#A855F7"), Color.MAGENTA)
    private val wordHighlightBoxRadiusBase = styleJson.optDouble("wordHighlightBoxRadius", 8.0).toFloat()
    private val wordHighlightBoxPadXBase = styleJson.optDouble("wordHighlightBoxPaddingX", 8.0).toFloat()
    private val wordHighlightBoxPadYBase = styleJson.optDouble("wordHighlightBoxPaddingY", 4.0).toFloat()
    private val positionX = styleJson.optDouble("positionX", 50.0).toFloat()
    private val positionY = styleJson.optDouble("positionY", 74.0).toFloat()
    private val maxWidthPercent = styleJson.optDouble("maxWidthPercent", 85.0).toFloat()
    private val animationType = styleJson.optString("animationType", "pop")
    private val animationScale = styleJson.optDouble("animationScale", 1.18).toFloat()
    private val animationDurationMs = styleJson.optDouble("animationDurationMs", 120.0)
    private val wordsPerLine = styleJson.optInt("wordsPerLine", 3)
    private val maxLines = styleJson.optInt("maxLines", 1)

    private val typeface: Typeface = run {
        val assetMap = mapOf(
            "montserrat" to "fonts/Montserrat.ttf",
            "poppins" to "fonts/Poppins.ttf",
            "inter" to "fonts/Inter.ttf",
            "rubik" to "fonts/Rubik.ttf",
            "anton" to "fonts/Anton.ttf",
            "archivo black" to "fonts/ArchivoBlack.ttf",
            "bebas neue" to "fonts/BebasNeue.ttf",
            "oswald" to "fonts/Oswald.ttf",
            "roboto" to "fonts/Roboto.ttf",
            "syne" to "fonts/Syne.ttf"
        )
        val assetPath = assetMap[fontFamilyName.trim().lowercase()]
        val loaded = if (assetPath != null) {
            try {
                Typeface.createFromAsset(context.assets, assetPath)
            } catch (_: Exception) {
                null
            }
        } else null

        loaded ?: if (android.os.Build.VERSION.SDK_INT >= 28) {
            Typeface.create(Typeface.SANS_SERIF, fontWeight.coerceIn(400, 900), false)
        } else {
            Typeface.create(Typeface.SANS_SERIF, if (fontWeight >= 600) Typeface.BOLD else Typeface.NORMAL)
        }
    }

    private fun parseColorSafe(hex: String, fallback: Int): Int {
        return try {
            Color.parseColor(hex)
        } catch (_: Exception) {
            fallback
        }
    }

    private fun easeOutCubic(t: Double): Double {
        val c = t.coerceIn(0.0, 1.0)
        return 1.0 - (1.0 - c).pow(3.0)
    }

    private fun easeOutBack(t: Double): Double {
        val c = t.coerceIn(0.0, 1.0)
        val c1 = 1.70158
        val c3 = c1 + 1.0
        return 1.0 + c3 * (c - 1.0).pow(3.0) + c1 * (c - 1.0).pow(2.0)
    }

    private fun formatWord(raw: String): String {
        val clean = raw.trim()
        return when (caseTransform) {
            "uppercase" -> clean.uppercase()
            "lowercase" -> clean.lowercase()
            "capitalize" -> clean.lowercase().replaceFirstChar { it.uppercase() }
            else -> clean
        }
    }

    private fun drawSubtitles(canvas: Canvas, presentationTimeUs: Long) {
        canvas.drawColor(Color.TRANSPARENT, PorterDuff.Mode.CLEAR)
        if (firstPtsUs < 0L) {
            firstPtsUs = presentationTimeUs
        }
        // Self-normalizing timestamp: immune to clip-local, source-based, or cumulative PTS across cuts
        val time = if (isClipped || firstPtsUs > 250_000L) {
            timeOffsetSec + max(0L, presentationTimeUs - firstPtsUs) / 1_000_000.0
        } else {
            presentationTimeUs / 1_000_000.0
        }
        val activeBlock = blocks.firstOrNull { time >= it.start && time <= it.end } ?: return

        val width = canvas.width.toFloat()
        val height = canvas.height.toFloat()
        if (width <= 0f || height <= 0f) return

        val refSide = min(width, height)
        val scaleFactor = (refSide / 1080f) * 3.1f
        val fontSize = max(14f, fontSizeBase * scaleFactor)

        val textPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            this.typeface = this@SubtitleCanvasOverlay.typeface
            this.textSize = fontSize
            this.textAlign = Paint.Align.CENTER
            this.style = Paint.Style.FILL
            if (letterSpacingBase != 0f) {
                this.letterSpacing = (letterSpacingBase * (refSide / 1080f) * 2.2f) / fontSize
            }
        }

        val words = if (activeBlock.words.isNotEmpty()) {
            activeBlock.words
        } else {
            listOf(WordItem(activeBlock.text, activeBlock.start, activeBlock.end))
        }

        val isKaraoke = animationType == "karaoke"
        var activeIdx = -1
        if (useHighlight && !isKaraoke) {
            activeIdx = words.indexOfFirst { time >= it.start && time < it.end }
            if (activeIdx < 0) {
                activeIdx = words.indexOfFirst { w ->
                    val idx = words.indexOf(w)
                    val next = words.getOrNull(idx + 1)
                    time >= w.start && (if (next != null) time < next.start else time <= w.end)
                }
            }
        }

        data class FmtWord(
            val display: String,
            val isActive: Boolean,
            val elapsedMs: Double
        )

        val formatted = words.mapIndexed { idx, w ->
            val act = useHighlight && (if (isKaraoke) time >= w.start else idx == activeIdx)
            FmtWord(
                display = formatWord(w.text),
                isActive = act,
                elapsedMs = max(0.0, (time - w.start) * 1000.0)
            )
        }

        val splitIdx = if (maxLines == 2 && formatted.size > wordsPerLine) {
            min(formatted.size - 1, max(1, min(wordsPerLine, ceil(formatted.size / 2.0).toInt())))
        } else {
            formatted.size
        }
        val lines = if (maxLines == 2 && splitIdx < formatted.size) {
            listOf(formatted.subList(0, splitIdx), formatted.subList(splitIdx, formatted.size))
        } else {
            listOf(formatted)
        }

        val hasStroke = strokeWidthBase > 0f
        val strokePx = if (hasStroke) strokeWidthBase * (refSide / 1080f) * 4.2f else 0f
        val hasShadow = shadowBlurBase > 0f || shadowDistBase > 0f
        val shadowBlurPx = shadowBlurBase * (refSide / 1080f) * 2.2f
        val shadowDistPx = shadowDistBase * (refSide / 1080f) * 2.2f

        val baseSpaceW = max(textPaint.measureText(" "), fontSize * 0.28f)
        val strokeExtraGap = if (hasStroke) strokePx * 0.55f else 0f
        val animExtraGap = if (animationType == "pop" || animationType == "bounce") {
            fontSize * max(0f, animationScale - 1f) * 0.48f
        } else 0f
        val hlPadX = wordHighlightBoxPadXBase * (refSide / 1080f) * 1.8f
        val hlPadY = wordHighlightBoxPadYBase * (refSide / 1080f) * 1.6f
        val hlExtraGap = if (useWordHighlightBox) hlPadX * 0.95f else 0f
        val userWordGap = wordSpacingBase * (refSide / 1080f) * 2.4f
        val effectiveWordGap = max(fontSize * 0.14f, baseSpaceW + strokeExtraGap + animExtraGap + hlExtraGap + userWordGap)

        val lineWidthsList = lines.map { line ->
            val ws = line.map { textPaint.measureText(it.display) }
            val total = ws.sum() + max(0, line.size - 1) * effectiveWordGap
            Triple(line, ws, total)
        }

        val widestLine = lineWidthsList.maxOfOrNull { it.third }?.coerceAtLeast(1f) ?: 1f
        val maxAllowedW = width * (maxWidthPercent / 100f)
        val fitScale = if (widestLine > maxAllowedW) maxAllowedW / widestLine else 1f

        val posX = width * (positionX / 100f)
        val posY = height * (positionY / 100f)
        val lineSpacing = fontSize * lineHeightMult +
            (if (hasStroke) strokePx * 0.65f else 0f) +
            (if (useWordHighlightBox) hlPadY * 2.2f else 0f)

        val fm = textPaint.fontMetrics
        val textBaselineOffset = -(fm.ascent + fm.descent) / 2f

        canvas.save()
        canvas.translate(posX, posY)
        if (fitScale < 1f) canvas.scale(fitScale, fitScale)

        // Optional full-block background box
        if (useBackgroundBox) {
            val padX = boxPaddingXBase * (refSide / 1080f) * 1.4f
            val padY = boxPaddingYBase * (refSide / 1080f) * 1.4f
            val boxW = widestLine + padX * 2f
            val totalH = (if (lines.size == 2) lineSpacing + fontSize else fontSize) + padY * 2f
            val rad = boxRadiusBase * (refSide / 1080f) * 1.4f
            val bgPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
                color = boxColor
                alpha = (boxOpacity * 255).toInt().coerceIn(0, 255)
            }
            canvas.drawRoundRect(RectF(-boxW / 2f, -totalH / 2f, boxW / 2f, totalH / 2f), rad, rad, bgPaint)
        }

        data class PosWord(
            val display: String,
            val isActive: Boolean,
            val x: Float,
            val y: Float,
            val width: Float,
            val scale: Float
        )

        val positioned = ArrayList<PosWord>()
        lineWidthsList.forEachIndexed { lineIdx, (lineWords, widths, totalW) ->
            val yOff = if (lines.size == 2) {
                if (lineIdx == 0) -lineSpacing / 2f else lineSpacing / 2f
            } else 0f

            var cursorX = -totalW / 2f
            lineWords.forEachIndexed { wIdx, w ->
                val ww = widths[wIdx]
                val cx = cursorX + ww / 2f
                cursorX += ww + effectiveWordGap

                var wScale = 1f
                var wOffY = 0f
                if (w.isActive && animationType != "none" && animationType != "color-only") {
                    val dur = max(60.0, animationDurationMs)
                    val t = min(1.0, w.elapsedMs / dur)
                    if (animationType == "pop") {
                        wScale = (1.0 + (animationScale - 1.0) * easeOutBack(t)).toFloat()
                    } else if (animationType == "bounce") {
                        wScale = (1.0 + (animationScale - 1.0) * easeOutCubic(t)).toFloat()
                        wOffY = (-sin(t * PI) * fontSize * 0.16).toFloat()
                    }
                }
                positioned.add(PosWord(w.display, w.isActive, cx, yOff + wOffY, ww, wScale))
            }
        }

        // Layer 1: Caixa Destaque boxes behind text
        if (useWordHighlightBox) {
            val rad = wordHighlightBoxRadiusBase * (refSide / 1080f) * 1.6f
            val boxPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
                color = wordHighlightBoxColor
                style = Paint.Style.FILL
            }
            for (pw in positioned) {
                if (!pw.isActive) continue
                canvas.save()
                canvas.translate(pw.x, pw.y)
                if (pw.scale != 1f) canvas.scale(pw.scale, pw.scale)
                val bw = pw.width + hlPadX * 2f
                val bh = fontSize * 1.12f + hlPadY * 2f
                canvas.drawRoundRect(RectF(-bw / 2f, -bh / 2f, bw / 2f, bh / 2f), rad, rad, boxPaint)
                canvas.restore()
            }
        }

        val strokePaint = Paint(textPaint).apply {
            style = Paint.Style.STROKE
            strokeJoin = Paint.Join.ROUND
            strokeWidth = strokePx
            color = strokeColor
            if (hasShadow) {
                setShadowLayer(max(0.5f, shadowBlurPx), shadowDistPx, shadowDistPx, shadowColor)
            }
        }

        fun drawGlyphs(pw: PosWord) {
            canvas.save()
            canvas.translate(pw.x, pw.y)
            if (pw.scale != 1f) canvas.scale(pw.scale, pw.scale)
            if (hasStroke && strokePx > 0f) {
                canvas.drawText(pw.display, 0f, textBaselineOffset, strokePaint)
            }
            textPaint.color = if (pw.isActive) highlightColor else textColor
            if (hasShadow && !hasStroke) {
                textPaint.setShadowLayer(max(0.5f, shadowBlurPx), shadowDistPx, shadowDistPx, shadowColor)
            } else {
                textPaint.clearShadowLayer()
            }
            canvas.drawText(pw.display, 0f, textBaselineOffset, textPaint)
            canvas.restore()
        }

        // Layer 2: Inactive words
        for (pw in positioned) {
            if (!pw.isActive) drawGlyphs(pw)
        }
        // Layer 3: Active words on top
        for (pw in positioned) {
            if (pw.isActive) drawGlyphs(pw)
        }

        canvas.restore()
    }
}
