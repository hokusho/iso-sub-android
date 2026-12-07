package com.isosub.android

import android.content.Context
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.FileOutputStream
import java.net.HttpURLConnection
import java.net.URL
import java.util.UUID
import kotlin.math.max

data class WhisperModelSpec(
    val id: String,
    val label: String,
    val sizeLabel: String,
    val fileName: String,
    val dtwPreset: String,
    val url: String
)

class WhisperEngine(private val context: Context) {

    companion object {
        init {
            System.loadLibrary("isosub_whisper")
        }

        val MODELS = listOf(
            WhisperModelSpec(
                id = "large-v3-turbo-q5_0",
                label = "Large v3 Turbo Q5 (Recomendado)",
                sizeLabel = "574 MB",
                fileName = "ggml-large-v3-turbo-q5_0.bin",
                dtwPreset = "large.v3.turbo",
                url = "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-large-v3-turbo-q5_0.bin"
            ),
            WhisperModelSpec(
                id = "small-q5_1",
                label = "Small Q5 (Ultra Rapido)",
                sizeLabel = "190 MB",
                fileName = "ggml-small-q5_1.bin",
                dtwPreset = "small",
                url = "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-small-q5_1.bin"
            )
        )
    }

    private external fun nativeTranscribe(
        modelPath: String,
        samples: FloatArray,
        language: String,
        dtwPreset: String,
        nThreads: Int
    ): String

    private val modelsDir: File
        get() = File(context.filesDir, "models").apply { if (!exists()) mkdirs() }

    fun getModelsStatusJson(): JSONArray {
        val arr = JSONArray()
        for (m in MODELS) {
            val f = File(modelsDir, m.fileName)
            arr.put(
                JSONObject()
                    .put("id", m.id)
                    .put("label", m.label)
                    .put("sizeLabel", m.sizeLabel)
                    .put("downloaded", f.exists() && f.length() > 10_000_000L)
            )
        }
        return arr
    }

    fun downloadModel(modelId: String, onProgress: (Int, String) -> Unit) {
        val spec = MODELS.find { it.id == modelId }
            ?: throw IllegalArgumentException("Modelo desconhecido: $modelId")
        val dest = File(modelsDir, spec.fileName)
        if (dest.exists() && dest.length() > 10_000_000L) {
            onProgress(100, "Modelo ja instalado.")
            return
        }

        val tmp = File(modelsDir, "${spec.fileName}.part")
        var currentUrl = spec.url
        var conn: HttpURLConnection? = null

        try {
            // Follow up to 5 redirects manually (handles HuggingFace CDN redirects cleanly)
            var redirects = 0
            while (redirects < 6) {
                val c = (URL(currentUrl).openConnection() as HttpURLConnection).apply {
                    instanceFollowRedirects = false
                    connectTimeout = 20_000
                    readTimeout = 30_000
                    setRequestProperty("User-Agent", "ISO-SUB-Android/2.0")
                }
                val code = c.responseCode
                if (code in 300..399) {
                    val loc = c.getHeaderField("Location") ?: break
                    c.disconnect()
                    currentUrl = URL(URL(currentUrl), loc).toString()
                    redirects++
                } else {
                    conn = c
                    break
                }
            }

            val activeConn = conn ?: throw RuntimeException("Falha ao conectar no servidor do modelo.")
            if (activeConn.responseCode !in 200..299) {
                throw RuntimeException("Erro HTTP ${activeConn.responseCode} ao baixar modelo.")
            }

            val total = activeConn.contentLengthLong
            var downloaded = 0L
            var lastPct = -1

            activeConn.inputStream.use { input ->
                FileOutputStream(tmp).use { output ->
                    val buf = ByteArray(65536)
                    while (true) {
                        val r = input.read(buf)
                        if (r <= 0) break
                        output.write(buf, 0, r)
                        downloaded += r
                        if (total > 0) {
                            val pct = ((downloaded * 100L) / total).toInt().coerceIn(0, 99)
                            if (pct != lastPct) {
                                lastPct = pct
                                val mb = String.format(java.util.Locale.US, "%.0f", downloaded / 1048576.0)
                                onProgress(pct, "Baixando ${spec.label}: $pct% ($mb MB)")
                            }
                        }
                    }
                }
            }

            if (dest.exists()) dest.delete()
            if (!tmp.renameTo(dest)) {
                throw RuntimeException("Falha ao salvar modelo no armazenamento.")
            }
            onProgress(100, "${spec.label} pronto para uso offline!")
        } catch (e: Exception) {
            if (tmp.exists()) tmp.delete()
            throw e
        } finally {
            conn?.disconnect()
        }
    }

    /**
     * Transcribes 16kHz mono float PCM natively on ARM64 with acoustic DTW word timestamps.
     */
    fun transcribePcm(pcm16k: FloatArray, modelId: String, language: String = "pt"): JSONArray {
        val spec = MODELS.find { it.id == modelId }
            ?: throw IllegalArgumentException("Modelo invalido: $modelId")
        val modelFile = File(modelsDir, spec.fileName)
        if (!modelFile.exists()) {
            throw IllegalStateException("Modelo ${spec.label} ainda nao baixado.")
        }

        val cores = Runtime.getRuntime().availableProcessors()
        val threads = (cores - 1).coerceIn(4, 8)

        val rawJsonStr = nativeTranscribe(
            modelFile.absolutePath,
            pcm16k,
            language,
            spec.dtwPreset,
            threads
        )

        val parsed = JSONObject(rawJsonStr)
        if (parsed.has("error")) {
            throw RuntimeException(parsed.getString("error"))
        }

        val tokens = parsed.optJSONArray("tokens") ?: JSONArray()
        return stitchDtwTokensToWords(tokens)
    }

    private data class RawWord(
        val text: String,
        val fbStart: Double,
        val fbEnd: Double,
        val firstDtw: Double?,
        val lastDtw: Double?
    )

    private fun stitchDtwTokensToWords(tokens: JSONArray): JSONArray {
        val rawWords = ArrayList<RawWord>()
        val punctRegex = Regex("^[.,?!…:;-]+$")
        val specialRegex = Regex("^\\[.*]$")

        var currentText = StringBuilder()
        var fbStart = -1.0
        var fbEnd = -1.0
        var firstDtw: Double? = null
        var lastDtw: Double? = null

        fun flush() {
            val cleaned = currentText.toString().trim()
            if (cleaned.isNotEmpty() && (fbStart >= 0.0 || firstDtw != null)) {
                rawWords.add(
                    RawWord(
                        text = cleaned,
                        fbStart = max(0.0, if (fbStart >= 0.0) fbStart else (firstDtw ?: 0.0)),
                        fbEnd = max(0.05, if (fbEnd >= 0.0) fbEnd else ((lastDtw ?: 0.0) + 0.15)),
                        firstDtw = firstDtw,
                        lastDtw = lastDtw
                    )
                )
            }
            currentText = StringBuilder()
            fbStart = -1.0
            fbEnd = -1.0
            firstDtw = null
            lastDtw = null
        }

        for (i in 0 until tokens.length()) {
            val tok = tokens.getJSONObject(i)
            val t = tok.optString("text", "")
            val trimmed = t.trim()
            if (trimmed.isEmpty() || specialRegex.matches(trimmed)) continue

            val tStart = tok.optDouble("from", 0.0) / 1000.0
            val tEnd = tok.optDouble("to", tStart * 1000.0 + 80.0) / 1000.0
            val dtwRaw = tok.optLong("dtw", -1L)
            val dtwSec = if (dtwRaw >= 0L) dtwRaw / 100.0 else null
            val isPunct = punctRegex.matches(trimmed)

            if (t.first().isWhitespace() && currentText.toString().trim().isNotEmpty()) {
                flush()
            }

            if (fbStart < 0.0) fbStart = tStart
            fbEnd = max(fbEnd, tEnd)

            if (dtwSec != null && (!isPunct || firstDtw == null)) {
                if (firstDtw == null) firstDtw = dtwSec
                lastDtw = dtwSec
            }
            currentText.append(t)
        }
        flush()

        val result = JSONArray()
        val starts = DoubleArray(rawWords.size)
        val ends = DoubleArray(rawWords.size)

        for (i in rawWords.indices) {
            val rw = rawWords[i]
            val next = rawWords.getOrNull(i + 1)
            var start: Double
            var end: Double

            if (rw.firstDtw != null && rw.lastDtw != null) {
                start = max(0.0, rw.firstDtw - 0.13)
                if (i > 0 && start < ends[i - 1]) {
                    start = ends[i - 1]
                }
                if (next?.firstDtw != null) {
                    val nextStart = max(0.0, next.firstDtw - 0.13)
                    val gap = nextStart - rw.lastDtw
                    end = if (gap in 0.0..0.35) {
                        max(start + 0.08, nextStart)
                    } else {
                        max(start + 0.12, rw.lastDtw + 0.14)
                    }
                } else {
                    end = max(start + 0.12, rw.lastDtw + 0.16)
                }
            } else {
                start = rw.fbStart
                end = max(start + 0.08, rw.fbEnd)
            }

            starts[i] = Math.round(start * 1000.0) / 1000.0
            ends[i] = Math.round(max(start + 0.06, end) * 1000.0) / 1000.0
        }

        for (i in 0 until rawWords.size - 1) {
            if (ends[i] > starts[i + 1]) {
                ends[i] = max(starts[i] + 0.04, starts[i + 1])
            }
        }

        for (i in rawWords.indices) {
            result.put(
                JSONObject()
                    .put("id", UUID.randomUUID().toString())
                    .put("text", rawWords[i].text)
                    .put("start", starts[i])
                    .put("end", ends[i])
            )
        }
        return result
    }
}
