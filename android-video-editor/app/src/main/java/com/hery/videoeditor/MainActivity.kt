package com.hery.videoeditor

import android.content.ContentValues
import android.media.MediaMetadataRetriever
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.provider.MediaStore
import android.view.Gravity
import android.view.ViewGroup
import android.widget.Button
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.TextView
import android.widget.VideoView
import android.widget.Toast
import androidx.activity.ComponentActivity
import androidx.activity.result.contract.ActivityResultContracts
import androidx.media3.common.MediaItem
import androidx.media3.transformer.Composition
import androidx.media3.transformer.EditedMediaItem
import androidx.media3.transformer.ExportException
import androidx.media3.transformer.ExportResult
import androidx.media3.transformer.Transformer
import java.io.File
import java.io.FileInputStream

class MainActivity : ComponentActivity() {
    private var sourceUri: Uri? = null
    private var durationMs = 0L
    private lateinit var preview: VideoView
    private lateinit var startField: EditText
    private lateinit var endField: EditText
    private lateinit var status: TextView
    private lateinit var exportButton: Button

    private val picker = registerForActivityResult(ActivityResultContracts.GetContent()) { uri ->
        if (uri != null) loadVideo(uri)
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        buildScreen()
    }

    private fun buildScreen() {
        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(20, 22, 20, 22)
            setBackgroundColor(0xFFF5F6FA.toInt())
        }
        val title = TextView(this).apply {
            text = "HERY VIDEO EDITOR"
            textSize = 24f
            gravity = Gravity.CENTER
            setTextColor(0xFF172554.toInt())
        }
        val subtitle = TextView(this).apply {
            text = "Editor video untuk brief campaign Konten.com"
            gravity = Gravity.CENTER
            setPadding(0, 6, 0, 14)
        }
        preview = VideoView(this).apply { setBackgroundColor(0xFF111827.toInt()) }
        val choose = Button(this).apply {
            text = "PILIH VIDEO DARI GALERI"
            setOnClickListener { picker.launch("video/*") }
        }
        val briefLabel = TextView(this).apply {
            text = "BRIEF CAMPAIGN"
            textSize = 16f
            setPadding(0, 12, 0, 4)
        }
        val brief = EditText(this).apply {
            hint = "Tempel brief. Contoh: durasi maksimal 30 detik"
            minLines = 2
            gravity = Gravity.TOP
        }
        val analyze = Button(this).apply {
            text = "ANALISIS DURASI BRIEF"
            setOnClickListener {
                val briefText = brief.text.toString()
                val number = Regex("[0-9]+").find(briefText)?.value?.toLongOrNull()
                val isDurationBrief = briefText.contains("detik", ignoreCase = true) ||
                    briefText.contains("second", ignoreCase = true)
                if (number != null && isDurationBrief && durationMs > 0L) {
                    val seconds = minOf(number, durationMs / 1000L)
                    startField.setText("0")
                    endField.setText(seconds.toString())
                    status.text = "Target durasi disiapkan: " + seconds + " detik. Periksa sebelum ekspor."
                } else {
                    status.text = "Durasi belum terbaca. Tulis angka dan kata 'detik' pada brief, lalu pilih video."
                }
            }
        }
        val trimLabel = TextView(this).apply {
            text = "POTONG VIDEO (detik)"
            textSize = 16f
            setPadding(0, 10, 0, 4)
        }
        val fields = LinearLayout(this).apply { orientation = LinearLayout.HORIZONTAL }
        startField = EditText(this).apply { hint = "Mulai"; setText("0"); inputType = 2 }
        endField = EditText(this).apply { hint = "Akhir"; inputType = 2 }
        fields.addView(startField, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
        fields.addView(endField, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
        exportButton = Button(this).apply {
            text = "EKSPOR VIDEO POTONGAN"
            isEnabled = false
            setOnClickListener { exportVideo() }
        }
        status = TextView(this).apply {
            text = "Pilih video dan masukkan brief campaign."
            setPadding(0, 10, 0, 10)
        }

        root.addView(title)
        root.addView(subtitle)
        root.addView(preview, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 190))
        root.addView(choose)
        root.addView(briefLabel)
        root.addView(brief)
        root.addView(analyze)
        root.addView(trimLabel)
        root.addView(fields)
        root.addView(exportButton)
        root.addView(status)
        setContentView(root)
    }

    private fun loadVideo(uri: Uri) {
        sourceUri = uri
        try {
            val retriever = MediaMetadataRetriever()
            retriever.setDataSource(this, uri)
            durationMs = retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_DURATION)?.toLongOrNull() ?: 0L
            retriever.release()
            endField.setText((durationMs / 1000L).toString())
            preview.setVideoURI(uri)
            preview.setOnPreparedListener { player ->
                player.isLooping = true
                preview.start()
            }
            exportButton.isEnabled = durationMs > 0L
            status.text = "Video dipilih. Durasi: " + (durationMs / 1000L) + " detik."
        } catch (e: Exception) {
            status.text = "Video tidak dapat dibuka: " + (e.message ?: "kesalahan tidak diketahui")
        }
    }

    private fun exportVideo() {
        val uri = sourceUri ?: return
        val startMs = (startField.text.toString().toLongOrNull() ?: 0L) * 1000L
        val endMs = (endField.text.toString().toLongOrNull() ?: durationMs / 1000L) * 1000L
        if (startMs < 0L || endMs <= startMs || endMs > durationMs) {
            status.text = "Rentang potong tidak valid. Periksa waktu mulai dan akhir."
            return
        }

        exportButton.isEnabled = false
        status.text = "Sedang mengekspor video..."
        val output = File(cacheDir, "hery-export-" + System.currentTimeMillis() + ".mp4")
        val clipping = MediaItem.ClippingConfiguration.Builder()
            .setStartPositionMs(startMs)
            .setEndPositionMs(endMs)
            .build()
        val mediaItem = MediaItem.Builder().setUri(uri).setClippingConfiguration(clipping).build()
        val edited = EditedMediaItem.Builder(mediaItem).build()

        val transformer = Transformer.Builder(this)
            .addListener(object : Transformer.Listener {
                override fun onCompleted(composition: Composition, exportResult: ExportResult) {
                    runOnUiThread {
                        try {
                            saveToGallery(output)
                            status.text = "Berhasil disimpan di Movies/HeryVideoEditor."
                            Toast.makeText(this@MainActivity, "Video berhasil diekspor", Toast.LENGTH_LONG).show()
                        } catch (e: Exception) {
                            status.text = "Ekspor selesai, penyimpanan gagal: " + (e.message ?: "")
                        } finally {
                            output.delete()
                            exportButton.isEnabled = true
                        }
                    }
                }

                override fun onError(composition: Composition, exportResult: ExportResult, exportException: ExportException) {
                    runOnUiThread {
                        status.text = "Ekspor gagal: " + (exportException.message ?: "")
                        output.delete()
                        exportButton.isEnabled = true
                    }
                }
            })
            .build()

        try {
            transformer.start(edited, output.absolutePath)
        } catch (e: Exception) {
            status.text = "Tidak dapat memulai ekspor: " + (e.message ?: "")
            output.delete()
            exportButton.isEnabled = true
        }
    }

    private fun saveToGallery(file: File): Uri {
        val values = ContentValues().apply {
            put(MediaStore.Video.Media.DISPLAY_NAME, "HERY-" + System.currentTimeMillis() + ".mp4")
            put(MediaStore.Video.Media.MIME_TYPE, "video/mp4")
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                put(MediaStore.Video.Media.RELATIVE_PATH, "Movies/HeryVideoEditor")
                put(MediaStore.Video.Media.IS_PENDING, 1)
            }
        }
        val destination = contentResolver.insert(MediaStore.Video.Media.EXTERNAL_CONTENT_URI, values)
            ?: error("Tidak dapat membuat file di galeri")
        contentResolver.openOutputStream(destination)?.use { output ->
            FileInputStream(file).use { input -> input.copyTo(output) }
        } ?: error("Tidak dapat menulis video")
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            val complete = ContentValues().apply { put(MediaStore.Video.Media.IS_PENDING, 0) }
            contentResolver.update(destination, complete, null, null)
        }
        return destination
    }
}
