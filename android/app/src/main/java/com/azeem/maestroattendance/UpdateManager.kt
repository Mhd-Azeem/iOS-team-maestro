package com.azeem.maestroattendance

import androidx.core.content.ContextCompat
import android.app.AlertDialog
import android.app.DownloadManager
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageInfo
import android.content.pm.PackageManager
import androidx.core.content.pm.PackageInfoCompat
import java.io.File
import java.security.MessageDigest
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.provider.Settings
import android.widget.Toast
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import kotlin.concurrent.thread

class UpdateManager(private val context: Context) {
  private val downloads = context.getSystemService(Context.DOWNLOAD_SERVICE) as DownloadManager
  private var updateDownloadId: Long = -1L
  private var pendingUrl: String? = null
  private var pendingVersion: String? = null
  private var pendingDigest: String? = null
  private var updatePromptShowing = false

  fun checkForUpdate(manual: Boolean = false) {
    thread {
      try {
        val endpoint = "https://api.github.com/repos/${BuildConfig.GITHUB_REPO}/releases/latest"
        val connection = URL(endpoint).openConnection() as HttpURLConnection
        connection.connectTimeout = 10000
        connection.readTimeout = 10000
        connection.setRequestProperty("Accept", "application/vnd.github+json")
        connection.setRequestProperty("User-Agent", "SchoolAttendanceUpdater/${BuildConfig.VERSION_NAME}")

        if (connection.responseCode != 200) {
          if (manual) notifyUser("Could not check for updates. Try again later.")
          connection.disconnect()
          return@thread
        }

        val payload = connection.inputStream.bufferedReader().use { it.readText() }
        val release = JSONObject(payload)
        val latestTag = release.optString("tag_name").removePrefix("v")
        val remoteBuild = Regex("""build(\d+)""", RegexOption.IGNORE_CASE).find(latestTag)?.groupValues?.get(1)?.toIntOrNull()
          ?: Regex("""Android build number:\s*(\d+)""").find(release.optString("body"))?.groupValues?.get(1)?.toIntOrNull()
        val newer = if (remoteBuild != null) remoteBuild > BuildConfig.VERSION_CODE
          else isNewer(latestTag, BuildConfig.VERSION_NAME)
        if (!newer) {
          if (manual) notifyUser("You already have the latest available build.")
          return@thread
        }

        val assets = release.optJSONArray("assets") ?: return@thread
        var apkUrl: String? = null
        var apkDigest: String? = null
        for (i in 0 until assets.length()) {
          val asset = assets.getJSONObject(i)
          val name = asset.optString("name")
          if (name.endsWith(".apk", ignoreCase = true)) {
            apkUrl = asset.optString("browser_download_url")
            apkDigest = asset.optString("digest")
            break
          }
        }
        if (apkUrl.isNullOrBlank() || !apkUrl.startsWith("https://github.com/${BuildConfig.GITHUB_REPO}/releases/download/")) return@thread

        val expectedDigest = apkDigest?.takeIf { Regex("sha256:[0-9a-fA-F]{64}").matches(it) }
        if (expectedDigest == null) {
          if (manual) notifyUser("This release does not supply an update checksum.")
          return@thread
        }

        (context as? MainActivity)?.runOnUiThread {
          if (updatePromptShowing || updateDownloadId != -1L || (context as MainActivity).isFinishing) return@runOnUiThread
          updatePromptShowing = true
          AlertDialog.Builder(context)
            .setTitle("Update available")
            .setMessage("A newer build is available: $latestTag (build ${remoteBuild ?: "unknown"}). Installed build: ${BuildConfig.VERSION_CODE}. Download and install?")
            .setNegativeButton("Later") { _, _ -> updatePromptShowing = false }
            .setPositiveButton("Update") { _, _ -> updatePromptShowing = false; startDownload(apkUrl, latestTag, expectedDigest.substringAfter(":")) }
            .setOnCancelListener { updatePromptShowing = false }
            .show()
        }
      } catch (_: Exception) {
        if (manual) notifyUser("Update check failed. Check your connection.")
      }
    }
  }

  private fun notifyUser(message: String) {
    (context as? MainActivity)?.runOnUiThread {
      Toast.makeText(context, message, Toast.LENGTH_LONG).show()
    }
  }

  private fun startDownload(url: String, version: String, digest: String) {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O &&
      !context.packageManager.canRequestPackageInstalls()
    ) {
      pendingUrl = url
      pendingVersion = version
      pendingDigest = digest
      Toast.makeText(context, "Allow installs from this app to continue the update.", Toast.LENGTH_LONG).show()
      val intent = Intent(
        Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
        Uri.parse("package:${context.packageName}")
      )
      context.startActivity(intent)
      return
    }

    pendingUrl = null
    pendingVersion = null
    pendingDigest = null
    val fileName = "SchoolAttendance-${java.util.UUID.randomUUID()}.apk"
    val directory = context.getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS) ?: run {
      notifyUser("Update storage is unavailable.")
      return
    }
    val request = DownloadManager.Request(Uri.parse(url))
      .setTitle("School Attendance update")
      .setDescription("Downloading version $version")
      .setMimeType("application/vnd.android.package-archive")
      .setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED)
      .setDestinationInExternalFilesDir(context, Environment.DIRECTORY_DOWNLOADS, fileName)

    try { updateDownloadId = downloads.enqueue(request) } catch (_: Exception) {
      Toast.makeText(context, "Could not start update download.", Toast.LENGTH_LONG).show()
      return
    }
    registerCompletionReceiver(File(directory, fileName),digest)
    Toast.makeText(context, "Update download started.", Toast.LENGTH_SHORT).show()
  }

  fun resumePendingUpdate() {
    val url = pendingUrl ?: return
    val version = pendingVersion ?: return
    val digest = pendingDigest ?: return
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O ||
      context.packageManager.canRequestPackageInstalls()
    ) {
      startDownload(url, version, digest)
    }
  }

  private fun registerCompletionReceiver(file: File, expectedDigest: String) {
    val downloadId = updateDownloadId
    val receiver = object : BroadcastReceiver() {
      override fun onReceive(receiverContext: Context?, intent: Intent?) {
        if (intent?.action != DownloadManager.ACTION_DOWNLOAD_COMPLETE ||
            intent.getLongExtra(DownloadManager.EXTRA_DOWNLOAD_ID, -1L) != downloadId) return
        val status = downloads.query(DownloadManager.Query().setFilterById(downloadId))?.use { cursor ->
          if (cursor.moveToFirst()) cursor.getInt(cursor.getColumnIndexOrThrow(DownloadManager.COLUMN_STATUS)) else null
        }
        if (status != DownloadManager.STATUS_SUCCESSFUL && status != DownloadManager.STATUS_FAILED) return
        context.unregisterReceiver(this)
        if (status == DownloadManager.STATUS_FAILED) {
          downloads.remove(downloadId)
          updateDownloadId = -1L
          notifyUser("Update download failed.")
          return
        }
        val pending = goAsync()
        thread {
          try {
            val apkUri = downloads.getUriForDownloadedFile(downloadId)
            if (apkUri == null || !verifyApk(file,expectedDigest)) {
              downloads.remove(downloadId)
              notifyUser("Update rejected. The APK checksum, package, version, or signing certificate did not match.")
            } else {
              (context as? MainActivity)?.runOnUiThread {
                val install = Intent(Intent.ACTION_VIEW).apply {
                  setDataAndType(apkUri,"application/vnd.android.package-archive")
                  addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                }
                try { context.startActivity(install) }
                catch (_: Exception) { notifyUser("Could not open the package installer.") }
              }
            }
          } catch (_: Exception) {
            downloads.remove(downloadId)
            notifyUser("Could not verify the downloaded update.")
          } finally {
            (context as? MainActivity)?.runOnUiThread { updateDownloadId = -1L }
            pending.finish()
          }
        }
      }
    }

    val filter = IntentFilter(DownloadManager.ACTION_DOWNLOAD_COMPLETE)
    ContextCompat.registerReceiver(context, receiver, filter, ContextCompat.RECEIVER_EXPORTED)
  }

  @Suppress("DEPRECATION")
  private fun verifyApk(file: File, expectedDigest: String): Boolean {
    val digest = MessageDigest.getInstance("SHA-256")
    file.inputStream().buffered().use { input ->
      val buffer = ByteArray(64 * 1024)
      while (true) {
        val size = input.read(buffer)
        if (size < 0) break
        digest.update(buffer,0,size)
      }
    }
    if (!digest.digest().joinToString("") { "%02x".format(it) }.equals(expectedDigest,true)) return false
    val pm = context.packageManager
    val flags = if (Build.VERSION.SDK_INT >= 28) PackageManager.GET_SIGNING_CERTIFICATES else PackageManager.GET_SIGNATURES
    val candidate = pm.getPackageArchiveInfo(file.absolutePath,flags) ?: return false
    if (candidate.packageName != context.packageName || PackageInfoCompat.getLongVersionCode(candidate) <= BuildConfig.VERSION_CODE) return false
    val installed = pm.getPackageInfo(context.packageName,flags)
    val installedSigners = signers(installed)
    return installedSigners.isNotEmpty() && installedSigners == signers(candidate)
  }

  @Suppress("DEPRECATION")
  private fun signers(info: PackageInfo) =
    (if (Build.VERSION.SDK_INT >= 28) info.signingInfo?.apkContentsSigners else info.signatures)?.toSet().orEmpty()

  private fun isNewer(latest: String, current: String): Boolean {
    val a = latest.split(".", "-", "_").mapNotNull { it.toIntOrNull() }
    val b = current.split(".", "-", "_").mapNotNull { it.toIntOrNull() }
    val count = maxOf(a.size, b.size)
    for (i in 0 until count) {
      val av = a.getOrElse(i) { 0 }
      val bv = b.getOrElse(i) { 0 }
      if (av != bv) return av > bv
    }
    return false
  }
}
