package ua.medtablo.player

import android.content.Context
import android.os.Handler
import android.os.Looper
import android.util.Log
import android.webkit.WebView
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit

/**
 * OTA update loop (ADR 0025): a check one minute after start and then every 6 hours (every 30
 * minutes while a mandatory update waits, every 5 minutes while an alert is on). A plain Handler
 * and one worker thread: the kiosk Activity is always in front, so no WorkManager is needed.
 */
class UpdateController(
    private val context: Context,
    private val prefs: Prefs,
    private val webView: () -> WebView?,
) {
    private val handler = Handler(Looper.getMainLooper())
    private val worker = Executors.newSingleThreadExecutor()
    @Volatile private var busy = false
    @Volatile private var mandatoryPending = false

    private val tick = Runnable { check() }

    fun start() {
        // A file left by a run that died in the middle must not stay in the cache.
        UpdateInstaller.deleteUpdateFile(context)
        schedule(UpdatePolicy.START_DELAY_MS)
    }

    fun stop() {
        handler.removeCallbacks(tick)
    }

    fun shutdown() {
        stop()
        worker.shutdownNow()
    }

    private fun schedule(delayMs: Long) {
        handler.removeCallbacks(tick)
        handler.postDelayed(tick, delayMs)
    }

    /** Main thread: reads the screen token and the alert marker from the page, read-only. */
    private fun check() {
        val view = webView()
        if (view == null || busy) return schedule(UpdatePolicy.ALERT_RETRY_MS)
        view.evaluateJavascript(PAGE_FACTS_JS) { raw -> onPageFacts(raw) }
    }

    private fun onPageFacts(raw: String?) {
        val facts = parseFacts(raw)
        val token = facts?.optString("t").orEmpty()
        val alert = facts?.optBoolean("a", false) ?: false
        if (token.isEmpty() || token == "null") return schedule(UpdatePolicy.NORMAL_INTERVAL_MS / 6) // not paired yet
        busy = true
        val playerUrl = prefs.playerUrl
        worker.execute {
            var next = UpdatePolicy.NORMAL_INTERVAL_MS
            try {
                next = run(UpdateClient(playerUrl, token, BuildConfig.DEBUG), alert)
            } catch (e: Exception) {
                Log.w(TAG, "update check failed: ${e.javaClass.simpleName}")
            } finally {
                busy = false
                handler.post { schedule(next) }
            }
        }
    }

    private fun run(client: UpdateClient, alertActive: Boolean): Long {
        val current = currentVersionCode()
        val offer = client.fetchOffer(current)
        mandatoryPending = offer?.mandatory == true && UpdatePolicy.isAcceptable(offer, current)
        val now = System.currentTimeMillis()
        val backedOff = offer != null &&
            UpdatePolicy.inBackoff(prefs.updateFailedCode, prefs.updateRetryAt, offer.versionCode, now)
        var step = UpdatePolicy.decide(offer, current, alertActive, backedOff)
        if (step is UpdatePolicy.Step.Download && offer != null) {
            val file = UpdateInstaller.updateFile(context)
            if (!client.download(offer, file)) {
                Log.w(TAG, "update ${offer.versionName} download or verification failed")
                prefs.recordUpdateFailure(offer.versionCode, now)
                UpdateInstaller.deleteUpdateFile(context)
            } else if (!UpdatePolicy.mayInstallNow(alertOnScreenNow())) {
                // The download took a while: an alert may have started since the check.
                Log.i(TAG, "update ${offer.versionName} postponed: alert on screen or page unreadable")
                UpdateInstaller.deleteUpdateFile(context)
                step = UpdatePolicy.Step.Defer
            } else {
                Log.i(TAG, "update ${offer.versionName} downloaded and verified")
                prefs.updatePendingCode = offer.versionCode
                try {
                    UpdateInstaller.install(context, file)
                } catch (e: Exception) {
                    Log.w(TAG, "install session failed: ${e.javaClass.simpleName}")
                    prefs.recordUpdateFailure(offer.versionCode, now)
                    UpdateInstaller.deleteUpdateFile(context)
                }
            }
        }
        return UpdatePolicy.nextDelayMs(step, mandatoryPending)
    }

    /** Worker thread: asks the page (main thread) once more; null = could not read it in time. */
    private fun alertOnScreenNow(): Boolean? {
        val latch = CountDownLatch(1)
        val answer = java.util.concurrent.atomic.AtomicReference<Boolean?>(null)
        handler.post {
            val view = webView()
            if (view == null) {
                latch.countDown()
            } else {
                view.evaluateJavascript(PAGE_FACTS_JS) { raw ->
                    answer.set(parseFacts(raw)?.optBoolean("a", true))
                    latch.countDown()
                }
            }
        }
        return if (latch.await(5, TimeUnit.SECONDS)) answer.get() else null
    }

    private fun parseFacts(raw: String?): org.json.JSONObject? {
        // evaluateJavascript returns a JSON string literal holding our JSON.
        val inner = raw?.let { runCatching { org.json.JSONTokener(it).nextValue() as? String }.getOrNull() }
        return inner?.let { runCatching { org.json.JSONObject(it) }.getOrNull() }
    }

    @Suppress("DEPRECATION")
    private fun currentVersionCode(): Long =
        context.packageManager.getPackageInfo(context.packageName, 0).let {
            if (android.os.Build.VERSION.SDK_INT >= 28) it.longVersionCode else it.versionCode.toLong()
        }

    private companion object {
        const val TAG = "MedTabloUpdate"
        const val PAGE_FACTS_JS =
            "(function(){return JSON.stringify({t:localStorage.getItem('medtablo.screenToken')," +
                "a:document.querySelector('[data-alert]')!==null})})()"
    }
}
