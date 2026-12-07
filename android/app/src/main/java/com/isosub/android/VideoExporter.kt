package com.isosub.android

import android.content.ContentValues
import android.content.Context
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.os.Handler
import android.os.Looper
import android.provider.MediaStore
import androidx.media3.common.MediaItem
import androidx.media3.common.util.UnstableApi
import androidx.media3.effect.OverlayEffect
import androidx.media3.transformer.Composition
import androidx.media3.transformer.EditedMediaItem
import androidx.media3.transformer.EditedMediaItemSequence
import androidx.media3.transformer.Effects
import androidx.media3.transformer.ExportException
import androidx.media3.transformer.ExportResult
import androidx.media3.transformer.ProgressHolder
import androidx.media3.transformer.Transformer
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.FileInputStream
import kotlin.math.max

/**
 * Native GPU Video Exporter built on Jetpack Media3 Transformer:
 * - Cuts via ClippingConfiguration
 * - 1:1 Subtitles via SubtitleCanvasOverlay (GPU OpenGL)
 * - Optional Soundtrack mixing via dual EditedMediaItemSequence + VolumeAudioProcessor
 * - Saves final MP4 directly into Android Gallery (Movies/ISO-SUB)
 */
@UnstableApi
object VideoExporter {

    fun exportMp4(
        context: Context,
        videoFile: File,
        musicFile: File?,
        payload: JSONObject,
        onProgress: (Int, String) -> Unit,
        onSuccess: (String) -> Unit,
        onError: (String) -> Unit
    ) {
        val mainHandler = Handler(Looper.getMainLooper())
        mainHandler.post {
            try {
                val includeSubtitles = payload.optBoolean("includeSubtitles", true)
                val blocks = payload.optJSONArray("blocks") ?: JSONArray()
                val style = payload.optJSONObject("style") ?: JSONObject()
                val segments = payload.optJSONArray("keepSegments") ?: JSONArray()
                val soundtrack = payload.optJSONObject("soundtrack")
                val outputDurationSec = payload.optDouble("outputDurationSec", 10.0)
                val customName = payload.optString("customFileName", "iso-sub-video")
                    .replace(Regex("[^a-zA-Z0-9._\\- ]"), "_")
                    .ifBlank { "iso-sub-video" }

                val voiceVolume = soundtrack?.optDouble("voiceVolume", 1.0)?.toFloat() ?: 1.0f
                val voiceEffects = if (voiceVolume != 1.0f) {
                    listOf(VolumeAudioProcessor(voiceVolume))
                } else {
                    emptyList()
                }

                // Collect kept segments (or full video when no cuts)
                val keptRanges = ArrayList<Pair<Long, Long>>()
                var hasAnyCut = false
                for (i in 0 until segments.length()) {
                    val s = segments.getJSONObject(i)
                    if (!s.optBoolean("keep", true)) {
                        hasAnyCut = true
                    } else {
                        val stMs = (s.optDouble("start", 0.0) * 1000.0).toLong().coerceAtLeast(0L)
                        val enMs = (s.optDouble("end", 0.0) * 1000.0).toLong()
                        if (enMs > stMs + 20L) {
                            keptRanges.add(stMs to enMs)
                        }
                    }
                }

                val videoUri = Uri.fromFile(videoFile)
                val videoItems = ArrayList<EditedMediaItem>()
                val applySubs = includeSubtitles && blocks.length() > 0

                if (hasAnyCut && keptRanges.isNotEmpty()) {
                    var accOutputSec = 0.0
                    for ((stMs, enMs) in keptRanges) {
                        val clipped = MediaItem.Builder()
                            .setUri(videoUri)
                            .setClippingConfiguration(
                                MediaItem.ClippingConfiguration.Builder()
                                    .setStartPositionMs(stMs)
                                    .setEndPositionMs(enMs)
                                    .setStartsAtKeyFrame(false)
                                    .build()
                            )
                            .build()
                        val itemVideoEffects = if (applySubs) {
                            listOf(OverlayEffect(listOf(SubtitleCanvasOverlay(context, blocks, style, accOutputSec, isClipped = true))))
                        } else {
                            emptyList()
                        }
                        videoItems.add(
                            EditedMediaItem.Builder(clipped)
                                .setEffects(Effects(voiceEffects, itemVideoEffects))
                                .build()
                        )
                        accOutputSec += (enMs - stMs) / 1000.0
                    }
                } else {
                    val itemVideoEffects = if (applySubs) {
                        listOf(OverlayEffect(listOf(SubtitleCanvasOverlay(context, blocks, style, 0.0, isClipped = false))))
                    } else {
                        emptyList()
                    }
                    videoItems.add(
                        EditedMediaItem.Builder(MediaItem.fromUri(videoUri))
                            .setEffects(Effects(voiceEffects, itemVideoEffects))
                            .build()
                    )
                }

                val videoSeq = EditedMediaItemSequence.Builder(videoItems).build()
                val sequences = ArrayList<EditedMediaItemSequence>()
                sequences.add(videoSeq)

                // Optional background soundtrack track
                val useMusic = soundtrack != null &&
                    soundtrack.optBoolean("enabled", false) &&
                    musicFile != null &&
                    musicFile.exists()

                if (useMusic && musicFile != null && soundtrack != null) {
                    val musicVol = soundtrack.optDouble("volume", 0.15).toFloat().coerceIn(0f, 1f)
                    val startOffsetMs = (soundtrack.optDouble("startOffset", 0.0) * 1000.0).toLong().coerceAtLeast(0L)
                    val fadeIn = soundtrack.optDouble("fadeInSec", 0.0)
                    val fadeOut = soundtrack.optDouble("fadeOutSec", 0.0)
                    val loopMusic = soundtrack.optBoolean("loop", true)

                    val musicMediaBuilder = MediaItem.Builder().setUri(Uri.fromFile(musicFile))
                    if (startOffsetMs > 0L) {
                        musicMediaBuilder.setClippingConfiguration(
                            MediaItem.ClippingConfiguration.Builder()
                                .setStartPositionMs(startOffsetMs)
                                .build()
                        )
                    }

                    val musicProcessor = VolumeAudioProcessor(
                        gain = musicVol,
                        fadeInSec = fadeIn,
                        fadeOutSec = fadeOut,
                        totalDurationSec = max(0.5, outputDurationSec)
                    )

                    val musicItem = EditedMediaItem.Builder(musicMediaBuilder.build())
                        .setRemoveVideo(true)
                        .setEffects(Effects(listOf(musicProcessor), emptyList()))
                        .build()

                    val audioSeq = EditedMediaItemSequence.Builder(listOf(musicItem))
                        .setIsLooping(loopMusic)
                        .build()
                    sequences.add(audioSeq)
                }

                val composition = Composition.Builder(sequences).build()
                val outTemp = File(context.cacheDir, "export_${System.currentTimeMillis()}.mp4")
                if (outTemp.exists()) outTemp.delete()

                val progressHolder = ProgressHolder()
                var finished = false
                lateinit var transformer: Transformer

                val pollRunnable = object : Runnable {
                    override fun run() {
                        if (finished) return
                        val state = transformer.getProgress(progressHolder)
                        if (state == Transformer.PROGRESS_STATE_AVAILABLE) {
                            val pct = progressHolder.progress.coerceIn(1, 99)
                            onProgress(pct, "Exportando na GPU do celular ($pct%)...")
                        }
                        mainHandler.postDelayed(this, 160)
                    }
                }

                transformer = Transformer.Builder(context)
                    .addListener(object : Transformer.Listener {
                        override fun onCompleted(composition: Composition, exportResult: ExportResult) {
                            finished = true
                            mainHandler.removeCallbacks(pollRunnable)
                            onProgress(99, "Salvando na Galeria (Movies/ISO-SUB)...")
                            Thread {
                                try {
                                    val savedName = saveMp4ToGallery(context, outTemp, "$customName.mp4")
                                    outTemp.delete()
                                    onProgress(100, "Salvo na Galeria: $savedName")
                                    onSuccess(savedName)
                                } catch (e: Exception) {
                                    onError("Erro ao salvar na galeria: ${e.message}")
                                }
                            }.start()
                        }

                        override fun onError(
                            composition: Composition,
                            exportResult: ExportResult,
                            exportException: ExportException
                        ) {
                            finished = true
                            mainHandler.removeCallbacks(pollRunnable)
                            outTemp.delete()
                            onError("Erro no Media3 Transformer: ${exportException.message}")
                        }
                    })
                    .build()

                onProgress(2, "Iniciando exportacao GPU (Media3)...")
                transformer.start(composition, outTemp.absolutePath)
                mainHandler.postDelayed(pollRunnable, 200)
            } catch (e: Exception) {
                onError("Falha ao iniciar exportacao: ${e.message}")
            }
        }
    }

    private fun saveMp4ToGallery(context: Context, source: File, displayName: String): String {
        val uniqueName = "${displayName.removeSuffix(".mp4")}_${System.currentTimeMillis() % 100000}.mp4"
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            val values = ContentValues().apply {
                put(MediaStore.Video.Media.DISPLAY_NAME, uniqueName)
                put(MediaStore.Video.Media.MIME_TYPE, "video/mp4")
                put(MediaStore.Video.Media.RELATIVE_PATH, "${Environment.DIRECTORY_MOVIES}/ISO-SUB")
                put(MediaStore.Video.Media.IS_PENDING, 1)
            }
            val resolver = context.contentResolver
            val uri = resolver.insert(MediaStore.Video.Media.EXTERNAL_CONTENT_URI, values)
                ?: throw RuntimeException("Falha ao criar entrada no MediaStore.")

            resolver.openOutputStream(uri)?.use { out ->
                FileInputStream(source).use { input ->
                    input.copyTo(out, 65536)
                }
            } ?: throw RuntimeException("Falha ao abrir OutputStream da Galeria.")

            values.clear()
            values.put(MediaStore.Video.Media.IS_PENDING, 0)
            resolver.update(uri, values, null, null)
            return "Movies/ISO-SUB/$uniqueName"
        } else {
            val dir = File(
                Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_MOVIES),
                "ISO-SUB"
            ).apply { mkdirs() }
            val dst = File(dir, uniqueName)
            source.copyTo(dst, overwrite = true)
            return dst.absolutePath
        }
    }

    fun saveSrtToDocuments(context: Context, fileName: String, content: String): String {
        val cleanName = "${fileName.removeSuffix(".srt").replace(Regex("[^a-zA-Z0-9._\\- ]"), "_")}.srt"
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            val values = ContentValues().apply {
                put(MediaStore.Downloads.DISPLAY_NAME, cleanName)
                put(MediaStore.Downloads.MIME_TYPE, "application/x-subrip")
                put(MediaStore.Downloads.RELATIVE_PATH, "${Environment.DIRECTORY_DOCUMENTS}/ISO-SUB")
            }
            val resolver = context.contentResolver
            val uri = resolver.insert(MediaStore.Files.getContentUri("external"), values)
                ?: throw RuntimeException("Falha ao salvar arquivo SRT.")
            resolver.openOutputStream(uri)?.use { it.write(content.toByteArray(Charsets.UTF_8)) }
            return "Documents/ISO-SUB/$cleanName"
        } else {
            val dir = File(
                Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOCUMENTS),
                "ISO-SUB"
            ).apply { mkdirs() }
            val dst = File(dir, cleanName)
            dst.writeText(content, Charsets.UTF_8)
            return dst.absolutePath
        }
    }
}
