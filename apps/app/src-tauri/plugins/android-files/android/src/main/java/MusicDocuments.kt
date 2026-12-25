package ying.audio.player.androidfiles

import java.io.File
import java.io.OutputStream

data class MusicDocument(val uri: String, val name: String, val size: Long?)

object MusicDocuments {
    data class Song(val audio: MusicDocument, val lyrics: MusicDocument?, val psLyrics: MusicDocument?)

    fun songs(entries: List<MusicDocument>): List<Song> {
        val audio = entries.filter { it.name.endsWith(".mp3", ignoreCase = true) }
        val stems = audio.map { it.name.dropLast(4) }.toSet()
        val lyrics = mutableMapOf<String, MusicDocument>()
        for (file in entries) {
            if (!file.name.endsWith(".lrc", ignoreCase = true)) continue
            val stem = file.name.dropLast(4)
            if (stem !in lyrics || file.name.endsWith(".lrc")) lyrics[stem] = file
        }
        return audio.map { song ->
            val stem = song.name.dropLast(4)
            val psStem = "$stem.ps"
            Song(song, lyrics[stem], if (psStem in stems) null else lyrics[psStem])
        }
    }

    // The caller owns the successful temporary file; failures never leave a partial copy.
    fun copyTemporary(directory: File, copy: (OutputStream) -> Unit): File {
        val file = File.createTempFile("ying-audio-", ".mp3", directory)
        try {
            file.outputStream().use(copy)
            return file
        } catch (error: Exception) {
            file.delete()
            throw error
        }
    }
}
