package com.isosub.android

import java.io.BufferedReader
import java.io.File
import java.io.InputStreamReader
import java.io.RandomAccessFile
import java.net.InetAddress
import java.net.ServerSocket
import java.net.Socket
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors

/**
 * Lightweight 127.0.0.1 HTTP Range server so WebView <video> and <audio>
 * support instant seeking and real-time cut-skipping on local files.
 */
class LocalMediaServer {
    private val files = ConcurrentHashMap<String, File>()
    private val executor = Executors.newCachedThreadPool()
    private var serverSocket: ServerSocket? = null
    @Volatile
    private var running = false

    val port: Int
        get() = serverSocket?.localPort ?: 0

    fun start() {
        if (running) return
        val ss = ServerSocket(0, 16, InetAddress.getByName("127.0.0.1"))
        serverSocket = ss
        running = true
        executor.execute {
            while (running) {
                try {
                    val client = ss.accept()
                    executor.execute { handleClient(client) }
                } catch (_: Exception) {
                    if (!running) break
                }
            }
        }
    }

    fun stop() {
        running = false
        try {
            serverSocket?.close()
        } catch (_: Exception) {}
        serverSocket = null
    }

    fun registerFile(id: String, file: File): String {
        files[id] = file
        return "http://127.0.0.1:$port/media/$id"
    }

    private fun guessMime(file: File): String {
        return when (file.extension.lowercase()) {
            "mp4", "m4v" -> "video/mp4"
            "mov" -> "video/quicktime"
            "webm" -> "video/webm"
            "mkv" -> "video/x-matroska"
            "mp3" -> "audio/mpeg"
            "wav" -> "audio/wav"
            "m4a", "aac" -> "audio/mp4"
            "ogg" -> "audio/ogg"
            else -> "application/octet-stream"
        }
    }

    private fun handleClient(socket: Socket) {
        socket.use { s ->
            try {
                val reader = BufferedReader(InputStreamReader(s.getInputStream()))
                val requestLine = reader.readLine() ?: return
                val parts = requestLine.split(" ")
                if (parts.size < 2) return
                val path = parts[1].substringBefore("?")

                var rangeHeader: String? = null
                while (true) {
                    val line = reader.readLine() ?: break
                    if (line.isEmpty()) break
                    if (line.startsWith("Range:", ignoreCase = true)) {
                        rangeHeader = line.substringAfter(":").trim()
                    }
                }

                val out = s.getOutputStream()
                if (!path.startsWith("/media/")) {
                    out.write("HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\n\r\n".toByteArray())
                    return
                }

                val id = path.removePrefix("/media/")
                val file = files[id]
                if (file == null || !file.exists()) {
                    out.write("HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\n\r\n".toByteArray())
                    return
                }

                val totalLen = file.length()
                val mime = guessMime(file)
                var start = 0L
                var end = totalLen - 1
                var partial = false

                if (rangeHeader != null && rangeHeader.startsWith("bytes=")) {
                    val rangeSpec = rangeHeader.removePrefix("bytes=").substringBefore(",")
                    val bounds = rangeSpec.split("-")
                    if (bounds.isNotEmpty() && bounds[0].isNotEmpty()) {
                        start = bounds[0].toLongOrNull()?.coerceIn(0L, totalLen - 1) ?: 0L
                    }
                    if (bounds.size > 1 && bounds[1].isNotEmpty()) {
                        end = bounds[1].toLongOrNull()?.coerceIn(start, totalLen - 1) ?: (totalLen - 1)
                    }
                    partial = true
                }

                val contentLength = (end - start + 1).coerceAtLeast(0L)
                val headers = buildString {
                    append(if (partial) "HTTP/1.1 206 Partial Content\r\n" else "HTTP/1.1 200 OK\r\n")
                    append("Content-Type: $mime\r\n")
                    append("Accept-Ranges: bytes\r\n")
                    append("Access-Control-Allow-Origin: *\r\n")
                    append("Content-Length: $contentLength\r\n")
                    if (partial) {
                        append("Content-Range: bytes $start-$end/$totalLen\r\n")
                    }
                    append("Connection: close\r\n\r\n")
                }
                out.write(headers.toByteArray())

                RandomAccessFile(file, "r").use { raf ->
                    raf.seek(start)
                    val buffer = ByteArray(65536)
                    var remaining = contentLength
                    while (remaining > 0) {
                        val toRead = minOf(buffer.size.toLong(), remaining).toInt()
                        val read = raf.read(buffer, 0, toRead)
                        if (read <= 0) break
                        out.write(buffer, 0, read)
                        remaining -= read
                    }
                }
                out.flush()
            } catch (_: Exception) {
                // Client aborted range request during seek (normal browser behavior)
            }
        }
    }
}
