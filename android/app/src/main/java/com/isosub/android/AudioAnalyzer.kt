package com.isosub.android

import android.media.MediaCodec
import android.media.MediaExtractor
import android.media.MediaFormat
import android.media.MediaMetadataRetriever
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.nio.ByteOrder
import java.util.UUID
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.cos
import kotlin.math.ln
import kotlin.math.max
import kotlin.math.min
import kotlin.math.sin
import kotlin.math.sqrt

data class VideoProbeResult(
    val width: Int,
    val height: Int,
    val displayWidth: Int,
    val displayHeight: Int,
    val rotation: Int,
    val durationSec: Double,
    val fps: Double,
    val hasAudio: Boolean,
    val detectedAspectRatio: String
)

data class SilenceDetectionResult(
    val usedNoiseDb: Double,
    val silencesCount: Int,
    val segments: JSONArray
)

object AudioAnalyzer {

    private fun classifyAspectRatio(w: Int, h: Int): String {
        if (w <= 0 || h <= 0) return "9:16"
        val r = w.toDouble() / h.toDouble()
        return when {
            abs(r - 9.0 / 16.0) < 0.09 -> "9:16"
            abs(r - 16.0 / 9.0) < 0.09 -> "16:9"
            abs(r - 1.0) < 0.09 -> "1:1"
            abs(r - 4.0 / 5.0) < 0.09 -> "4:5"
            r < 1.0 -> "9:16"
            else -> "16:9"
        }
    }

    fun probeVideo(file: File): VideoProbeResult {
        val mmr = MediaMetadataRetriever()
        try {
            mmr.setDataSource(file.absolutePath)
            val rawW = mmr.extractMetadata(MediaMetadataRetriever.METADATA_KEY_VIDEO_WIDTH)?.toIntOrNull() ?: 1080
            val rawH = mmr.extractMetadata(MediaMetadataRetriever.METADATA_KEY_VIDEO_HEIGHT)?.toIntOrNull() ?: 1920
            val rot = mmr.extractMetadata(MediaMetadataRetriever.METADATA_KEY_VIDEO_ROTATION)?.toIntOrNull() ?: 0
            val durMs = mmr.extractMetadata(MediaMetadataRetriever.METADATA_KEY_DURATION)?.toLongOrNull() ?: 10000L
            val hasAudio = mmr.extractMetadata(MediaMetadataRetriever.METADATA_KEY_HAS_AUDIO) == "yes"
            val frameCount = mmr.extractMetadata(MediaMetadataRetriever.METADATA_KEY_VIDEO_FRAME_COUNT)?.toDoubleOrNull()

            val durSec = max(0.2, durMs / 1000.0)
            val fps = if (frameCount != null && frameCount > 1.0) {
                (frameCount / durSec).coerceIn(15.0, 60.0)
            } else {
                30.0
            }

            val swapped = (abs(rot) % 360) == 90 || (abs(rot) % 360) == 270
            val dispW = if (swapped) rawH else rawW
            val dispH = if (swapped) rawW else rawH

            return VideoProbeResult(
                width = rawW,
                height = rawH,
                displayWidth = dispW,
                displayHeight = dispH,
                rotation = rot,
                durationSec = Math.round(durSec * 1000.0) / 1000.0,
                fps = Math.round(fps * 100.0) / 100.0,
                hasAudio = hasAudio,
                detectedAspectRatio = classifyAspectRatio(dispW, dispH)
            )
        } finally {
            try { mmr.release() } catch (_: Exception) {}
        }
    }

    fun probeAudioDuration(file: File): Double {
        val mmr = MediaMetadataRetriever()
        return try {
            mmr.setDataSource(file.absolutePath)
            val ms = mmr.extractMetadata(MediaMetadataRetriever.METADATA_KEY_DURATION)?.toLongOrNull() ?: 30000L
            max(0.5, ms / 1000.0)
        } finally {
            try { mmr.release() } catch (_: Exception) {}
        }
    }

    /**
     * Decodes any Android-supported audio/video file directly to 16kHz mono float PCM (-1.0..1.0)
     * using native hardware/OS MediaExtractor + MediaCodec (zero FFmpeg dependency).
     */
    fun decodeTo16kMonoFloat(file: File): FloatArray {
        val extractor = MediaExtractor()
        extractor.setDataSource(file.absolutePath)

        var audioTrack = -1
        var format: MediaFormat? = null
        for (i in 0 until extractor.trackCount) {
            val f = extractor.getTrackFormat(i)
            val mime = f.getString(MediaFormat.KEY_MIME) ?: ""
            if (mime.startsWith("audio/")) {
                audioTrack = i
                format = f
                break
            }
        }

        if (audioTrack < 0 || format == null) {
            extractor.release()
            return FloatArray(0)
        }

        extractor.selectTrack(audioTrack)
        val mime = format.getString(MediaFormat.KEY_MIME)!!
        var sampleRate = format.getInteger(MediaFormat.KEY_SAMPLE_RATE)
        var channelCount = format.getInteger(MediaFormat.KEY_CHANNEL_COUNT)

        val codec = MediaCodec.createDecoderByType(mime)
        codec.configure(format, null, null, 0)
        codec.start()

        val monoChunks = ArrayList<FloatArray>(256)
        var totalMonoSamples = 0
        val info = MediaCodec.BufferInfo()
        var inputDone = false
        var outputDone = false

        try {
            while (!outputDone) {
                if (!inputDone) {
                    val inIdx = codec.dequeueInputBuffer(10_000)
                    if (inIdx >= 0) {
                        val inBuf = codec.getInputBuffer(inIdx)!!
                        val sampleSize = extractor.readSampleData(inBuf, 0)
                        if (sampleSize < 0) {
                            codec.queueInputBuffer(inIdx, 0, 0, 0L, MediaCodec.BUFFER_FLAG_END_OF_STREAM)
                            inputDone = true
                        } else {
                            codec.queueInputBuffer(inIdx, 0, sampleSize, extractor.sampleTime, 0)
                            extractor.advance()
                        }
                    }
                }

                val outIdx = codec.dequeueOutputBuffer(info, 10_000)
                if (outIdx == MediaCodec.INFO_OUTPUT_FORMAT_CHANGED) {
                    val outFmt = codec.outputFormat
                    if (outFmt.containsKey(MediaFormat.KEY_SAMPLE_RATE)) {
                        sampleRate = outFmt.getInteger(MediaFormat.KEY_SAMPLE_RATE)
                    }
                    if (outFmt.containsKey(MediaFormat.KEY_CHANNEL_COUNT)) {
                        channelCount = outFmt.getInteger(MediaFormat.KEY_CHANNEL_COUNT)
                    }
                } else if (outIdx >= 0) {
                    val outBuf = codec.getOutputBuffer(outIdx)
                    if (outBuf != null && info.size > 0) {
                        outBuf.position(info.offset)
                        outBuf.limit(info.offset + info.size)
                        val shortBuf = outBuf.order(ByteOrder.LITTLE_ENDIAN).asShortBuffer()
                        val numShorts = shortBuf.remaining()
                        val frames = numShorts / max(1, channelCount)
                        if (frames > 0) {
                            val mono = FloatArray(frames)
                            val ch = max(1, channelCount)
                            for (fIdx in 0 until frames) {
                                var sum = 0f
                                for (c in 0 until ch) {
                                    sum += shortBuf.get() / 32768f
                                }
                                mono[fIdx] = sum / ch
                            }
                            monoChunks.add(mono)
                            totalMonoSamples += frames
                        }
                    }
                    codec.releaseOutputBuffer(outIdx, false)
                    if ((info.flags and MediaCodec.BUFFER_FLAG_END_OF_STREAM) != 0) {
                        outputDone = true
                    }
                }
            }
        } finally {
            try { codec.stop() } catch (_: Exception) {}
            try { codec.release() } catch (_: Exception) {}
            try { extractor.release() } catch (_: Exception) {}
        }

        if (totalMonoSamples == 0) return FloatArray(0)

        val fullMono = FloatArray(totalMonoSamples)
        var offset = 0
        for (chunk in monoChunks) {
            System.arraycopy(chunk, 0, fullMono, offset, chunk.size)
            offset += chunk.size
        }

        if (sampleRate == 16000) return fullMono

        // Linear resample to 16,000 Hz for whisper.cpp
        val ratio = sampleRate.toDouble() / 16000.0
        val outLen = max(1, (totalMonoSamples / ratio).toInt())
        val resampled = FloatArray(outLen)
        for (i in 0 until outLen) {
            val srcPos = i * ratio
            val idx0 = srcPos.toInt().coerceIn(0, totalMonoSamples - 1)
            val idx1 = min(totalMonoSamples - 1, idx0 + 1)
            val frac = (srcPos - idx0).toFloat()
            resampled[i] = fullMono[idx0] * (1f - frac) + fullMono[idx1] * frac
        }
        return resampled
    }

    fun computeWaveformPeaks(samples: FloatArray, numBars: Int = 140): JSONArray {
        val arr = JSONArray()
        if (samples.isEmpty()) {
            for (i in 0 until numBars) arr.put(0.12)
            return arr
        }
        val perBar = max(1, samples.size / numBars)
        val raw = DoubleArray(numBars)
        var maxPeak = 0.001
        for (i in 0 until numBars) {
            val start = i * perBar
            val end = min(samples.size, start + perBar)
            var peak = 0.0
            var idx = start
            while (idx < end) {
                val v = abs(samples[idx].toDouble())
                if (v > peak) peak = v
                idx += 2
            }
            raw[i] = peak
            if (peak > maxPeak) maxPeak = peak
        }
        for (p in raw) {
            arr.put(max(0.05, Math.round((p / maxPeak) * 1000.0) / 1000.0))
        }
        return arr
    }

    // Simple 2nd-order Biquad filter for voice band (180Hz highpass + 3600Hz lowpass)
    private fun applyVoiceBandFilter(samples: FloatArray, sampleRate: Double = 16000.0): FloatArray {
        val hp = biquadFilter(samples, sampleRate, 180.0, isHighPass = true)
        return biquadFilter(hp, sampleRate, 3600.0, isHighPass = false)
    }

    private fun biquadFilter(input: FloatArray, fs: Double, fc: Double, isHighPass: Boolean): FloatArray {
        val w0 = 2.0 * PI * fc / fs
        val cosW0 = cos(w0)
        val sinW0 = sin(w0)
        val alpha = sinW0 / (2.0 * 0.7071)

        val b0: Double
        val b1: Double
        val b2: Double
        if (isHighPass) {
            b0 = (1.0 + cosW0) / 2.0
            b1 = -(1.0 + cosW0)
            b2 = (1.0 + cosW0) / 2.0
        } else {
            b0 = (1.0 - cosW0) / 2.0
            b1 = 1.0 - cosW0
            b2 = (1.0 - cosW0) / 2.0
        }
        val a0 = 1.0 + alpha
        val a1 = -2.0 * cosW0
        val a2 = 1.0 - alpha

        val nb0 = (b0 / a0).toFloat()
        val nb1 = (b1 / a0).toFloat()
        val nb2 = (b2 / a0).toFloat()
        val na1 = (a1 / a0).toFloat()
        val na2 = (a2 / a0).toFloat()

        val out = FloatArray(input.size)
        var x1 = 0f
        var x2 = 0f
        var y1 = 0f
        var y2 = 0f
        for (i in input.indices) {
            val x0 = input[i]
            val y0 = nb0 * x0 + nb1 * x1 + nb2 * x2 - na1 * y1 - na2 * y2
            out[i] = y0
            x2 = x1
            x1 = x0
            y2 = y1
            y1 = y0
        }
        return out
    }

    /**
     * Native voice-band silence detector with automatic noise-floor calibration (180Hz-3600Hz).
     */
    fun detectSilences(
        pcm16k: FloatArray,
        durationSec: Double,
        minSilenceSec: Double = 0.5,
        paddingSec: Double = 0.14,
        autoThreshold: Boolean = true,
        manualNoiseDb: Double = -22.0
    ): SilenceDetectionResult {
        if (pcm16k.isEmpty()) {
            val single = JSONArray().put(
                JSONObject()
                    .put("id", UUID.randomUUID().toString())
                    .put("start", 0.0)
                    .put("end", durationSec)
                    .put("kind", "keep")
                    .put("keep", true)
            )
            return SilenceDetectionResult(manualNoiseDb, 0, single)
        }

        val filtered = applyVoiceBandFilter(pcm16k, 16000.0)
        val frameSize = 320 // 20 ms at 16 kHz
        val numFrames = filtered.size / frameSize
        val frameDb = DoubleArray(numFrames)
        var totalEnergy = 0.0

        for (i in 0 until numFrames) {
            var sumSq = 0.0
            val base = i * frameSize
            for (j in 0 until frameSize) {
                val s = filtered[base + j].toDouble()
                sumSq += s * s
            }
            val rms = sqrt(sumSq / frameSize)
            totalEnergy += sumSq
            frameDb[i] = if (rms > 1e-7) 20.0 * (ln(rms) / ln(10.0)) else -90.0
        }

        val overallRms = sqrt(totalEnergy / max(1, filtered.size))
        val meanDb = if (overallRms > 1e-7) 20.0 * (ln(overallRms) / ln(10.0)) else -40.0

        val usedDb = if (autoThreshold) {
            (meanDb - 0.5).coerceIn(-40.0, -12.0)
        } else {
            manualNoiseDb
        }
        val roundedDb = Math.round(usedDb * 10.0) / 10.0

        // Extract raw silence runs >= minSilenceSec
        val silences = ArrayList<Pair<Double, Double>>()
        var silStartFrame = -1
        for (i in 0 until numFrames) {
            val isSilent = frameDb[i] < roundedDb
            if (isSilent && silStartFrame < 0) {
                silStartFrame = i
            } else if (!isSilent && silStartFrame >= 0) {
                val s = silStartFrame * 0.02
                val e = i * 0.02
                if (e - s >= minSilenceSec) {
                    silences.add(s to e)
                }
                silStartFrame = -1
            }
        }
        if (silStartFrame >= 0) {
            val s = silStartFrame * 0.02
            val e = min(durationSec, numFrames * 0.02)
            if (e - s >= minSilenceSec) {
                silences.add(s to e)
            }
        }

        // Apply breathing padding and build alternating keep/cut segments
        val cutZones = ArrayList<Triple<Double, Double, String>>()
        for ((rawS, rawE) in silences) {
            val s = max(0.0, rawS + paddingSec)
            val e = min(durationSec, rawE - paddingSec)
            if (e - s >= 0.16) {
                val durLabel = String.format(java.util.Locale.US, "%.1f", rawE - rawS)
                cutZones.add(
                    Triple(
                        Math.round(s * 1000.0) / 1000.0,
                        Math.round(e * 1000.0) / 1000.0,
                        "Pausa longa (${durLabel}s)"
                    )
                )
            }
        }

        val segments = JSONArray()
        var cursor = 0.0
        for ((cutS, cutE, reason) in cutZones) {
            if (cutS > cursor + 0.05) {
                segments.put(
                    JSONObject()
                        .put("id", UUID.randomUUID().toString())
                        .put("start", Math.round(cursor * 1000.0) / 1000.0)
                        .put("end", cutS)
                        .put("kind", "keep")
                        .put("keep", true)
                )
            }
            segments.put(
                JSONObject()
                    .put("id", UUID.randomUUID().toString())
                    .put("start", cutS)
                    .put("end", cutE)
                    .put("kind", "silence")
                    .put("keep", false)
                    .put("reason", reason)
            )
            cursor = max(cursor, cutE)
        }

        if (cursor < durationSec - 0.05 || segments.length() == 0) {
            segments.put(
                JSONObject()
                    .put("id", UUID.randomUUID().toString())
                    .put("start", Math.round(cursor * 1000.0) / 1000.0)
                    .put("end", Math.round(durationSec * 1000.0) / 1000.0)
                    .put("kind", "keep")
                    .put("keep", true)
            )
        }

        return SilenceDetectionResult(roundedDb, cutZones.size, segments)
    }
}
