package ying.audio.player.androidfiles

import android.content.Context
import android.content.Intent
import android.content.pm.PackageInfo
import android.net.Uri
import android.provider.Settings
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config
import java.io.File

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [28], manifest = Config.NONE)
class UpdateInstallerTest {
    private val context: Context get() = RuntimeEnvironment.getApplication()
    private val installedCode get() = context.packageManager.getPackageInfo(context.packageName, 0).longVersionCode
    private fun metadata() = PackageInfo().apply {
        packageName = context.packageName
        versionName = "1.2.3"
        longVersionCode = installedCode + 1
    }
    private val apk: File get() = File(context.cacheDir, "updates/ying-update-test.apk").apply {
        parentFile!!.mkdirs()
        writeText("fixture")
    }

    @Test fun authorizationThenInstallGrantsOnlyReadAccess() {
        val file = apk
        val request = UpdateInstaller.intent(context, file, "1.2.3", { metadata() }, false)
        assertEquals(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, request.action)
        assertEquals("package:" + context.packageName, request.dataString)
        val uri = Uri.parse("content://" + context.packageName + ".fileprovider/my_cache_images/updates/" + file.name)
        val install = UpdateInstaller.intent(context, file, "1.2.3", { metadata() }, true) {
            assertEquals(file, it)
            uri
        }
        assertEquals(Intent.ACTION_VIEW, install.action)
        assertEquals(uri, install.data)
        assertEquals("application/vnd.android.package-archive", install.type)
        assertEquals(Intent.FLAG_GRANT_READ_URI_PERMISSION, install.flags)
    }

    @Test fun rejectsOtherFilesBeforeRequestingPermission() {
        val outside = File(context.cacheDir, apk.name).apply { writeText("outside") }
        val wrongExtension = File(apk.parentFile, "ying-update-test.mp3").apply { writeText("music") }
        for (file in listOf(outside, wrongExtension, File(apk.parentFile, "ying-update-missing.apk"))) {
            assertThrows(IllegalArgumentException::class.java) {
                UpdateInstaller.intent(context, file, "1.2.3", { error("unexpected APK read") }, false)
            }
        }
    }

    @Test fun rejectsInvalidOrMislabeledApksBeforePermissionRequest() {
        val file = apk
        assertThrows(IllegalArgumentException::class.java) {
            UpdateInstaller.intent(context, file, "1.2.3", allowed = false)
        }
        for (info in listOf(
            metadata().apply { packageName = "other.app" },
            metadata().apply { versionName = "1.2.2" },
            metadata().apply { longVersionCode = installedCode }
        )) {
            assertThrows(IllegalArgumentException::class.java) {
                UpdateInstaller.intent(context, file, "1.2.3", { info }, false)
            }
        }
    }
}
