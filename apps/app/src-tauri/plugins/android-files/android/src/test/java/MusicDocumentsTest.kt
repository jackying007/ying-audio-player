package ying.audio.player.androidfiles

import org.junit.Assert.*
import org.junit.Test
import java.nio.file.Files

class MusicDocumentsTest {
    @Test fun preservesNamesAndPairsOnlyDirectMp3AndLyrics() {
        val song = MusicDocument("content://opaque/1", "中文 原版.MP3", 12)
        val lyrics = MusicDocument("content://opaque/2", "中文 原版.LRC", 5)
        val songs = MusicDocuments.songs(listOf(song, lyrics, MusicDocument("ignored", "other.wav", 0)))
        assertEquals(listOf(MusicDocuments.Song(song, lyrics, null)), songs)
        val ps = MusicDocument("content://opaque/3", "中文 原版.ps.LRC", 7)
        val other = MusicDocument("content://opaque/4", "中文 原版.ps.mp3", 12)
        assertEquals(ps, MusicDocuments.songs(listOf(ps, song)).single().psLyrics)
        val conflict = MusicDocuments.songs(listOf(song, ps, other))
        assertNull(conflict[0].psLyrics)
        assertEquals(ps, conflict[1].lyrics)
    }

    @Test fun failedCopyDeletesPartialFile() {
        val directory = Files.createTempDirectory("ying-test").toFile()
        try {
            try {
                MusicDocuments.copyTemporary(directory) { it.write(1); error("read failed") }
                fail("copy should fail")
            } catch (_: IllegalStateException) { }
            assertEquals(0, directory.listFiles()!!.size)
            val file = MusicDocuments.copyTemporary(directory) { it.write(byteArrayOf(0, -1, 42)) }
            assertArrayEquals(byteArrayOf(0, -1, 42), file.readBytes())
            file.delete()
        } finally { directory.delete() }
    }
}
