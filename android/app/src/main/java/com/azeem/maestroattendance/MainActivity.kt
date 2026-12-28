package com.azeem.maestroattendance

import java.io.File
import android.app.DownloadManager
import android.content.Context
import android.content.Intent
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.net.Uri
import android.os.Bundle
import android.util.Base64
import android.widget.Toast
import android.os.Environment
import android.webkit.CookieManager
import android.webkit.DownloadListener
import android.webkit.URLUtil
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.ValueCallback
import android.webkit.WebView
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import org.json.JSONObject
import android.webkit.WebViewClient
import android.widget.FrameLayout
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.webkit.WebViewAssetLoader

class MainActivity : AppCompatActivity() {
  private lateinit var web: WebView
  private lateinit var updater: UpdateManager
  private var filePathCallback: ValueCallback<Array<Uri>>? = null
  private var lastUpdateCheckAt = 0L
  private var pendingReportFile: File? = null

  inner class NativeBridge {
    fun checkForUpdates() {
      runOnUiThread {
        if (::updater.isInitialized && isOnline()) updater.checkForUpdate(true)
        else android.widget.Toast.makeText(this@MainActivity, "Connect to the internet to check for updates.", android.widget.Toast.LENGTH_LONG).show()
      }
    }
    fun saveReportFile(fileName: String, mimeType: String, encodedData: String) {
      try {
        if (encodedData.isEmpty() || encodedData.length > ReportFilePolicy.MAX_BASE64_CHARS) throw IllegalArgumentException("Report exceeds 12 MB limit")
        val bytes = Base64.decode(encodedData, Base64.DEFAULT)
        ReportFilePolicy.validate(fileName, mimeType, bytes.size)
        runOnUiThread {
          if (pendingReportFile != null) {
            Toast.makeText(this@MainActivity, "Finish saving the previous report first.", Toast.LENGTH_LONG).show()
            return@runOnUiThread
          }
          try {
            pendingReportFile = File.createTempFile("maestro-report-", ".tmp", cacheDir).apply { writeBytes(bytes) }
          } catch (e: Exception) {
            Toast.makeText(this@MainActivity, "Could not prepare report file.", Toast.LENGTH_LONG).show()
            return@runOnUiThread
          }
          val intent = Intent(Intent.ACTION_CREATE_DOCUMENT).apply {
            addCategory(Intent.CATEGORY_OPENABLE)
            type = mimeType
            putExtra(Intent.EXTRA_TITLE, fileName)
          }
          try { reportSaveLauncher.launch(intent) }
          catch (e: Exception) {
            pendingReportFile?.delete()
            pendingReportFile = null
            Toast.makeText(this@MainActivity, "Could not open document picker.", Toast.LENGTH_LONG).show()
          }
        }
      } catch (e: Exception) {
        runOnUiThread { Toast.makeText(this@MainActivity, e.message ?: "Invalid report file.", Toast.LENGTH_LONG).show() }
      }
    }
  }

  private val reportSaveLauncher =
    registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { result ->
      val source = pendingReportFile
      pendingReportFile = null
      val uri = result.data?.data
      if (result.resultCode == RESULT_OK && uri != null && source != null) {
        Thread {
          try {
            contentResolver.openOutputStream(uri, "wt")?.use { destination ->
              source.inputStream().use { it.copyTo(destination) }
            } ?: throw IllegalStateException("Unable to open destination")
            runOnUiThread { Toast.makeText(this, "Report saved successfully.", Toast.LENGTH_SHORT).show() }
          } catch (e: Exception) {
            runOnUiThread { Toast.makeText(this, "Failed to save report: ${e.message}", Toast.LENGTH_LONG).show() }
          } finally { source.delete() }
        }.start()
      } else { source?.delete() }
    }

  private val fileChooserLauncher =
    registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { result ->
      val callback = filePathCallback ?: return@registerForActivityResult
      val uris = WebChromeClient.FileChooserParams.parseResult(result.resultCode, result.data)
      callback.onReceiveValue(uris)
      filePathCallback = null
    }

  override fun onSaveInstanceState(outState: Bundle) {
    pendingReportFile?.let { outState.putString("pendingReport", it.name) }
    super.onSaveInstanceState(outState)
  }

  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    savedInstanceState?.getString("pendingReport")?.let { name ->
      if (Regex("^maestro-report-[A-Za-z0-9-]+\\.tmp$").matches(name)) {
        pendingReportFile = File(cacheDir, name).takeIf { it.isFile }
      }
    }

    val expiry = System.currentTimeMillis() - 60 * 60 * 1000
    cacheDir.listFiles()?.filter {
      it != pendingReportFile && it.name.startsWith("maestro-report-") && it.name.endsWith(".tmp") && it.lastModified() < expiry
    }?.forEach { it.delete() }

    WindowCompat.setDecorFitsSystemWindows(window, false)
    WindowCompat.getInsetsController(window, window.decorView).apply {
      isAppearanceLightStatusBars = true
      isAppearanceLightNavigationBars = true
    }

    val root = FrameLayout(this)
    web = WebView(this)

    root.addView(
      web,
      FrameLayout.LayoutParams(
        FrameLayout.LayoutParams.MATCH_PARENT,
        FrameLayout.LayoutParams.MATCH_PARENT
      )
    )
    setContentView(root)

    ViewCompat.setOnApplyWindowInsetsListener(root) { view, insets ->
      val bars = insets.getInsets(
        WindowInsetsCompat.Type.statusBars() or
          WindowInsetsCompat.Type.navigationBars() or
          WindowInsetsCompat.Type.displayCutout()
      )
      view.setPadding(bars.left, bars.top, bars.right, bars.bottom)
      insets
    }
    ViewCompat.requestApplyInsets(root)

    val assetLoader = WebViewAssetLoader.Builder()
      .addPathHandler("/assets/", WebViewAssetLoader.AssetsPathHandler(this))
      .build()

    web.settings.javaScriptEnabled = true
    val bundledOrigin = "https://appassets.androidplatform.net"
    val bridgeOrigins = setOf(bundledOrigin)
    if (WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER) &&
        WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)) {
      val bridge = NativeBridge()
      WebViewCompat.addWebMessageListener(web, "MaestroNative", bridgeOrigins) { _, message, _, isMainFrame, _ ->
        val payload = message.data
        if (!isMainFrame || payload == null || payload.length > ReportFilePolicy.MAX_BASE64_CHARS + 4096) {
          return@addWebMessageListener
        }
        val command = try { JSONObject(payload) } catch (_: Exception) { return@addWebMessageListener }
        when (command.optString("action")) {
          "checkForUpdates" -> bridge.checkForUpdates()
          "saveReportFile" -> bridge.saveReportFile(command.optString("name"), command.optString("mime"), command.optString("data"))
        }
      }
      WebViewCompat.addDocumentStartJavaScript(web, """
        if (window === window.top) {
          window.MaestroAndroid = {
            getBuildNumber: () => ${BuildConfig.VERSION_CODE},
            checkForUpdates: () => MaestroNative.postMessage(JSON.stringify({action: "checkForUpdates"})),
            saveReportFile: (name, mime, data) => MaestroNative.postMessage(JSON.stringify({action: "saveReportFile", name, mime, data}))
          };
        }
      """.trimIndent(), bridgeOrigins)
    }
    web.settings.allowFileAccess = false
    web.settings.allowContentAccess = false
    web.settings.mixedContentMode = android.webkit.WebSettings.MIXED_CONTENT_NEVER_ALLOW
    web.settings.domStorageEnabled = true
    web.settings.databaseEnabled = true
    web.settings.setSupportZoom(false)
    web.settings.builtInZoomControls = false
    web.settings.displayZoomControls = false
    web.settings.useWideViewPort = false
    web.settings.loadWithOverviewMode = false

    CookieManager.getInstance().setAcceptCookie(true)
    CookieManager.getInstance().setAcceptThirdPartyCookies(web, false)

    web.webChromeClient = object : WebChromeClient() {
      override fun onShowFileChooser(
        webView: WebView?,
        callback: ValueCallback<Array<Uri>>?,
        fileChooserParams: FileChooserParams?
      ): Boolean {
        filePathCallback?.onReceiveValue(null)
        filePathCallback = callback

        return try {
          val intent = fileChooserParams?.createIntent()
            ?: Intent(Intent.ACTION_GET_CONTENT).apply {
              addCategory(Intent.CATEGORY_OPENABLE)
              type = "image/*"
            }
          fileChooserLauncher.launch(intent)
          true
        } catch (_: Exception) {
          filePathCallback?.onReceiveValue(null)
          filePathCallback = null
          false
        }
      }
    }
    web.webViewClient = object : WebViewClient() {
      override fun shouldInterceptRequest(view: WebView?, request: WebResourceRequest?): WebResourceResponse? {
        return request?.url?.let { assetLoader.shouldInterceptRequest(it) }
      }

      override fun shouldOverrideUrlLoading(view: WebView?, request: WebResourceRequest?): Boolean {
        val uri = request?.url ?: return false
        if (uri.scheme == "https" && uri.host == "appassets.androidplatform.net" && uri.port in listOf(-1, 443)) return false
        if (request?.isForMainFrame == true && uri.scheme in listOf("http", "https")) {
          try { startActivity(Intent(Intent.ACTION_VIEW, uri)) } catch (_: android.content.ActivityNotFoundException) {}
        }
        return true
      }
    }

    web.setDownloadListener(DownloadListener { url, userAgent, contentDisposition, mimeType, _ ->
      val uri = Uri.parse(url)
      if (uri.scheme !in listOf("http", "https")) {
        Toast.makeText(this, "Use the report Export button to save this document.", Toast.LENGTH_LONG).show()
        return@DownloadListener
      }
      try {
        val fileName = URLUtil.guessFileName(url, contentDisposition, mimeType)
        val request = DownloadManager.Request(uri)
          .setMimeType(mimeType)
          .addRequestHeader("User-Agent", userAgent)
          .setTitle(fileName)
          .setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED)
          .setDestinationInExternalPublicDir(Environment.DIRECTORY_DOWNLOADS, fileName)
        CookieManager.getInstance().getCookie(url)?.let { request.addRequestHeader("Cookie", it) }
        (getSystemService(Context.DOWNLOAD_SERVICE) as DownloadManager).enqueue(request)
      } catch (e: Exception) {
        Toast.makeText(this, "Unable to download this file. Use report Export to save reports.", Toast.LENGTH_LONG).show()
      }
    })

    web.loadUrl(BuildConfig.APP_URL)

    updater = UpdateManager(this)
    // The first check runs in onResume, after the activity becomes visible.
  }

  override fun onResume() {
    super.onResume()
    if (::updater.isInitialized) {
      updater.resumePendingUpdate()
      val now = android.os.SystemClock.elapsedRealtime()
      if (isOnline() && (lastUpdateCheckAt == 0L || now - lastUpdateCheckAt > 5 * 60 * 1000L)) {
        lastUpdateCheckAt = now
        updater.checkForUpdate()
      }
    }
  }

  private fun isOnline(): Boolean {
    val manager = getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager
    val network = manager.activeNetwork ?: return false
    val capabilities = manager.getNetworkCapabilities(network) ?: return false
    return capabilities.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)
  }

  @Deprecated("Deprecated in Java")
  override fun onBackPressed() {
    if (web.canGoBack()) web.goBack() else super.onBackPressed()
  }
}
