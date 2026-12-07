package com.isosub.android

import android.annotation.SuppressLint
import android.graphics.Color
import android.net.Uri
import android.os.Bundle
import android.provider.OpenableColumns
import android.view.ViewGroup
import android.webkit.JavascriptInterface
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import androidx.media3.common.util.UnstableApi
import androidx.webkit.WebViewAssetLoader
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import org.json.JSONObject
import java.io.File
import java.io.FileOutputStream
import java.util.UUID

@UnstableApi
class MainActivity : AppCompatActivity() {

    private lateinit var webView: WebView
    private val mediaServer = LocalMediaServer()
    private lateinit var whisperEngine: WhisperEngine
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

    private var currentVideoFile: File? = null
    private var currentPcm16k: FloatArray? = null
    private var currentMusicFile: File? = null

    private var pendingPickVideoCallbackId: String? = null
    private var pendingPickAudioCallbackId: String? = null

    private val pickVideoLauncher = registerForActivityResult(
        ActivityResultContracts.OpenDocument()
    ) { uri: Uri? ->
        val cbId = pendingPickVideoCallbackId
        pendingPickVideoCallbackId = null
        if (cbId == null) return@registerForActivityResult
        if (uri == null) {
            resolveJs(cbId, JSONObject().put("cancelled", true))
            return@registerForActivityResult
        }
        scope.launch {
            try {
                emitEvent("nativeStatus", JSONObject().put("message", "Preparando video e audio..."))
                val name = queryDisplayName(uri) ?: "video.mp4"
                val ext = name.substringAfterLast('.', "mp4").lowercase()
                val dest = File(cacheDir, "current_video.$ext")
                copyUriToFile(uri, dest)
                currentVideoFile = dest

                val probe = AudioAnalyzer.probeVideo(dest)
                val pcm = if (probe.hasAudio) AudioAnalyzer.decodeTo16kMonoFloat(dest) else FloatArray(0)
                currentPcm16k = pcm
                val peaks = AudioAnalyzer.computeWaveformPeaks(pcm, 140)
                val url = mediaServer.registerFile("video_${System.currentTimeMillis()}", dest)

                val meta = JSONObject()
                    .put("fileId", dest.name)
                    .put("fileName", name)
                    .put("url", url)
                    .put("width", probe.width)
                    .put("height", probe.height)
                    .put("displayWidth", probe.displayWidth)
                    .put("displayHeight", probe.displayHeight)
                    .put("rotation", probe.rotation)
                    .put("duration", probe.durationSec)
                    .put("fps", probe.fps)
                    .put("hasAudio", probe.hasAudio)
                    .put("detectedAspectRatio", probe.detectedAspectRatio)
                    .put("sizeBytes", dest.length())

                resolveJs(
                    cbId,
                    JSONObject()
                        .put("metadata", meta)
                        .put("waveformPeaks", peaks)
                )
            } catch (e: Exception) {
                rejectJs(cbId, e.message ?: "Erro ao abrir video.")
            }
        }
    }

    private val pickAudioLauncher = registerForActivityResult(
        ActivityResultContracts.OpenDocument()
    ) { uri: Uri? ->
        val cbId = pendingPickAudioCallbackId
        pendingPickAudioCallbackId = null
        if (cbId == null) return@registerForActivityResult
        if (uri == null) {
            resolveJs(cbId, JSONObject().put("cancelled", true))
            return@registerForActivityResult
        }
        scope.launch {
            try {
                val name = queryDisplayName(uri) ?: "trilha.mp3"
                val ext = name.substringAfterLast('.', "mp3").lowercase()
                val dest = File(cacheDir, "current_music_${System.currentTimeMillis()}.$ext")
                copyUriToFile(uri, dest)
                currentMusicFile = dest

                val dur = AudioAnalyzer.probeAudioDuration(dest)
                val url = mediaServer.registerFile("music_${System.currentTimeMillis()}", dest)

                resolveJs(
                    cbId,
                    JSONObject()
                        .put("id", UUID.randomUUID().toString())
                        .put("fileName", name)
                        .put("url", url)
                        .put("duration", dur)
                )
            } catch (e: Exception) {
                rejectJs(cbId, e.message ?: "Erro ao carregar trilha sonora.")
            }
        }
    }

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        mediaServer.start()
        whisperEngine = WhisperEngine(this)

        // Ensure crisp dark icons on white Android status & navigation bars
        WindowCompat.setDecorFitsSystemWindows(window, false)
        val insetsController = WindowInsetsControllerCompat(window, window.decorView)
        insetsController.isAppearanceLightStatusBars = true
        insetsController.isAppearanceLightNavigationBars = true

        val rootContainer = FrameLayout(this).apply {
            setBackgroundColor(Color.WHITE)
            layoutParams = ViewGroup.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT
            )
        }

        webView = WebView(this).apply {
            layoutParams = FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT,
                FrameLayout.LayoutParams.MATCH_PARENT
            )
        }
        rootContainer.addView(webView)
        setContentView(rootContainer)

        // Apply exact safe padding for Android status bar, camera cutout/notch, and bottom gesture bar
        ViewCompat.setOnApplyWindowInsetsListener(rootContainer) { view, windowInsets ->
            val bars = windowInsets.getInsets(
                WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout()
            )
            view.setPadding(bars.left, bars.top, bars.right, bars.bottom)
            WindowInsetsCompat.CONSUMED
        }
        ViewCompat.requestApplyInsets(rootContainer)

        val assetLoader = WebViewAssetLoader.Builder()
            .addPathHandler("/assets/", WebViewAssetLoader.AssetsPathHandler(this))
            .build()

        webView.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            mediaPlaybackRequiresUserGesture = false
            allowFileAccess = true
            mixedContentMode = WebSettings.MIXED_CONTENT_ALWAYS_ALLOW
            useWideViewPort = true
            loadWithOverviewMode = true
        }

        webView.webViewClient = object : WebViewClient() {
            override fun shouldInterceptRequest(
                view: WebView,
                request: WebResourceRequest
            ): WebResourceResponse? {
                return assetLoader.shouldInterceptRequest(request.url)
            }
        }

        webView.addJavascriptInterface(IsoSubBridge(), "IsoSubAndroid")
        webView.loadUrl("https://appassets.androidplatform.net/assets/www/index.html")
    }

    override fun onDestroy() {
        super.onDestroy()
        scope.cancel()
        mediaServer.stop()
    }

    private fun queryDisplayName(uri: Uri): String? {
        contentResolver.query(uri, null, null, null, null)?.use { cursor ->
            val idx = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME)
            if (idx >= 0 && cursor.moveToFirst()) {
                return cursor.getString(idx)
            }
        }
        return null
    }

    private fun copyUriToFile(uri: Uri, dest: File) {
        contentResolver.openInputStream(uri)?.use { input ->
            FileOutputStream(dest).use { output ->
                input.copyTo(output, 65536)
            }
        } ?: throw RuntimeException("Nao foi possivel ler o arquivo selecionado.")
    }

    private fun resolveJs(cbId: String, data: JSONObject) {
        val js = "window.__isoSubResolve && window.__isoSubResolve(${JSONObject.quote(cbId)}, ${JSONObject.quote(data.toString())});"
        runOnUiThread { webView.evaluateJavascript(js, null) }
    }

    private fun rejectJs(cbId: String, error: String) {
        val js = "window.__isoSubReject && window.__isoSubReject(${JSONObject.quote(cbId)}, ${JSONObject.quote(error)});"
        runOnUiThread { webView.evaluateJavascript(js, null) }
    }

    private fun emitEvent(eventName: String, payload: JSONObject) {
        val js = "window.__isoSubEvent && window.__isoSubEvent(${JSONObject.quote(eventName)}, ${JSONObject.quote(payload.toString())});"
        runOnUiThread { webView.evaluateJavascript(js, null) }
    }

    inner class IsoSubBridge {

        @JavascriptInterface
        fun getModelsStatus(cbId: String) {
            scope.launch {
                try {
                    val models = whisperEngine.getModelsStatusJson()
                    resolveJs(cbId, JSONObject().put("models", models))
                } catch (e: Exception) {
                    rejectJs(cbId, e.message ?: "Erro ao verificar modelos.")
                }
            }
        }

        @JavascriptInterface
        fun downloadModel(cbId: String, modelId: String) {
            scope.launch {
                try {
                    whisperEngine.downloadModel(modelId) { pct, msg ->
                        emitEvent(
                            "whisperDownloadProgress",
                            JSONObject().put("percent", pct).put("message", msg)
                        )
                    }
                    resolveJs(cbId, JSONObject().put("ok", true))
                } catch (e: Exception) {
                    rejectJs(cbId, e.message ?: "Erro ao baixar modelo Whisper.")
                }
            }
        }

        @JavascriptInterface
        fun pickVideo(cbId: String) {
            pendingPickVideoCallbackId = cbId
            runOnUiThread {
                pickVideoLauncher.launch(arrayOf("video/*"))
            }
        }

        @JavascriptInterface
        fun pickAudio(cbId: String) {
            pendingPickAudioCallbackId = cbId
            runOnUiThread {
                pickAudioLauncher.launch(arrayOf("audio/*"))
            }
        }

        @JavascriptInterface
        fun transcribeLocal(cbId: String, modelId: String, language: String) {
            scope.launch {
                try {
                    val pcm = currentPcm16k
                        ?: currentVideoFile?.let { AudioAnalyzer.decodeTo16kMonoFloat(it) }
                        ?: throw IllegalStateException("Nenhum video carregado.")
                    currentPcm16k = pcm
                    if (pcm.isEmpty()) {
                        throw IllegalStateException("O video nao possui trilha de audio.")
                    }
                    val words = whisperEngine.transcribePcm(pcm, modelId, language)
                    resolveJs(cbId, JSONObject().put("words", words))
                } catch (e: Exception) {
                    rejectJs(cbId, e.message ?: "Erro na transcricao local.")
                }
            }
        }

        @JavascriptInterface
        fun detectSilences(cbId: String, optionsJson: String) {
            scope.launch {
                try {
                    val opts = JSONObject(optionsJson)
                    val video = currentVideoFile ?: throw IllegalStateException("Nenhum video carregado.")
                    val pcm = currentPcm16k ?: AudioAnalyzer.decodeTo16kMonoFloat(video)
                    currentPcm16k = pcm

                    val dur = opts.optDouble("duration", 10.0)
                    val minSil = opts.optDouble("minSilenceSec", 0.5)
                    val pad = opts.optDouble("paddingSec", 0.14)
                    val auto = opts.optBoolean("autoThreshold", true)
                    val manualDb = opts.optDouble("noiseDb", -22.0)

                    val result = AudioAnalyzer.detectSilences(pcm, dur, minSil, pad, auto, manualDb)
                    resolveJs(
                        cbId,
                        JSONObject()
                            .put("usedNoiseDb", result.usedNoiseDb)
                            .put("silencesCount", result.silencesCount)
                            .put("segments", result.segments)
                    )
                } catch (e: Exception) {
                    rejectJs(cbId, e.message ?: "Erro ao detectar pausas.")
                }
            }
        }

        @JavascriptInterface
        fun exportMp4(cbId: String, payloadJson: String) {
            val video = currentVideoFile
            if (video == null || !video.exists()) {
                rejectJs(cbId, "Nenhum video carregado.")
                return
            }
            val payload = JSONObject(payloadJson)
            VideoExporter.exportMp4(
                context = this@MainActivity,
                videoFile = video,
                musicFile = currentMusicFile,
                payload = payload,
                onProgress = { pct, msg ->
                    emitEvent(
                        "exportProgress",
                        JSONObject().put("percent", pct).put("message", msg)
                    )
                },
                onSuccess = { savedPath ->
                    resolveJs(cbId, JSONObject().put("savedPath", savedPath))
                },
                onError = { err ->
                    rejectJs(cbId, err)
                }
            )
        }

        @JavascriptInterface
        fun exportSrt(cbId: String, fileName: String, srtContent: String) {
            scope.launch {
                try {
                    val savedPath = VideoExporter.saveSrtToDocuments(this@MainActivity, fileName, srtContent)
                    resolveJs(cbId, JSONObject().put("savedPath", savedPath))
                } catch (e: Exception) {
                    rejectJs(cbId, e.message ?: "Erro ao salvar SRT.")
                }
            }
        }
    }
}
