package com.isosub.android

import androidx.media3.common.C
import androidx.media3.common.audio.AudioProcessor
import androidx.media3.common.audio.BaseAudioProcessor
import androidx.media3.common.util.UnstableApi
import java.nio.ByteBuffer
import kotlin.math.max
import kotlin.math.min

/**
 * Lightweight Media3 AudioProcessor for independent voice/music gain and smooth fade-in / fade-out.
 */
@UnstableApi
class VolumeAudioProcessor(
    private val gain: Float,
    private val fadeInSec: Double = 0.0,
    private val fadeOutSec: Double = 0.0,
    private val totalDurationSec: Double = 0.0
) : BaseAudioProcessor() {

    private var processedFrames: Long = 0L

    override fun onConfigure(inputAudioFormat: AudioProcessor.AudioFormat): AudioProcessor.AudioFormat {
        if (inputAudioFormat.encoding != C.ENCODING_PCM_16BIT) {
            return AudioProcessor.AudioFormat.NOT_SET
        }
        return inputAudioFormat
    }

    override fun onFlush() {
        processedFrames = 0L
    }

    override fun onReset() {
        processedFrames = 0L
    }

    override fun queueInput(inputBuffer: ByteBuffer) {
        val remaining = inputBuffer.remaining()
        if (remaining == 0) return

        val out = replaceOutputBuffer(remaining)
        val channels = max(1, inputAudioFormat.channelCount)
        val sampleRate = max(1, inputAudioFormat.sampleRate).toDouble()
        val bytesPerFrame = channels * 2

        while (inputBuffer.remaining() >= bytesPerFrame) {
            val tSec = processedFrames / sampleRate
            var mult = gain.toDouble()

            if (fadeInSec > 0.05 && tSec < fadeInSec) {
                mult *= (tSec / fadeInSec).coerceIn(0.0, 1.0)
            }
            if (fadeOutSec > 0.05 && totalDurationSec > fadeOutSec) {
                val timeLeft = totalDurationSec - tSec
                if (timeLeft < fadeOutSec) {
                    mult *= (timeLeft / fadeOutSec).coerceIn(0.0, 1.0)
                }
            }

            for (c in 0 until channels) {
                val sample = inputBuffer.short.toDouble()
                val scaled = (sample * mult).toInt().coerceIn(Short.MIN_VALUE.toInt(), Short.MAX_VALUE.toInt())
                out.putShort(scaled.toShort())
            }
            processedFrames++
        }

        // Copy any trailing partial bytes if present
        while (inputBuffer.hasRemaining()) {
            out.put(inputBuffer.get())
        }
        out.flip()
    }
}
