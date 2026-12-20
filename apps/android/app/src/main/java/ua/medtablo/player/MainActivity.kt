package ua.medtablo.player

import android.annotation.SuppressLint
import android.app.Activity
import android.content.Intent
import android.net.ConnectivityManager
import android.net.Network
import android.net.http.SslError
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.util.Log
import android.view.Gravity
import android.view.KeyEvent
import android.view.View
import android.view.ViewGroup
import android.view.WindowManager
import android.webkit.CookieManager
import android.webkit.RenderProcessGoneDetail
import android.webkit.SslErrorHandler
import android.webkit.WebStorage
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import android.widget.TextView

/** Single full-screen WebView showing the player page (kiosk). */
class MainActivity : Activity() {
    private lateinit var prefs: Prefs
    private lateinit var policy: NavigationPolicy
    private lateinit var container: FrameLayout
    private lateinit var offlineView: TextView
    private var webView: WebView? = null
    private var updates: UpdateController? = null
    private var currentUrl = ""

    private val handler = Handler(Looper.getMainLooper())
    private val state = OfflineState()
    private var secondsLeft = 0
    private var connectivity: ConnectivityManager? = null

    private val gestureDriver = GestureDriver(
        scheduler = object : GestureDriver.Scheduler {
            override fun postDelayed(delayMs: Long, task: Runnable) {
                handler.postDelayed(task, delayMs)
            }

            override fun remove(task: Runnable) = handler.removeCallbacks(task)
        },
        clock = SystemClock::uptimeMillis,
    ) { byHold ->
        val how = if (byHold) "5 s hold" else "${SettingsGesture.TAP_COUNT} quick presses"
        Log.i(TAG, "settings: opened by $how")
        startActivity(Intent(this, SettingsActivity::class.java))
    }

    private val countdown = object : Runnable {
        override fun run() {
            secondsLeft--
            if (secondsLeft <= 0) {
                reload()
            } else {
                showCountdown()
                handler.postDelayed(this, 1000)
            }
        }
    }

    private val networkCallback = object : ConnectivityManager.NetworkCallback() {
        override fun onAvailable(network: Network) {
            // Connectivity is back: retry right away if the main frame had failed.
            handler.post { if (state.failed) reload() }
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        // Lets the activity wake the screen when started from the boot receiver.
        setShowWhenLocked(true)
        setTurnScreenOn(true)
        prefs = Prefs(this)
        currentUrl = prefs.playerUrl
        policy = NavigationPolicy(currentUrl)

        container = FrameLayout(this)
        setContentView(container)
        offlineView = TextView(this).apply {
            gravity = Gravity.CENTER
            textSize = 40f
            setTextColor(0xFFFFFFFF.toInt())
            setBackgroundColor(0xFF101820.toInt())
            visibility = View.GONE
        }
        container.addView(offlineView, ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT)

        createWebView()
        state.onReloadRequested()
        // Restore only if the saved page belongs to the URL we are about to show.
        val restorable = savedInstanceState?.takeIf { it.getString(STATE_URL) == currentUrl }
        if (restorable?.let { webView?.restoreState(it) } == null) {
            webView?.loadUrl(currentUrl)
        }
        connectivity = getSystemService(ConnectivityManager::class.java)
        updates = UpdateController(this, prefs) { webView }.also { it.start() }
    }

    override fun onStart() {
        super.onStart()
        try {
            connectivity?.registerDefaultNetworkCallback(networkCallback)
        } catch (_: RuntimeException) {
            // No network callback: the countdown retry still works.
        }
    }

    override fun onStop() {
        try {
            connectivity?.unregisterNetworkCallback(networkCallback)
        } catch (_: RuntimeException) {
            // Was not registered.
        }
        super.onStop()
    }

    // Kiosk: Back must never leave the app.
    @Deprecated("Deprecated in Java")
    override fun onBackPressed() = Unit

    // Runs before the WebView sees the key, and never consumes it: normal navigation is untouched.
    override fun dispatchKeyEvent(event: KeyEvent): Boolean {
        if (SettingsGesture.isConfirmKey(event.keyCode)) {
            when (event.action) {
                KeyEvent.ACTION_DOWN -> gestureDriver.key(isUp = false, repeatCount = event.repeatCount)
                KeyEvent.ACTION_UP -> gestureDriver.key(isUp = true, repeatCount = event.repeatCount)
            }
        }
        return super.dispatchKeyEvent(event)
    }

    @SuppressLint("SetJavaScriptEnabled")
    private fun createWebView() {
        val view = WebView(this)
        view.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true // localStorage + IndexedDB
            mediaPlaybackRequiresUserGesture = false // siren without a click
            cacheMode = WebSettings.LOAD_DEFAULT
            allowFileAccess = false
            allowContentAccess = false
            mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
            safeBrowsingEnabled = true
            // The player reads this marker: no fullscreen button and no sound hint in the app (8.1, 8.4).
            userAgentString = UserAgent.withMarker(userAgentString, BuildConfig.VERSION_NAME) // set once per new WebView (default UA as base)
        }
        view.isFocusable = true
        view.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(v: WebView, request: WebResourceRequest): Boolean {
                if (policy.isAllowed(request.url.toString())) return false
                // Blocked. If the player never loaded (e.g. a redirect off-origin) show the retry screen, not a blank page.
                if (request.isForMainFrame && state.shouldFailOnBlockedNavigation()) onMainFrameFailed()
                return true
            }

            override fun onPageFinished(v: WebView, url: String?) {
                if (v === webView && state.onPageFinished()) onLoadedOk()
            }

            // Only the main frame matters: with the player loaded, offline is handled by its own cache/badge.
            override fun onReceivedError(v: WebView, request: WebResourceRequest, error: WebResourceError) {
                if (request.isForMainFrame && !OfflineState.isIgnorableError(error.errorCode, error.description)) {
                    onMainFrameFailed()
                }
            }

            override fun onReceivedHttpError(v: WebView, request: WebResourceRequest, response: WebResourceResponse) {
                if (request.isForMainFrame && OfflineState.isFailureStatus(response.statusCode)) onMainFrameFailed()
            }

            override fun onReceivedSslError(v: WebView, h: SslErrorHandler, error: SslError) {
                h.cancel() // never proceed on certificate errors
                if (policy.isAllowed(error.url)) onMainFrameFailed()
            }

            override fun onRenderProcessGone(v: WebView, detail: RenderProcessGoneDetail): Boolean {
                if (v !== webView) return true // stale view, already replaced
                val delay = state.onRendererGone()
                handler.removeCallbacks(countdown)
                if (delay == 0) recreateWebView() else handler.postDelayed({ recreateWebView() }, delay * 1000L)
                return true
            }
        }
        container.addView(
            view,
            0,
            ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT),
        )
        webView = view
    }

    private fun onMainFrameFailed() {
        val delay = state.onMainFrameFailed() ?: return
        handler.removeCallbacks(countdown)
        offlineView.visibility = View.VISIBLE
        secondsLeft = delay
        showCountdown()
        handler.postDelayed(countdown, 1000)
    }

    private fun onLoadedOk() {
        handler.removeCallbacks(countdown)
        offlineView.visibility = View.GONE
    }

    private fun showCountdown() {
        offlineView.text = getString(R.string.offline_title) + "\n" + getString(R.string.offline_retry, secondsLeft)
    }

    private fun reload() {
        handler.removeCallbacks(countdown)
        state.onReloadRequested()
        webView?.loadUrl(currentUrl)
    }

    private fun recreateWebView() {
        webView?.let {
            container.removeView(it)
            it.destroy()
        }
        createWebView()
        reload()
    }

    /** "Reset pairing": drop all web data (localStorage, IndexedDB, caches, cookies) so the connection code reappears. */
    private fun wipeWebData() {
        webView?.clearCache(true)
        webView?.clearHistory()
        WebStorage.getInstance().deleteAllData()
        CookieManager.getInstance().removeAllCookies(null)
    }

    override fun onWindowFocusChanged(hasFocus: Boolean) {
        super.onWindowFocusChanged(hasFocus)
        if (hasFocus) enterImmersive()
    }

    @Suppress("DEPRECATION")
    private fun enterImmersive() {
        window.decorView.systemUiVisibility = View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY or
            View.SYSTEM_UI_FLAG_FULLSCREEN or
            View.SYSTEM_UI_FLAG_HIDE_NAVIGATION or
            View.SYSTEM_UI_FLAG_LAYOUT_STABLE or
            View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN or
            View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION
    }

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        outState.putString(STATE_URL, currentUrl)
        webView?.saveState(outState)
    }

    override fun onResume() {
        super.onResume()
        webView?.onResume()
        // Back from settings: apply a changed URL and/or a pairing reset.
        val saved = prefs.playerUrl
        val urlChanged = saved != currentUrl
        if (urlChanged) {
            currentUrl = saved
            policy = NavigationPolicy(saved)
        }
        val resetPending = prefs.resetPending
        if (resetPending) {
            prefs.resetPending = false
            wipeWebData()
        }
        if (urlChanged || resetPending || state.failed) {
            reload()
        } else if (offlineView.visibility == View.VISIBLE) {
            handler.postDelayed(countdown, 1000) // countdown was paused in onPause
        }
    }

    override fun onPause() {
        gestureDriver.cancel()
        handler.removeCallbacks(countdown)
        webView?.onPause()
        super.onPause()
    }

    override fun onDestroy() {
        updates?.shutdown()
        handler.removeCallbacksAndMessages(null)
        webView?.destroy()
        webView = null
        super.onDestroy()
    }

    private companion object {
        const val TAG = "MedTabloKey"
        const val STATE_URL = "state_url"
    }
}
