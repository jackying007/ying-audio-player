package ying.audio.player.androidfiles

import android.content.Context
import android.content.Intent
import android.content.pm.PackageInfo
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.core.content.FileProvider
import androidx.core.content.pm.PackageInfoCompat
import java.io.File

internal object UpdateInstaller {
    @Suppress("DEPRECATION")
    fun intent(
        context: Context,
        file: File,
        version: String,
        archive: (File) -> PackageInfo? = { context.packageManager.getPackageArchiveInfo(it.path, 0) },
        allowed: Boolean = Build.VERSION.SDK_INT < 26 || context.packageManager.canRequestPackageInstalls(),
        uriForFile: (File) -> Uri = { FileProvider.getUriForFile(context, context.packageName + ".fileprovider", it) }
    ): Intent {
        val directory = File(context.cacheDir, "updates")
        require(file.canonicalFile.parentFile == directory.canonicalFile &&
            file.isFile && file.name.startsWith("ying-update-") && file.extension == "apk") {
            "安装包无效，请重新下载"
        }
        val apk = archive(file)
        val installed = context.packageManager.getPackageInfo(context.packageName, 0)
        require(apk != null && apk.packageName == context.packageName && apk.versionName == version &&
            PackageInfoCompat.getLongVersionCode(apk) > PackageInfoCompat.getLongVersionCode(installed)) {
            "APK 包名或版本不匹配，请检查发布页"
        }
        if (!allowed) {
            return Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:" + context.packageName))
        }
        return Intent(Intent.ACTION_VIEW).apply {
            setDataAndType(uriForFile(file), "application/vnd.android.package-archive")
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        }
    }
}
